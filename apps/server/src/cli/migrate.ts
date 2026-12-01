// npm run migrate: apply migrations/*.sql in order (safe to re-run; the server also does this when it starts).
import { openDb } from './db.ts';

const { db } = await openDb();
console.log('database is up to date');
await db.close();
