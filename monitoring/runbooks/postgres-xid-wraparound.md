# PostgreSQL Transaction ID (XID) Wraparound Runbook

Alert: `PostgresTransactionIdWraparoundRisk`.

- `warning` fires when `datfrozenxid` age is above 500 million transactions.
- `critical` fires when `datfrozenxid` age is above 1 billion transactions.

PostgreSQL stops accepting writes when the XID age approaches the 2-billion
wraparound ceiling. The goal is to freeze old tuples and lower the age before
that point.

## Verify the condition

```sql
SELECT datname,
       age(datfrozenxid) AS xid_age,
       round(100.0 * age(datfrozenxid) / 2147483648, 2) AS pct_to_wraparound
FROM pg_database
ORDER BY xid_age DESC;
```

Check autovacuum settings and recent activity:

```sql
SHOW autovacuum;
SHOW autovacuum_max_workers;
SHOW autovacuum_freeze_max_age;
SHOW autovacuum_multixact_freeze_max_age;

SELECT relname, relfrozenxid, age(relfrozenxid) AS age
FROM pg_class
WHERE relkind = 'r'
ORDER BY age DESC
LIMIT 20;
```

Prometheus condition:

```promql
pg_database_xid_age > 500000000
pg_database_xid_age > 1000000000
```

## Immediate mitigation

1. Do not let long-running transactions, replication slots, prepared
   transactions, or idle sessions hold back the oldest XID:

   ```sql
   SELECT pid, state, backend_xid, backend_xmin, query_start, query
   FROM pg_stat_activity
   WHERE backend_xid IS NOT NULL OR backend_xmin IS NOT NULL
   ORDER BY age(backend_xmin) DESC NULLS LAST;

   SELECT slot_name, active, restart_lsn
   FROM pg_replication_slots
   WHERE active = false;

   SELECT gid, prepared, owner, database
   FROM pg_prepared_xacts;
   ```

   Cancel or terminate blocking sessions, and drop stale inactive replication
   slots only after confirming they are unused. Roll back abandoned prepared
   transactions with `ROLLBACK PREPARED '<gid>';`.

2. Lower the freeze age thresholds temporarily so autovacuum works harder.
   These settings can be changed online for the current session or cluster:

   ```sql
   ALTER SYSTEM SET autovacuum_freeze_max_age = '200000000';
   ALTER SYSTEM SET autovacuum_multixact_freeze_max_age = '200000000';
   ALTER SYSTEM SET autovacuum_vacuum_cost_limit = 2000;
   SELECT pg_reload_conf();
   ```

   `autovacuum_freeze_max_age` cannot be set below 200 million; use
   `200000000` when lowering it from the default.

3. Run an emergency autovacuum (`VACUUM FREEZE`) on the tables with the
   highest XID age. This does not block reads and writes, but it can be slow.
   Prefer the oldest tables first and monitor progress:

   ```sql
   VACUUM (FREEZE, VERBOSE, ANALYZE) public.bridge_events;
   VACUUM (FREEZE, VERBOSE, ANALYZE) public.bridge_transactions;
   VACUUM (FREEZE, VERBOSE, ANALYZE) public.verification_results;
   VACUUM (FREEZE, VERBOSE, ANALYZE) public.alert_events;
   VACUUM (FREEZE, VERBOSE, ANALYZE) public.liquidity_snapshots;
   ```

   For a whole database when time is short:

   ```bash
   docker compose exec -T postgres psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" \
     -c "VACUUM (FREEZE, VERBOSE, ANALYZE);"
   ```

   If the age is above 1.5 billion and writes are already failing, schedule a
   maintenance window for `vacuumdb --all --freeze --verbose` or a single-user
   `VACUUM FREEZE` after stopping writers. A single-user session is the last
   resort when autovacuum cannot keep up.

4. Confirm autovacuum is running and the background workers are not stuck:

   ```sql
   SELECT pid, datname, relid::regclass AS table_name, phase, heap_blks_total, heap_blks_scanned
   FROM pg_stat_progress_vacuum;

   SELECT schemaname, relname, last_autovacuum, autovacuum_count
   FROM pg_stat_user_tables
   ORDER BY last_autovacuum NULLS FIRST
   LIMIT 20;
   ```

## Verification

The alert is resolved when `pg_database_xid_age` stays below 500 million and
`age(datfrozenxid)` is decreasing on the affected databases. Re-check:

```sql
SELECT datname, age(datfrozenxid) AS xid_age
FROM pg_database
ORDER BY xid_age DESC;
```

Restore any temporary `ALTER SYSTEM` changes once the XID age is safely below
the warning threshold, then reload the configuration:

```sql
ALTER SYSTEM RESET autovacuum_freeze_max_age;
ALTER SYSTEM RESET autovacuum_multixact_freeze_max_age;
ALTER SYSTEM RESET autovacuum_vacuum_cost_limit;
SELECT pg_reload_conf();
```

## Rollback criteria

Pause or cancel `VACUUM FREEZE` if disk space drops below 10% (see
`database-disk-full.md`), replication lag grows beyond the allowed threshold,
or latency exceeds the service SLO. Do not run `VACUUM FULL` on a table during
this mitigation: it takes an exclusive lock and needs extra disk space. Escalate
to the database on-call if the XID age keeps rising after freezing the oldest
tables.
