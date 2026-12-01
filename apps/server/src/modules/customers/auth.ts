// Customer sign-in for the storefront: password (phone or email), phone OTP, Google. Each method is switched on in
// Settings → Sign-in. A session is a bearer token the storefront keeps in its own httpOnly cookie; only its
// sha256 is stored here.
import { randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { hashPassword, hmacSha256, sha256, verifyPassword } from '../../lib/crypto.ts';
import { badRequest, conflict, forbidden, unauthorized } from '../../lib/errors.ts';
import { newId, newToken } from '../../lib/ids.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { customerOf, parse, type CustomerPrincipal } from '../../http.ts';
import { sendSms } from '../notifications/sms.ts';
import { saveAddress, setDefaultAddress } from './service.ts';

const SESSION_DAYS = 60;

export async function customerFromRequest(ctx: Ctx, req: FastifyRequest): Promise<CustomerPrincipal | null> {
  const h = req.headers.authorization;
  if (!h?.startsWith('Bearer ')) return null;
  const sid = sha256(h.slice(7));
  const r = await ctx.db.query<{ id: string; name: string; phone: string | null; email: string | null; is_blocked: boolean }>(
    `SELECT c.id, c.name, c.phone, c.email, c.is_blocked FROM customer_sessions s JOIN customers c ON c.id = s.customer_id
     WHERE s.id = $1 AND s.expires_at > now()`, [sid]);
  const c = r.rows[0];
  return c && !c.is_blocked ? { id: c.id, name: c.name, phone: c.phone, email: c.email, session_id: sid } : null;
}

async function startSession(ctx: Ctx, customerId: string) {
  const token = newToken();
  await ctx.db.query(`INSERT INTO customer_sessions (id, customer_id, expires_at) VALUES ($1, $2, now() + interval '${SESSION_DAYS} days')`, [sha256(token), customerId]);
  return token;
}

const Register = z.object({
  name: z.string().trim().min(1).max(100), phone: z.string().max(30).optional(), email: z.string().trim().email().optional(),
  password: z.string().min(8).max(200),
}).refine((b) => b.phone || b.email, 'phone or email is required');
const Login = z.object({ identifier: z.string().trim().min(3).max(200), password: z.string().min(1).max(200) });
const OtpSend = z.object({ phone: z.string().max(30) });
const OtpVerify = z.object({ phone: z.string().max(30), code: z.string().regex(/^\d{4,8}$/), name: z.string().trim().max(100).optional() });

export function registerCustomerAuthRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  app.get('/store/auth/methods', async () => {
    const a = await ctx.settings.get('auth');
    return { password: a.password, phone_otp: a.phone_otp, google: a.google && !!ctx.config.secrets.googleClientId };
  });

  app.post('/store/auth/register', { config: { rateLimit: 'login' } }, async (req) => {
    if (!(await ctx.settings.get('auth')).password) throw forbidden('Password sign-up is switched off');
    const b = parse(Register, req.body);
    const phone = b.phone ? normalizePhone(b.phone) : null;
    if (b.phone && !phone) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX)');
    const email = b.email?.toLowerCase() ?? null;
    const id = await db.tx(async (tx) => {
      const ex = (await tx.query<{ id: string; has_account: boolean }>(
        `SELECT id, has_account FROM customers WHERE ($1::text IS NOT NULL AND phone = $1) OR ($2::text IS NOT NULL AND lower(email) = $2) LIMIT 1`, [phone, email])).rows[0];
      if (ex?.has_account) throw conflict('account_exists', 'An account already exists for this phone or email. Sign in instead.');
      const hash = await hashPassword(b.password);
      // A guest who ordered before becomes an account holder, keeping their orders.
      if (ex) {
        await tx.query(`UPDATE customers SET name = $2, password_hash = $3, has_account = true, phone = COALESCE(phone, $4), email = COALESCE(email, $5), updated_at = now() WHERE id = $1`,
          [ex.id, b.name, hash, phone, email]);
        return ex.id;
      }
      const id = newId('customer');
      await tx.query('INSERT INTO customers (id, name, phone, email, password_hash, has_account) VALUES ($1, $2, $3, $4, $5, true)', [id, b.name, phone, email, hash]);
      return id;
    });
    return { token: await startSession(ctx, id) };
  });

  app.post('/store/auth/login', { config: { rateLimit: 'login' } }, async (req) => {
    const b = parse(Login, req.body);
    const phone = normalizePhone(b.identifier);
    const c = (await db.query<{ id: string; password_hash: string | null; is_blocked: boolean }>(
      'SELECT id, password_hash, is_blocked FROM customers WHERE has_account AND (phone = $1 OR lower(email) = lower($2)) LIMIT 1', [phone, b.identifier])).rows[0];
    if (!c || c.is_blocked || !(await verifyPassword(b.password, c.password_hash))) throw unauthorized('Wrong phone/email or password');
    return { token: await startSession(ctx, c.id) };
  });

  app.post('/store/auth/otp/send', { config: { rateLimit: 'otp' } }, async (req) => {
    const s = await ctx.settings.get('auth');
    if (!s.phone_otp) throw forbidden('Phone sign-in is switched off');
    const phone = normalizePhone(parse(OtpSend, req.body).phone);
    if (!phone) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number (01XXXXXXXXX)');
    const prev = (await db.query<{ last_sent_at: Date }>('SELECT last_sent_at FROM otp_codes WHERE phone = $1', [phone])).rows[0];
    if (prev && Date.now() - new Date(prev.last_sent_at).getTime() < s.otp_resend_seconds * 1000) {
      throw conflict('otp_too_soon', `Please wait ${s.otp_resend_seconds} seconds before asking for another code`);
    }
    const code = String(randomInt(0, 10 ** s.otp_length)).padStart(s.otp_length, '0');
    await db.query(`INSERT INTO otp_codes (phone, code_hash, attempts, expires_at, last_sent_at) VALUES ($1, $2, 0, now() + make_interval(secs => $3), now())
      ON CONFLICT (phone) DO UPDATE SET code_hash = EXCLUDED.code_hash, attempts = 0, expires_at = EXCLUDED.expires_at, last_sent_at = now()`,
    [phone, hmacSha256(ctx.config.cookieSecret, `${phone}:${code}`), s.otp_expiry_seconds]);
    const store = await ctx.settings.get('store');
    const sent = await sendSms(ctx, phone, `${code} is your ${store.name} sign-in code. It expires in ${Math.round(s.otp_expiry_seconds / 60)} minutes.`);
    if (!sent.ok) {
      // In development the code is logged so sign-in can be tried without an SMS gateway.
      if (ctx.config.env !== 'production') ctx.log.info({ phone, code }, 'otp (no SMS gateway configured)');
      else throw conflict('sms_failed', 'We could not send the code. Please try again or use another sign-in method.');
    }
    return { ok: true, expires_in: s.otp_expiry_seconds };
  });

  app.post('/store/auth/otp/verify', { config: { rateLimit: 'otp' } }, async (req) => {
    const s = await ctx.settings.get('auth');
    if (!s.phone_otp) throw forbidden('Phone sign-in is switched off');
    const b = parse(OtpVerify, req.body);
    const phone = normalizePhone(b.phone);
    if (!phone) throw badRequest('invalid_phone');
    const id = await db.tx(async (tx) => {
      const row = (await tx.query<{ code_hash: string; attempts: number; expires_at: Date }>('SELECT code_hash, attempts, expires_at FROM otp_codes WHERE phone = $1 FOR UPDATE', [phone])).rows[0];
      if (!row || new Date(row.expires_at) < new Date()) throw unauthorized('The code has expired. Ask for a new one.');
      if (row.attempts >= s.otp_max_attempts) throw unauthorized('Too many wrong codes. Ask for a new one.');
      if (row.code_hash !== hmacSha256(ctx.config.cookieSecret, `${phone}:${b.code}`)) {
        await tx.query('UPDATE otp_codes SET attempts = attempts + 1 WHERE phone = $1', [phone]);
        return null;
      }
      await tx.query('DELETE FROM otp_codes WHERE phone = $1', [phone]);
      const c = (await tx.query<{ id: string; is_blocked: boolean }>('SELECT id, is_blocked FROM customers WHERE phone = $1', [phone])).rows[0];
      if (c?.is_blocked) throw forbidden('This account is blocked. Please contact the shop.');
      if (c) { await tx.query('UPDATE customers SET has_account = true, name = CASE WHEN name = \'\' THEN $2 ELSE name END WHERE id = $1', [c.id, b.name ?? '']); return c.id; }
      const id = newId('customer');
      await tx.query('INSERT INTO customers (id, name, phone, has_account) VALUES ($1, $2, $3, true)', [id, b.name ?? '', phone]);
      return id;
    });
    if (!id) throw unauthorized('Wrong code');
    return { token: await startSession(ctx, id) };
  });

  // Google: the storefront sends the user to /store/auth/google/start and Google back to the storefront's callback
  // page, which posts the code here.
  app.get('/store/auth/google/start', async (req, reply) => {
    const s = await ctx.settings.get('auth');
    if (!s.google || !ctx.config.secrets.googleClientId) throw forbidden('Google sign-in is switched off');
    const state = `${Date.now()}.${newToken(12)}`;
    const sig = hmacSha256(ctx.config.cookieSecret, state).slice(0, 32);
    const u = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    u.search = new URLSearchParams({
      client_id: ctx.config.secrets.googleClientId, redirect_uri: `${ctx.config.storefrontUrl}/account/google-callback`,
      response_type: 'code', scope: 'openid email profile', state: `${state}.${sig}`, prompt: 'select_account',
    }).toString();
    return reply.redirect(u.toString());
  });

  app.post('/store/auth/google/callback', async (req) => {
    const b = parse(z.object({ code: z.string().min(1).max(2000), state: z.string().max(200) }), req.body);
    const parts = b.state.split('.');
    const sig = parts.pop()!;
    const state = parts.join('.');
    if (hmacSha256(ctx.config.cookieSecret, state).slice(0, 32) !== sig || Date.now() - Number(parts[0]) > 10 * 60_000) throw unauthorized('Sign-in expired, please try again');
    const tokenRes = await ctx.fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: b.code, client_id: ctx.config.secrets.googleClientId ?? '', client_secret: ctx.config.secrets.googleClientSecret ?? '',
        redirect_uri: `${ctx.config.storefrontUrl}/account/google-callback`, grant_type: 'authorization_code',
      }),
    });
    const tok = await tokenRes.json().catch(() => ({})) as { id_token?: string };
    if (!tokenRes.ok || !tok.id_token) throw unauthorized('Google sign-in failed');
    // The id_token came straight from Google over TLS in exchange for our secret: its payload can be read as is.
    const claims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString()) as { sub: string; email?: string; email_verified?: boolean; name?: string; aud: string };
    if (claims.aud !== ctx.config.secrets.googleClientId) throw unauthorized('Google sign-in failed');
    const email = claims.email_verified ? claims.email?.toLowerCase() ?? null : null;
    const id = await db.tx(async (tx) => {
      const c = (await tx.query<{ id: string }>('SELECT id FROM customers WHERE google_sub = $1 OR ($2::text IS NOT NULL AND lower(email) = $2) LIMIT 1', [claims.sub, email])).rows[0];
      if (c) { await tx.query('UPDATE customers SET google_sub = $2, has_account = true, updated_at = now() WHERE id = $1', [c.id, claims.sub]); return c.id; }
      const id = newId('customer');
      await tx.query('INSERT INTO customers (id, name, email, google_sub, has_account) VALUES ($1, $2, $3, $4, true)', [id, claims.name ?? '', email, claims.sub]);
      return id;
    });
    return { token: await startSession(ctx, id) };
  });

  app.post('/store/auth/logout', async (req) => {
    if (req.customer) await db.query('DELETE FROM customer_sessions WHERE id = $1', [req.customer.session_id]);
    return { ok: true };
  });

  app.get('/store/me', async (req) => {
    const c = customerOf(req);
    const r = await db.query(`SELECT id, name, phone, email, marketing_opt_in, created_at,
      COALESCE((SELECT json_agg(a ORDER BY a.is_default DESC, a.created_at) FROM customer_addresses a WHERE a.customer_id = c.id), '[]') AS addresses
      FROM customers c WHERE id = $1`, [c.id]);
    return { customer: r.rows[0] };
  });

  app.post('/store/me', async (req) => {
    const c = customerOf(req);
    const b = parse(z.object({
      name: z.string().trim().min(1).max(100).optional(), marketing_opt_in: z.boolean().optional(),
      current_password: z.string().max(200).optional(), new_password: z.string().min(8).max(200).optional(),
    }), req.body);
    if (b.new_password) {
      const row = (await db.query<{ password_hash: string | null }>('SELECT password_hash FROM customers WHERE id = $1', [c.id])).rows[0];
      if (row.password_hash && !(await verifyPassword(b.current_password ?? '', row.password_hash))) throw unauthorized('Your current password is wrong');
      await db.query('UPDATE customers SET password_hash = $2 WHERE id = $1', [c.id, await hashPassword(b.new_password)]);
    }
    if (b.name !== undefined || b.marketing_opt_in !== undefined) {
      await db.query('UPDATE customers SET name = COALESCE($2, name), marketing_opt_in = COALESCE($3, marketing_opt_in), updated_at = now() WHERE id = $1',
        [c.id, b.name ?? null, b.marketing_opt_in ?? null]);
    }
    return { ok: true };
  });

  const Address = z.object({
    label: z.string().trim().max(40).optional(), name: z.string().trim().min(1).max(100), phone: z.string().max(30),
    address: z.string().trim().min(3).max(500), area: z.string().trim().max(100).optional(), district: z.string().trim().min(2).max(60),
    postal_code: z.string().trim().max(20).optional(),
    // Default for delivery / for billing (the first address is both unless said otherwise).
    is_default: z.boolean().optional(), is_default_billing: z.boolean().optional(),
  });
  app.post('/store/me/addresses', async (req) => {
    const c = customerOf(req);
    const b = parse(Address, req.body);
    if (!normalizePhone(b.phone)) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number');
    return { id: await db.tx((tx) => saveAddress(tx, c.id, b)) };
  });
  app.post('/store/me/addresses/:id', async (req) => {
    const c = customerOf(req);
    const b = parse(Address, req.body);
    if (!normalizePhone(b.phone)) throw badRequest('invalid_phone', 'Enter a valid Bangladeshi mobile number');
    await db.tx((tx) => saveAddress(tx, c.id, b, (req.params as { id: string }).id));
    return { ok: true };
  });
  // Make an address the default for delivery or for billing.
  app.post('/store/me/addresses/:id/default', async (req) => {
    const c = customerOf(req);
    const b = parse(z.object({ for: z.enum(['shipping', 'billing']) }), req.body);
    await db.tx((tx) => setDefaultAddress(tx, c.id, (req.params as { id: string }).id, b.for));
    return { ok: true };
  });
  app.delete('/store/me/addresses/:id', async (req) => {
    const c = customerOf(req);
    await db.query('DELETE FROM customer_addresses WHERE id = $1 AND customer_id = $2', [(req.params as { id: string }).id, c.id]);
    return { ok: true };
  });

  app.get('/store/me/orders', async (req) => {
    const c = customerOf(req);
    const r = await db.query(`SELECT o.id, o.display_id, o.status, o.payment_status, o.fulfillment_status, o.total, o.placed_at, o.payment_method,
      (SELECT json_agg(json_build_object('title', i.title, 'variant_title', i.variant_title, 'quantity', i.quantity, 'thumbnail', i.thumbnail)) FROM order_items i WHERE i.order_id = o.id) AS items
      FROM orders o WHERE o.customer_id = $1 AND o.deleted_at IS NULL AND o.status <> 'draft' ORDER BY o.placed_at DESC LIMIT 100`, [c.id]);
    return { orders: r.rows };
  });
}
