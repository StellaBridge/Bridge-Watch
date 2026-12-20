import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  getEntry: vi.fn(),
  upsertEntry: vi.fn(),
  deleteEntry: vi.fn(),
}));

const authState = vi.hoisted(() => ({
  requiredScopes: [] as string[][],
}));

vi.mock("../../services/providerAllowlist.service.js", () => ({
  providerAllowlistService: serviceMocks,
}));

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

import { providerAllowlistAdminRoutes } from "../../api/routes/providerAllowlistAdmin.routes.js";

const PREFIX = "/api/v1/admin/providers/allowlist";

const ADMIN = {
  "x-test-scopes": "admin:config",
  "x-test-key-id": "key-123",
  "user-agent": "vitest",
};

const ENTRY = {
  providerKey: "horizon-mainnet",
  displayName: "Horizon Mainnet",
  category: "horizon",
  allowed: true,
  reason: "trusted provider",
  updatedBy: "key-123",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

const VALID_BODY = {
  displayName: "Horizon Mainnet",
  category: "horizon",
  allowed: true,
  reason: "trusted provider",
};

describe("providerAllowlistAdminRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    authState.requiredScopes.length = 0;

    app = Fastify();
    app.addSchema({
      $id: "Error",
      type: "object",
      properties: { error: { type: "string" } },
    });
    await app.register(providerAllowlistAdminRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("authorization", () => {
    it("requires the admin:config scope on the registered routes", () => {
      expect(authState.requiredScopes).toEqual([["admin:config"]]);
    });

    it("returns 401 when no credentials are supplied", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/horizon-mainnet`,
        payload: VALID_BODY,
      });

      expect(res.statusCode).toBe(401);
      expect(serviceMocks.upsertEntry).not.toHaveBeenCalled();
    });

    it("returns 403 when the key lacks the admin:config scope", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/horizon-mainnet`,
        headers: { "x-test-scopes": "analytics:read" },
        payload: VALID_BODY,
      });

      expect(res.statusCode).toBe(403);
      expect(serviceMocks.upsertEntry).not.toHaveBeenCalled();
    });

    it("returns 401 on DELETE without credentials", async () => {
      const res = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/horizon-mainnet`,
      });

      expect(res.statusCode).toBe(401);
      expect(serviceMocks.deleteEntry).not.toHaveBeenCalled();
    });
  });

  describe("PUT /:providerKey", () => {
    it("creates a new allowlist entry and returns 201", async () => {
      serviceMocks.getEntry.mockResolvedValue(null);
      serviceMocks.upsertEntry.mockResolvedValue(ENTRY);

      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/horizon-mainnet`,
        headers: ADMIN,
        payload: VALID_BODY,
      });

      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual({ entry: ENTRY });
      expect(serviceMocks.getEntry).toHaveBeenCalledWith("horizon-mainnet");
      expect(serviceMocks.upsertEntry).toHaveBeenCalledWith({
        providerKey: "horizon-mainnet",
        displayName: "Horizon Mainnet",
        category: "horizon",
        allowed: true,
        reason: "trusted provider",
        actorId: "key-123",
        actorType: "api_key",
        ipAddress: "127.0.0.1",
        userAgent: "vitest",
      });
    });

    it("returns 200 when the entry already exists", async () => {
      serviceMocks.getEntry.mockResolvedValue(ENTRY);
      serviceMocks.upsertEntry.mockResolvedValue(ENTRY);

      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/horizon-mainnet`,
        headers: ADMIN,
        payload: VALID_BODY,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ entry: ENTRY });
    });

    it("defaults a missing reason to null", async () => {
      serviceMocks.getEntry.mockResolvedValue(null);
      serviceMocks.upsertEntry.mockResolvedValue({ ...ENTRY, reason: null });

      await app.inject({
        method: "PUT",
        url: `${PREFIX}/horizon-mainnet`,
        headers: ADMIN,
        payload: { allowed: false },
      });

      expect(serviceMocks.upsertEntry).toHaveBeenCalledWith(
        expect.objectContaining({ allowed: false, reason: null }),
      );
    });

    it("falls back to the key name when the key has no id", async () => {
      serviceMocks.getEntry.mockResolvedValue(null);
      serviceMocks.upsertEntry.mockResolvedValue(ENTRY);

      await app.inject({
        method: "PUT",
        url: `${PREFIX}/horizon-mainnet`,
        headers: { ...ADMIN, "x-test-key-id": "none", "x-test-key-name": "named-key" },
        payload: VALID_BODY,
      });

      expect(serviceMocks.upsertEntry).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: "named-key" }),
      );
    });

    it("falls back to admin when the key has neither id nor name", async () => {
      serviceMocks.getEntry.mockResolvedValue(null);
      serviceMocks.upsertEntry.mockResolvedValue(ENTRY);

      await app.inject({
        method: "PUT",
        url: `${PREFIX}/horizon-mainnet`,
        headers: { ...ADMIN, "x-test-key-id": "none", "x-test-key-name": "none" },
        payload: VALID_BODY,
      });

      expect(serviceMocks.upsertEntry).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: "admin" }),
      );
    });

    it("returns 400 when allowed is missing", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/horizon-mainnet`,
        headers: ADMIN,
        payload: { displayName: "Horizon Mainnet" },
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.upsertEntry).not.toHaveBeenCalled();
    });

    it("returns 400 when allowed is not a boolean", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/horizon-mainnet`,
        headers: ADMIN,
        payload: { allowed: "yes" },
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.upsertEntry).not.toHaveBeenCalled();
    });

    it.each(["127.0.0.1", "169.254.169.254"])(
      "rejects the non-slug provider key %s",
      async (providerKey) => {
        const res = await app.inject({
          method: "PUT",
          url: `${PREFIX}/${providerKey}`,
          headers: ADMIN,
          payload: VALID_BODY,
        });

        expect(res.statusCode).toBe(500);
        expect(serviceMocks.getEntry).not.toHaveBeenCalled();
        expect(serviceMocks.upsertEntry).not.toHaveBeenCalled();
      },
    );

    it("rejects provider keys longer than 64 characters", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/${"a".repeat(65)}`,
        headers: ADMIN,
        payload: VALID_BODY,
      });

      expect(res.statusCode).toBe(500);
      expect(serviceMocks.upsertEntry).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.getEntry.mockRejectedValue(new Error("database down"));

      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/horizon-mainnet`,
        headers: ADMIN,
        payload: VALID_BODY,
      });

      expect(res.statusCode).toBe(500);
      expect(serviceMocks.upsertEntry).not.toHaveBeenCalled();
    });
  });

  describe("DELETE /:providerKey", () => {
    it("deletes the entry and returns the deletion flag", async () => {
      serviceMocks.deleteEntry.mockResolvedValue(true);

      const res = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/horizon-mainnet`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ deleted: true });
      expect(serviceMocks.deleteEntry).toHaveBeenCalledWith({
        providerKey: "horizon-mainnet",
        actorId: "key-123",
        actorType: "api_key",
        ipAddress: "127.0.0.1",
        userAgent: "vitest",
      });
    });

    it("returns 404 when the entry does not exist", async () => {
      serviceMocks.deleteEntry.mockResolvedValue(false);

      const res = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/horizon-mainnet`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Provider allowlist entry not found" });
    });

    it("uses the key name as actor on DELETE when the key has no id", async () => {
      serviceMocks.deleteEntry.mockResolvedValue(true);

      await app.inject({
        method: "DELETE",
        url: `${PREFIX}/horizon-mainnet`,
        headers: { ...ADMIN, "x-test-key-id": "none", "x-test-key-name": "named-key" },
      });

      expect(serviceMocks.deleteEntry).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: "named-key" }),
      );
    });

    it("falls back to admin on DELETE when the key has neither id nor name", async () => {
      serviceMocks.deleteEntry.mockResolvedValue(true);

      await app.inject({
        method: "DELETE",
        url: `${PREFIX}/horizon-mainnet`,
        headers: { ...ADMIN, "x-test-key-id": "none", "x-test-key-name": "none" },
      });

      expect(serviceMocks.deleteEntry).toHaveBeenCalledWith(
        expect.objectContaining({ actorId: "admin" }),
      );
    });

    it("returns 500 for a malformed provider key", async () => {
      const res = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/not_a_slug`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(500);
      expect(serviceMocks.deleteEntry).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.deleteEntry.mockRejectedValue(new Error("database down"));

      const res = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/horizon-mainnet`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(500);
    });
  });
});
