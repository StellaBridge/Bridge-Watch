import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  recordSnapshot: vi.fn(),
  getLatestSnapshot: vi.fn(),
  getSnapshots: vi.fn(),
  getOperatorSummary: vi.fn(),
  createAlert: vi.fn(),
  listAlerts: vi.fn(),
}));

vi.mock("../../services/operatorCapacityMetrics.service.js", () => ({
  operatorCapacityMetricsService: serviceMocks,
}));

vi.mock("../../api/middleware/auth.js", () => ({
  authMiddleware: () => async (request: any, reply: any) => {
    const actor = request.headers["x-test-actor"];
    if (typeof actor !== "string") {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    if (request.headers["x-test-role"] === "viewer") {
      return reply.code(403).send({ error: "Forbidden" });
    }
    request.apiKeyAuth = { id: actor, name: "test-operator", scopes: ["operators:read", "operators:write"] };
  },
}));

import { operatorCapacityMetricsRoutes } from "../../api/routes/operatorCapacityMetrics.routes.js";

const PREFIX = "/api/v1/operators/capacity";
const AUTH_HEADERS = {
  "x-test-actor": "operator-1",
  "x-test-role": "operator",
};

describe("operatorCapacityMetricsRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    serviceMocks.recordSnapshot.mockResolvedValue({
      id: "snap-1",
      operatorAddress: "GOPER123",
      bridgeId: "eth-xlm",
      maxCapacity: 1000,
      currentUtilization: 720,
      utilizationPct: 72,
    });
    serviceMocks.getLatestSnapshot.mockResolvedValue({
      id: "snap-1",
      operatorAddress: "GOPER123",
      bridgeId: "eth-xlm",
      utilizationPct: 72,
    });
    serviceMocks.getSnapshots.mockResolvedValue({
      snapshots: [
        { id: "snap-1", operatorAddress: "GOPER123", bridgeId: "eth-xlm", utilizationPct: 72 },
      ],
      total: 1,
    });
    serviceMocks.getOperatorSummary.mockResolvedValue({
      operatorAddress: "GOPER123",
      avgUtilizationPct: 68.5,
      bridgeCount: 2,
    });
    serviceMocks.createAlert.mockResolvedValue({
      id: "alert-1",
      ownerAddress: "GOWNER123",
      operatorAddress: "GOPER123",
      bridgeId: "eth-xlm",
      condition: "gte",
      thresholdPct: 85,
    });
    serviceMocks.listAlerts.mockResolvedValue([
      {
        id: "alert-1",
        ownerAddress: "GOWNER123",
        operatorAddress: "GOPER123",
        condition: "gte",
        thresholdPct: 85,
      },
    ]);

    app = Fastify();
    await app.register(operatorCapacityMetricsRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  describe("authentication and RBAC enforcement", () => {
    it("rejects unauthenticated requests with 401 across all endpoints", async () => {
      const endpoints = [
        { method: "GET" as const, url: `${PREFIX}/snapshots` },
        { method: "GET" as const, url: `${PREFIX}/snapshots/latest?operatorAddress=G1&bridgeId=b1` },
        { method: "GET" as const, url: `${PREFIX}/summary?operatorAddress=G1` },
        { method: "GET" as const, url: `${PREFIX}/alerts?owner=G1` },
        {
          method: "POST" as const,
          url: `${PREFIX}/snapshots`,
          payload: { operatorAddress: "G1", bridgeId: "b1", maxCapacity: 100, currentUtilization: 50 },
        },
        {
          method: "POST" as const,
          url: `${PREFIX}/alerts`,
          payload: {
            ownerAddress: "G1",
            operatorAddress: "G2",
            bridgeId: "b1",
            condition: "gte",
            thresholdPct: 80,
          },
        },
      ];

      for (const req of endpoints) {
        const res = await app.inject(req);
        expect(res.statusCode).toBe(401);
      }

      expect(serviceMocks.getSnapshots).not.toHaveBeenCalled();
      expect(serviceMocks.recordSnapshot).not.toHaveBeenCalled();
      expect(serviceMocks.createAlert).not.toHaveBeenCalled();
    });

    it("rejects unauthorized roles with 403 before reaching route handlers", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/summary?operatorAddress=GOPER123`,
        headers: { "x-test-actor": "user-9", "x-test-role": "viewer" },
      });

      expect(res.statusCode).toBe(403);
      expect(serviceMocks.getOperatorSummary).not.toHaveBeenCalled();
    });
  });

  describe("snapshot endpoints", () => {
    it("POST /snapshots records a capacity snapshot and returns 201", async () => {
      const payload = {
        operatorAddress: "GOPER123",
        bridgeId: "eth-xlm",
        maxCapacity: 1000,
        currentUtilization: 720,
        metadata: { region: "eu-west" },
      };

      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/snapshots`,
        headers: AUTH_HEADERS,
        payload,
      });

      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual({
        snapshot: {
          id: "snap-1",
          operatorAddress: "GOPER123",
          bridgeId: "eth-xlm",
          maxCapacity: 1000,
          currentUtilization: 720,
          utilizationPct: 72,
        },
      });
      expect(serviceMocks.recordSnapshot).toHaveBeenCalledWith(
        "GOPER123",
        "eth-xlm",
        1000,
        720,
        { region: "eu-west" },
      );
    });

    it("POST /snapshots returns 400 when required fields are missing or invalid", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/snapshots`,
        headers: AUTH_HEADERS,
        payload: { operatorAddress: "GOPER123", maxCapacity: "not-a-number" },
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.recordSnapshot).not.toHaveBeenCalled();
    });

    it("GET /snapshots/latest returns latest snapshot or null and validates required filters", async () => {
      const okRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/snapshots/latest?operatorAddress=GOPER123&bridgeId=eth-xlm`,
        headers: AUTH_HEADERS,
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json().snapshot).toMatchObject({ id: "snap-1", utilizationPct: 72 });
      expect(serviceMocks.getLatestSnapshot).toHaveBeenCalledWith("GOPER123", "eth-xlm");

      serviceMocks.getLatestSnapshot.mockResolvedValueOnce(null);
      const nullRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/snapshots/latest?operatorAddress=GOPER123&bridgeId=unknown`,
        headers: AUTH_HEADERS,
      });
      expect(nullRes.statusCode).toBe(200);
      expect(nullRes.json()).toEqual({ snapshot: null });

      const badRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/snapshots/latest?operatorAddress=GOPER123`,
        headers: AUTH_HEADERS,
      });
      expect(badRes.statusCode).toBe(400);
    });

    it("GET /snapshots applies default pagination and forwards filter parameters", async () => {
      const defaultRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/snapshots`,
        headers: AUTH_HEADERS,
      });
      expect(defaultRes.statusCode).toBe(200);
      expect(defaultRes.json().total).toBe(1);
      expect(serviceMocks.getSnapshots).toHaveBeenCalledWith(undefined, undefined, 50, 0);

      const filteredRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/snapshots?operatorAddress=GOPER123&bridgeId=eth-xlm&limit=10&offset=5`,
        headers: AUTH_HEADERS,
      });
      expect(filteredRes.statusCode).toBe(200);
      expect(serviceMocks.getSnapshots).toHaveBeenCalledWith("GOPER123", "eth-xlm", 10, 5);

      const invalidQuery = await app.inject({
        method: "GET",
        url: `${PREFIX}/snapshots?limit=abc`,
        headers: AUTH_HEADERS,
      });
      expect(invalidQuery.statusCode).toBe(400);
    });
  });

  describe("summary and alert endpoints", () => {
    it("GET /summary returns operator capacity summary and validates operatorAddress", async () => {
      const okRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/summary?operatorAddress=GOPER123`,
        headers: AUTH_HEADERS,
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json().summary).toMatchObject({
        operatorAddress: "GOPER123",
        avgUtilizationPct: 68.5,
      });
      expect(serviceMocks.getOperatorSummary).toHaveBeenCalledWith("GOPER123");

      const missingRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/summary`,
        headers: AUTH_HEADERS,
      });
      expect(missingRes.statusCode).toBe(400);
    });

    it("POST /alerts creates a capacity alert and rejects invalid condition enums with 400", async () => {
      const okRes = await app.inject({
        method: "POST",
        url: `${PREFIX}/alerts`,
        headers: AUTH_HEADERS,
        payload: {
          ownerAddress: "GOWNER123",
          operatorAddress: "GOPER123",
          bridgeId: "eth-xlm",
          condition: "gte",
          thresholdPct: 85,
        },
      });
      expect(okRes.statusCode).toBe(201);
      expect(okRes.json().alert).toMatchObject({ id: "alert-1", condition: "gte", thresholdPct: 85 });
      expect(serviceMocks.createAlert).toHaveBeenCalledWith(
        "GOWNER123",
        "GOPER123",
        "eth-xlm",
        "gte",
        85,
      );

      const badCondition = await app.inject({
        method: "POST",
        url: `${PREFIX}/alerts`,
        headers: AUTH_HEADERS,
        payload: {
          ownerAddress: "GOWNER123",
          operatorAddress: "GOPER123",
          bridgeId: "eth-xlm",
          condition: "eq",
          thresholdPct: 85,
        },
      });
      expect(badCondition.statusCode).toBe(400);
    });

    it("GET /alerts lists alerts for an owner and rejects missing owner query", async () => {
      const okRes = await app.inject({
        method: "GET",
        url: `${PREFIX}/alerts?owner=GOWNER123`,
        headers: AUTH_HEADERS,
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json().alerts).toHaveLength(1);
      expect(serviceMocks.listAlerts).toHaveBeenCalledWith("GOWNER123");

      const missingOwner = await app.inject({
        method: "GET",
        url: `${PREFIX}/alerts`,
        headers: AUTH_HEADERS,
      });
      expect(missingOwner.statusCode).toBe(400);
    });
  });
});
