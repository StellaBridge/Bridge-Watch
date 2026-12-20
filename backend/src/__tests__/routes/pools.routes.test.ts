import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  getAllPools: vi.fn(),
  getPoolsForPair: vi.fn(),
  getPoolMetrics: vi.fn(),
  comparePools: vi.fn(),
  getPoolEvents: vi.fn(),
  detectLargeLiquidityEvents: vi.fn(),
}));

const loggerMocks = vi.hoisted(() => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}));

vi.mock("../../services/pool.service.js", () => ({
  PoolService: class {
    getAllPools(...args: unknown[]) {
      return serviceMocks.getAllPools(...args);
    }
    getPoolsForPair(...args: unknown[]) {
      return serviceMocks.getPoolsForPair(...args);
    }
    getPoolMetrics(...args: unknown[]) {
      return serviceMocks.getPoolMetrics(...args);
    }
    comparePools(...args: unknown[]) {
      return serviceMocks.comparePools(...args);
    }
    getPoolEvents(...args: unknown[]) {
      return serviceMocks.getPoolEvents(...args);
    }
    detectLargeLiquidityEvents(...args: unknown[]) {
      return serviceMocks.detectLargeLiquidityEvents(...args);
    }
  },
}));

vi.mock("../../utils/logger.js", () => ({
  logger: loggerMocks,
  createChildLogger: () => loggerMocks,
}));

import { poolRoutes } from "../../api/routes/pools.routes.js";

const PREFIX = "/api/v1/pools";

function makePool(overrides: Record<string, unknown> = {}) {
  return {
    id: "pool-1",
    assetA: "USDC",
    assetB: "XLM",
    dex: "StellarX",
    totalLiquidity: 1_000_000,
    reserveA: 500_000,
    reserveB: 4_000_000,
    fee: 0.003,
    apr: 12.5,
    volume24h: 250_000,
    healthScore: 82,
    lastUpdated: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeMetrics(overrides: Record<string, unknown> = {}) {
  return {
    poolId: "pool-1",
    tvl: 1_000_000,
    volume24h: 250_000,
    volume7d: 1_500_000,
    apr: 12.5,
    fee: 0.003,
    utilization: 0.25,
    healthScore: 82,
    liquidityDepth: { depth0_1: 1000, depth0_5: 5000, depth1: 10000, depth5: 50000 },
    ...overrides,
  };
}

describe("poolRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    serviceMocks.getAllPools.mockResolvedValue([makePool(), makePool({ id: "pool-2", healthScore: 40 })]);
    serviceMocks.getPoolsForPair.mockResolvedValue([makePool()]);
    serviceMocks.getPoolMetrics.mockResolvedValue(makeMetrics());
    serviceMocks.comparePools.mockResolvedValue({
      pools: [makePool()],
      bestTVL: makePool(),
      bestAPR: makePool(),
      bestHealth: makePool(),
      aggregatedTVL: 1_000_000,
      aggregatedVolume: 250_000,
    });
    serviceMocks.getPoolEvents.mockResolvedValue([
      {
        id: "evt-1",
        poolId: "pool-1",
        type: "swap",
        amountA: 100,
        amountB: 800,
        user: "GUSER",
        timestamp: "2026-01-01T00:00:00.000Z",
        txHash: "tx-1",
      },
    ]);
    serviceMocks.detectLargeLiquidityEvents.mockResolvedValue([]);

    app = Fastify();
    await app.register(poolRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("GET /", () => {
    it("returns all pools", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        success: true,
        data: [makePool(), makePool({ id: "pool-2", healthScore: 40 })],
      });
      expect(serviceMocks.getAllPools).toHaveBeenCalledTimes(1);
    });

    it("returns 500 when fetching pools fails", async () => {
      serviceMocks.getAllPools.mockRejectedValue(new Error("db down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ success: false, error: "Failed to fetch pools" });
      expect(loggerMocks.error).toHaveBeenCalled();
    });
  });

  describe("GET /pair/:assetA/:assetB", () => {
    it("returns pools for an asset pair", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/pair/USDC/XLM` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true, data: [makePool()] });
      expect(serviceMocks.getPoolsForPair).toHaveBeenCalledWith("USDC", "XLM");
    });

    it.each(["usdc", "US DC", "USDC!"])("returns 400 for invalid asset symbol %s", async (asset) => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/pair/${encodeURIComponent(asset)}/XLM`,
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ success: false, error: "Path Validation Failed" });
      expect(serviceMocks.getPoolsForPair).not.toHaveBeenCalled();
    });

    it("returns 500 when fetching pair pools fails", async () => {
      serviceMocks.getPoolsForPair.mockRejectedValue(new Error("db down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/pair/USDC/XLM` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ success: false, error: "Failed to fetch pools for pair" });
    });
  });

  describe("GET /:poolId/metrics", () => {
    it("returns pool metrics including liquidity depth buckets", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/pool-1/metrics` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true, data: makeMetrics() });
      expect(serviceMocks.getPoolMetrics).toHaveBeenCalledWith("pool-1");
    });

    it("returns 404 for unknown pool IDs", async () => {
      serviceMocks.getPoolMetrics.mockResolvedValue(null);

      const res = await app.inject({ method: "GET", url: `${PREFIX}/unknown-pool/metrics` });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ success: false, error: "Pool not found" });
    });

    it("returns 400 for a malformed pool ID", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/bad!pool/metrics` });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.getPoolMetrics).not.toHaveBeenCalled();
    });

    it("returns 500 when fetching metrics fails", async () => {
      serviceMocks.getPoolMetrics.mockRejectedValue(new Error("db down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/pool-1/metrics` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ success: false, error: "Failed to fetch pool metrics" });
    });
  });

  describe("GET /compare/:assetA/:assetB", () => {
    it("returns pool comparison for a pair", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/compare/USDC/XLM` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ success: true, data: { aggregatedTVL: 1_000_000 } });
      expect(serviceMocks.comparePools).toHaveBeenCalledWith("USDC", "XLM");
    });

    it("returns 404 when no pools exist for the pair", async () => {
      serviceMocks.comparePools.mockResolvedValue(null);

      const res = await app.inject({ method: "GET", url: `${PREFIX}/compare/USDC/XLM` });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ success: false, error: "No pools found for this pair" });
    });

    it("returns 500 when comparing pools fails", async () => {
      serviceMocks.comparePools.mockRejectedValue(new Error("db down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/compare/USDC/XLM` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ success: false, error: "Failed to compare pools" });
    });
  });

  describe("GET /:poolId/events", () => {
    it("returns events with the default limit of 50", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/pool-1/events` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ success: true });
      expect(serviceMocks.getPoolEvents).toHaveBeenCalledWith("pool-1", 50);
    });

    it("coerces and forwards a valid limit", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/pool-1/events?limit=10` });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.getPoolEvents).toHaveBeenCalledWith("pool-1", 10);
    });

    it.each(["0", "501", "abc", "-5", "1.5"])("returns 400 for invalid limit %s", async (limit) => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/pool-1/events?limit=${limit}` });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ success: false, error: "Query Validation Failed" });
      expect(serviceMocks.getPoolEvents).not.toHaveBeenCalled();
    });

    it("returns 400 for a malformed pool ID", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/bad!pool/events` });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.getPoolEvents).not.toHaveBeenCalled();
    });

    it("returns 500 when fetching events fails", async () => {
      serviceMocks.getPoolEvents.mockRejectedValue(new Error("db down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/pool-1/events` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ success: false, error: "Failed to fetch pool events" });
    });
  });

  describe("GET /events/large", () => {
    it("returns large events with the default threshold", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/events/large` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ success: true, data: [] });
      expect(serviceMocks.detectLargeLiquidityEvents).toHaveBeenCalledWith(0.1);
    });

    it("forwards a valid threshold", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/events/large?threshold=0.5` });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.detectLargeLiquidityEvents).toHaveBeenCalledWith(0.5);
    });

    it.each(["2", "-1", "abc"])("returns 400 for invalid threshold %s", async (threshold) => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/events/large?threshold=${threshold}`,
      });

      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ success: false, error: "Query Validation Failed" });
      expect(serviceMocks.detectLargeLiquidityEvents).not.toHaveBeenCalled();
    });

    it("returns 500 when detecting large events fails", async () => {
      serviceMocks.detectLargeLiquidityEvents.mockRejectedValue(new Error("db down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/events/large` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({
        success: false,
        error: "Failed to detect large liquidity events",
      });
    });
  });

  describe("GET /health", () => {
    it("computes pool health summary", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/health` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        success: true,
        data: { totalPools: 2, healthyPools: 1, systemHealth: 50 },
      });
    });

    it("reports 100% health when there are no pools", async () => {
      serviceMocks.getAllPools.mockResolvedValue([]);

      const res = await app.inject({ method: "GET", url: `${PREFIX}/health` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        success: true,
        data: { totalPools: 0, healthyPools: 0, systemHealth: 100 },
      });
    });

    it("returns 500 when the health check fails", async () => {
      serviceMocks.getAllPools.mockRejectedValue(new Error("db down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/health` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ success: false, error: "Pool health check failed" });
    });
  });

  it("returns 404 for the non-existent depth route", async () => {
    const res = await app.inject({ method: "GET", url: `${PREFIX}/pool-1/depth` });

    expect(res.statusCode).toBe(404);
  });
});
