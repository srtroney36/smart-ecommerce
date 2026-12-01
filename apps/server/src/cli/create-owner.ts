// npm run create-owner -- owner@shop.com "Owner Name" 'a-long-password'
// Creates the store owner (every permission). The admin's first-run screen does the same while nobody exists.
import { createStaff, ensureSystemRoles } from '../auth/staff.ts';
import { openDb } from './db.ts';

const [email, name, password] = process.argv.slice(2);
if (!email || !name || !password || password.length < 8) {
  console.error('usage: npm run create-owner -- <email> "<name>" <password (8+ characters)>');
  process.exit(1);
}
const { db } = await openDb();
await db.tx(async (tx) => {
  await ensureSystemRoles(tx);
  await createStaff(tx, { email, name, password, is_owner: true });
});
console.log(`owner ${email} created`);
await db.close();
