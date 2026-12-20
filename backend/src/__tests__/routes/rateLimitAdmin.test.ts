import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  getRateLimitStats: vi.fn(),
  getRateLimitStatus: vi.fn(),
  resetRateLimit: vi.fn(),
  updateRateLimit: vi.fn(),
  getRealTimeMetrics: vi.fn(),
  exportData: vi.fn(),
}));

const middlewareMocks = vi.hoisted(() => ({
  getRateLimitMetrics: vi.fn(),
}));

const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("../../services/rateLimit.service.js", () => {
  class RateLimitService {
    getRateLimitStats = serviceMocks.getRateLimitStats;
    getRateLimitStatus = serviceMocks.getRateLimitStatus;
    resetRateLimit = serviceMocks.resetRateLimit;
    updateRateLimit = serviceMocks.updateRateLimit;
    getRealTimeMetrics = serviceMocks.getRealTimeMetrics;
    exportData = serviceMocks.exportData;
  }
  return { RateLimitService };
});

vi.mock("../../api/middleware/rateLimit.middleware.js", () => ({
  getRateLimitMetrics: middlewareMocks.getRateLimitMetrics,
}));

vi.mock("../../utils/logger.js", () => ({ logger: loggerMocks }));

vi.mock("../../config/index.js", () => ({
  config: { RATE_LIMIT_ADMIN_API_KEY_PREFIX: "admin_" },
}));

import { rateLimitAdminRoutes } from "../../api/routes/rateLimitAdmin.js";

const PREFIX = "/api/v1/admin/rate-limit";
const ADMIN = { "x-api-key": "admin_secret" };

const STATS = {
  totalRequests: 1200,
  blockedRequests: 30,
  topIPs: [{ ip: "1.2.3.4", requests: 200, blocked: 5 }],
  topApiKeys: [],
  endpointStats: [],
  tierDistribution: { free: 10, basic: 5, premium: 2 },
};

describe("rateLimitAdminRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();

    serviceMocks.getRateLimitStats.mockResolvedValue(STATS);
    serviceMocks.getRateLimitStatus.mockResolvedValue({ identifier: "1.2.3.4", count: 3 });
    serviceMocks.resetRateLimit.mockResolvedValue(undefined);
    serviceMocks.updateRateLimit.mockResolvedValue(undefined);
    serviceMocks.getRealTimeMetrics.mockResolvedValue({ activeKeys: 4, windowRequests: 55 });
    serviceMocks.exportData.mockResolvedValue("{\"totalRequests\":1200}");
    middlewareMocks.getRateLimitMetrics.mockReturnValue({ requests: 10, blocked: 1 });

    app = Fastify();
    await app.register(rateLimitAdminRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("admin key guard", () => {
    it("returns 401 when the x-api-key header is missing", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/stats` });

      expect(res.statusCode).toBe(401);
      expect(res.json()).toEqual({
        error: "Unauthorized",
        message: "Admin API key required for rate limit management",
      });
      expect(serviceMocks.getRateLimitStats).not.toHaveBeenCalled();
    });

    it("returns 403 when the key does not use the admin prefix", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/stats`,
        headers: { "x-api-key": "user_secret" },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json()).toEqual({
        error: "Forbidden",
        message: "Admin API key required for rate limit management",
      });
      expect(serviceMocks.getRateLimitStats).not.toHaveBeenCalled();
    });
  });

  describe("GET /stats", () => {
    it("defaults to the 24h window", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/stats`, headers: ADMIN });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.getRateLimitStats).toHaveBeenCalledWith("24h");
      expect(res.json()).toMatchObject({ success: true, data: STATS, timeRange: "24h" });
      expect(typeof res.json().generatedAt).toBe("string");
    });

    it("forwards an explicit time range", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/stats?timeRange=7d`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.getRateLimitStats).toHaveBeenCalledWith("7d");
      expect(res.json().timeRange).toBe("7d");
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.getRateLimitStats.mockRejectedValue(new Error("redis down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/stats`, headers: ADMIN });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({
        success: false,
        error: "Internal Server Error",
        message: "Failed to retrieve rate limit statistics",
      });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });

  describe("GET /status/:type/:identifier", () => {
    it("returns the status for an IP", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/status/ip/1.2.3.4`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.getRateLimitStatus).toHaveBeenCalledWith("1.2.3.4", "ip");
      expect(res.json()).toMatchObject({ success: true, data: { identifier: "1.2.3.4" } });
    });

    it("returns the status for an API key", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/status/apiKey/key-abc`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.getRateLimitStatus).toHaveBeenCalledWith("key-abc", "apiKey");
    });

    it("returns 400 for an unsupported identifier type", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/status/user/abc`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({
        success: false,
        error: "Bad Request",
        message: "Type must be 'ip' or 'apiKey'",
      });
      expect(serviceMocks.getRateLimitStatus).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.getRateLimitStatus.mockRejectedValue(new Error("redis down"));

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/status/ip/1.2.3.4`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(500);
      expect(res.json().message).toBe("Failed to retrieve rate limit status");
    });
  });

  describe("DELETE /reset/:type/:identifier", () => {
    it("resets the limit for an IP", async () => {
      const res = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/reset/ip/1.2.3.4`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.resetRateLimit).toHaveBeenCalledWith("1.2.3.4", "ip", undefined);
      expect(res.json().message).toBe("Rate limit reset for ip 1.2.3.4");
      expect(loggerMocks.info).toHaveBeenCalled();
    });

    it("passes the endpoint filter through", async () => {
      const res = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/reset/apiKey/key-abc?endpoint=/api/v1/assets`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.resetRateLimit).toHaveBeenCalledWith(
        "key-abc",
        "apiKey",
        "/api/v1/assets",
      );
      expect(res.json().message).toBe(
        "Rate limit reset for apiKey key-abc on endpoint /api/v1/assets",
      );
    });

    it("returns 400 for an unsupported identifier type", async () => {
      const res = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/reset/user/abc`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.resetRateLimit).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.resetRateLimit.mockRejectedValue(new Error("redis down"));

      const res = await app.inject({
        method: "DELETE",
        url: `${PREFIX}/reset/ip/1.2.3.4`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(500);
      expect(res.json().message).toBe("Failed to reset rate limit");
    });
  });

  describe("PUT /tiers/:tier", () => {
    const LIMITS = { requestsPerWindow: 100, windowMs: 60000, burstAllowance: 10 };

    it("updates the limits for a known tier", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/tiers/premium`,
        headers: ADMIN,
        payload: LIMITS,
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.updateRateLimit).toHaveBeenCalledWith("premium", LIMITS);
      expect(res.json()).toMatchObject({
        success: true,
        tier: "premium",
        newLimits: LIMITS,
      });
      expect(loggerMocks.info).toHaveBeenCalled();
    });

    it("allows a burst allowance of zero", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/tiers/free`,
        headers: ADMIN,
        payload: { ...LIMITS, burstAllowance: 0 },
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.updateRateLimit).toHaveBeenCalledWith(
        "free",
        expect.objectContaining({ burstAllowance: 0 }),
      );
    });

    it("returns 400 for an unknown tier", async () => {
      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/tiers/enterprise`,
        headers: ADMIN,
        payload: LIMITS,
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().message).toBe("Tier must be 'free', 'basic', or 'premium'");
      expect(serviceMocks.updateRateLimit).not.toHaveBeenCalled();
    });

    it.each([
      ["requestsPerWindow", 0],
      ["windowMs", 0],
      ["burstAllowance", -1],
    ])("returns 400 when %s is out of bounds", async (field, value) => {
      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/tiers/basic`,
        headers: ADMIN,
        payload: { ...LIMITS, [field]: value },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().message).toBe(
        "All limits must be positive numbers (burstAllowance can be 0)",
      );
      expect(serviceMocks.updateRateLimit).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.updateRateLimit.mockRejectedValue(new Error("redis down"));

      const res = await app.inject({
        method: "PUT",
        url: `${PREFIX}/tiers/basic`,
        headers: ADMIN,
        payload: LIMITS,
      });

      expect(res.statusCode).toBe(500);
      expect(res.json().message).toBe("Failed to update rate limits");
    });
  });

  describe("GET /realtime", () => {
    it("returns real-time metrics", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/realtime`, headers: ADMIN });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.getRealTimeMetrics).toHaveBeenCalledTimes(1);
      expect(res.json()).toMatchObject({ success: true, data: { activeKeys: 4 } });
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.getRealTimeMetrics.mockRejectedValue(new Error("redis down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/realtime`, headers: ADMIN });

      expect(res.statusCode).toBe(500);
      expect(res.json().message).toBe("Failed to retrieve real-time metrics");
    });
  });

  describe("GET /export", () => {
    it("defaults to JSON for the 24h window", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/export`, headers: ADMIN });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.exportData).toHaveBeenCalledWith("json", "24h");
      expect(res.headers["content-type"]).toContain("application/json");
      expect(res.headers["content-disposition"]).toMatch(
        /^attachment; filename="rate-limit-export-24h-\d+\.json"$/,
      );
    });

    it("exports CSV for a custom window", async () => {
      serviceMocks.exportData.mockResolvedValue("Type,Identifier\nIP,1.2.3.4");

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/export?format=csv&timeRange=7d`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.exportData).toHaveBeenCalledWith("csv", "7d");
      expect(res.headers["content-type"]).toContain("text/csv");
      expect(res.headers["content-disposition"]).toMatch(
        /^attachment; filename="rate-limit-export-7d-\d+\.csv"$/,
      );
    });

    it("returns 400 for an unsupported format", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/export?format=xml`,
        headers: ADMIN,
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().message).toBe("Format must be 'json' or 'csv'");
      expect(serviceMocks.exportData).not.toHaveBeenCalled();
    });

    it("returns 500 when the service throws", async () => {
      serviceMocks.exportData.mockRejectedValue(new Error("redis down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/export`, headers: ADMIN });

      expect(res.statusCode).toBe(500);
      expect(res.json().message).toBe("Failed to export rate limit data");
    });
  });

  describe("GET /metrics", () => {
    it("returns the legacy middleware metrics", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/metrics`, headers: ADMIN });

      expect(res.statusCode).toBe(200);
      expect(middlewareMocks.getRateLimitMetrics).toHaveBeenCalledTimes(1);
      expect(res.json()).toMatchObject({ success: true, data: { requests: 10 } });
    });

    it("returns 500 when the metrics collector throws", async () => {
      middlewareMocks.getRateLimitMetrics.mockImplementation(() => {
        throw new Error("collector failed");
      });

      const res = await app.inject({ method: "GET", url: `${PREFIX}/metrics`, headers: ADMIN });

      expect(res.statusCode).toBe(500);
      expect(res.json().message).toBe("Failed to retrieve rate limit metrics");
    });
  });

  describe("GET /health", () => {
    it("reports healthy when the service responds", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/health`, headers: ADMIN });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.getRealTimeMetrics).toHaveBeenCalledTimes(1);
      expect(res.json()).toMatchObject({
        success: true,
        status: "healthy",
        service: "rate-limit-admin",
      });
    });

    it("reports unhealthy with a generic message for non-Error failures", async () => {
      serviceMocks.getRealTimeMetrics.mockRejectedValue("boom");

      const res = await app.inject({ method: "GET", url: `${PREFIX}/health`, headers: ADMIN });

      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({ success: false, error: "Unknown error" });
    });

    it("reports unhealthy with the error message when the service fails", async () => {
      serviceMocks.getRealTimeMetrics.mockRejectedValue(new Error("redis down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/health`, headers: ADMIN });

      expect(res.statusCode).toBe(503);
      expect(res.json()).toMatchObject({
        success: false,
        status: "unhealthy",
        service: "rate-limit-admin",
        error: "redis down",
      });
    });
  });

  describe("unknown routes", () => {
    it("returns 404", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/nope`, headers: ADMIN });

      expect(res.statusCode).toBe(404);
    });
  });
});
