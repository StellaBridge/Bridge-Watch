# Database Schema — ER Diagram

## Entity Relationship Diagram

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        STELLAR BRIDGE WATCH — DATABASE                      │
│                    PostgreSQL 15+ with TimescaleDB extension                │
└─────────────────────────────────────────────────────────────────────────────┘

REGULAR TABLES
══════════════

┌──────────────────┐         ┌──────────────────────┐
│     assets       │         │       bridges         │
├──────────────────┤         ├──────────────────────┤
│ id (PK, UUID)    │         │ id (PK, UUID)         │
│ symbol (UNIQUE)  │         │ name (UNIQUE)         │
│ name             │         │ source_chain          │
│ issuer           │         │ status                │
│ asset_type       │         │ total_value_locked    │
│ bridge_provider  │         │ supply_on_stellar     │
│ source_chain     │         │ supply_on_source      │
│ is_active        │         │ is_active             │
│ created_at       │         │ created_at            │
│ updated_at       │         │ updated_at            │
└──────────────────┘         └──────────┬───────────┘
                                        │ 1
                                        │
                                        │ N
                             ┌──────────▼───────────┐
                             │  bridge_volume_stats  │
                             ├──────────────────────┤
                             │ id (PK, UUID)         │
                             │ stat_date             │
                             │ bridge_name (FK)      │
                             │ symbol                │
                             │ inflow_amount         │
                             │ outflow_amount        │
                             │ net_flow              │
                             │ tx_count              │
                             │ avg_tx_size           │
                             └──────────────────────┘

┌──────────────────────┐         ┌──────────────────────────┐
│   bridge_operators   │         │    reserve_commitments   │
├──────────────────────┤         ├──────────────────────────┤
│ id (PK, UUID)        │ 1     N │ id (PK, UUID)            │
│ bridge_id (UNIQUE)   ├─────────► bridge_id (FK)           │
│ operator_address     │         │ sequence                 │
│ provider_name        │         │ merkle_root              │
│ asset_code           │         │ total_reserves           │
│ source_chain         │         │ committed_at             │
│ stake                │         │ committed_ledger         │
│ is_active            │         │ status                   │
│ slash_count          │         │ challenger_address       │
│ contract_address     │         │ tx_hash                  │
└──────────┬───────────┘         │ reserve_leaves (JSONB)   │
           │ 1                   └──────────────────────────┘
           │
           │ N
┌──────────▼───────────────────┐
│    verification_results      │  ← HYPERTABLE (partitioned by verified_at)
├──────────────────────────────┤
│ verified_at (partition key)  │
│ id (UUID)                    │
│ bridge_id (FK)               │
│ sequence                     │
│ leaf_hash                    │
│ leaf_index                   │
│ is_valid                     │
│ proof_depth                  │
│ metadata (JSONB)             │
│ job_id                       │
└──────────────────────────────┘

┌──────────────────────┐         ┌──────────────────────┐
│     alert_rules      │         │    alert_events      │  ← HYPERTABLE
├──────────────────────┤         ├──────────────────────┤
│ id (PK, UUID)        │ 1     N │ time (partition key) │
│ owner_address        ├─────────► rule_id (FK)         │
│ name                 │         │ asset_code           │
│ asset_code           │         │ alert_type           │
│ conditions (JSONB)   │         │ priority             │
│ condition_op         │         │ triggered_value      │
│ priority             │         │ threshold            │
│ cooldown_seconds     │         │ metric               │
│ is_active            │         │ webhook_delivered    │
│ webhook_url          │         │ webhook_attempts     │
│ on_chain_rule_id     │         │ on_chain_event_id    │
│ last_triggered_at    │         └──────────────────────┘
└──────────────────────┘

CIRCUIT BREAKER SUBSYSTEM
══════════════════════════

┌──────────────────────────┐
│  circuit_breaker_configs │
├──────────────────────────┤
│ id (PK, SERIAL)          │
│ alert_type (UNIQUE)      │
│ threshold                │
│ pause_level              │
│ cooldown_period          │
│ last_trigger             │
│ enabled                  │
└──────────────────────────┘

┌──────────────────────────┐         ┌──────────────────────────────────┐
│  circuit_breaker_pauses  │         │  circuit_breaker_recovery_reqs   │
├──────────────────────────┤         ├──────────────────────────────────┤
│ pause_id (PK)            │ 1     N │ id (PK, SERIAL)                  │
│ pause_scope              ├─────────► pause_id (FK)                    │
│ identifier               │         │ requested_by                     │
│ pause_level              │         │ timestamp                        │
│ triggered_by             │         │ approvals                        │
│ trigger_reason           │         │ threshold                        │
│ timestamp                │         │ status                           │
│ recovery_deadline        │         └──────────────────────────────────┘
│ guardian_approvals       │
│ guardian_threshold       │
│ status                   │
└──────────────────────────┘

┌──────────────────────────┐         ┌──────────────────────────┐
│ circuit_breaker_triggers │         │ circuit_breaker_whitelist│
├──────────────────────────┤         ├──────────────────────────┤
│ id (PK, TEXT)            │         │ id (PK, SERIAL)          │
│ alert_id                 │         │ type                     │
│ alert_type               │         │ value                    │
│ asset_code               │         │ added_by                 │
│ bridge_id                │         │ added_at                 │
│ severity                 │         └──────────────────────────┘
│ value / threshold        │
│ pause_scope / level      │
│ reason                   │
│ triggered_at             │
│ status                   │
│ resolved_at              │
└──────────────────────────┘

TIMESCALEDB HYPERTABLES (time-series)
══════════════════════════════════════

┌──────────────────────┐   ┌──────────────────────┐   ┌──────────────────────┐
│       prices         │   │    health_scores      │   │ liquidity_snapshots  │
├──────────────────────┤   ├──────────────────────┤   ├──────────────────────┤
│ time ◄── partition   │   │ time ◄── partition    │   │ time ◄── partition   │
│ symbol               │   │ symbol                │   │ symbol               │
│ source               │   │ overall_score         │   │ dex                  │
│ price (DECIMAL 20,8) │   │ liquidity_depth_score │   │ base_asset           │
│ volume_24h           │   │ price_stability_score │   │ quote_asset          │
└──────────────────────┘   │ bridge_uptime_score   │   │ tvl_usd              │
  Retention: 90 days       │ reserve_backing_score │   │ volume_24h_usd       │
                           │ volume_trend_score    │   │ bid_depth / ask_depth│
                           └──────────────────────┘   │ spread_pct           │
                             Retention: 90 days        └──────────────────────┘
                                                         Retention: 90 days
```

## Migration Order

| File | Description |
|------|-------------|
| `001_initial_schema.ts` | Core tables: assets, bridges, prices, health_scores (hypertables) |
| `002_reserve_verification.ts` | bridge_operators, reserve_commitments, verification_results (hypertable) |
| `003_alert_system.ts` | alert_rules, alert_events (hypertable) |
| `004_circuit_breaker.ts` | Circuit breaker triggers, pauses, recovery, whitelist, configs |
| `005_liquidity_snapshots.ts` | liquidity_snapshots (hypertable), bridge_volume_stats |
| `006_retention_policies.ts` | TimescaleDB 90-day retention policies on all hypertables |
| `20261220000001_continuous_aggregate_compression_policy.ts` | TimescaleDB 7-day compression policies on continuous aggregates (`bridge_volume_hourly`, `asset_liquidity_hourly`, and other aggregate views) |

## Key Design Decisions

- **TimescaleDB hypertables** for all time-series data (prices, health_scores, liquidity_snapshots, alert_events, verification_results) — enables efficient time-range queries and automatic data lifecycle management.
- **DECIMAL precision**: prices use `DECIMAL(20,8)`, TVL/volume use `DECIMAL(30,8)` to handle large supply values without floating-point errors.
- **JSONB** for flexible fields: alert conditions, reserve leaves, verification metadata.
- **Soft delete** via `is_active` on assets, bridges, bridge_operators, alert_rules.
- **Audit fields** (`created_at`, `updated_at`) on all regular tables.
- **Retention policies** keep 90 days of raw time-series data; aggregated stats (bridge_volume_stats) are retained indefinitely.
- **ON CONFLICT DO NOTHING** in seeds makes them idempotent and safe to re-run.

## TimescaleDB Compression Policies

Continuous aggregate views (`bridge_volume_hourly`, `asset_liquidity_hourly`,
`bridge_hourly_volume_rollup`, `liquidity_hourly`, `liquidity_daily`,
`prices_hourly`, `prices_daily`, `health_scores_hourly`, `health_scores_daily`,
`alert_events_hourly`, and `verification_results_hourly`) are configured for
columnar compression by migration
`20261220000001_continuous_aggregate_compression_policy.ts`.

Settings applied to each existing continuous aggregate view:

- `timescaledb.compress = true`
- `timescaledb.compress_segmentby` set per view (for example `bridge_id` for
  `bridge_volume_hourly`, `asset_code` for `asset_liquidity_hourly`)
- `compress_after => INTERVAL '7 days'` via `add_compression_policy`

The compression policy runs automatically through the TimescaleDB background
worker. Chunks older than 7 days are compressed; newer chunks stay uncompressed
so recent refreshes remain fast.

Check that the compression jobs are registered and running:

```sql
SELECT job_id, hypertable_name, proc_name, schedule_interval, config
FROM timescaledb_information.jobs
WHERE proc_name = 'policy_compression'
  AND hypertable_name IN ('bridge_volume_hourly', 'asset_liquidity_hourly');

SELECT job_id, last_run_status, last_successful_finish, next_start
FROM timescaledb_information.job_stats
WHERE job_id IN (
  SELECT job_id FROM timescaledb_information.jobs
  WHERE proc_name = 'policy_compression'
);
```

Inspect compression on chunks and compare query plans on old (compressed)
chunks:

```sql
SELECT chunk_name, is_compressed, compression_status
FROM timescaledb_information.chunks
WHERE hypertable_name = 'bridge_volume_hourly'
ORDER BY range_start DESC;

EXPLAIN (ANALYZE, BUFFERS)
SELECT bridge_id, bucket, total_volume
FROM bridge_volume_hourly
WHERE bucket >= NOW() - INTERVAL '30 days'
ORDER BY bucket DESC
LIMIT 100;
```

To roll back compression, run `remove_compression_policy('<view>', if_exists => TRUE)`
and `ALTER MATERIALIZED VIEW <view> SET (timescaledb.compress = false)` (the
migration's `down` function does this for every target view).
