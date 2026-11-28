// A D1 stand-in backed by an in-memory SQLite (node:sqlite) with every migration applied, so worker
// queries run as real SQL. Covers prepare/bind/first/all/run/batch, which is all the worker uses.
//
// Type-checked by both the root project (Node types, no Workers types) and the worker project
// (Workers types, no Node types), so it names neither: Node modules are loaded by a computed
// specifier and the result is cast to D1Database by the caller.

interface SqliteStatement {
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
}
export interface SqliteDb {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatement;
}

const nodeModule = (name: string) => import(/* @vite-ignore */ `node:${name}`);

export interface FakeD1 {
  sql: SqliteDb;
  prepare(query: string): unknown;
  batch(stmts: unknown[]): Promise<unknown[]>;
}

export async function sqliteD1(): Promise<FakeD1> {
  const { DatabaseSync } = (await nodeModule('sqlite')) as { DatabaseSync: new (path: string, opts?: object) => SqliteDb };
  const { readdirSync, readFileSync } = (await nodeModule('fs')) as { readdirSync(p: URL): string[]; readFileSync(p: URL, enc: 'utf8'): string };
  const sql = new DatabaseSync(':memory:', { enableForeignKeyConstraints: false });
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql')).sort()) sql.exec(readFileSync(new URL(f, dir), 'utf8'));

  const statement = (query: string, params: unknown[] = []) => ({
    bind: (...args: unknown[]) => statement(query, args.map((a) => (a === undefined ? null : a))),
    first: async (col?: string) => {
      const row = sql.prepare(query).get(...params);
      if (!row) return null;
      return col ? row[col] : { ...row };
    },
    all: async () => ({ results: sql.prepare(query).all(...params).map((r) => ({ ...r })), success: true, meta: {} }),
    run: async () => {
      const r = sql.prepare(query).run(...params);
      return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    },
  });
  type Stmt = ReturnType<typeof statement>;

  return {
    sql,
    prepare: (query: string) => statement(query),
    batch: async (stmts) => Promise.all((stmts as Stmt[]).map((s) => s.run())),
  };
}
