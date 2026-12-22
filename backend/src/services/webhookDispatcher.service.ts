import crypto from "crypto";
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { getDatabase } from "../database/connection.js";
import { logger } from "../utils/logger.js";
import { webhookSignerService } from "./webhookSigner.service.js";
import type { WebhookEndpoint, WebhookEventType } from "./webhook.service.js";

export type AddressLookup = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

const defaultAddressLookup: AddressLookup = (hostname) =>
  lookup(hostname, { all: true, verbatim: true });

export const WEBHOOK_REQUEST_TIMEOUT_MS = 30000;

function isBlockedAddress(address: string): boolean {
  const normalized = address.toLowerCase().split("%")[0];
  if (isIP(normalized) === 4) {
    const [a, b] = normalized.split(".").map(Number);
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a >= 224
    );
  }

  if (isIP(normalized) === 6) {
    return (
      normalized === "::" ||
      normalized === "::1" ||
      normalized.startsWith("fc") ||
      normalized.startsWith("fd") ||
      normalized.startsWith("fe8") ||
      normalized.startsWith("fe9") ||
      normalized.startsWith("fea") ||
      normalized.startsWith("feb") ||
      normalized.startsWith("::ffff:")
    );
  }

  return true;
}

/** Resolve and reject webhook destinations that could reach non-public networks. */
export async function validateWebhookUrl(
  rawUrl: string,
  options: { nodeEnv?: string; lookupAddresses?: AddressLookup } = {}
): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error("Webhook URL must be a valid absolute URL");
  }

  const nodeEnv = options.nodeEnv ?? process.env.NODE_ENV;
  const allowedProtocols = nodeEnv === "production" ? ["https:"] : ["https:", "http:"];
  if (!allowedProtocols.includes(parsed.protocol)) {
    throw new Error(
      nodeEnv === "production"
        ? "Webhook URL must use HTTPS in production"
        : "Webhook URL must use HTTP or HTTPS"
    );
  }
  if (parsed.username || parsed.password) {
    throw new Error("Webhook URL must not include credentials");
  }

  const hostname = parsed.hostname
    .toLowerCase()
    .replace(/\.$/, "")
    .replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || hostname.endsWith(".localhost")) {
    throw new Error("Webhook URL must resolve to a public address");
  }

  const literalFamily = isIP(hostname);
  const addresses = literalFamily
    ? [{ address: hostname, family: literalFamily }]
    : await (options.lookupAddresses ?? defaultAddressLookup)(hostname);
  if (addresses.length === 0 || addresses.some(({ address }) => isBlockedAddress(address))) {
    throw new Error("Webhook URL must resolve only to public addresses");
  }

  return parsed;
}

export interface WebhookDeliveryRequest {
  deliveryId: string;
  eventType: WebhookEventType;
  payload: Record<string, any>;
  attemptNumber: number;
}

export interface WebhookDispatchHooks {
  recordSignatureFailure?: (
    webhookEndpointId: string,
    statusCode?: number | null,
    detail?: string
  ) => Promise<number>;
}

export interface WebhookDeliveryAttemptLogParams {
  webhookEndpointId: string;
  webhookDeliveryId: string;
  eventType: WebhookEventType;
  requestHeaders: Record<string, string>;
  requestBody: string;
  responseStatus: number | null;
  responseBody: string | null;
  durationMs: number;
  attemptNumber: number;
  errorMessage?: string;
}

/**
 * Delivers webhook payloads over HTTP(S), validating every destination against
 * SSRF guards and enforcing request timeouts. Signing is delegated to
 * WebhookSignerService.
 */
export class WebhookDispatcherService {
  public async deliver(
    endpoint: WebhookEndpoint,
    request: WebhookDeliveryRequest,
    hooks: WebhookDispatchHooks = {}
  ): Promise<{ status: number; body: string }> {
    const { deliveryId, eventType, payload, attemptNumber } = request;
    const payloadString = JSON.stringify(payload);
    const signatureHeaders = webhookSignerService.generateSignatureHeaders(
      payloadString,
      endpoint.secret
    );

    // Merge custom headers
    const headers = {
      ...signatureHeaders,
      ...endpoint.customHeaders,
      "User-Agent": "BridgeWatch-Webhook/1.0",
    };

    const startTime = Date.now();

    try {
      await validateWebhookUrl(endpoint.url);
      const response = await globalThis.fetch(endpoint.url, {
        method: "POST",
        headers,
        body: payloadString,
        redirect: "manual",
        signal: AbortSignal.timeout(WEBHOOK_REQUEST_TIMEOUT_MS),
      });

      const durationMs = Date.now() - startTime;
      const responseBody = await response.text();

      // Log the delivery attempt
      await this.logDeliveryAttempt({
        webhookEndpointId: endpoint.id,
        webhookDeliveryId: deliveryId,
        eventType,
        requestHeaders: headers,
        requestBody: payloadString,
        responseStatus: response.status,
        responseBody,
        durationMs,
        attemptNumber,
      });

      if (!response.ok) {
        // 401/403 almost always means the subscriber cannot verify our
        // HMAC-SHA256 signature (out-of-sync secret) or rejects our auth.
        // Track consecutive auth failures for owner alerting + auto-pause.
        if (response.status === 401 || response.status === 403) {
          await hooks.recordSignatureFailure?.(
            endpoint.id,
            response.status,
            `HTTP ${response.status}: ${responseBody.substring(0, 500)}`,
          );
        }
        throw new Error(`HTTP ${response.status}: ${responseBody.substring(0, 500)}`);
      }

      // Update delivery status
      await this.updateDeliveryStatusFromResponse(deliveryId, response.status, responseBody);

      logger.info(
        { deliveryId, status: response.status, durationMs },
        "Webhook delivered successfully"
      );

      return { status: response.status, body: responseBody };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      const errorMessage = error instanceof Error ? error.message : "Unknown error";

      // Log the failed attempt
      await this.logDeliveryAttempt({
        webhookEndpointId: endpoint.id,
        webhookDeliveryId: deliveryId,
        eventType,
        requestHeaders: headers,
        requestBody: payloadString,
        responseStatus: null,
        responseBody: null,
        durationMs,
        attemptNumber,
        errorMessage,
      });

      throw error;
    }
  }

  private async updateDeliveryStatusFromResponse(
    deliveryId: string,
    responseStatus: number,
    responseBody: string
  ): Promise<void> {
    const db = getDatabase();
    await db("webhook_deliveries")
      .where("id", deliveryId)
      .update({
        status: "success",
        response_status: responseStatus,
        response_body: responseBody,
        last_attempt_at: new Date(),
      });
  }

  public async logDeliveryAttempt(params: WebhookDeliveryAttemptLogParams): Promise<void> {
    const db = getDatabase();
    const payload = {
      id: crypto.randomUUID(),
      webhook_endpoint_id: params.webhookEndpointId,
      webhook_delivery_id: params.webhookDeliveryId,
      event_type: params.eventType,
      request_headers: JSON.stringify(params.requestHeaders),
      request_body: params.requestBody,
      response_status: params.responseStatus,
      response_body: params.responseBody,
      duration_ms: params.durationMs,
      attempt_number: params.attemptNumber,
      error_message: params.errorMessage || null,
      created_at: new Date(),
    };

    try {
      await db("webhook_delivery_logs")
        .insert(payload)
        .onConflict(["webhook_delivery_id", "attempt_number"])
        .merge({
          request_headers: payload.request_headers,
          request_body: payload.request_body,
          response_status: payload.response_status,
          response_body: payload.response_body,
          duration_ms: payload.duration_ms,
          error_message: payload.error_message,
          created_at: payload.created_at,
        });
    } catch (error: any) {
      const isUniqueViolation =
        error?.code === "23505" || /duplicate|unique/i.test(error?.message ?? "");
      if (isUniqueViolation) {
        logger.warn(
          { webhookDeliveryId: params.webhookDeliveryId, attemptNumber: params.attemptNumber },
          "Delivery log unique collision, resolving via upsert"
        );
        await db("webhook_delivery_logs")
          .where({
            webhook_delivery_id: params.webhookDeliveryId,
            attempt_number: params.attemptNumber,
          })
          .update({
            request_headers: payload.request_headers,
            request_body: payload.request_body,
            response_status: payload.response_status,
            response_body: payload.response_body,
            duration_ms: payload.duration_ms,
            error_message: payload.error_message,
          });
        return;
      }
      throw error;
    }
  }

  public async sendTestDelivery(endpoint: WebhookEndpoint): Promise<{
    success: boolean;
    status?: number;
    durationMs: number;
    error?: string;
  }> {
    const testPayload = {
      eventType: "test",
      timestamp: new Date().toISOString(),
      data: {
        message: "This is a test webhook delivery from BridgeWatch",
        webhookEndpointId: endpoint.id,
        test: true,
      },
    };

    const payloadString = JSON.stringify(testPayload);
    const signatureHeaders = webhookSignerService.generateSignatureHeaders(
      payloadString,
      endpoint.secret
    );
    const headers = {
      ...signatureHeaders,
      ...endpoint.customHeaders,
      "User-Agent": "BridgeWatch-Webhook/1.0",
    };

    const startTime = Date.now();

    try {
      await validateWebhookUrl(endpoint.url);
      const response = await globalThis.fetch(endpoint.url, {
        method: "POST",
        headers,
        body: payloadString,
        redirect: "manual",
        signal: AbortSignal.timeout(WEBHOOK_REQUEST_TIMEOUT_MS),
      });

      const durationMs = Date.now() - startTime;
      await response.text();

      return {
        success: response.ok,
        status: response.status,
        durationMs,
      };
    } catch (error) {
      const durationMs = Date.now() - startTime;
      return {
        success: false,
        durationMs,
        error: error instanceof Error ? error.message : "Unknown error",
      };
    }
  }
}

export const webhookDispatcherService = new WebhookDispatcherService();
