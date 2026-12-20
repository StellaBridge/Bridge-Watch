import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  listRegistry: vi.fn(),
  setManualOverride: vi.fn(),
}));

const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

const authState = vi.hoisted(() => ({
  requiredScopes: [] as string[][],
}));

vi.mock("../../services/providerHealthRegistry.service.js", () => ({
  providerHealthRegistryService: serviceMocks,
}));

vi.mock("../../utils/logger.js", () => ({ logger: loggerMocks }));

vi.mock("../../api/middleware/auth.js", () => ({
  authMiddleware: (options: { requiredScopes?: string[] } = {}) => {
    authState.requiredScopes.push(options.requiredScopes ?? []);
    return async (request: any, reply: any) => {
      const scopesHeader = request.headers["x-test-scopes"];
      if (typeof scopesHeader !== "string") {
        return reply.status(401).send({ error: "Unauthorized" });
      }
      const granted = scopesHeader
        .split(",")
        .map((scope: string) => scope.trim())
        .filter(Boolean);
      const required = options.requiredScopes ?? [];
      if (!granted.includes("*") && !required.every((scope) => granted.includes(scope))) {
        return reply.status(403).send({ error: "Forbidden" });
      }
      const idHeader = request.headers["x-test-key-id"];
      const nameHeader = request.headers["x-test-key-name"];
      request.apiKeyAuth = {
        id: typeof idHeader === "string" && idHeader !== "none" ? idHeader : undefined,
        name: typeof nameHeader === "string" && nameHeader !== "none" ? nameHeader : undefined,
        scopes: granted,
      };
    };
  },
}));

import { providerHealthRegistryRoutes } from "../../api/routes/providerHealthRegistry.routes.js";

const PREFIX = "/api/v1/providers/health";
const JOBS = { "x-test-scopes": "jobs:trigger" };

const REGISTRY = {
  providers: [
    {
      providerKey: "horizon-mainnet",
      healthScore: 98,
      status: "healthy",
      manualOverride: false,
      consecutiveFailures: 0,
      lastCheckedAt: "2026-01-01T00:00:00.000Z",
    },
    {
      providerKey: "soroban-rpc",
      healthScore: 41,
      status: "degraded",
      manualOverride: true,
      consecutiveFailures: 3,
      lastCheckedAt: "2026-01-01T00:00:00.000Z",
    },
  ],
  totalProviders: 2,
};

describe("providerHealthRegistryRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    authState.requiredScopes.length = 0;

    app = Fastify();
    await app.register(providerHealthRegistryRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("authorization", () => {
    it("requires the jobs:trigger scope on the override route", () => {
      expect(authState.requiredScopes).toEqual([["jobs:trigger"]]);
    });

    it("returns 401 without credentials", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/horizon-mainnet/override`,
        payload: { enabled: true },
      });

      expect(res.statusCode).toBe(401);
      expect(serviceMocks.setManualOverride).not.toHaveBeenCalled();
    });

    it("returns 403 without the jobs:trigger scope", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/horizon-mainnet/override`,
        headers: { "x-test-scopes": "analytics:read" },
        payload: { enabled: true },
      });

      expect(res.statusCode).toBe(403);
      expect(serviceMocks.setManualOverride).not.toHaveBeenCalled();
    });
  });

  describe("GET /", () => {
    it("returns the registry as provided by the service", async () => {
      serviceMocks.listRegistry.mockResolvedValue(REGISTRY);

      const res = await app.inject({ method: "GET", url: `${PREFIX}/` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(REGISTRY);
      expect(serviceMocks.listRegistry).toHaveBeenCalledTimes(1);
    });

    it("returns an empty registry when no providers are tracked", async () => {
      serviceMocks.listRegistry.mockResolvedValue({ providers: [], totalProviders: 0 });

      const res = await app.inject({ method: "GET", url: `${PREFIX}/` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ providers: [], totalProviders: 0 });
    });

    it("returns 500 when the registry cannot be loaded", async () => {
      serviceMocks.listRegistry.mockRejectedValue(new Error("redis unavailable"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to list provider health registry" });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });

  describe("PATCH /:providerKey/override", () => {
    it("applies a manual override with a note", async () => {
      serviceMocks.setManualOverride.mockResolvedValue(true);

      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/horizon-mainnet/override`,
        headers: JOBS,
        payload: { enabled: true, note: "maintenance window" },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true });
      expect(serviceMocks.setManualOverride).toHaveBeenCalledWith(
        "horizon-mainnet",
        true,
        "maintenance window",
      );
    });

    it("passes undefined when no note is supplied", async () => {
      serviceMocks.setManualOverride.mockResolvedValue(true);

      await app.inject({
        method: "PATCH",
        url: `${PREFIX}/horizon-mainnet/override`,
        headers: JOBS,
        payload: { enabled: false },
      });

      expect(serviceMocks.setManualOverride).toHaveBeenCalledWith(
        "horizon-mainnet",
        false,
        undefined,
      );
    });

    it("passes a null note through unchanged", async () => {
      serviceMocks.setManualOverride.mockResolvedValue(true);

      await app.inject({
        method: "PATCH",
        url: `${PREFIX}/horizon-mainnet/override`,
        headers: JOBS,
        payload: { enabled: true, note: null },
      });

      expect(serviceMocks.setManualOverride).toHaveBeenCalledWith(
        "horizon-mainnet",
        true,
        null,
      );
    });

    it("returns 404 when the provider is unknown", async () => {
      serviceMocks.setManualOverride.mockResolvedValue(false);

      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/unknown-provider/override`,
        headers: JOBS,
        payload: { enabled: true },
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Provider not found" });
    });

    it("returns 500 when enabled is missing (validation runs inside the handler)", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/horizon-mainnet/override`,
        headers: JOBS,
        payload: { note: "missing enabled" },
      });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({
        success: false,
        error: "Failed to update provider override",
      });
      expect(serviceMocks.setManualOverride).not.toHaveBeenCalled();
    });

    it("returns 500 when the note exceeds 500 characters", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/horizon-mainnet/override`,
        headers: JOBS,
        payload: { enabled: true, note: "n".repeat(501) },
      });

      expect(res.statusCode).toBe(500);
      expect(serviceMocks.setManualOverride).not.toHaveBeenCalled();
    });

    it("returns 500 when no body is sent", async () => {
      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/horizon-mainnet/override`,
        headers: JOBS,
      });

      expect(res.statusCode).toBe(500);
      expect(serviceMocks.setManualOverride).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.setManualOverride.mockRejectedValue(new Error("database down"));

      const res = await app.inject({
        method: "PATCH",
        url: `${PREFIX}/horizon-mainnet/override`,
        headers: JOBS,
        payload: { enabled: true },
      });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({
        success: false,
        error: "Failed to update provider override",
      });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });
});
