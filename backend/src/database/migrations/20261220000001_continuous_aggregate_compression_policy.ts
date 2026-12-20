import type { Knex } from "knex";

/**
 * TimescaleDB compression policy for historical continuous aggregate chunks (issue #1810).
 *
 * Continuous aggregates such as `bridge_volume_hourly` and `asset_liquidity_hourly`
 * grow with every refresh window. This migration enables TimescaleDB columnar
 * compression on the continuous aggregate materialized views and adds a
 * compression policy with `compress_after => INTERVAL '7 days'`. Chunks older
 * than 7 days are compressed by the TimescaleDB background worker, which cuts
 * storage use and speeds up analytical scans over historical periods.
 *
 * Scope note: the repository also defines other continuous aggregates
 * (`bridge_hourly_volume_rollup`, `liquidity_hourly`, `liquidity_daily`,
 * `prices_hourly`, `prices_daily`, `health_scores_hourly`,
 * `health_scores_daily`, `alert_events_hourly`, `verification_results_hourly`).
 * They are covered with the same 7-day policy where they exist.
 *
 * Every TimescaleDB call is guarded: without the extension, or when a view is
 * not present, the migration is a no-op and succeeds.
 */

export const config = { transaction: false };

const COMPRESSION_TARGETS: Array<{ view: string; segmentby: string }> = [
  { view: "bridge_volume_hourly", segmentby: "bridge_id" },
  { view: "asset_liquidity_hourly", segmentby: "asset_code" },
  { view: "bridge_hourly_volume_rollup", segmentby: "bridge_id" },
  { view: "liquidity_hourly", segmentby: "symbol,dex" },
  { view: "liquidity_daily", segmentby: "symbol" },
  { view: "prices_hourly", segmentby: "symbol" },
  { view: "prices_daily", segmentby: "symbol" },
  { view: "health_scores_hourly", segmentby: "symbol" },
  { view: "health_scores_daily", segmentby: "symbol" },
  { view: "alert_events_hourly", segmentby: "asset_code" },
  { view: "verification_results_hourly", segmentby: "bridge_id" },
];

async function hasTimescaleDb(knex: Knex): Promise<boolean> {
  try {
    const result = await knex.raw(
      `SELECT 1 FROM pg_extension WHERE extname = 'timescaledb' LIMIT 1;`
    );
    return (result.rows?.length ?? 0) > 0;
  } catch {
    return false;
  }
}

async function viewExists(knex: Knex, view: string): Promise<boolean> {
  const result = await knex.raw(
    `SELECT 1
     FROM pg_matviews
     WHERE schemaname = 'public' AND matviewname = ?
     LIMIT 1;`,
    [view]
  );
  return (result.rows?.length ?? 0) > 0;
}

export async function up(knex: Knex): Promise<void> {
  if (!(await hasTimescaleDb(knex))) {
    return;
  }

  for (const { view, segmentby } of COMPRESSION_TARGETS) {
    try {
      if (!(await viewExists(knex, view))) {
        continue;
      }
      await knex.raw(
        `ALTER MATERIALIZED VIEW ${view} SET (
           timescaledb.compress = true,
           timescaledb.compress_segmentby = '${segmentby}'
         );`
      );
      // Background worker compresses chunks older than 7 days automatically.
      await knex.raw(
        `SELECT add_compression_policy(
           '${view}',
           compress_after => INTERVAL '7 days',
           if_not_exists => TRUE
         );`
      );
    } catch {
      // TimescaleDB may be older or the view may not support compression;
      // leave this view uncompressed and continue with the others.
    }
  }
}

export async function down(knex: Knex): Promise<void> {
  if (!(await hasTimescaleDb(knex))) {
    return;
  }

  for (const { view } of COMPRESSION_TARGETS) {
    try {
      if (!(await viewExists(knex, view))) {
        continue;
      }
      await knex.raw(`SELECT remove_compression_policy('${view}', if_exists => TRUE);`);
      await knex.raw(`ALTER MATERIALIZED VIEW ${view} SET (timescaledb.compress = false);`);
    } catch {
      // TimescaleDB may not be installed or the view may be absent; nothing to undo.
    }
  }
}
