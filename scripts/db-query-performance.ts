/**
 * Query pg_stat_statements to find slow and resource-heavy queries (issue #1809).
 *
 * Usage:
 *   npm run db:perf
 *   npm run db:perf -- --json                        # JSON to stdout
 *   npm run db:perf -- --json=query-report.json      # JSON file export
 *   npm run db:perf -- --limit=20
 *
 * Connection settings use the same env vars as the backend: DB_HOST, DB_PORT,
 * DB_NAME, DB_USER, DB_PASSWORD, or DATABASE_URL.
 */

import pg from "pg";
import { writeFileSync } from "node:fs";

const { Pool } = pg;

const DEFAULT_LIMIT = 20;
const LOW_BUFFER_HIT_RATIO_PERCENT = 95;

type RawRow = {
  queryid: string | null;
  query: string;
  calls: string | number;
  total_exec_time: string | number;
  mean_exec_time: string | number;
  shared_blks_hit: string | number;
  shared_blks_read: string | number;
  buffer_hit_ratio: string | number;
};

type PerfRow = {
  rank: number;
  queryid: string | null;
  query: string;
  calls: number;
  totalExecTimeMs: number;
  meanExecTimeMs: number;
  sharedBlocksHit: number;
  sharedBlocksRead: number;
  bufferHitRatioPercent: number;
  lowBufferHitRatio: boolean;
};

type Report = {
  generatedAt: string;
  limit: number;
  lowBufferHitRatioThresholdPercent: number;
  byTotalExecutionTime: PerfRow[];
  byMeanLatency: PerfRow[];
  byCalls: PerfRow[];
};

type Options = {
  limit: number;
  jsonStdout: boolean;
  jsonFile: string | null;
};

function parseArgs(argv: string[]): Options {
  const options: Options = {
    limit: DEFAULT_LIMIT,
    jsonStdout: false,
    jsonFile: null,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];

    if (arg === "--json") {
      const next = argv[i + 1];
      if (next && !next.startsWith("-")) {
        options.jsonFile = next;
        i += 1;
      } else {
        options.jsonStdout = true;
      }
    } else if (arg.startsWith("--json=")) {
      const value = arg.slice("--json=".length);
      if (value) options.jsonFile = value;
      else options.jsonStdout = true;
    } else if (arg.startsWith("--limit=")) {
      const parsed = Number.parseInt(arg.slice("--limit=".length), 10);
      if (Number.isFinite(parsed) && parsed > 0) options.limit = parsed;
    } else if (arg === "--limit") {
      const parsed = Number.parseInt(argv[i + 1] ?? "", 10);
      if (Number.isFinite(parsed) && parsed > 0) {
        options.limit = parsed;
        i += 1;
      }
    }
  }

  return options;
}

const BASE_QUERY = `
  SELECT
    queryid::text AS queryid,
    query,
    calls,
    total_exec_time,
    mean_exec_time,
    shared_blks_hit,
    shared_blks_read,
    CASE
      WHEN (shared_blks_hit + shared_blks_read) = 0 THEN 100
      ELSE ROUND(100.0 * shared_blks_hit / (shared_blks_hit + shared_blks_read), 2)
    END AS buffer_hit_ratio
  FROM pg_stat_statements
  WHERE query NOT ILIKE '%pg_stat_statements%'
`;

const ORDER_QUERIES: Record<keyof Pick<Report, "byTotalExecutionTime" | "byMeanLatency" | "byCalls">, string> = {
  byTotalExecutionTime: `${BASE_QUERY} ORDER BY total_exec_time DESC NULLS LAST LIMIT $1`,
  byMeanLatency: `${BASE_QUERY} ORDER BY mean_exec_time DESC NULLS LAST LIMIT $1`,
  byCalls: `${BASE_QUERY} ORDER BY calls DESC NULLS LAST LIMIT $1`,
};

function toNumber(value: string | number | null | undefined, fallback = 0): number {
  if (value === null || value === undefined) return fallback;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function normalizeQuery(query: string, maxLength = 100): string {
  const singleLine = query.replace(/\s+/g, " ").trim();
  if (singleLine.length <= maxLength) return singleLine;
  return `${singleLine.slice(0, maxLength - 3)}...`;
}

function mapRows(rows: RawRow[]): PerfRow[] {
  return rows.map((row, index) => {
    const sharedBlocksHit = toNumber(row.shared_blks_hit);
    const sharedBlocksRead = toNumber(row.shared_blks_read);
    const ratio =
      row.buffer_hit_ratio === null || row.buffer_hit_ratio === undefined
        ? sharedBlocksHit + sharedBlocksRead === 0
          ? 100
          : (sharedBlocksHit / (sharedBlocksHit + sharedBlocksRead)) * 100
        : toNumber(row.buffer_hit_ratio, 100);
    const bufferHitRatioPercent = Math.round(ratio * 100) / 100;

    return {
      rank: index + 1,
      queryid: row.queryid,
      query: normalizeQuery(row.query),
      calls: toNumber(row.calls),
      totalExecTimeMs: Math.round(toNumber(row.total_exec_time) * 100) / 100,
      meanExecTimeMs: Math.round(toNumber(row.mean_exec_time) * 100) / 100,
      sharedBlocksHit,
      sharedBlocksRead,
      bufferHitRatioPercent,
      lowBufferHitRatio: bufferHitRatioPercent < LOW_BUFFER_HIT_RATIO_PERCENT,
    };
  });
}

function formatTable(title: string, rows: PerfRow[]): string {
  const headers = [
    "#",
    "Calls",
    "Total ms",
    "Mean ms",
    "Hit %",
    "Flag",
    "Query",
  ];
  const body = rows.map((row) => [
    String(row.rank),
    row.calls.toLocaleString("en-US"),
    row.totalExecTimeMs.toFixed(2),
    row.meanExecTimeMs.toFixed(2),
    row.bufferHitRatioPercent.toFixed(2),
    row.lowBufferHitRatio ? "<95% LOW" : "ok",
    row.query,
  ]);

  const widths = headers.map((header, col) =>
    Math.max(header.length, ...body.map((cells) => cells[col].length))
  );

  const formatRow = (cells: string[]) =>
    cells
      .map((cell, col) => (col === headers.length - 1 ? cell : cell.padEnd(widths[col])))
      .join("  ");

  const separator = widths.map((width) => "-".repeat(width)).join("  ");
  const lines = [title, separator, formatRow(headers), separator];

  for (const row of body) {
    lines.push(formatRow(row));
  }

  const lowCount = rows.filter((row) => row.lowBufferHitRatio).length;
  if (lowCount > 0) {
    lines.push(
      `\n${lowCount} query(ies) have a buffer cache hit ratio below ${LOW_BUFFER_HIT_RATIO_PERCENT}% (marked "<95% LOW").`
    );
  } else {
    lines.push(`\nAll queries have a buffer cache hit ratio of at least ${LOW_BUFFER_HIT_RATIO_PERCENT}%.`);
  }

  return lines.join("\n");
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    host: process.env.DB_HOST || "localhost",
    port: Number.parseInt(process.env.DB_PORT || "5432", 10),
    database: process.env.DB_NAME || "bridge_watch",
    user: process.env.DB_USER || "postgres",
    password: process.env.DB_PASSWORD || "postgres",
  });

  try {
    const [byTotal, byMean, byCalls] = await Promise.all([
      pool.query<RawRow>(ORDER_QUERIES.byTotalExecutionTime, [options.limit]),
      pool.query<RawRow>(ORDER_QUERIES.byMeanLatency, [options.limit]),
      pool.query<RawRow>(ORDER_QUERIES.byCalls, [options.limit]),
    ]);

    const report: Report = {
      generatedAt: new Date().toISOString(),
      limit: options.limit,
      lowBufferHitRatioThresholdPercent: LOW_BUFFER_HIT_RATIO_PERCENT,
      byTotalExecutionTime: mapRows(byTotal.rows),
      byMeanLatency: mapRows(byMean.rows),
      byCalls: mapRows(byCalls.rows),
    };

    if (options.jsonFile) {
      writeFileSync(options.jsonFile, `${JSON.stringify(report, null, 2)}\n`, "utf-8");
    }

    if (options.jsonStdout) {
      console.log(JSON.stringify(report, null, 2));
    } else {
      console.log(formatTable(`Top ${options.limit} queries by total execution time`, report.byTotalExecutionTime));
      console.log();
      console.log(formatTable(`Top ${options.limit} queries by mean latency`, report.byMeanLatency));
      console.log();
      console.log(formatTable(`Top ${options.limit} queries by call count`, report.byCalls));
      if (options.jsonFile) {
        console.log(`\nJSON report written to ${options.jsonFile}`);
      }
    }
  } catch (error) {
    const err = error as { code?: string; message?: string };
    if (err.code === "42P01" || err.message?.includes("pg_stat_statements")) {
      console.error(
        "pg_stat_statements is not available. Add 'pg_stat_statements' to shared_preload_libraries, " +
          "restart PostgreSQL, and run: CREATE EXTENSION IF NOT EXISTS pg_stat_statements;"
      );
    } else {
      console.error("Failed to query pg_stat_statements:", err.message ?? error);
    }
    process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((error) => {
  console.error("Query performance report failed:", error);
  process.exit(1);
});
