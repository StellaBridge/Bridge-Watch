import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDatabase: vi.fn(),
}));

vi.mock("../../database/connection.js", () => ({
  getDatabase: mocks.getDatabase,
}));

import { ReplayComparisonService, type ReplaySnapshot } from "../../services/replayComparison.service.js";

interface SnapshotRow {
  id: string;
  asset_code: string;
  snapshot_type: string;
  snapshot_data: Record<string, unknown>;
  snapshot_time: Date;
  created_at: Date;
  updated_at: Date;
}

function row(overrides: Partial<SnapshotRow> = {}): SnapshotRow {
  return {
    id: "snap-1",
    asset_code: "USDC",
    snapshot_type: "baseline",
    snapshot_data: { price: 1, liquidity: 1000 },
    snapshot_time: new Date("2026-06-01T00:00:00Z"),
    created_at: new Date("2026-06-01T00:00:01Z"),
    updated_at: new Date("2026-06-01T00:00:02Z"),
    ...overrides,
  };
}

function snapshot(snapshotData: Record<string, unknown>, id = "snap"): ReplaySnapshot {
  return {
    id,
    assetCode: "USDC",
    snapshotType: "baseline",
    snapshotData,
    snapshotTime: new Date("2026-06-01T00:00:00Z"),
    createdAt: new Date("2026-06-01T00:00:01Z"),
    updatedAt: new Date("2026-06-01T00:00:02Z"),
  };
}

function createDb(config: {
  inserted?: SnapshotRow;
  first?: SnapshotRow | undefined;
  list?: SnapshotRow[];
  failInsert?: boolean;
} = {}) {
  const inserts: Array<Record<string, unknown>> = [];
  const limits: number[] = [];
  const wheres: Array<[string, unknown]> = [];

  const db = vi.fn(() => ({
    insert: vi.fn((payload: Record<string, unknown>) => ({
      returning: vi.fn(async () => {
        if (config.failInsert) throw new Error("malformed candidate rule definition");
        inserts.push(payload);
        return [config.inserted ?? row({ ...payload, id: "snap-new" } as Partial<SnapshotRow>)];
      }),
    })),
    where: vi.fn((column: string, value: unknown) => {
      wheres.push([column, value]);
      const chain = {
        first: vi.fn(async () => config.first),
        orderBy: vi.fn(() => ({
          limit: vi.fn(async (n: number) => {
            limits.push(n);
            return config.list ?? [];
          }),
        })),
      };
      return chain;
    }),
  }));

  return { db, inserts, limits, wheres };
}

describe("ReplayComparisonService (#1897)", () => {
  let service: ReplayComparisonService;

  beforeEach(() => {
    vi.clearAllMocks();
    service = new ReplayComparisonService();
  });

  describe("snapshot persistence", () => {
    it("inserts a snapshot and maps the returned row", async () => {
      const stored = row({
        id: "snap-new",
        asset_code: "XLM",
        snapshot_type: "candidate",
        snapshot_data: { price: 2 },
      });
      const { db, inserts } = createDb({ inserted: stored });
      mocks.getDatabase.mockReturnValue(db as never);

      const result = await service.createSnapshot(
        "XLM",
        "candidate",
        { price: 2 },
        new Date("2026-06-02T00:00:00Z")
      );

      expect(inserts[0]).toEqual({
        asset_code: "XLM",
        snapshot_type: "candidate",
        snapshot_data: { price: 2 },
        snapshot_time: new Date("2026-06-02T00:00:00Z"),
      });
      expect(result).toEqual({
        id: "snap-new",
        assetCode: "XLM",
        snapshotType: "candidate",
        snapshotData: { price: 2 },
        snapshotTime: expect.any(Date),
        createdAt: expect.any(Date),
        updatedAt: expect.any(Date),
      });
    });

    it("propagates a persistence failure so a malformed replay is not recorded", async () => {
      const { db } = createDb({ failInsert: true });
      mocks.getDatabase.mockReturnValue(db as never);

      await expect(
        service.createSnapshot("XLM", "candidate", {}, new Date("2026-06-02T00:00:00Z"))
      ).rejects.toThrow("malformed candidate rule definition");
    });

    it("returns null when the snapshot does not exist", async () => {
      const { db } = createDb({ first: undefined });
      mocks.getDatabase.mockReturnValue(db as never);

      await expect(service.getSnapshot("missing")).resolves.toBeNull();
    });

    it("maps a stored snapshot row", async () => {
      const stored = row({ id: "snap-9" });
      const { db, wheres } = createDb({ first: stored });
      mocks.getDatabase.mockReturnValue(db as never);

      const result = await service.getSnapshot("snap-9");

      expect(wheres).toContainEqual(["id", "snap-9"]);
      expect(result).toMatchObject({
        id: "snap-9",
        assetCode: "USDC",
        snapshotType: "baseline",
        snapshotData: { price: 1, liquidity: 1000 },
      });
    });

    it("lists the newest snapshots for an asset using the default limit", async () => {
      const { db, limits } = createDb({
        list: [row({ id: "snap-2" }), row({ id: "snap-1" })],
      });
      mocks.getDatabase.mockReturnValue(db as never);

      const results = await service.getSnapshotsForAsset("USDC");

      expect(limits).toEqual([10]);
      expect(results.map((s) => s.id)).toEqual(["snap-2", "snap-1"]);
    });

    it("honours a caller supplied limit to bound the replay batch", async () => {
      const { db, limits } = createDb({ list: [row({ id: "snap-3" })] });
      mocks.getDatabase.mockReturnValue(db as never);

      const results = await service.getSnapshotsForAsset("USDC", 3);

      expect(limits).toEqual([3]);
      expect(results).toHaveLength(1);
    });

    it("returns an empty list for an asset with no snapshots", async () => {
      const { db } = createDb({ list: [] });
      mocks.getDatabase.mockReturnValue(db as never);

      await expect(service.getSnapshotsForAsset("NOPE")).resolves.toEqual([]);
    });
  });

  describe("compareSnapshots", () => {
    it("reports no diff between identical baseline and candidate outputs", () => {
      const baseline = snapshot({ price: 1, volume: 10 });
      const candidate = snapshot({ price: 1, volume: 10 }, "snap-candidate");

      expect(service.compareSnapshots(baseline, candidate)).toEqual([]);
    });

    it("classifies added, removed and changed fields", () => {
      const baseline = snapshot({ price: 1, staleMetric: true });
      const candidate = snapshot({ price: 2, newMetric: "on" }, "snap-candidate");

      const diffs = service.compareSnapshots(baseline, candidate);

      expect(diffs).toContainEqual({ field: "price", oldValue: 1, newValue: 2, type: "changed" });
      expect(diffs).toContainEqual({ field: "staleMetric", oldValue: true, newValue: undefined, type: "removed" });
      expect(diffs).toContainEqual({ field: "newMetric", oldValue: undefined, newValue: "on", type: "added" });
      expect(diffs).toHaveLength(3);
    });

    it("detects nested object changes", () => {
      const baseline = snapshot({ thresholds: { deviation: 0.02 } });
      const candidate = snapshot({ thresholds: { deviation: 0.05 } }, "snap-candidate");

      expect(service.compareSnapshots(baseline, candidate)).toEqual([
        { field: "thresholds", oldValue: { deviation: 0.02 }, newValue: { deviation: 0.05 }, type: "changed" },
      ]);
    });

    it("treats key order differences as unchanged", () => {
      const baseline = snapshot({ a: 1, b: 2 });
      const candidate = snapshot({ b: 2, a: 1 }, "snap-candidate");

      expect(service.compareSnapshots(baseline, candidate)).toEqual([]);
    });

    it("returns no diffs when both snapshots are empty", () => {
      expect(service.compareSnapshots(snapshot({}), snapshot({}, "snap-candidate"))).toEqual([]);
    });
  });
});
