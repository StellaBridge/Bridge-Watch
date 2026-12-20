import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const redis = vi.hoisted(() => {
  const values = new Map<string, string>();
  return {
    values,
    get: vi.fn(async (key: string) => values.get(key) ?? null),
    setEx: vi.fn(async (key: string, _ttl: number, value: string) => {
      values.set(key, value);
      return "OK";
    }),
    exists: vi.fn(async (key: string) => Number(values.has(key))),
    del: vi.fn(async (key: string) => Number(values.delete(key))),
  };
});

vi.mock("../../config/index.js", () => ({
  config: {
    JWT_SECRET: "test-secret-for-oauth2",
    JWT_ISSUER: "test-issuer",
    JWT_AUDIENCE: "test-audience",
    JWT_TTL_SECONDS: 300,
    JWT_REFRESH_TTL_SECONDS: 3600,
    JWT_REFRESH_ROTATION: true,
  },
}));
vi.mock("../../config/redis.js", () => ({
  RedisClientFactory: {
    getInstance: () => ({ getClient: () => redis }),
  },
}));
vi.mock("../../utils/logger.js", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import { OAuth2Service } from "../../services/oauth2.service.js";

describe("OAuth2Service", () => {
  let service: OAuth2Service;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.useRealTimers();
    redis.values.clear();
    service = new OAuth2Service();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("verifies hashed client secrets and rejects mismatches or malformed hashes", () => {
    const hash = service.hashClientSecret("client-secret");

    expect(service.verifyClientSecret("client-secret", hash)).toBe(true);
    expect(service.verifyClientSecret("another-secret", hash)).toBe(false);
    expect(service.verifyClientSecret("client-secret", "malformed")).toBe(false);
  });

  it("rotates refresh tokens and invalidates the previously issued token", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    const issued = await service.issueTokenPair("client-1", "key-1", ["read"]);
    vi.setSystemTime(new Date("2026-01-01T00:00:01Z"));

    const refreshed = await service.refreshAccessToken(issued.refreshToken);

    expect(refreshed).not.toBeNull();
    expect(refreshed?.refreshToken).not.toBe(issued.refreshToken);
    await expect(service.refreshAccessToken(issued.refreshToken)).resolves.toBeNull();
  });

  it("revokes an active refresh token and prevents it from being reused", async () => {
    const issued = await service.issueTokenPair("client-1", "key-1", ["read"]);

    await expect(service.revokeRefreshToken(issued.refreshToken)).resolves.toBe(true);
    await expect(service.refreshAccessToken(issued.refreshToken)).resolves.toBeNull();
  });

  it("preserves granted scopes in issued access tokens", () => {
    const issued = service.issueToken("client-1", "key-1", ["read", "write"]);
    const validation = service.verifyToken(issued.accessToken);

    expect(validation.valid).toBe(true);
    expect(service.extractScopesFromToken(validation.payload!)).toEqual(["read", "write"]);
  });
});
