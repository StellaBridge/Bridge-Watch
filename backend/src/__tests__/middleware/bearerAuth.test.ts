import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const oauth2Mocks = vi.hoisted(() => ({
  verifyToken: vi.fn(),
  extractScopesFromToken: vi.fn((payload: { scope?: string }) =>
    payload.scope ? payload.scope.split(" ").filter(Boolean) : []
  ),
}));

const apiKeyMocks = vi.hoisted(() => ({
  listKeys: vi.fn(),
}));

vi.mock("../../services/oauth2.service.js", () => ({
  OAuth2Service: class {
    verifyToken(...args: unknown[]) {
      return oauth2Mocks.verifyToken(...args);
    }
    extractScopesFromToken(...args: unknown[]) {
      return oauth2Mocks.extractScopesFromToken(...args as [{ scope?: string }]);
    }
  },
}));

vi.mock("../../services/apiKey.service.js", () => ({
  ApiKeyService: class {
    listKeys(...args: unknown[]) {
      return apiKeyMocks.listKeys(...args);
    }
  },
}));

import { bearerAuthMiddleware } from "../../api/middleware/bearerAuth.js";

function validPayload(overrides: Record<string, unknown> = {}) {
  return {
    sub: "key-1",
    client_id: "client-1",
    scope: "reports:read alerts:read",
    iat: 1_700_000_000,
    exp: 1_700_003_600,
    iss: "bridge-watch-api",
    aud: "bridge-watch-api",
    tokenType: "access",
    ...overrides,
  };
}

describe("bearerAuthMiddleware", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    oauth2Mocks.extractScopesFromToken.mockImplementation((payload: { scope?: string }) =>
      payload.scope ? payload.scope.split(" ").filter(Boolean) : []
    );
    oauth2Mocks.verifyToken.mockReturnValue({ valid: true, payload: validPayload() });
    apiKeyMocks.listKeys.mockResolvedValue([
      { id: "key-1", name: "Reports Reader", rateLimitPerMinute: 60 },
    ]);

    app = Fastify();
    app.get(
      "/protected",
      { preHandler: bearerAuthMiddleware() },
      async (request) => ({ apiKeyAuth: request.apiKeyAuth })
    );
    app.get(
      "/scoped",
      { preHandler: bearerAuthMiddleware({ requiredScopes: ["reports:read"] }) },
      async (request) => ({ apiKeyAuth: request.apiKeyAuth })
    );
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it("attaches authenticated context to the request for a valid Bearer token", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { authorization: "Bearer valid-token" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({
      apiKeyAuth: {
        id: "key-1",
        name: "Reports Reader",
        scopes: ["reports:read", "alerts:read"],
        rateLimitPerMinute: 60,
        source: "api-key",
      },
    });
    expect(oauth2Mocks.verifyToken).toHaveBeenCalledWith("valid-token");
    expect(apiKeyMocks.listKeys).toHaveBeenCalledTimes(1);
  });

  it("accepts case-insensitive Bearer scheme", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { authorization: "bearer lower-token" },
    });

    expect(res.statusCode).toBe(200);
    expect(oauth2Mocks.verifyToken).toHaveBeenCalledWith("lower-token");
  });

  it("falls back to client_id and default rate limit when key record is missing", async () => {
    apiKeyMocks.listKeys.mockResolvedValue([]);

    const res = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { authorization: "Bearer valid-token" },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().apiKeyAuth).toEqual({
      id: "key-1",
      name: "client-1",
      scopes: ["reports:read", "alerts:read"],
      rateLimitPerMinute: 120,
      source: "api-key",
    });
  });

  it("returns 401 when Authorization header is missing", async () => {
    const res = await app.inject({ method: "GET", url: "/protected" });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({
      error: "Unauthorized",
      message: "Missing or invalid Authorization header. Use 'Bearer <token>' format.",
    });
    expect(oauth2Mocks.verifyToken).not.toHaveBeenCalled();
    expect(apiKeyMocks.listKeys).not.toHaveBeenCalled();
  });

  it.each(["Basic abc123", "Bearer", "Bearer ", "Token abc123", ""])(
    "returns 401 for malformed Authorization header %j",
    async (authorization) => {
      const res = await app.inject({
        method: "GET",
        url: "/protected",
        headers: { authorization },
      });

      expect(res.statusCode).toBe(401);
      expect(res.json().error).toBe("Unauthorized");
      expect(oauth2Mocks.verifyToken).not.toHaveBeenCalled();
    }
  );

  it.each([
    ["expired", "jwt expired"],
    ["invalid signature", "invalid signature"],
  ])("returns 401 for %s tokens without leaking stack details", async (_label, error) => {
    oauth2Mocks.verifyToken.mockReturnValue({ valid: false, error });

    const res = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { authorization: "Bearer bad-token" },
    });

    expect(res.statusCode).toBe(401);
    const body = res.json();
    expect(body).toEqual({ error: "Unauthorized", message: error });
    expect(body).not.toHaveProperty("stack");
    expect(res.body).not.toContain("at ");
    expect(apiKeyMocks.listKeys).not.toHaveBeenCalled();
  });

  it("uses a generic message when verifyToken returns no error", async () => {
    oauth2Mocks.verifyToken.mockReturnValue({ valid: false });

    const res = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { authorization: "Bearer bad-token" },
    });

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ error: "Unauthorized", message: "Invalid or expired token" });
  });

  it("returns 401 when validation is valid but payload is missing", async () => {
    oauth2Mocks.verifyToken.mockReturnValue({ valid: true });

    const res = await app.inject({
      method: "GET",
      url: "/protected",
      headers: { authorization: "Bearer bad-token" },
    });

    expect(res.statusCode).toBe(401);
    expect(apiKeyMocks.listKeys).not.toHaveBeenCalled();
  });

  it("allows a token with all required scopes", async () => {
    const res = await app.inject({
      method: "GET",
      url: "/scoped",
      headers: { authorization: "Bearer valid-token" },
    });

    expect(res.statusCode).toBe(200);
  });

  it("allows a token with wildcard scope", async () => {
    oauth2Mocks.verifyToken.mockReturnValue({ valid: true, payload: validPayload({ scope: "*" }) });

    const res = await app.inject({
      method: "GET",
      url: "/scoped",
      headers: { authorization: "Bearer admin-token" },
    });

    expect(res.statusCode).toBe(200);
  });

  it("returns 403 when the token lacks a required scope", async () => {
    oauth2Mocks.verifyToken.mockReturnValue({
      valid: true,
      payload: validPayload({ scope: "alerts:read" }),
    });

    const res = await app.inject({
      method: "GET",
      url: "/scoped",
      headers: { authorization: "Bearer limited-token" },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      error: "Forbidden",
      message: "Token does not have required scopes",
    });
    expect(apiKeyMocks.listKeys).not.toHaveBeenCalled();
  });
});
