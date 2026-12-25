import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getDatabase: vi.fn(),
  evaluateAsset: vi.fn(),
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    fatal: vi.fn(),
    debug: vi.fn(),
  },
}));

vi.mock("../../database/connection.js", () => ({
  getDatabase: mocks.getDatabase,
}));

vi.mock("../../services/alert.service.js", () => ({
  AlertService: class {
    evaluateAsset = mocks.evaluateAsset;
  },
}));

vi.mock("../../utils/logger.js", () => ({
  logger: mocks.logger,
}));

import { config } from "../../config/index.js";
import { SchemaVerificationService } from "../../services/schemaVerification.service.js";

const CRITICAL_TABLES = [
  "prices",
  "health_scores",
  "liquidity_snapshots",
  "alert_events",
  "verification_results",
  "reconciliation_runs",
  "tracked_balances",
  "reserve_commitments",
  "bridge_operators",
];

const HYPERTABLE_TABLES = [
  "prices",
  "health_scores",
  "liquidity_snapshots",
  "alert_events",
  "verification_results",
  "reconciliation_runs",
];

interface ColumnRow {
  column_name: string;
  data_type: string;
  is_nullable: string;
  column_default?: string | null;
}

interface DbState {
  existingTables: Set<string>;
  columns: Record<string, ColumnRow[]>;
  hypertables: Set<string>;
  failOn?: (sql: string) => boolean;
  omitTableRows?: boolean;
}

function healthyState(): DbState {
  const columns: Record<string, ColumnRow[]> = {
    tracked_balances: [
      { column_name: "id", data_type: "uuid", is_nullable: "NO" },
      { column_name: "asset_code", data_type: "character varying", is_nullable: "NO" },
      { column_name: "address", data_type: "character varying", is_nullable: "NO" },
      { column_name: "chain", data_type: "character varying", is_nullable: "NO" },
      { column_name: "address_type", data_type: "character varying", is_nullable: "NO" },
      { column_name: "current_balance", data_type: "numeric", is_nullable: "NO" },
      { column_name: "previous_balance", data_type: "numeric", is_nullable: "NO" },
    ],
    reserve_commitments: [
      { column_name: "id", data_type: "uuid", is_nullable: "NO" },
      { column_name: "bridge_id", data_type: "character varying", is_nullable: "NO" },
      { column_name: "sequence", data_type: "bigint", is_nullable: "NO" },
      { column_name: "merkle_root", data_type: "character varying", is_nullable: "NO" },
      { column_name: "total_reserves", data_type: "bigint", is_nullable: "NO" },
      { column_name: "status", data_type: "character varying", is_nullable: "NO" },
    ],
    bridge_operators: [
      { column_name: "id", data_type: "uuid", is_nullable: "NO" },
      { column_name: "bridge_id", data_type: "character varying", is_nullable: "NO" },
      { column_name: "operator_address", data_type: "character varying", is_nullable: "NO" },
      { column_name: "asset_code", data_type: "character varying", is_nullable: "NO" },
      { column_name: "stake", data_type: "bigint", is_nullable: "NO" },
      { column_name: "is_active", data_type: "boolean", is_nullable: "NO" },
    ],
  };

  return {
    existingTables: new Set(CRITICAL_TABLES),
    columns,
    hypertables: new Set(HYPERTABLE_TABLES),
  };
}

function createRaw(state: DbState) {
  return vi.fn(async (sql: string, params?: unknown[]) => {
    if (state.failOn?.(sql)) {
      throw new Error(`connection refused while running: ${sql.slice(0, 48)}`);
    }
    if (sql.includes("information_schema.tables")) {
      if (state.omitTableRows) return {};
      const table = params?.[0] as string;
      return { rows: [{ exists: state.existingTables.has(table) }] };
    }
    if (sql.includes("information_schema.columns")) {
      const table = params?.[0] as string;
      return { rows: state.columns[table] ?? [] };
    }
    if (sql.includes("timescaledb_information.hypertables")) {
      const table = params?.[0] as string;
      return {
        rows: state.hypertables.has(table)
          ? [{ hypertable_name: table, partitioning_column: "time" }]
          : [],
      };
    }
    return { rows: [] };
  });
}

function installDb(state: DbState) {
  const raw = createRaw(state);
  const db = { raw };
  mocks.getDatabase.mockReturnValue(db as never);
  return { raw, db };
}

describe("SchemaVerificationService (#1900)", () => {
  let service: SchemaVerificationService;
  let exitSpy: ReturnType<typeof vi.spyOn>;
  const originalNodeEnv = config.NODE_ENV;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.evaluateAsset.mockResolvedValue([]);
    config.NODE_ENV = originalNodeEnv;
    installDb(healthyState());
    service = new SchemaVerificationService();
    exitSpy = vi.spyOn(process, "exit").mockImplementation((() => undefined) as never);
  });

  afterEach(() => {
    config.NODE_ENV = originalNodeEnv;
    exitSpy.mockRestore();
  });

  it("passes when every expected table, column and hypertable exists", async () => {
    const { passed, drifts } = await service.verifyAndReport();

    expect(passed).toBe(true);
    expect(drifts).toEqual([]);
    expect(mocks.evaluateAsset).not.toHaveBeenCalled();
    expect(mocks.logger.error).not.toHaveBeenCalled();
  });

  it("reports each missing critical table by name and fails verification", async () => {
    const state = healthyState();
    state.existingTables.delete("prices");
    state.existingTables.delete("tracked_balances");
    installDb(state);
    service = new SchemaVerificationService();

    const { passed, drifts } = await service.verifyAndReport();

    expect(passed).toBe(false);
    const missing = drifts.filter((d) => d.type === "missing_table");
    expect(missing.map((d) => d.table).sort()).toEqual(["prices", "tracked_balances"]);
    expect(missing.every((d) => d.actual === null)).toBe(true);
    expect(drifts.filter((d) => d.table === "tracked_balances" && d.type !== "missing_table")).toEqual([]);
    expect(mocks.evaluateAsset).toHaveBeenCalledWith({
      assetCode: "system",
      metrics: { schema_drift_count: 2, critical_drift_count: 2 },
    });
  });

  it("reports a specific missing column for a table that exists", async () => {
    const state = healthyState();
    state.columns.reserve_commitments = state.columns.reserve_commitments.filter(
      (c) => c.column_name !== "merkle_root"
    );
    installDb(state);
    service = new SchemaVerificationService();

    const { passed, drifts } = await service.verifyAndReport();

    expect(drifts).toContainEqual({
      table: "reserve_commitments",
      type: "missing_column",
      expected: "Column merkle_root (character varying)",
      actual: null,
    });
    expect(passed).toBe(false);
  });

  it("flags column type drift but accepts a compatible widened type", async () => {
    const state = healthyState();
    const sequence = state.columns.reserve_commitments.find((c) => c.column_name === "sequence");
    if (sequence) sequence.data_type = "integer";
    const address = state.columns.tracked_balances.find((c) => c.column_name === "address");
    if (address) address.data_type = "character varying(64)";
    installDb(state);
    service = new SchemaVerificationService();

    const { passed, drifts } = await service.verifyAndReport();

    expect(drifts).toContainEqual({
      table: "reserve_commitments",
      type: "type_mismatch",
      expected: "sequence: bigint",
      actual: "sequence: integer",
    });
    expect(drifts.some((d) => d.table === "tracked_balances" && d.type === "type_mismatch")).toBe(false);
    expect(passed).toBe(true);
    expect(mocks.evaluateAsset).toHaveBeenCalledWith({
      assetCode: "system",
      metrics: { schema_drift_count: 1, critical_drift_count: 0 },
    });
  });

  it("flags nullability drift only when the column differs from the expectation", async () => {
    const state = healthyState();
    const id = state.columns.tracked_balances.find((c) => c.column_name === "id");
    if (id) id.is_nullable = "YES";
    installDb(state);
    service = new SchemaVerificationService();

    const { passed, drifts } = await service.verifyAndReport();

    expect(drifts).toContainEqual({
      table: "tracked_balances",
      type: "nullable_mismatch",
      expected: "id: nullable=false",
      actual: "id: nullable=true",
    });
    expect(drifts.filter((d) => d.type === "nullable_mismatch")).toHaveLength(1);
    expect(passed).toBe(true);
  });

  it("reports a non-hypertable critical table without failing verification", async () => {
    const state = healthyState();
    state.hypertables.delete("prices");
    installDb(state);
    service = new SchemaVerificationService();

    const { passed, drifts } = await service.verifyAndReport();

    expect(drifts).toContainEqual({
      table: "prices",
      type: "missing_index",
      expected: "TimescaleDB hypertable on prices (time column: time)",
      actual: "Not a hypertable",
    });
    expect(passed).toBe(true);
  });

  it("treats a database connection error during table lookup as missing tables with diagnostics", async () => {
    const state = healthyState();
    state.failOn = (sql) => sql.includes("information_schema.tables");
    installDb(state);
    service = new SchemaVerificationService();

    const { passed, drifts } = await service.verifyAndReport();

    expect(passed).toBe(false);
    expect(drifts.filter((d) => d.type === "missing_table")).toHaveLength(CRITICAL_TABLES.length);
    expect(mocks.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ driftCount: CRITICAL_TABLES.length, criticalCount: CRITICAL_TABLES.length }),
      "Schema drift detected"
    );
    for (const table of CRITICAL_TABLES) {
      expect(
        mocks.logger.error.mock.calls.some(
          (call) => (call[0] as { table?: string })?.table === table && call[1] === "Schema drift detail"
        )
      ).toBe(true);
    }
  });

  it("keeps verification resilient when the column query itself fails", async () => {
    const state = healthyState();
    state.failOn = (sql) => sql.includes("information_schema.columns");
    installDb(state);
    service = new SchemaVerificationService();

    const { passed, drifts } = await service.verifyAndReport();

    expect(drifts.filter((d) => d.type === "missing_column")).toEqual([]);
    expect(passed).toBe(true);
    expect(mocks.logger.error).toHaveBeenCalledWith(
      { table: "tracked_balances", err: expect.any(Error) },
      "Failed to verify columns for table"
    );
  });

  it("keeps verification resilient when the hypertable lookup fails", async () => {
    const state = healthyState();
    state.failOn = (sql) => sql.includes("timescaledb_information.hypertables");
    installDb(state);
    service = new SchemaVerificationService();

    const { passed, drifts } = await service.verifyAndReport();

    expect(drifts.filter((d) => d.type === "missing_index")).toEqual([]);
    expect(passed).toBe(true);
    expect(mocks.logger.warn).toHaveBeenCalledWith({ table: "prices" }, "Cannot verify hypertable status — TimescaleDB extension may not be available");
  });

  it("returns no rows from information_schema without crashing", async () => {
    const state = healthyState();
    state.omitTableRows = true;
    installDb(state);
    service = new SchemaVerificationService();

    const { passed, drifts } = await service.verifyAndReport();

    expect(passed).toBe(false);
    expect(drifts).toHaveLength(CRITICAL_TABLES.length);
  });

  it("reports drift and survives a failing alert dispatch", async () => {
    const state = healthyState();
    state.existingTables.delete("alert_events");
    installDb(state);
    service = new SchemaVerificationService();
    mocks.evaluateAsset.mockRejectedValue(new Error("alert backend unreachable"));

    const { passed } = await service.verifyAndReport();

    expect(passed).toBe(false);
    expect(mocks.logger.warn).toHaveBeenCalledWith(
      { err: expect.any(Error) },
      "Failed to trigger schema drift alert"
    );
  });

  describe("enforceStartupGuard", () => {
    it("does not exit when verification passes", async () => {
      await service.enforceStartupGuard();

      expect(exitSpy).not.toHaveBeenCalled();
      expect(mocks.logger.warn).not.toHaveBeenCalled();
    });

    it("bypasses the guard outside production when drift is detected", async () => {
      config.NODE_ENV = "test";
      const state = healthyState();
      state.existingTables.delete("prices");
      installDb(state);
      service = new SchemaVerificationService();

      await service.enforceStartupGuard();

      expect(exitSpy).not.toHaveBeenCalled();
      expect(mocks.logger.warn).toHaveBeenCalledWith(
        { driftCount: 1 },
        "Schema drift detected but startup guard bypassed (non-production environment)"
      );
    });

    it("aborts startup in production when a critical table is missing", async () => {
      config.NODE_ENV = "production";
      const state = healthyState();
      state.existingTables.delete("prices");
      installDb(state);
      service = new SchemaVerificationService();

      await service.enforceStartupGuard();

      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(mocks.logger.fatal).toHaveBeenCalledWith(
        { criticalTables: ["prices"] },
        "FATAL: Critical TimescaleDB hypertables missing — aborting startup"
      );
    });

    it("stays silent in production when drift is non-critical", async () => {
      config.NODE_ENV = "production";
      const state = healthyState();
      state.hypertables.delete("prices");
      installDb(state);
      service = new SchemaVerificationService();

      await service.enforceStartupGuard();

      expect(exitSpy).not.toHaveBeenCalled();
      expect(mocks.logger.warn).not.toHaveBeenCalled();
    });

    it("logs a fatal startup guard message in production when tables are missing", async () => {
      config.NODE_ENV = "production";
      const state = healthyState();
      state.failOn = (sql) => sql.includes("information_schema.tables");
      installDb(state);
      service = new SchemaVerificationService();

      await service.verifyAndReport();

      expect(mocks.logger.fatal).toHaveBeenCalledWith(
        expect.objectContaining({ criticalCount: CRITICAL_TABLES.length }),
        "Critical schema drift detected in production — enforcing startup guard"
      );
    });
  });
});
