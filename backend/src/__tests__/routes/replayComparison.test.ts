import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";

const serviceMocks = vi.hoisted(() => ({
  createSnapshot: vi.fn(),
  getSnapshot: vi.fn(),
  getSnapshotsForAsset: vi.fn(),
  compareSnapshots: vi.fn(),
}));

vi.mock("../../services/replayComparison.service.js", () => ({
  ReplayComparisonService: class {
    createSnapshot(...args: unknown[]) {
      return serviceMocks.createSnapshot(...args);
    }
    getSnapshot(...args: unknown[]) {
      return serviceMocks.getSnapshot(...args);
    }
    getSnapshotsForAsset(...args: unknown[]) {
      return serviceMocks.getSnapshotsForAsset(...args);
    }
    compareSnapshots(...args: unknown[]) {
      return serviceMocks.compareSnapshots(...args);
    }
  },
}));

vi.mock("../../api/middleware/auth.js", () => ({
  authMiddleware:
    (options: { requiredScopes?: string[] } = {}) =>
    async (request: any, reply: any) => {
      const header = request.headers["x-test-scopes"];
      if (typeof header !== "string") {
        return reply.status(401).send({ error: "Unauthorized" });
      }
      const granted = header
        .split(",")
        .map((s: string) => s.trim())
        .filter(Boolean);
      const required = options.requiredScopes ?? [];
      if (!granted.includes("*") && !required.every((scope) => granted.includes(scope))) {
        return reply.status(403).send({ error: "Forbidden" });
      }
      request.apiKeyAuth = { id: "key-1", name: "user-1", scopes: granted };
    },
}));

import { replayComparisonRoutes } from "../../api/routes/replayComparison.js";

const PREFIX = "/api/v1/replay-comparison";
const AUTH = { "x-test-scopes": "replay:read" };
const SNAPSHOT_1_ID = "5b2f8c1e-3a4d-4e6f-9b7a-1c2d3e4f5a6b";
const SNAPSHOT_2_ID = "9e8d7c6b-5a4f-4e3d-8c2b-1a0f9e8d7c6b";

function makeSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    id: SNAPSHOT_1_ID,
    assetCode: "USDC",
    snapshotType: "rule-baseline",
    snapshotData: { threshold: 0.98, window: 300 },
    snapshotTime: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("replayComparisonRoutes", () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    vi.resetAllMocks();
    serviceMocks.createSnapshot.mockResolvedValue(makeSnapshot());
    serviceMocks.getSnapshot.mockResolvedValue(makeSnapshot());
    serviceMocks.getSnapshotsForAsset.mockResolvedValue([makeSnapshot()]);
    serviceMocks.compareSnapshots.mockReturnValue([
      { field: "threshold", oldValue: 0.98, newValue: 0.99, type: "changed" },
    ]);

    app = Fastify();
    await app.register(replayComparisonRoutes, { prefix: PREFIX });
    await app.ready();
  });

  afterEach(async () => {
    await app.close();
  });

  it.each([
    { method: "GET", url: `${PREFIX}/snapshots?assetCode=USDC` },
    {
      method: "POST",
      url: `${PREFIX}/snapshots`,
      payload: {
        assetCode: "USDC",
        snapshotType: "rule-baseline",
        snapshotData: { threshold: 0.98 },
        snapshotTime: "2026-01-01T00:00:00.000Z",
      },
    },
    { method: "GET", url: `${PREFIX}/diff?snapshot1Id=${SNAPSHOT_1_ID}&snapshot2Id=${SNAPSHOT_2_ID}` },
  ] as const)("$method $url returns 401 without credentials", async (endpoint) => {
    const res = await app.inject({ ...endpoint });

    expect(res.statusCode).toBe(401);
    for (const fn of Object.values(serviceMocks)) expect(fn).not.toHaveBeenCalled();
  });

  describe("GET /snapshots", () => {
    it("lists snapshots for an asset with the requested limit", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/snapshots?assetCode=USDC&limit=5`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ snapshots: [makeSnapshot()] });
      expect(serviceMocks.getSnapshotsForAsset).toHaveBeenCalledWith("USDC", 5);
    });

    it("defaults the limit to 10 when omitted", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/snapshots?assetCode=USDC`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(200);
      expect(serviceMocks.getSnapshotsForAsset).toHaveBeenCalledWith("USDC", 10);
    });

    it("returns 400 when assetCode is missing", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/snapshots`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.getSnapshotsForAsset).not.toHaveBeenCalled();
    });
  });

  describe("POST /snapshots", () => {
    const payload = {
      assetCode: "USDC",
      snapshotType: "rule-baseline",
      snapshotData: { threshold: 0.98, window: 300 },
      snapshotTime: "2026-01-01T12:30:00.000Z",
    };

    it("creates a replay snapshot and returns 201", async () => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/snapshots`,
        headers: AUTH,
        payload,
      });

      expect(res.statusCode).toBe(201);
      expect(res.json()).toEqual({ snapshot: makeSnapshot() });
      expect(serviceMocks.createSnapshot).toHaveBeenCalledWith(
        "USDC",
        "rule-baseline",
        { threshold: 0.98, window: 300 },
        new Date("2026-01-01T12:30:00.000Z")
      );
    });

    it.each([
      ["assetCode is missing", { snapshotType: "rule-baseline", snapshotData: {}, snapshotTime: "2026-01-01T00:00:00.000Z" }],
      ["snapshotType is missing", { assetCode: "USDC", snapshotData: {}, snapshotTime: "2026-01-01T00:00:00.000Z" }],
      ["snapshotData is missing", { assetCode: "USDC", snapshotType: "rule-baseline", snapshotTime: "2026-01-01T00:00:00.000Z" }],
      ["snapshotTime is missing", { assetCode: "USDC", snapshotType: "rule-baseline", snapshotData: {} }],
      ["snapshotTime is not a date-time", { ...payload, snapshotTime: "not-a-date" }],
    ])("returns 400 when %s", async (_label, invalidPayload) => {
      const res = await app.inject({
        method: "POST",
        url: `${PREFIX}/snapshots`,
        headers: AUTH,
        payload: invalidPayload,
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.createSnapshot).not.toHaveBeenCalled();
    });
  });

  describe("GET /diff", () => {
    it("compares two snapshots and returns the diff summary", async () => {
      const first = makeSnapshot({ id: SNAPSHOT_1_ID });
      const second = makeSnapshot({
        id: SNAPSHOT_2_ID,
        snapshotType: "rule-candidate",
        snapshotData: { threshold: 0.99, window: 300 },
      });
      serviceMocks.getSnapshot
        .mockResolvedValueOnce(first)
        .mockResolvedValueOnce(second);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/diff?snapshot1Id=${SNAPSHOT_1_ID}&snapshot2Id=${SNAPSHOT_2_ID}`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        diffs: [{ field: "threshold", oldValue: 0.98, newValue: 0.99, type: "changed" }],
        snapshot1: first,
        snapshot2: second,
      });
      expect(serviceMocks.getSnapshot).toHaveBeenNthCalledWith(1, SNAPSHOT_1_ID);
      expect(serviceMocks.getSnapshot).toHaveBeenNthCalledWith(2, SNAPSHOT_2_ID);
      expect(serviceMocks.compareSnapshots).toHaveBeenCalledWith(first, second);
    });

    it("returns 404 when either snapshot is unknown", async () => {
      serviceMocks.getSnapshot
        .mockResolvedValueOnce(makeSnapshot())
        .mockResolvedValueOnce(null);

      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/diff?snapshot1Id=${SNAPSHOT_1_ID}&snapshot2Id=${SNAPSHOT_2_ID}`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(404);
      expect(res.json()).toEqual({ error: "Snapshot not found" });
      expect(serviceMocks.compareSnapshots).not.toHaveBeenCalled();
    });

    it("returns 400 when either snapshot ID is not a UUID", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/diff?snapshot1Id=not-a-uuid&snapshot2Id=${SNAPSHOT_2_ID}`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(400);
      expect(serviceMocks.getSnapshot).not.toHaveBeenCalled();
    });

    it("returns 404 for the non-existent compare/:id job route", async () => {
      const res = await app.inject({
        method: "GET",
        url: `${PREFIX}/compare/job-123`,
        headers: AUTH,
      });

      expect(res.statusCode).toBe(404);
    });
  });
});
