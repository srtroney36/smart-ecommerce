// Forward-only migrations: migrations/NNNN_name.sql, applied in order, each in its own transaction, recorded with a
// checksum. A file is never edited once applied (the runner refuses a changed checksum): add the next file instead.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Db } from './pool.ts';

export const MIGRATIONS_DIR = join(import.meta.dirname, '..', '..', 'migrations');

export async function migrate(db: Db, dir = MIGRATIONS_DIR, log: (m: string) => void = () => {}) {
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    name text PRIMARY KEY, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
  const applied = new Map((await db.query<{ name: string; checksum: string }>('SELECT name, checksum FROM schema_migrations')).rows
    .map((r) => [r.name, r.checksum]));
  const files = readdirSync(dir).filter((f) => /^\d{4}_[a-z0-9_]+\.sql$/.test(f)).sort();
  let ran = 0;
  for (const file of files) {
    const sql = readFileSync(join(dir, file), 'utf8');
    const sum = createHash('sha256').update(sql).digest('hex');
    const was = applied.get(file);
    if (was) {
      if (was !== sum) throw new Error(`migration ${file} was changed after it was applied; add a new migration instead`);
      continue;
    }
    await db.tx(async (tx) => {
      await tx.exec(sql);
      await tx.query('INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)', [file, sum]);
    });
    log(`applied ${file}`);
    ran++;
  }
  return ran;
}
