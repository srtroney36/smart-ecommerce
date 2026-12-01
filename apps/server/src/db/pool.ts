// The database. Two drivers behind one Db: node-postgres in production (DATABASE_URL), PGlite (Postgres compiled
// to WASM, in this process) in tests, so the test suite needs no database server.
//
// Money columns are numeric(14,2) and come back as JS numbers (as-is: 800 = ৳800, never cents). Counts (bigint)
// come back as numbers too. Both drivers are told the same, so code never sees a numeric string.
import pg from 'pg';

export type Row = Record<string, unknown>;
export type Result<T = Row> = { rows: T[]; rowCount: number };
export type Query = <T = Row>(sql: string, params?: unknown[]) => Promise<Result<T>>;

// What a transaction callback gets. Inside it, use only these: on PGlite (one connection) calling the Db itself
// would wait for the open transaction forever, and on pg it would run outside the transaction.
export type Tx = {
  query: Query;
  exec: (sql: string) => Promise<void>;
};

export type Db = Tx & {
  kind: 'pg' | 'pglite';
  tx: <T>(fn: (tx: Tx) => Promise<T>) => Promise<T>;
  close: () => Promise<void>;
};

const NUMERIC = 1700;
const INT8 = 20;
const toNumber = (v: string | null) => (v === null ? null : Number(v));

pg.types.setTypeParser(NUMERIC, toNumber as (v: string) => number);
pg.types.setTypeParser(INT8, toNumber as (v: string) => number);

export function pgDb(connectionString: string, opts: { max?: number } = {}): Db {
  const pool = new pg.Pool({ connectionString, max: opts.max ?? 10, keepAlive: true });
  // An idle connection dropped by the server emits 'error' on the pool; unhandled, it would crash the process.
  pool.on('error', (e) => console.error('postgres pool:', e.message));
  const run = async <T>(c: pg.Pool | pg.PoolClient, sql: string, params?: unknown[]): Promise<Result<T>> => {
    const r = await c.query(sql, params as unknown[]);
    return { rows: r.rows as T[], rowCount: r.rowCount ?? 0 };
  };
  return {
    kind: 'pg',
    query: (sql, params) => run(pool, sql, params),
    exec: async (sql) => { await pool.query(sql); },
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn({ query: (sql, params) => run(client, sql, params), exec: async (sql) => { await client.query(sql); } });
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

// PGlite for tests (and a zero-setup local demo). Imported lazily so production never loads the WASM build.
export async function pgliteDb(dataDir?: string): Promise<Db> {
  const { PGlite, types } = await import('@electric-sql/pglite');
  if (dataDir) (await import('node:fs')).mkdirSync(dataDir, { recursive: true });
  // Options must be the only argument: PGlite(undefined, opts) silently ignores them.
  const db = new PGlite({
    ...(dataDir ? { dataDir } : {}),
    parsers: { [types.NUMERIC]: (v: string) => Number(v), [types.INT8]: (v: string) => Number(v) },
  });
  // PGlite has one connection: transactions must not interleave, so they queue here.
  let chain: Promise<unknown> = Promise.resolve();
  const q: Query = async (sql, params) => {
    const r = await db.query(sql, params as unknown[]);
    return { rows: r.rows as never[], rowCount: r.affectedRows ?? r.rows.length };
  };
  return {
    kind: 'pglite',
    query: q,
    exec: async (sql) => { await db.exec(sql); },
    tx: (fn) => {
      const next = chain.then(() => db.transaction(async (t) => fn({
        query: async (sql, params) => {
          const r = await t.query(sql, params as unknown[]);
          return { rows: r.rows as never[], rowCount: r.affectedRows ?? r.rows.length };
        },
        exec: async (sql) => { await t.exec(sql); },
      })));
      chain = next.catch(() => {});
      return next as never;
    },
    close: () => db.close(),
  };
}

// One row or null.
export const one = <T>(r: Result<T>): T | null => r.rows[0] ?? null;
