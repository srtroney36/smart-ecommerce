// Start the server: open the database (Postgres, or PGlite for a zero-setup local try), apply migrations, make sure
// the built-in roles exist, then listen.
import { buildApp } from './app.ts';
import { ensureSystemRoles } from './auth/staff.ts';
import { loadConfig } from './config.ts';
import { createContext } from './context.ts';
import { migrate } from './db/migrate.ts';
import { pgDb, pgliteDb } from './db/pool.ts';
import { ensureDefaultPages } from './modules/content/default-pages.ts';

const config = loadConfig();
if (config.env === 'production' && config.cookieSecret.startsWith('dev-only')) {
  console.error('COOKIE_SECRET must be set in production (openssl rand -hex 32)');
  process.exit(1);
}
const db = config.databaseUrl ? pgDb(config.databaseUrl) : await pgliteDb(config.pgliteDir);
if (!config.databaseUrl) console.warn(`DATABASE_URL is not set: using a local PGlite database in ${config.pgliteDir} (fine for trying it out, not for production)`);
const ran = await migrate(db, undefined, (m) => console.log(m));
if (ran) console.log(`${ran} migration(s) applied`);
await db.tx(async (tx) => {
  await ensureSystemRoles(tx);
  await ensureDefaultPages(tx);
});
if (db.kind === 'pglite') {
  await db.exec('CHECKPOINT');
  setInterval(() => { void db.exec('CHECKPOINT').catch(() => {}); }, 5000).unref?.();
}

const ctx = createContext(db, config);
const app = await buildApp(ctx, { logger: config.env !== 'test', startBackground: true });
await app.listen({ port: config.port, host: config.host });

const stop = async () => {
  await app.close();
  await db.close();
  process.exit(0);
};
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
