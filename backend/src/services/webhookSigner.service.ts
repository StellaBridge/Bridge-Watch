import crypto from "crypto";
import { getDatabase } from "../database/connection.js";
import { logger } from "../utils/logger.js";
import type { WebhookEndpoint } from "./webhook.service.js";

/**
 * HMAC-SHA256 signing, signature verification, and secret rotation for
 * outbound webhook payloads.
 */
export class WebhookSignerService {
  public generateSecret(): string {
    return crypto.randomBytes(32).toString("hex");
  }

  public signPayload(payload: string, secret: string, timestamp: number): string {
    const signaturePayload = `${timestamp}.${payload}`;
    return crypto
      .createHmac("sha256", secret)
      .update(signaturePayload)
      .digest("hex");
  }

  public generateSignatureHeaders(
    payload: string,
    secret: string
  ): Record<string, string> {
    const timestamp = Date.now();
    const signature = this.signPayload(payload, secret, timestamp);

    return {
      "Content-Type": "application/json",
      "X-Webhook-Signature": signature,
      "X-Webhook-Timestamp": timestamp.toString(),
      "X-Webhook-Event-Id": crypto.randomUUID(),
    };
  }

  public verifySignature(
    payload: string,
    signature: string,
    timestamp: string,
    secret: string,
    toleranceMs: number = 300000 // 5 minutes
  ): boolean {
    const ts = parseInt(timestamp, 10);
    const now = Date.now();

    // Check timestamp tolerance to prevent replay attacks
    if (Math.abs(now - ts) > toleranceMs) {
      logger.warn(
        { timestamp: ts, now, toleranceMs },
        "Webhook signature timestamp outside tolerance"
      );
      return false;
    }

    const expectedSignature = this.signPayload(payload, secret, ts);
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expectedSignature)
    );
  }

  public async rotateSecret(webhookEndpointId: string): Promise<string> {
    const db = getDatabase();
    const newSecret = this.generateSecret();

    await db("webhook_endpoints")
      .where("id", webhookEndpointId)
      .update({
        secret: newSecret,
        secret_rotated_at: new Date(),
        updated_at: new Date(),
      });

    logger.info({ webhookEndpointId }, "Webhook secret rotated successfully");

    return newSecret;
  }

  public getActiveSecret(webhookEndpoint: WebhookEndpoint): string {
    return webhookEndpoint.secret;
  }
}

export const webhookSignerService = new WebhookSignerService();
