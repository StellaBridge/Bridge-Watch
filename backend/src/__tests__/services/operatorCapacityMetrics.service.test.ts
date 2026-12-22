import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDatabase: vi.fn(),
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../../database/connection.js", () => ({
  getDatabase: mocks.getDatabase,
}));

vi.mock("../../utils/logger.js", () => ({
  logger: mocks.logger,
}));

import { OperatorCapacityMetricsService } from "../../services/operatorCapacityMetrics.service.js";

interface TableBehavior {
  select?: () => unknown[] | Promise<unknown[]>;
  insert?: (row: Record<string, unknown>) => Record<string, unknown>;
}

interface QueryRecord {
  table: string;
  filters: Array<[string, unknown]>;
  rowFilters: Array<Record<string, unknown>>;
  limit?: number;
  offset?: number;
}

function createDb(behavior: Record<string, TableBehavior>) {
  const inserts: Array<{ table: string; row: Record<string, unknown> }> = [];
  const updates: Array<{ table: string; changes: Record<string, unknown> }> = [];
  const queries: QueryRecord[] = [];

  const db = vi.fn((table: string) => {
    const record: QueryRecord = { table, filters: [], rowFilters: [] };
    queries.push(record);

    const rowFilters = record.rowFilters;
    const filters = record.filters;

    const matches = (row: Record<string, unknown>): boolean => {
      for (const filter of rowFilters) {
        for (const [key, value] of Object.entries(filter)) {
          if (row[key] !== value) return false;
        }
      }
      for (const [key, value] of filters) {
        if (row[key] !== value) return false;
      }
      return true;
    };

    const selectRows = async (): Promise<Array<Record<string, unknown>>> => {
      const handler = behavior[table]?.select;
      const rows = handler ? ((await handler()) as Array<Record<string, unknown>>) : [];
      const filtered = rows.filter(matches);
      const offset = record.offset ?? 0;
      const limit = record.limit;
      return limit === undefined ? filtered : filtered.slice(offset, offset + limit);
    };

    const chain: Record<string, unknown> = {};
    chain.where = vi.fn((...args: unknown[]) => {
      if (args.length === 1 && typeof args[0] === "object" && args[0] !== null) {
        rowFilters.push(args[0] as Record<string, unknown>);
      } else {
        filters.push([String(args[0]), args[1]]);
      }
      return chain;
    });
    chain.andWhere = chain.where;
    chain.orderBy = vi.fn(() => chain);
    chain.limit = vi.fn((n: number) => {
      record.limit = n;
      return chain;
    });
    chain.offset = vi.fn((n: number) => {
      record.offset = n;
      return chain;
    });
    chain.clone = vi.fn(() => chain);
    chain.first = vi.fn(async () => (await selectRows())[0]);
    chain.count = vi.fn(async () => [{ count: String((await selectRows()).length) }]);
    chain.update = vi.fn(async (changes: Record<string, unknown>) => {
      updates.push({ table, changes });
      return 1;
    });
    chain.insert = vi.fn((row: Record<string, unknown>) => ({
      returning: vi.fn(async () => {
        inserts.push({ table, row });
        const handler = behavior[table]?.insert;
        return [handler ? handler(row) : row];
      }),
    }));
    chain.then = (
      resolve: (value: unknown) => unknown,
      reject: (reason: unknown) => unknown
    ) => selectRows().then(resolve, reject);

    return chain;
  });

  (db as Record<string, unknown>).fn = { now: () => new Date("2026-01-01T00:00:00.000Z") };

  return { db, inserts, updates, queries };
}

function snapshotRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "snap-1",
    operator_address: "GOPERATOR",
    bridge_id: "bridge-a",
    max_capacity: 100,
    current_utilization: 45,
    utilization_pct: 45,
    status: "normal",
    metadata: null,
    snapshot_at: new Date("2026-06-01T12:00:00Z"),
    ...overrides,
  };
}

describe("OperatorCapacityMetricsService (#1893)", () => {
  let service: OperatorCapacityMetricsService;
  let harness: ReturnType<typeof createDb>;

  const useBehavior = (behavior: Record<string, TableBehavior>) => {
    harness = createDb(behavior);
    mocks.getDatabase.mockReturnValue(harness.db as never);
    service = new OperatorCapacityMetricsService();
    return harness;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    useBehavior({});
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  describe("recordSnapshot capacity scoring", () => {
    it.each([
      { utilization: 95, expected: "critical" },
      { utilization: 90, expected: "critical" },
      { utilization: 89, expected: "high" },
      { utilization: 70, expected: "high" },
      { utilization: 69, expected: "normal" },
    ])("scores %i%% utilization as %s", async ({ utilization, expected }) => {
      const h = useBehavior({
        operator_capacity_snapshots: { insert: (row) => snapshotRow(row) },
      });

      const snapshot = await service.recordSnapshot("GOPERATOR", "bridge-a", 100, utilization);

      expect(snapshot.utilizationPct).toBe(utilization);
      expect(snapshot.status).toBe(expected);
      expect(h.inserts[0].row).toMatchObject({
        operator_address: "GOPERATOR",
        bridge_id: "bridge-a",
        max_capacity: 100,
        current_utilization: utilization,
        utilization_pct: utilization,
        status: expected,
      });
    });

    it("reports 0% utilization instead of dividing by a zero max capacity", async () => {
      const h = useBehavior({
        operator_capacity_snapshots: { insert: (row) => snapshotRow(row) },
      });

      const snapshot = await service.recordSnapshot("GOPERATOR", "bridge-a", 0, 12);

      expect(snapshot.utilizationPct).toBe(0);
      expect(snapshot.status).toBe("normal");
      expect(h.inserts[0].row).toMatchObject({ utilization_pct: 0, status: "normal" });
    });

    it("serializes optional metadata and leaves it null when absent", async () => {
      const h = useBehavior({
        operator_capacity_snapshots: { insert: (row) => snapshotRow(row) },
      });

      const withMeta = await service.recordSnapshot("GOPERATOR", "bridge-a", 100, 50, {
        source: "api",
      });
      const withoutMeta = await service.recordSnapshot("GOPERATOR", "bridge-b", 100, 50);

      expect(withMeta.metadata).toEqual({ source: "api" });
      expect(withoutMeta.metadata).toBeNull();
      expect(h.inserts[0].row.metadata).toBe(JSON.stringify({ source: "api" }));
      expect(h.inserts[1].row.metadata).toBeNull();
    });
  });

  describe("alert threshold detection", () => {
    it("triggers only the active alerts whose condition matches the utilization", async () => {
      const alerts = [
        {
          id: "alert-gte",
          owner_address: "GOWNER",
          operator_address: "GOPERATOR",
          bridge_id: "bridge-a",
          condition: "gte",
          threshold_pct: 80,
          is_active: true,
          last_triggered_at: null,
          created_at: new Date("2026-01-01T00:00:00Z"),
        },
        {
          id: "alert-gt",
          owner_address: "GOWNER",
          operator_address: "GOPERATOR",
          bridge_id: "bridge-a",
          condition: "gt",
          threshold_pct: 90,
          is_active: true,
          last_triggered_at: null,
          created_at: new Date("2026-01-01T00:00:00Z"),
        },
        {
          id: "alert-lte",
          owner_address: "GOWNER",
          operator_address: "GOPERATOR",
          bridge_id: "bridge-a",
          condition: "lte",
          threshold_pct: 50,
          is_active: true,
          last_triggered_at: null,
          created_at: new Date("2026-01-01T00:00:00Z"),
        },
        {
          id: "alert-lt",
          owner_address: "GOWNER",
          operator_address: "GOPERATOR",
          bridge_id: "bridge-a",
          condition: "lt",
          threshold_pct: 100,
          is_active: true,
          last_triggered_at: null,
          created_at: new Date("2026-01-01T00:00:00Z"),
        },
      ];
      const h = useBehavior({
        operator_capacity_snapshots: { insert: (row) => snapshotRow(row) },
        operator_capacity_alerts: { select: () => alerts },
      });

      await service.recordSnapshot("GOPERATOR", "bridge-a", 100, 90);

      expect(h.updates.map((u) => u.changes)).toEqual([
        { last_triggered_at: expect.any(Date) },
        { last_triggered_at: expect.any(Date) },
      ]);
      expect(mocks.logger.warn).toHaveBeenCalledWith(
        { operatorAddress: "GOPERATOR", bridgeId: "bridge-a", utilizationPct: 90, alertId: "alert-gte" },
        "Capacity alert triggered"
      );
      expect(mocks.logger.warn).toHaveBeenCalledWith(
        expect.objectContaining({ alertId: "alert-lt" }),
        "Capacity alert triggered"
      );
    });

    it("ignores inactive alerts even when their threshold is breached", async () => {
      const h = useBehavior({
        operator_capacity_snapshots: { insert: (row) => snapshotRow(row) },
        operator_capacity_alerts: {
          select: () => [
            {
              id: "alert-inactive",
              owner_address: "GOWNER",
              operator_address: "GOPERATOR",
              bridge_id: "bridge-a",
              condition: "gte",
              threshold_pct: 10,
              is_active: false,
              last_triggered_at: null,
              created_at: new Date("2026-01-01T00:00:00Z"),
            },
          ],
        },
      });

      await service.recordSnapshot("GOPERATOR", "bridge-a", 100, 95);

      expect(h.updates).toEqual([]);
      expect(mocks.logger.warn).not.toHaveBeenCalled();
      expect(h.queries.find((q) => q.table === "operator_capacity_alerts")?.rowFilters).toContainEqual({
        is_active: true,
      });
    });
  });

  describe("getSnapshots", () => {
    it("returns mapped snapshots with the unpaginated total", async () => {
      const rows = [
        snapshotRow({ id: "snap-2", snapshot_at: new Date("2026-06-02T12:00:00Z") }),
        snapshotRow({ id: "snap-1", snapshot_at: new Date("2026-06-01T12:00:00Z") }),
      ];
      const h = useBehavior({ operator_capacity_snapshots: { select: () => rows } });

      const result = await service.getSnapshots("GOPERATOR", "bridge-a", 1, 0);

      expect(result.total).toBe(2);
      expect(result.snapshots).toHaveLength(1);
      expect(result.snapshots[0]).toMatchObject({ id: "snap-2", operatorAddress: "GOPERATOR" });
      expect(h.queries.find((q) => q.table === "operator_capacity_snapshots")?.filters).toEqual([
        ["operator_address", "GOPERATOR"],
        ["bridge_id", "bridge-a"],
      ]);
    });

    it("returns an empty page for an operator with no capacity data", async () => {
      useBehavior({ operator_capacity_snapshots: { select: () => [] } });

      const result = await service.getSnapshots();

      expect(result).toEqual({ snapshots: [], total: 0 });
    });
  });

  describe("getLatestSnapshot", () => {
    it("returns the most recent snapshot for the operator and bridge", async () => {
      useBehavior({
        operator_capacity_snapshots: {
          select: () => [snapshotRow({ id: "snap-latest", utilization_pct: 88, status: "high" })],
        },
      });

      const snapshot = await service.getLatestSnapshot("GOPERATOR", "bridge-a");

      expect(snapshot).toMatchObject({ id: "snap-latest", utilizationPct: 88, status: "high" });
    });

    it("returns null when the operator has never reported", async () => {
      useBehavior({ operator_capacity_snapshots: { select: () => [] } });

      await expect(service.getLatestSnapshot("GHOST", "bridge-a")).resolves.toBeNull();
    });
  });

  describe("getOperatorSummary", () => {
    it("aggregates only the latest snapshot per bridge across the roster", async () => {
      const rows = [
        snapshotRow({
          id: "a-new",
          bridge_id: "bridge-a",
          max_capacity: 200,
          current_utilization: 160,
          utilization_pct: 80,
          status: "high",
          snapshot_at: new Date("2026-06-03T12:00:00Z"),
        }),
        snapshotRow({
          id: "a-old",
          bridge_id: "bridge-a",
          max_capacity: 50,
          current_utilization: 10,
          utilization_pct: 20,
          status: "normal",
          snapshot_at: new Date("2026-06-01T12:00:00Z"),
        }),
        snapshotRow({
          id: "b-new",
          bridge_id: "bridge-b",
          max_capacity: 100,
          current_utilization: 95,
          utilization_pct: 95,
          status: "critical",
          snapshot_at: new Date("2026-06-02T12:00:00Z"),
        }),
      ];
      useBehavior({ operator_capacity_snapshots: { select: () => rows } });

      const summary = await service.getOperatorSummary("GOPERATOR");

      expect(summary).toEqual({
        totalBridges: 2,
        avgUtilization: 87.5,
        criticalBridges: 1,
        totalCapacity: 300,
        totalUtilization: 255,
      });
    });

    it("returns zeroed metrics for an operator with no bridges", async () => {
      useBehavior({ operator_capacity_snapshots: { select: () => [] } });

      const summary = await service.getOperatorSummary("GEMPTY");

      expect(summary).toEqual({
        totalBridges: 0,
        avgUtilization: 0,
        criticalBridges: 0,
        totalCapacity: 0,
        totalUtilization: 0,
      });
    });
  });

  describe("alert management", () => {
    it("creates a capacity alert and maps the stored row", async () => {
      const h = useBehavior({
        operator_capacity_alerts: {
          insert: (row) => ({
            id: "alert-1",
            is_active: true,
            last_triggered_at: null,
            created_at: new Date("2026-06-01T00:00:00Z"),
            ...row,
          }),
        },
      });

      const alert = await service.createAlert("GOWNER", "GOPERATOR", "bridge-a", "gte", 85);

      expect(h.inserts[0]).toMatchObject({
        table: "operator_capacity_alerts",
        row: {
          owner_address: "GOWNER",
          operator_address: "GOPERATOR",
          bridge_id: "bridge-a",
          condition: "gte",
          threshold_pct: 85,
        },
      });
      expect(alert).toMatchObject({
        id: "alert-1",
        ownerAddress: "GOWNER",
        operatorAddress: "GOPERATOR",
        condition: "gte",
        thresholdPct: 85,
        isActive: true,
        lastTriggeredAt: null,
      });
    });

    it("lists an owner's alerts newest first", async () => {
      const h = useBehavior({
        operator_capacity_alerts: {
          select: () => [
            {
              id: "alert-2",
              owner_address: "GOWNER",
              operator_address: "GOPERATOR",
              bridge_id: "bridge-a",
              condition: "lte",
              threshold_pct: 20,
              is_active: true,
              last_triggered_at: new Date("2026-06-01T00:00:00Z"),
              created_at: new Date("2026-06-02T00:00:00Z"),
            },
          ],
        },
      });

      const alerts = await service.listAlerts("GOWNER");

      expect(alerts).toHaveLength(1);
      expect(alerts[0]).toMatchObject({
        id: "alert-2",
        thresholdPct: 20,
        lastTriggeredAt: expect.any(Date),
      });
      expect(h.queries.find((q) => q.table === "operator_capacity_alerts")?.filters).toEqual([
        ["owner_address", "GOWNER"],
      ]);
    });
  });
});
