import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  getComparison: vi.fn(),
  getHistorical: vi.fn(),
  triggerBenchmark: vi.fn(),
}));

vi.mock("../../services/providerLatency.service.js", () => ({
  providerLatencyService: serviceMocks,
}));

import { providerLatencyRoutes } from "../../api/routes/providerLatency.routes.js";

const PREFIX = "/api/v1/provider-latency";

const PROVIDERS = [
  {
    providerId: "prov-infura",
    providerName: "Infura",
    avgLatencyMs: 42,
    p95LatencyMs: 88,
    p99LatencyMs: 145,
    status: "ONLINE",
  },
  {
    providerId: "prov-ankr",
    providerName: "Ankr",
    avgLatencyMs: 115,
    p95LatencyMs: 240,
    p99LatencyMs: 410,
    status: "DEGRADED",
  },
];

const SERIES = [
  { timestamp: "2026-01-01T00:00:00.000Z", infuraMs: 40, alchemyMs: 33, quickNodeMs: 55, ankrMs: 100 },
  { timestamp: "2026-01-01T00:05:00.000Z", infuraMs: 44, alchemyMs: 35, quickNodeMs: 60, ankrMs: 120 },
];

describe("providerLatencyRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    serviceMocks.getComparison.mockResolvedValue(PROVIDERS);
    serviceMocks.getHistorical.mockResolvedValue(SERIES);
    serviceMocks.triggerBenchmark.mockResolvedValue({
      benchmarkId: "bm-1",
      totalProbesSent: 100,
      fastestProvider: "Infura",
      slowestProvider: "Ankr",
      results: PROVIDERS,
    });

    app = Fastify();
    await app.register(providerLatencyRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("GET /comparison", () => {
    it("returns the per-provider comparison", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/comparison` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual(PROVIDERS);
      expect(serviceMocks.getComparison).toHaveBeenCalledTimes(1);
    });

    it("includes avg, p95 and p99 percentiles ordered p95 <= p99 for each provider", async () => {
      const body = (await app.inject({ method: "GET", url: `${PREFIX}/comparison` })).json();

      for (const provider of body) {
        expect(provider).toEqual(
          expect.objectContaining({
            avgLatencyMs: expect.any(Number),
            p95LatencyMs: expect.any(Number),
            p99LatencyMs: expect.any(Number),
          })
        );
        expect(provider.p95LatencyMs).toBeLessThanOrEqual(provider.p99LatencyMs);
        expect(provider.avgLatencyMs).toBeLessThanOrEqual(provider.p95LatencyMs);
      }
    });

    it("returns an empty array when there is no ping data", async () => {
      serviceMocks.getComparison.mockResolvedValue([]);
      const res = await app.inject({ method: "GET", url: `${PREFIX}/comparison` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
    });

    it("does not forward unknown query parameters to the service", async () => {
      await app.inject({ method: "GET", url: `${PREFIX}/comparison?providers=horizon1,alchemy` });
      expect(serviceMocks.getComparison).toHaveBeenCalledWith();
    });
  });

  describe("GET /historical", () => {
    it("returns a comparative timeseries with aligned timestamps across providers", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/historical` });

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body).toHaveLength(2);
      for (const point of body) {
        expect(Object.keys(point).sort()).toEqual(
          ["alchemyMs", "ankrMs", "infuraMs", "quickNodeMs", "timestamp"]
        );
      }
      const times = body.map((p: { timestamp: string }) => Date.parse(p.timestamp));
      expect(times).toEqual([...times].sort((a, b) => a - b));
    });

    it("returns an empty series when there is no recent data", async () => {
      serviceMocks.getHistorical.mockResolvedValue([]);
      const res = await app.inject({ method: "GET", url: `${PREFIX}/historical` });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual([]);
    });
  });

  describe("POST /benchmark", () => {
    it("triggers a benchmark and returns its result", async () => {
      const res = await app.inject({ method: "POST", url: `${PREFIX}/benchmark` });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.triggerBenchmark).toHaveBeenCalledTimes(1);
      expect(res.json()).toMatchObject({ benchmarkId: "bm-1", fastestProvider: "Infura" });
    });
  });

  describe("unknown routes", () => {
    it("returns 404", async () => {
      const res = await app.inject({ method: "GET", url: `${PREFIX}/nope` });
      expect(res.statusCode).toBe(404);
    });
  });
});
