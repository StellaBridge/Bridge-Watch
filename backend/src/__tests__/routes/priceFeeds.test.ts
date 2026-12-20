import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  getConsensusPrice: vi.fn(),
  getConsensusPrices: vi.fn(),
  getSourceHealth: vi.fn(),
  compareSourcePrices: vi.fn(),
}));

vi.mock("../../services/externalPriceAggregator.service.js", () => ({
  ExternalPriceAggregatorService: class {
    getConsensusPrice(...args: unknown[]) {
      return serviceMocks.getConsensusPrice(...args);
    }
    getConsensusPrices(...args: unknown[]) {
      return serviceMocks.getConsensusPrices(...args);
    }
    getSourceHealth(...args: unknown[]) {
      return serviceMocks.getSourceHealth(...args);
    }
    compareSourcePrices(...args: unknown[]) {
      return serviceMocks.compareSourcePrices(...args);
    }
  },
}));

import { priceFeedsRoutes } from "../../api/routes/priceFeeds.js";

const PREFIX = "/api/v1/price-feeds";
const DEFAULT_SYMBOLS = ["USDC", "USDT", "WBTC", "WETH", "ETH", "XLM"];

function makeConsensus(symbol = "XLM", overrides: Record<string, unknown> = {}) {
  return {
    symbol,
    consensusPrice: 0.1234,
    weightedMedian: 0.1234,
    mean: 0.1236,
    stdDev: 0.0004,
    samples: [
      { source: "CoinGecko", price: 0.123, weight: 0.35, isOutlier: false },
      { source: "CoinMarketCap", price: 0.124, weight: 0.4, isOutlier: false },
      { source: "DEX", price: 0.1235, weight: 0.25, isOutlier: false },
    ],
    sourcesUsed: 3,
    sourcesExcluded: 0,
    timestamp: "2026-01-01T00:00:00.000Z",
    cached: false,
    ...overrides,
  };
}

describe("priceFeedsRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    serviceMocks.getConsensusPrice.mockResolvedValue(makeConsensus("XLM"));
    serviceMocks.getConsensusPrices.mockResolvedValue([makeConsensus("USDC"), makeConsensus("XLM")]);
    serviceMocks.getSourceHealth.mockReturnValue([
      {
        source: "CoinGecko",
        successRate: 0.95,
        lastSuccess: "2026-01-01T00:00:00.000Z",
        lastFailure: "2025-12-31T23:55:00.000Z",
        totalRequests: 20,
        successCount: 19,
      },
    ]);
    serviceMocks.compareSourcePrices.mockResolvedValue({
      symbol: "XLM",
      samples: [{ source: "CoinGecko", price: 0.123, weight: 0.35, isOutlier: false }],
      deviation: 1.2,
      timestamp: "2026-01-01T00:00:00.000Z",
    });

    app = Fastify();
    await app.register(priceFeedsRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("GET /", () => {
    it("returns consensus prices for all default symbols", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/` });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.prices).toHaveLength(2);
      expect(body.symbols).toEqual(DEFAULT_SYMBOLS);
      expect(typeof body.timestamp).toBe("string");
      expect(serviceMocks.getConsensusPrices).toHaveBeenCalledWith(DEFAULT_SYMBOLS);
    });

    it("returns 500 when the aggregator throws", async () => {
      serviceMocks.getConsensusPrices.mockRejectedValue(new Error("upstream down"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to fetch price feeds" });
    });
  });

  describe("GET /health", () => {
    it("returns source health overview", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/health` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        sources: [
          {
            source: "CoinGecko",
            successRate: 0.95,
            lastSuccess: "2026-01-01T00:00:00.000Z",
            lastFailure: "2025-12-31T23:55:00.000Z",
            totalRequests: 20,
            successCount: 19,
          },
        ],
      });
    });
  });

  describe("GET /:symbol", () => {
    it("returns the consensus price with confidence metadata and uppercases the symbol", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/xlm` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({
        symbol: "XLM",
        consensusPrice: 0.1234,
        weightedMedian: 0.1234,
        stdDev: 0.0004,
        sourcesUsed: 3,
        sourcesExcluded: 0,
        cached: false,
      });
      expect(serviceMocks.getConsensusPrice).toHaveBeenCalledWith("XLM");
    });

    it("returns 404 when no source returned price data", async () => {
      serviceMocks.getConsensusPrice.mockResolvedValue(
        makeConsensus("FAKE", { sourcesUsed: 0, samples: [] })
      );

      const res = await app.inject({ method: "GET", url: `${PREFIX}/fake` });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "No price data available for fake" });
    });

    it("returns 500 when the aggregator throws", async () => {
      serviceMocks.getConsensusPrice.mockRejectedValue(new Error("boom"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/XLM` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to fetch price feed" });
    });

    it("forwards malformed symbols without a 400 validation error", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/not-valid!` });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.getConsensusPrice).toHaveBeenCalledWith("NOT-VALID!");
    });
  });

  describe("GET /:symbol/compare", () => {
    it("returns per-source price breakdown", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/xlm/compare` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ symbol: "XLM", deviation: 1.2 });
      expect(serviceMocks.compareSourcePrices).toHaveBeenCalledWith("XLM");
    });

    it("returns 500 when the aggregator throws", async () => {
      serviceMocks.compareSourcePrices.mockRejectedValue(new Error("boom"));

      const res = await app.inject({ method: "GET", url: `${PREFIX}/XLM/compare` });

      expect(res.statusCode).toBe(500);
      expect(res.json()).toEqual({ error: "Failed to compare price sources" });
    });
  });

  it("returns 404 for the non-existent history route", async () => {
    const res = await app.inject({ method: "GET", url: `${PREFIX}/XLM/history` });

    expect(res.statusCode).toBe(404);
  });
});
