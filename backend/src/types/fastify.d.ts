import "fastify";
import type { TenantContext } from "../multi-tenant/tenantContext.js";

declare module "fastify" {
  interface FastifyRequest {
    apiKeyAuth?: {
      id: string;
      name: string;
      scopes: string[];
      rateLimitPerMinute: number;
      source: "api-key" | "bootstrap";
    };
    /**
     * Set by requestSamplingMiddleware (#1058).
     * true = request is included in the current sample (default when no rule matches).
     * false = request is excluded from sampling and should skip expensive telemetry.
     */
    samplingDecision?: boolean;
    tenantContext?: TenantContext;
    /** Set by the validation middleware when validation is skipped for a request. */
    skipValidation?: boolean;
    /** Result of the most recent validation middleware run for a request. */
    validationResult?: import("../services/validation.service.js").ValidationResult;
    /** Normalized body produced by the validation service. */
    normalizedBody?: unknown;
  }

  interface FastifySchema {
    hide?: boolean;
    deprecated?: boolean;
    tags?: readonly string[];
    description?: string;
    summary?: string;
    consumes?: readonly string[];
    produces?: readonly string[];
    externalDocs?: Record<string, unknown>;
    security?: ReadonlyArray<Record<string, readonly string[]>>;
    operationId?: string;
  }

  interface RouteShorthandOptions {
    websocket?: boolean;
  }

  interface FastifyContextConfig {
    rateLimit?: {
      max?: number;
      timeWindow?: string | number;
      skip?: (request: FastifyRequest) => boolean | Promise<boolean>;
    };
  }
}
