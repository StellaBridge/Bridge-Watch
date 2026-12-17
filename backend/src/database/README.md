# Database notes

## Foreign key indexes
PostgreSQL does not automatically index foreign key columns. Before adding or relying on cascading deletes in high-throughput tables (`transactions`, `alerts`, etc.), ensure every FK column has a supporting index to avoid sequential scans and table-level lock contention.

Use:
- `npx tsx scripts/check-foreign-key-indexes.ts` to detect missing FK indexes and print `CREATE INDEX CONCURRENTLY` statements.
- Add the generated index statements to a migration (or run during a maintenance window) and keep this check green in CI.

## Audit log partitions
`audit_logs` is partitioned by month. The worker `backend/src/workers/partitionMaintenance.worker.ts` pre-creates partitions 3 months ahead (idempotent) and is scheduled weekly via BullMQ.
