import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import rateLimit from "@fastify/rate-limit";

const VALID_CLIENT_ID = `bw_${"a".repeat(32)}`;
const VALID_CLIENT_SECRET = `bws_${"b".repeat(64)}`;

const apiKeyMocks = vi.hoisted(() => ({
  validateOAuth2ClientCredentials: vi.fn(),
}));

const oauth2Mocks = vi.hoisted(() => ({
  issueTokenPair: vi.fn(),
  refreshAccessToken: vi.fn(),
  revokeRefreshToken: vi.fn(),
}));

vi.mock("../../services/apiKey.service.js", () => ({
  ApiKeyService: class {
    validateOAuth2ClientCredentials = apiKeyMocks.validateOAuth2ClientCredentials;
  },
}));

vi.mock("../../services/oauth2.service.js", () => ({
  OAuth2Service: class {
    issueTokenPair = oauth2Mocks.issueTokenPair;
    refreshAccessToken = oauth2Mocks.refreshAccessToken;
    revokeRefreshToken = oauth2Mocks.revokeRefreshToken;
  },
}));

vi.mock("../../utils/logger.js", () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

import { oauth2Routes } from "../../api/routes/oauth2.js";

const PREFIX = "/api/v1/oauth";

describe("oauth2Routes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    apiKeyMocks.validateOAuth2ClientCredentials.mockResolvedValue({
      id: "key-1",
      scopes: ["bridges:read", "alerts:read", "alerts:write"],
    });
    oauth2Mocks.issueTokenPair.mockResolvedValue({
      accessToken: "jwt-access-token",
      refreshToken: "rt-refresh-token",
      tokenType: "Bearer",
      expiresIn: 3600,
      refreshExpiresIn: 86400,
    });
    oauth2Mocks.refreshAccessToken.mockResolvedValue({
      accessToken: "jwt-refreshed-access-token",
      refreshToken: "rt-rotated-refresh-token",
      tokenType: "Bearer",
      expiresIn: 3600,
      refreshExpiresIn: 86400,
    });
    oauth2Mocks.revokeRefreshToken.mockResolvedValue(undefined);

    app = Fastify();
    await app.register(oauth2Routes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("POST /api/v1/oauth/token (client_credentials)", () => {
    it("issues a token pair with all client scopes when scope is omitted", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "client_credentials",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        access_token: "jwt-access-token",
        refresh_token: "rt-refresh-token",
        token_type: "Bearer",
        expires_in: 3600,
        refresh_expires_in: 86400,
        scope: "bridges:read alerts:read alerts:write",
      });
      expect(oauth2Mocks.issueTokenPair).toHaveBeenCalledWith(
        VALID_CLIENT_ID,
        "key-1",
        ["bridges:read", "alerts:read", "alerts:write"],
      );
    });

    it("grants only the authorized intersection of requested scopes", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "client_credentials",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
          scope: "bridges:read admin:write",
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().scope).toBe("bridges:read");
      expect(oauth2Mocks.issueTokenPair).toHaveBeenCalledWith(
        VALID_CLIENT_ID,
        "key-1",
        ["bridges:read"],
      );
    });

    it("returns RFC 6749 invalid_scope (400) when no requested scopes are authorized", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "client_credentials",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
          scope: "admin:root",
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: "invalid_scope",
        error_description: "Requested scopes are not authorized for this client",
      });
      expect(oauth2Mocks.issueTokenPair).not.toHaveBeenCalled();
    });

    it("returns RFC 6749 invalid_request (400) for malformed client_id or client_secret", async () => {
      const badClientId = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "client_credentials",
          client_id: "invalid_client_id",
          client_secret: VALID_CLIENT_SECRET,
        },
      });
      expect(badClientId.statusCode).toBe(400);
      expect(badClientId.json()).toEqual({
        error: "invalid_request",
        error_description: "Invalid client_id format",
      });

      const badSecret = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "client_credentials",
          client_id: VALID_CLIENT_ID,
          client_secret: "bws_short",
        },
      });
      expect(badSecret.statusCode).toBe(400);
      expect(badSecret.json()).toEqual({
        error: "invalid_request",
        error_description: "Invalid client_secret format",
      });

      expect(apiKeyMocks.validateOAuth2ClientCredentials).not.toHaveBeenCalled();
    });

    it("returns RFC 6749 invalid_client (401) when client credentials fail verification", async () => {
      apiKeyMocks.validateOAuth2ClientCredentials.mockResolvedValueOnce(null);

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "client_credentials",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
        },
      });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({
        error: "invalid_client",
        error_description: "Invalid client credentials",
      });
      expect(oauth2Mocks.issueTokenPair).not.toHaveBeenCalled();
    });

    it("rejects unsupported grant types with 400 and handles internal errors with RFC 6749 server_error (500)", async () => {
      const badGrant = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "authorization_code",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
        },
      });
      expect(badGrant.statusCode).toBe(400);

      oauth2Mocks.issueTokenPair.mockRejectedValueOnce(new Error("Signing key unavailable"));
      const serverErr = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "client_credentials",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
        },
      });
      expect(serverErr.statusCode).toBe(500);
      expect(serverErr.json()).toEqual({
        error: "server_error",
        error_description: "Failed to issue access token",
      });
    });
  });

  describe("POST /api/v1/oauth/token (refresh_token)", () => {
    it("refreshes a valid refresh_token and returns a rotated token pair", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "refresh_token",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
          refresh_token: "valid-refresh-token",
        },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        access_token: "jwt-refreshed-access-token",
        refresh_token: "rt-rotated-refresh-token",
        token_type: "Bearer",
        expires_in: 3600,
        refresh_expires_in: 86400,
        scope: "granted",
      });
      expect(oauth2Mocks.refreshAccessToken).toHaveBeenCalledWith("valid-refresh-token");
    });

    it("returns 400 invalid_request when refresh_token is omitted", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "refresh_token",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
        },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        error: "invalid_request",
        error_description: "Missing refresh_token",
      });
    });

    it("returns 401 invalid_grant for expired, revoked, or mismatched refresh tokens", async () => {
      oauth2Mocks.refreshAccessToken.mockResolvedValueOnce(null);

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/token`,
        payload: {
          grant_type: "refresh_token",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
          refresh_token: "revoked-or-expired-token",
        },
      });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({
        error: "invalid_grant",
        error_description: "Invalid or revoked refresh token",
      });
    });
  });

  describe("POST /api/v1/oauth/revoke (RFC 7009)", () => {
    it("revokes a refresh token when hinted or inferred by length", async () => {
      const hintedRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/revoke`,
        payload: {
          token: "refresh-token-123",
          token_type_hint: "refresh_token",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
        },
      });
      expect(hintedRes.statusCode).toBe(200);
      expect(hintedRes.json()).toEqual({});
      expect(oauth2Mocks.revokeRefreshToken).toHaveBeenCalledWith("refresh-token-123");

      const longToken = "r".repeat(220);
      const inferredRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/revoke`,
        payload: { token: longToken },
      });
      expect(inferredRes.statusCode).toBe(200);
      expect(oauth2Mocks.revokeRefreshToken).toHaveBeenCalledWith(longToken);
    });

    it("rejects invalid client credentials with 401 and returns 200 on RFC 7009 service errors", async () => {
      const malformedCreds = await app.inject({
        method: "POST",
        url: `${PREFIX}/revoke`,
        payload: {
          token: "short-access-token",
          client_id: "bad-id",
          client_secret: "bad-secret",
        },
      });
      expect(malformedCreds.statusCode).toBe(401);
      expect(malformedCreds.json()).toEqual({ error: "invalid_client" });

      apiKeyMocks.validateOAuth2ClientCredentials.mockResolvedValueOnce(null);
      const rejectedCreds = await app.inject({
        method: "POST",
        url: `${PREFIX}/revoke`,
        payload: {
          token: "short-access-token",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
        },
      });
      expect(rejectedCreds.statusCode).toBe(401);
      expect(rejectedCreds.json()).toEqual({ error: "invalid_client" });

      oauth2Mocks.revokeRefreshToken.mockRejectedValueOnce(new Error("Redis unreachable"));
      const rfcFallback = await app.inject({
        method: "POST",
        url: `${PREFIX}/revoke`,
        payload: {
          token: "refresh-token-err",
          token_type_hint: "refresh_token",
        },
      });
      expect(rfcFallback.statusCode).toBe(200);
      expect(rfcFallback.json()).toEqual({});
    });
  });

  describe("rate limiting", () => {
    it("enforces the route-level 5-request rate limit on POST /token", async () => {
      const rateLimitedApp = Fastify();
      await rateLimitedApp.register(rateLimit, { global: false });
      await rateLimitedApp.register(oauth2Routes, { prefix: PREFIX });
      await rateLimitedApp.ready();

      try {
        const payload = {
          grant_type: "client_credentials",
          client_id: VALID_CLIENT_ID,
          client_secret: VALID_CLIENT_SECRET,
        };

        for (let i = 0; i < 5; i++) {
          const okRes = await rateLimitedApp.inject({
            method: "POST",
            url: `${PREFIX}/token`,
            payload,
          });
          expect(okRes.statusCode).toBe(200);
        }

        const limitedRes = await rateLimitedApp.inject({
          method: "POST",
          url: `${PREFIX}/token`,
          payload,
        });
        expect(limitedRes.statusCode).toBe(429);
      } finally {
        await rateLimitedApp.close();
      }
    });
  });
});
