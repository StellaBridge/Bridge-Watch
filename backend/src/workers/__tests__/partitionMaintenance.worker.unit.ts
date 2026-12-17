import { describe, it, expect, vi, beforeEach } from "vitest";

const mockQuery = vi.fn();

vi.mock("../../database/connection.js", () => ({
  getDatabase: () => ({ query: mockQuery }),
}));

vi.mock("../../utils/logger.js", () => ({
  logger: { info: vi.fn(), debug: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { ensureAuditLogPartitions, getAuditLogPartitionNames } from "../partitionMaintenance.worker.js";

describe("partitionMaintenance.worker", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("computes current and future monthly partitions (3 months ahead)", () => {
    const names = getAuditLogPartitionNames(new Date("2026-03-15T12:00:00Z"), 3);
    expect(names).toEqual([
      "audit_logs_2026_03",
      "audit_logs_2026_04",
      "audit_logs_2026_05",
      "audit_logs_2026_06",
    ]);
  });

  it("creates missing partitions idempotently and skips existing ones", async () => {
    mockQuery
      // exists check for 2026-03
      .mockResolvedValueOnce({ rowCount: 1 })
      // exists check for 2026-04
      .mockResolvedValueOnce({ rowCount: 0 })
      // create table 2026-04
      .mockResolvedValueOnce({ rowCount: 0 })
      // 4 indexes for 2026-04
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rowCount: 0 })
      .mockResolvedValueOnce({ rowCount: 0 });

    const result = await ensureAuditLogPartitions(new Date("2026-03-01T00:00:00Z"), 1);

    expect(result).toEqual({
      created: ["audit_logs_2026_04"],
      existing: ["audit_logs_2026_03"],
    });

    const sql = mockQuery.mock.calls.map((c) => String(c[0]));
    expect(sql.some((s) => s.includes("CREATE TABLE IF NOT EXISTS audit_logs_2026_04"))).toBe(true);
    expect(sql.some((s) => s.includes("CREATE INDEX IF NOT EXISTS audit_logs_2026_04_created_at_idx"))).toBe(true);
    expect(sql.some((s) => s.includes("CREATE TABLE IF NOT EXISTS audit_logs_2026_03"))).toBe(false);
  });
});
