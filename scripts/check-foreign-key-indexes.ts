import { getDatabase } from "../backend/src/database/connection.js";

type MissingFkIndex = {
  table: string;
  constraint: string;
  columns: string[];
  referencedTable: string;
  createIndexSql: string;
};

export async function findMissingForeignKeyIndexes(): Promise<MissingFkIndex[]> {
  const db = getDatabase();
  const { rows } = await db.query(`
    WITH fk AS (
      SELECT
        con.oid AS constraint_oid,
        con.conname AS constraint_name,
        nsp.nspname AS schema_name,
        rel.relname AS table_name,
        refrel.relname AS referenced_table,
        con.conkey AS conkey,
        array_agg(att.attname ORDER BY ord.ordinality) AS columns
      FROM pg_constraint con
      JOIN pg_class rel ON rel.oid = con.conrelid
      JOIN pg_namespace nsp ON nsp.oid = rel.relnamespace
      JOIN pg_class refrel ON refrel.oid = con.confrelid
      JOIN unnest(con.conkey) WITH ORDINALITY AS ord(attnum, ordinality) ON true
      JOIN pg_attribute att ON att.attrelid = con.conrelid AND att.attnum = ord.attnum
      WHERE con.contype = 'f' AND nsp.nspname = 'public'
      GROUP BY con.oid, con.conname, nsp.nspname, rel.relname, refrel.relname, con.conkey
    ), idx AS (
      SELECT
        i.indrelid AS relid,
        (array_agg(a.attnum ORDER BY k.ordinality))[1:cardinality(i.indkey)] AS index_cols
      FROM pg_index i
      JOIN unnest(i.indkey) WITH ORDINALITY AS k(attnum, ordinality) ON true
      JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.attnum
      GROUP BY i.indrelid, i.indkey
    )
    SELECT fk.table_name, fk.constraint_name, fk.referenced_table, fk.columns
    FROM fk
    WHERE NOT EXISTS (
      SELECT 1 FROM idx
      WHERE idx.relid = (SELECT oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.relname = fk.table_name AND n.nspname = 'public')
        AND idx.index_cols = fk.conkey
    )
    ORDER BY fk.table_name, fk.constraint_name;
  `);

  return rows.map((r: any) => {
    const columns = Array.isArray(r.columns) ? r.columns : String(r.columns).replace(/[{}]/g, "").split(",").filter(Boolean);
    const idxName = `idx_${r.table_name}_${columns.join("_")}`.slice(0, 63);
    return {
      table: r.table_name,
      constraint: r.constraint_name,
      columns,
      referencedTable: r.referenced_table,
      createIndexSql: `CREATE INDEX CONCURRENTLY IF NOT EXISTS ${idxName} ON public.${r.table_name} (${columns.map((c: string) => `"${c}"`).join(", ")});`,
    };
  });
}

async function main() {
  const missing = await findMissingForeignKeyIndexes();
  if (missing.length === 0) {
    console.log("No missing foreign key indexes found.");
    return;
  }
  console.log("-- Missing foreign key indexes detected. Run in a migration/maintenance window:");
  for (const m of missing) {
    console.log(m.createIndexSql);
  }
  process.exitCode = 1;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
