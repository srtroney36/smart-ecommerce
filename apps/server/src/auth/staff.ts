// The team: sign-in (cookie sessions), members, roles. The owner is created from the CLI (src/cli/create-owner.ts)
// or the first-run setup screen, which only works while there is no staff member at all.
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../context.ts';
import type { Tx } from '../db/pool.ts';
import { hashPassword, sha256, verifyPassword } from '../lib/crypto.ts';
import { badRequest, conflict, forbidden, notFound, unauthorized } from '../lib/errors.ts';
import { newId, newToken } from '../lib/ids.ts';
import { parse, requireStaff, staffOf, type StaffPrincipal } from '../http.ts';
import { HIGH_RISK, isPermission, RESOURCES, SYSTEM_ROLES } from './permissions.ts';

export const STAFF_COOKIE = 'se_staff';
const SESSION_DAYS = 30;
const MAX_FAILED = 8;
const LOCK_MINUTES = 15;

export async function ensureSystemRoles(tx: Tx) {
  for (const r of SYSTEM_ROLES) {
    await tx.query(`INSERT INTO roles (id, name, slug, description, is_system, permissions) VALUES ($1, $2, $3, $4, true, $5)
      ON CONFLICT (slug) DO UPDATE SET permissions = CASE WHEN roles.is_system THEN EXCLUDED.permissions ELSE roles.permissions END`,
    [newId('role'), r.name, r.slug, r.description, JSON.stringify(r.permissions)]);
  }
}

export async function createStaff(tx: Tx, input: { email: string; name: string; password: string; is_owner?: boolean; role_slugs?: string[] }) {
  const exists = await tx.query('SELECT 1 FROM staff_users WHERE lower(email) = lower($1)', [input.email]);
  if (exists.rows[0]) throw conflict('email_taken', 'Someone on the team already uses this email');
  const id = newId('staff');
  await tx.query(`INSERT INTO staff_users (id, email, name, password_hash, is_owner) VALUES ($1, $2, $3, $4, $5)`,
    [id, input.email.trim(), input.name.trim(), await hashPassword(input.password), !!input.is_owner]);
  const slugs = input.is_owner ? ['owner'] : input.role_slugs ?? [];
  for (const slug of slugs) {
    await tx.query(`INSERT INTO staff_roles (user_id, role_id) SELECT $1, id FROM roles WHERE slug = $2 ON CONFLICT DO NOTHING`, [id, slug]);
  }
  return id;
}

async function permissionsOf(tx: Pick<Tx, 'query'>, userId: string, isOwner: boolean): Promise<string[]> {
  if (isOwner) return ['*'];
  const r = await tx.query<{ permissions: string[] }>(
    `SELECT r.permissions FROM staff_roles sr JOIN roles r ON r.id = sr.role_id WHERE sr.user_id = $1`, [userId]);
  return [...new Set(r.rows.flatMap((x) => x.permissions))];
}

// Resolve the session cookie into a principal (every request; cheap: one indexed join).
export async function staffFromRequest(ctx: Ctx, req: FastifyRequest): Promise<StaffPrincipal | null> {
  const raw = req.cookies?.[STAFF_COOKIE];
  const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined;
  const token = raw ? req.unsignCookie(raw) : null;
  const value = token?.valid ? token.value : bearer;
  if (!value) return null;
  const sid = sha256(value);
  const r = await ctx.db.query<{ id: string; name: string; email: string; is_owner: boolean; is_active: boolean; expires_at: Date; last_seen_at: Date }>(
    `SELECT u.id, u.name, u.email, u.is_owner, u.is_active, s.expires_at, s.last_seen_at FROM staff_sessions s
     JOIN staff_users u ON u.id = s.user_id WHERE s.id = $1`, [sid]);
  const row = r.rows[0];
  if (!row || !row.is_active || new Date(row.expires_at) < new Date()) return null;
  // Touch at most every 5 minutes.
  if (Date.now() - new Date(row.last_seen_at).getTime() > 300_000) {
    void ctx.db.query('UPDATE staff_sessions SET last_seen_at = now() WHERE id = $1', [sid]).catch(() => {});
  }
  return { id: row.id, name: row.name, email: row.email, is_owner: row.is_owner, permissions: await permissionsOf(ctx.db, row.id, row.is_owner), session_id: sid };
}

const Login = z.object({ email: z.string().trim().email(), password: z.string().min(1).max(200) });
const Setup = z.object({ email: z.string().trim().email(), name: z.string().trim().min(1).max(100), password: z.string().min(8).max(200) });
const Invite = z.object({
  email: z.string().trim().email(), name: z.string().trim().min(1).max(100), password: z.string().min(8).max(200),
  role_ids: z.array(z.string()).max(10).default([]),
});
const MemberPatch = z.object({
  name: z.string().trim().min(1).max(100).optional(), is_active: z.boolean().optional(),
  role_ids: z.array(z.string()).max(10).optional(), password: z.string().min(8).max(200).optional(),
});
const RoleBody = z.object({
  name: z.string().trim().min(1).max(80), description: z.string().trim().max(300).default(''),
  permissions: z.array(z.string()).max(100).refine((ps) => ps.every(isPermission), 'unknown permission'),
});

export function registerStaffRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const cookieOpts = { path: '/', httpOnly: true, sameSite: 'lax' as const, signed: true, secure: ctx.config.publicUrl.startsWith('https://'), maxAge: SESSION_DAYS * 86400 };

  async function startSession(req: FastifyRequest, userId: string) {
    const token = newToken();
    await db.query(`INSERT INTO staff_sessions (id, user_id, ip, user_agent, expires_at) VALUES ($1, $2, $3, $4, now() + interval '${SESSION_DAYS} days')`,
      [sha256(token), userId, req.ip, String(req.headers['user-agent'] ?? '').slice(0, 300)]);
    return token;
  }

  // First run: is there anyone yet?
  app.get('/admin/auth/setup', async () => {
    const n = (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM staff_users')).rows[0].n;
    return { needs_setup: n === 0 };
  });

  app.post('/admin/auth/setup', async (req, reply) => {
    const b = parse(Setup, req.body);
    const id = await db.tx(async (tx) => {
      await tx.query('LOCK TABLE staff_users IN EXCLUSIVE MODE');
      const n = (await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM staff_users')).rows[0].n;
      if (n > 0) throw forbidden('The store is already set up');
      await ensureSystemRoles(tx);
      return createStaff(tx, { ...b, is_owner: true });
    });
    const token = await startSession(req, id);
    reply.setCookie(STAFF_COOKIE, token, cookieOpts);
    return { ok: true };
  });

  app.post('/admin/auth/login', { config: { rateLimit: 'login' } }, async (req, reply) => {
    const b = parse(Login, req.body);
    const u = (await db.query<{ id: string; password_hash: string; is_active: boolean; failed_logins: number; locked_until: Date | null }>(
      'SELECT id, password_hash, is_active, failed_logins, locked_until FROM staff_users WHERE lower(email) = lower($1)', [b.email])).rows[0];
    if (u?.locked_until && new Date(u.locked_until) > new Date()) throw unauthorized('Too many attempts. Try again in a few minutes.');
    const ok = await verifyPassword(b.password, u?.password_hash);
    if (!u || !ok || !u.is_active) {
      if (u) {
        await db.query(`UPDATE staff_users SET failed_logins = failed_logins + 1,
          locked_until = CASE WHEN failed_logins + 1 >= ${MAX_FAILED} THEN now() + interval '${LOCK_MINUTES} minutes' ELSE locked_until END WHERE id = $1`, [u.id]);
      }
      throw unauthorized('Wrong email or password');
    }
    await db.query('UPDATE staff_users SET failed_logins = 0, locked_until = NULL, last_login_at = now() WHERE id = $1', [u.id]);
    reply.setCookie(STAFF_COOKIE, await startSession(req, u.id), cookieOpts);
    return { ok: true };
  });

  app.post('/admin/auth/logout', async (req, reply) => {
    if (req.staff) await db.query('DELETE FROM staff_sessions WHERE id = $1', [req.staff.session_id]);
    reply.clearCookie(STAFF_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/admin/auth/me', { preHandler: requireStaff() }, async (req) => {
    const s = staffOf(req);
    return { user: { id: s.id, name: s.name, email: s.email, is_owner: s.is_owner }, permissions: s.permissions };
  });

  // ----- team -----
  app.get('/admin/team/permissions', { preHandler: requireStaff('team:read') }, async () => ({ resources: RESOURCES, high_risk: HIGH_RISK }));

  app.get('/admin/team/members', { preHandler: requireStaff('team:read') }, async () => {
    const r = await db.query(`SELECT u.id, u.email, u.name, u.is_owner, u.is_active, u.last_login_at, u.created_at,
      COALESCE((SELECT json_agg(json_build_object('id', r.id, 'name', r.name, 'slug', r.slug)) FROM staff_roles sr JOIN roles r ON r.id = sr.role_id WHERE sr.user_id = u.id), '[]') AS roles
      FROM staff_users u ORDER BY u.is_owner DESC, u.created_at`);
    return { members: r.rows };
  });

  app.post('/admin/team/members', { preHandler: requireStaff('team:manage') }, async (req) => {
    const b = parse(Invite, req.body);
    const id = await db.tx(async (tx) => {
      const id = await createStaff(tx, { email: b.email, name: b.name, password: b.password });
      for (const roleId of b.role_ids) {
        const role = (await tx.query<{ slug: string }>('SELECT slug FROM roles WHERE id = $1', [roleId])).rows[0];
        if (!role) throw badRequest('unknown_role');
        if (role.slug === 'owner') throw forbidden('There is only one owner');
        await tx.query('INSERT INTO staff_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, roleId]);
      }
      await tx.query(`INSERT INTO audit_log (actor_id, action, entity, entity_id) VALUES ($1, 'team.member_added', 'staff', $2)`, [staffOf(req).id, id]);
      return id;
    });
    return { id };
  });

  app.post('/admin/team/members/:id', { preHandler: requireStaff('team:manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = parse(MemberPatch, req.body);
    await db.tx(async (tx) => {
      const u = (await tx.query<{ is_owner: boolean }>('SELECT is_owner FROM staff_users WHERE id = $1', [id])).rows[0];
      if (!u) throw notFound('No such team member');
      // Nobody else can lock out or demote the owner.
      if (u.is_owner && (b.is_active === false || b.role_ids)) throw forbidden('The owner cannot be deactivated or given other roles');
      if (u.is_owner && b.password && staffOf(req).id !== id) throw forbidden("Only the owner can change the owner's password");
      if (b.name !== undefined) await tx.query('UPDATE staff_users SET name = $2, updated_at = now() WHERE id = $1', [id, b.name]);
      if (b.is_active !== undefined) {
        await tx.query('UPDATE staff_users SET is_active = $2, updated_at = now() WHERE id = $1', [id, b.is_active]);
        if (!b.is_active) await tx.query('DELETE FROM staff_sessions WHERE user_id = $1', [id]);
      }
      if (b.password) {
        await tx.query('UPDATE staff_users SET password_hash = $2, updated_at = now() WHERE id = $1', [id, await hashPassword(b.password)]);
        await tx.query('DELETE FROM staff_sessions WHERE user_id = $1 AND id <> $2', [id, staffOf(req).session_id]);
      }
      if (b.role_ids) {
        const owner = (await tx.query<{ id: string }>(`SELECT id FROM roles WHERE slug = 'owner'`)).rows[0]?.id;
        if (owner && b.role_ids.includes(owner)) throw forbidden('There is only one owner');
        await tx.query('DELETE FROM staff_roles WHERE user_id = $1', [id]);
        for (const roleId of b.role_ids) await tx.query('INSERT INTO staff_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING', [id, roleId]);
      }
      await tx.query(`INSERT INTO audit_log (actor_id, action, entity, entity_id, data) VALUES ($1, 'team.member_updated', 'staff', $2, $3)`,
        [staffOf(req).id, id, JSON.stringify({ keys: Object.keys(b).filter((k) => k !== 'password') })]);
    });
    return { ok: true };
  });

  app.get('/admin/team/roles', { preHandler: requireStaff('team:read') }, async () => {
    const r = await db.query(`SELECT r.*, (SELECT count(*)::int FROM staff_roles sr WHERE sr.role_id = r.id) AS members FROM roles r ORDER BY r.is_system DESC, r.name`);
    return { roles: r.rows };
  });

  app.post('/admin/team/roles', { preHandler: requireStaff('team:manage') }, async (req) => {
    const b = parse(RoleBody, req.body);
    if (b.permissions.includes('*')) throw forbidden('Only the Owner role has every permission');
    const id = newId('role');
    const slug = `${b.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${id.slice(-4).toLowerCase()}`;
    await db.query('INSERT INTO roles (id, name, slug, description, permissions) VALUES ($1, $2, $3, $4, $5)', [id, b.name, slug, b.description, JSON.stringify(b.permissions)]);
    return { id };
  });

  app.post('/admin/team/roles/:id', { preHandler: requireStaff('team:manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const b = parse(RoleBody, req.body);
    const role = (await db.query<{ is_system: boolean }>('SELECT is_system FROM roles WHERE id = $1', [id])).rows[0];
    if (!role) throw notFound('No such role');
    if (role.is_system) throw forbidden('Built-in roles cannot be edited; make a new role instead');
    if (b.permissions.includes('*')) throw forbidden('Only the Owner role has every permission');
    await db.query('UPDATE roles SET name = $2, description = $3, permissions = $4, updated_at = now() WHERE id = $1', [id, b.name, b.description, JSON.stringify(b.permissions)]);
    return { ok: true };
  });

  app.delete('/admin/team/roles/:id', { preHandler: requireStaff('team:manage') }, async (req) => {
    const { id } = req.params as { id: string };
    const role = (await db.query<{ is_system: boolean }>('SELECT is_system FROM roles WHERE id = $1', [id])).rows[0];
    if (!role) throw notFound('No such role');
    if (role.is_system) throw forbidden('Built-in roles cannot be deleted');
    await db.query('DELETE FROM roles WHERE id = $1', [id]);
    return { ok: true };
  });
}
