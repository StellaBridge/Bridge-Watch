import { getDatabase } from "../database/connection.js";
import { logger } from "../utils/logger.js";

export interface PartitionMaintenanceResult {
  created: string[];
  existing: string[];
}

function monthLabel(date: Date): { year: number; month: number } {
  return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
}

function addMonthsUtc(date: Date, months: number): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1, 0, 0, 0, 0));
}

export function getAuditLogPartitionNames(referenceDate = new Date(), monthsAhead = 3): string[] {
  const names: string[] = [];
  const start = new Date(Date.UTC(referenceDate.getUTCFullYear(), referenceDate.getUTCMonth(), 1));
  for (let i = 0; i <= monthsAhead; i++) {
    const { year, month } = monthLabel(addMonthsUtc(start, i));
    names.push(`audit_logs_${year}_${String(month).padStart(2, "0")}`);
  }
  return names;
}

function partitionRangeSql(partitionName: string): { from: string; to: string } {
  const match = /^audit_logs_(\d{4})_(\d{2})$/.exec(partitionName);
  if (!match) throw new Error(`Invalid audit log partition name: ${partitionName}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const from = `${match[1]}-${match[2]}-01`;
  const toDate = addMonthsUtc(new Date(Date.UTC(year, month - 1, 1)), 1);
  const to = `${toDate.getUTCFullYear()}-${String(toDate.getUTCMonth() + 1).padStart(2, "0")}-01`;
  return { from, to };
}

export async function ensureAuditLogPartitions(
  referenceDate = new Date(),
  monthsAhead = 3,
): Promise<PartitionMaintenanceResult> {
  const db = getDatabase();
  const partitions = getAuditLogPartitionNames(referenceDate, monthsAhead);
  const created: string[] = [];
  const existing: string[] = [];

  for (const partition of partitions) {
    const { from, to } = partitionRangeSql(partition);
    const exists = await db.query(
      `SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE c.relname = $1 AND n.nspname = 'public' LIMIT 1`,
      [partition],
    );

    if ((exists.rowCount ?? 0) > 0) {
      existing.push(partition);
      continue;
    }

    // Idempotent DDL: safe if another worker created it concurrently.
    await db.query(
      `CREATE TABLE IF NOT EXISTS ${partition}
       PARTITION OF audit_logs
       FOR VALUES FROM ('${from}') TO ('${to}')`,
    );

    // Index constraints mirroring parent query patterns.
    await db.query(`CREATE INDEX IF NOT EXISTS ${partition}_created_at_idx ON ${partition} (created_at DESC)`);
    await db.query(`CREATE INDEX IF NOT EXISTS ${partition}_actor_id_idx ON ${partition} (actor_id)`);
    await db.query(`CREATE INDEX IF NOT EXISTS ${partition}_action_idx ON ${partition} (action)`);
    await db.query(`CREATE INDEX IF NOT EXISTS ${partition}_severity_idx ON ${partition} (severity)`);
    created.push(partition);
  }

  return { created, existing };
}

export async function processPartitionMaintenance(jobData: { monthsAhead?: number; referenceDate?: string } = {}): Promise<PartitionMaintenanceResult> {
  const referenceDate = jobData.referenceDate ? new Date(jobData.referenceDate) : new Date();
  const monthsAhead = jobData.monthsAhead ?? 3;
  logger.info({ referenceDate: referenceDate.toISOString(), monthsAhead }, "Running audit log partition maintenance");
  const result = await ensureAuditLogPartitions(referenceDate, monthsAhead);
  logger.info(result, "Audit log partition maintenance complete");
  return result;
}
