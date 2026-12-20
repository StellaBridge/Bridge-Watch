import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDatabase: vi.fn(),
  getCacheStats: vi.fn(),
}));

vi.mock("../../database/connection.js", () => ({
  getDatabase: mocks.getDatabase,
}));
vi.mock("../../utils/cache.js", () => ({
  CacheService: { getStats: mocks.getCacheStats },
}));

import { CacheService } from "../../utils/cache.js";
import { OperationalIntelligenceService } from "../../services/operationalIntelligence.service.js";

describe("OperationalIntelligenceService", () => {
  let raw: ReturnType<typeof vi.fn>;
  let db: ReturnType<typeof vi.fn>;
  let service: OperationalIntelligenceService;

  beforeEach(() => {
    vi.clearAllMocks();
    raw = vi.fn().mockResolvedValue({ rows: [] });
    db = vi.fn(() => ({
      select: vi.fn().mockReturnThis(),
      where: vi.fn().mockResolvedValue([]),
    }));
    Object.assign(db, { raw });
    mocks.getDatabase.mockReturnValue(db as never);
    mocks.getCacheStats.mockReturnValue({
      hits: 0,
      misses: 0,
      errors: 0,
      bypassed: 0,
      invalidations: 0,
    });
    service = new OperationalIntelligenceService();
  });

  it("returns perfect reliability for an endpoint with no server errors", async () => {
    raw.mockResolvedValue({
      rows: [
        {
          endpoint: "/health",
          method: "GET",
          requests: "10",
          server_errors: "0",
          client_errors: "2",
          avg_ms: "100.4",
          p95_ms: "250",
        },
      ],
    });

    await expect(service.getEndpointReliabilityScorecards()).resolves.toEqual([
      {
        endpoint: "/health",
        method: "GET",
        requests: 10,
        serverErrors: 0,
        clientErrors: 2,
        avgMs: 100,
        p95Ms: 250,
        successRate: 1,
        score: 100,
      },
    ]);
  });

  it("avoids NaN scores when an endpoint has no requests or null aggregates", async () => {
    raw.mockResolvedValue({
      rows: [
        {
          endpoint: "/empty",
          method: "GET",
          requests: 0,
          server_errors: null,
          client_errors: null,
          avg_ms: null,
          p95_ms: null,
        },
      ],
    });

    const [scorecard] = await service.getEndpointReliabilityScorecards();

    expect(scorecard.successRate).toBe(1);
    expect(scorecard.score).toBe(100);
    expect(Number.isNaN(scorecard.avgMs)).toBe(false);
    expect(Number.isNaN(scorecard.p95Ms)).toBe(false);
  });

  it("bounds forecast horizons and clamps projected request counts at zero", async () => {
    raw.mockResolvedValue({
      rows: [
        {
          consumer: "client-1",
          buckets: "2",
          total_requests: "20",
          avg_hourly_requests: "2",
          requests_per_second_slope: "-1",
        },
      ],
    });

    const result = await service.forecastApiConsumerUsage({ horizonHours: 1000 });

    expect(result[0].horizonHours).toBe(336);
    expect(result[0].projectedRequests).toBe(0);
    expect(result[0].trend).toBe("decreasing");
  });

  it("validates feature-flag dependencies and reports missing, disabled, and cyclic links", async () => {
    const where = vi.fn().mockResolvedValue([
      { name: "payments", enabled: true, environment: "production", conditions: '{"dependsOn":["billing","missing"]}' },
      { name: "billing", enabled: false, environment: "production", conditions: '{"dependencies":["payments"]}' },
    ]);
    db.mockReturnValue({ select: vi.fn().mockReturnThis(), where });

    await expect(service.validateFeatureFlagDependencies()).resolves.toEqual({
      environment: "production",
      valid: false,
      checkedFlags: 2,
      violations: [
        { flag: "payments", dependency: "billing", reason: "disabled" },
        { flag: "payments", dependency: "missing", reason: "missing" },
        { flag: "payments", dependency: "billing", reason: "cycle" },
        { flag: "billing", dependency: "payments", reason: "cycle" },
      ],
    });
  });

  it("returns a null hit rate when there are no cache lookups", async () => {
    raw.mockResolvedValue({ rows: [] });

    const result = await service.getCacheHitRateAttribution();

    expect(result.overall.hitRate).toBeNull();
    expect(result.sources).toEqual([]);
    expect(CacheService.getStats).toHaveBeenCalledOnce();
  });
});
