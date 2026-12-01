import { loadConfig } from '../config.ts';
import { migrate } from '../db/migrate.ts';
import { pgDb, pgliteDb } from '../db/pool.ts';

export async function openDb() {
  const config = loadConfig();
  const db = config.databaseUrl ? pgDb(config.databaseUrl) : await pgliteDb(config.pgliteDir);
  await migrate(db, undefined, (m) => console.log(m));
  return { db, config };
}
