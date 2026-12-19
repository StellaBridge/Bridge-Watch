import { randomUUID } from "node:crypto";
import { vi } from "vitest";

export type Row = Record<string, any>;

type FilterFn = (row: Row) => boolean;

function compareValues(left: unknown, op: string, right: unknown): boolean {
  const normalize = (v: unknown): unknown => (v instanceof Date ? v.toISOString() : v);
  const a = normalize(left);
  const b = normalize(right);

  switch (op) {
    case "=":
      return a === b;
    case "!=":
    case "<>":
      return a !== b;
    case "<":
      return (a as any) < (b as any);
    case "<=":
      return (a as any) <= (b as any);
    case ">":
      return (a as any) > (b as any);
    case ">=":
      return (a as any) >= (b as any);
    default:
      throw new Error(`Unsupported operator in in-memory DB mock: ${op}`);
  }
}

export interface InMemoryDb {
  (table: string): QueryBuilder;
  tables: Map<string, Row[]>;
  reset: (seed?: Record<string, Row[]>) => void;
  seed: (table: string, rows: Row[]) => void;
  getRows: (table: string) => Row[];
  failNext: (error: Error) => void;
}

interface QueryState {
  filters: FilterFn[];
  orderCol?: string;
  orderDir: "asc" | "desc";
  limitVal?: number;
  offsetVal?: number;
  selectedCols?: string[];
  mode: "select" | "count" | "insert" | "update" | "delete";
  insertRows?: Row[];
  updatePatch?: Row;
  countAlias?: string;
  wantsFirst?: boolean;
  wantsReturning?: boolean;
}

type QueryBuilder = {
  where: (...args: any[]) => QueryBuilder;
  whereNot: (...args: any[]) => QueryBuilder;
  select: (...cols: string[]) => QueryBuilder;
  orderBy: (col: string, dir?: "asc" | "desc") => QueryBuilder;
  limit: (n: number) => QueryBuilder;
  offset: (n: number) => QueryBuilder;
  clone: () => QueryBuilder;
  first: () => QueryBuilder;
  count: (expr: string) => QueryBuilder;
  insert: (payload: Row | Row[]) => QueryBuilder;
  update: (patch: Row) => QueryBuilder;
  del: () => QueryBuilder;
  delete: () => QueryBuilder;
  returning: (_cols?: string | string[]) => QueryBuilder;
  then: Promise<any>["then"];
  catch: Promise<any>["catch"];
  finally: Promise<any>["finally"];
};

export function createInMemoryDb(initial: Record<string, Row[]> = {}): InMemoryDb {
  const tables = new Map<string, Row[]>();
  let pendingError: Error | null = null;

  const ensureTable = (name: string): Row[] => {
    let rows = tables.get(name);
    if (!rows) {
      rows = [];
      tables.set(name, rows);
    }
    return rows;
  };

  const reset = (seed: Record<string, Row[]> = {}) => {
    tables.clear();
    pendingError = null;
    for (const [name, rows] of Object.entries(seed)) {
      tables.set(name, rows.map((r) => ({ ...r })));
    }
  };

  const seed = (table: string, rows: Row[]) => {
    ensureTable(table).push(...rows.map((r) => ({ ...r })));
  };

  const getRows = (table: string): Row[] => ensureTable(table).map((r) => ({ ...r }));

  const failNext = (error: Error) => {
    pendingError = error;
  };

  const makeBuilder = (tableName: string, state: QueryState): QueryBuilder => {
    const project = (row: Row): Row => {
      if (!state.selectedCols || state.selectedCols.length === 0 || state.selectedCols.includes("*")) {
        return { ...row };
      }
      const out: Row = {};
      for (const col of state.selectedCols) {
        out[col] = row[col];
      }
      return out;
    };

    const getMatches = (): Row[] => {
      const source = ensureTable(tableName);
      let rows = source.filter((row) => state.filters.every((fn) => fn(row)));
      if (state.orderCol) {
        const col = state.orderCol;
        const factor = state.orderDir === "desc" ? -1 : 1;
        rows = [...rows].sort((a, b) => {
          const av = a[col] instanceof Date ? a[col].toISOString() : a[col];
          const bv = b[col] instanceof Date ? b[col].toISOString() : b[col];
          if (av === bv) return 0;
          return av < bv ? -factor : factor;
        });
      }
      if (state.offsetVal !== undefined) {
        rows = rows.slice(state.offsetVal);
      }
      if (state.limitVal !== undefined) {
        rows = rows.slice(0, state.limitVal);
      }
      return rows;
    };

    const execute = async (): Promise<any> => {
      if (pendingError) {
        const err = pendingError;
        pendingError = null;
        throw err;
      }

      if (state.mode === "insert") {
        const table = ensureTable(tableName);
        const now = new Date().toISOString();
        const created = (state.insertRows ?? []).map((input) => {
          const row: Row = {
            id: input.id ?? randomUUID(),
            created_at: input.created_at ?? now,
            updated_at: input.updated_at ?? now,
            ...input,
          };
          table.push(row);
          return { ...row };
        });
        return state.wantsReturning ? created : created.length;
      }

      if (state.mode === "update") {
        const matches = getMatches();
        const updated: Row[] = [];
        for (const row of matches) {
          Object.assign(row, state.updatePatch ?? {});
          updated.push({ ...row });
        }
        return state.wantsReturning ? updated : updated.length;
      }

      if (state.mode === "delete") {
        const table = ensureTable(tableName);
        const matches = new Set(getMatches());
        if (matches.size === 0) return 0;
        const remaining = table.filter((r) => !matches.has(r));
        tables.set(tableName, remaining);
        return matches.size;
      }

      if (state.mode === "count") {
        const alias = state.countAlias ?? "count";
        const result = { [alias]: getMatches().length };
        return state.wantsFirst ? result : [result];
      }

      const rows = getMatches().map(project);
      return state.wantsFirst ? rows[0] : rows;
    };

    const addWhere = (args: any[], negated: boolean) => {
      if (args.length === 1 && typeof args[0] === "object" && args[0] !== null) {
        const criteria = args[0] as Row;
        state.filters.push((row) => {
          const match = Object.entries(criteria).every(([k, v]) => row[k] === v);
          return negated ? !match : match;
        });
      } else if (args.length === 2) {
        const [col, val] = args;
        state.filters.push((row) => {
          const match = compareValues(row[col], "=", val);
          return negated ? !match : match;
        });
      } else if (args.length === 3) {
        const [col, op, val] = args;
        state.filters.push((row) => {
          const match = compareValues(row[col], String(op), val);
          return negated ? !match : match;
        });
      } else {
        throw new Error(`Unsupported where signature with ${args.length} args`);
      }
      return builder;
    };

    const builder: QueryBuilder = {
      where: (...args) => addWhere(args, false),
      whereNot: (...args) => addWhere(args, true),
      select: (...cols) => {
        state.selectedCols = cols;
        return builder;
      },
      orderBy: (col, dir = "asc") => {
        state.orderCol = col;
        state.orderDir = dir;
        return builder;
      },
      limit: (n) => {
        state.limitVal = n;
        return builder;
      },
      offset: (n) => {
        state.offsetVal = n;
        return builder;
      },
      clone: () =>
        makeBuilder(tableName, {
          ...state,
          filters: [...state.filters],
          selectedCols: state.selectedCols ? [...state.selectedCols] : undefined,
        }),
      first: () => {
        state.wantsFirst = true;
        return builder;
      },
      count: (expr) => {
        state.mode = "count";
        const match = /\bas\s+(\w+)$/i.exec(expr.trim());
        state.countAlias = match ? match[1] : "count";
        return builder;
      },
      insert: (payload) => {
        state.mode = "insert";
        state.insertRows = Array.isArray(payload) ? payload : [payload];
        return builder;
      },
      update: (patch) => {
        state.mode = "update";
        state.updatePatch = patch;
        return builder;
      },
      del: () => {
        state.mode = "delete";
        return builder;
      },
      delete: () => {
        state.mode = "delete";
        return builder;
      },
      returning: () => {
        state.wantsReturning = true;
        return builder;
      },
      then: (onFulfilled, onRejected) => execute().then(onFulfilled, onRejected),
      catch: (onRejected) => execute().catch(onRejected),
      finally: (onFinally) => execute().finally(onFinally),
    };

    return builder;
  };

  reset(initial);

  const db = ((table: string) =>
    makeBuilder(table, {
      filters: [],
      orderDir: "asc",
      mode: "select",
    })) as InMemoryDb;

  db.tables = tables;
  db.reset = reset;
  db.seed = seed;
  db.getRows = getRows;
  db.failNext = failNext;

  return db;
}

export function createLoggerMock() {
  const methods = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  return {
    logger: methods,
    createChildLogger: () => methods,
  };
}

/**
 * Auth middleware test double driven by headers:
 * - `x-test-scopes`: comma-separated scopes (or `*`). Omitting returns 401.
 * - `x-test-key-id`: sets `request.apiKeyAuth.id` (defaults to `key-1`).
 * - `x-test-key-name`: sets `request.apiKeyAuth.name` (defaults to `user-1`).
 */
export function createAuthMiddlewareMock() {
  return (options: { requiredScopes?: string[] } = {}) =>
    async (request: any, reply: any) => {
      const header = request.headers["x-test-scopes"];
      if (typeof header !== "string") {
        return reply.status(401).send({ error: "Unauthorized" });
      }
      const granted = header
        .split(",")
        .map((s: string) => s.trim())
        .filter(Boolean);
      const required = options.requiredScopes ?? [];
      if (!granted.includes("*") && !required.every((scope) => granted.includes(scope))) {
        return reply.status(403).send({ error: "Forbidden" });
      }
      request.apiKeyAuth = {
        id: (request.headers["x-test-key-id"] as string) || "key-1",
        name: (request.headers["x-test-key-name"] as string) || "user-1",
        scopes: granted,
      };
    };
}
