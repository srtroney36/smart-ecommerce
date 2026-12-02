// Online payments: SSLCommerz (cards, bKash, Nagad, Rocket through one gateway) and bKash direct.
//
// The flow: checkout creates the order as a DRAFT holding its stock (expires_at), opens a payment session and
// sends the customer to the gateway. Only a payment the gateway itself confirms (SSLCommerz's validation API,
// bKash's execute) records the money and places the order. Browser redirects are never trusted on their own:
// a success redirect is validated exactly like the server-to-server IPN, and both are idempotent.
import type { Ctx } from '../../context.ts';
import { conflict, unavailable } from '../../lib/errors.ts';
import { newId, newToken } from '../../lib/ids.ts';
import { SYSTEM } from '../../http.ts';
import { placeOrder, runOrderTx } from '../orders/service.ts';
import { beginStep } from '../orders/steps.ts';

export type Provider = 'sslcommerz' | 'bkash';

export function providerConfigured(ctx: Ctx, p: Provider) {
  const s = ctx.config.secrets;
  return p === 'sslcommerz' ? !!(s.sslcommerzStoreId && s.sslcommerzStorePassword) : !!(s.bkashAppKey && s.bkashAppSecret && s.bkashUsername && s.bkashPassword);
}

const sslBase = (ctx: Ctx) => (ctx.config.secrets.sslcommerzSandbox ? 'https://sandbox.sslcommerz.com' : 'https://securepay.sslcommerz.com');
const bkashBase = (ctx: Ctx) => (ctx.config.secrets.bkashSandbox ? 'https://tokenized.sandbox.bka.sh/v1.2.0-beta/tokenized' : 'https://tokenized.pay.bka.sh/v1.2.0-beta/tokenized');

let bkashToken: { token: string; until: number } | null = null;
async function bkashAuth(ctx: Ctx) {
  if (bkashToken && bkashToken.until - Date.now() > 5 * 60_000) return bkashToken.token;
  const s = ctx.config.secrets;
  const res = await ctx.fetch(`${bkashBase(ctx)}/checkout/token/grant`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', username: s.bkashUsername ?? '', password: s.bkashPassword ?? '' },
    body: JSON.stringify({ app_key: s.bkashAppKey, app_secret: s.bkashAppSecret }),
  });
  const j = await res.json().catch(() => ({})) as { id_token?: string; expires_in?: number; statusMessage?: string };
  if (!res.ok || !j.id_token) throw new Error(`bKash token: ${j.statusMessage ?? `HTTP ${res.status}`}`);
  bkashToken = { token: j.id_token, until: Date.now() + Number(j.expires_in ?? 3600) * 1000 };
  return j.id_token;
}

type OrderForPayment = { id: string; display_id: number; total: number; customer_name: string; customer_phone: string; customer_email: string | null; shipping_address: string; shipping_district: string };

// Open a payment session for a draft order; returns where to send the customer.
export async function startPayment(ctx: Ctx, orderId: string, provider: Provider): Promise<{ redirect_url: string; session_id: string }> {
  if (!providerConfigured(ctx, provider)) throw unavailable('payment_unavailable', 'This payment method is not available right now');
  const o = (await ctx.db.query<OrderForPayment & { status: string; paid_total: number }>(
    'SELECT id, display_id, total, paid_total, status, customer_name, customer_phone, customer_email, shipping_address, shipping_district FROM orders WHERE id = $1', [orderId])).rows[0];
  if (!o) throw conflict('no_order', 'Order not found');
  if (o.status !== 'draft') throw conflict('already_placed', 'This order is already placed');
  const amount = Math.round((Number(o.total) - Number(o.paid_total)) * 100) / 100;
  const sid = newId('paymentSession');
  const api = ctx.config.publicUrl;
  if (provider === 'sslcommerz') {
    const tran = `ssl_${o.display_id}_${newToken(6)}`;
    const s = ctx.config.secrets;
    const params = new URLSearchParams({
      store_id: s.sslcommerzStoreId!, store_passwd: s.sslcommerzStorePassword!, total_amount: amount.toFixed(2), currency: 'BDT', tran_id: tran,
      success_url: `${api}/store/payments/sslcommerz/return?result=success`, fail_url: `${api}/store/payments/sslcommerz/return?result=fail`,
      cancel_url: `${api}/store/payments/sslcommerz/return?result=cancel`, ipn_url: `${api}/store/payments/sslcommerz/ipn`,
      value_a: sid, cus_name: o.customer_name || 'Customer', cus_email: o.customer_email || 'customer@example.com', cus_phone: o.customer_phone,
      cus_add1: o.shipping_address.slice(0, 100), cus_city: o.shipping_district, cus_country: 'Bangladesh', shipping_method: 'Courier',
      ship_name: o.customer_name || 'Customer', ship_add1: o.shipping_address.slice(0, 100), ship_city: o.shipping_district, ship_postcode: '1000',
      ship_country: 'Bangladesh', product_name: `Order #${o.display_id}`, product_category: 'general', product_profile: 'physical-goods',
    });
    const res = await ctx.fetch(`${sslBase(ctx)}/gwprocess/v4/api.php`, { method: 'POST', body: params });
    const j = await res.json().catch(() => ({})) as { status?: string; GatewayPageURL?: string; failedreason?: string };
    if (!res.ok || j.status !== 'SUCCESS' || !j.GatewayPageURL) throw unavailable('payment_failed', `SSLCommerz: ${j.failedreason ?? 'could not start the payment'}`);
    await ctx.db.query(`INSERT INTO payment_sessions (id, order_id, provider, amount, provider_ref) VALUES ($1, $2, 'sslcommerz', $3, $4)`, [sid, orderId, amount, tran]);
    return { redirect_url: j.GatewayPageURL, session_id: sid };
  }
  const token = await bkashAuth(ctx);
  const res = await ctx.fetch(`${bkashBase(ctx)}/checkout/create`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'x-app-key': ctx.config.secrets.bkashAppKey ?? '' },
    body: JSON.stringify({ mode: '0011', payerReference: o.customer_phone, callbackURL: `${api}/store/payments/bkash/callback`, amount: amount.toFixed(2),
      currency: 'BDT', intent: 'sale', merchantInvoiceNumber: sid }),
  });
  const j = await res.json().catch(() => ({})) as { paymentID?: string; bkashURL?: string; statusCode?: string; statusMessage?: string };
  if (!res.ok || j.statusCode !== '0000' || !j.paymentID || !j.bkashURL) throw unavailable('payment_failed', `bKash: ${j.statusMessage ?? 'could not start the payment'}`);
  await ctx.db.query(`INSERT INTO payment_sessions (id, order_id, provider, amount, provider_ref) VALUES ($1, $2, 'bkash', $3, $4)`, [sid, orderId, amount, j.paymentID]);
  return { redirect_url: j.bkashURL, session_id: sid };
}

// The money is confirmed: record it on the order and place the order (once).
async function settle(ctx: Ctx, sessionId: string, reference: string, method: 'sslcommerz' | 'bkash', data: Record<string, unknown>) {
  const autoConfirm = (await ctx.settings.get('orders')).auto_confirm_website;
  return runOrderTx(ctx, async (tx, emit) => {
    const s = (await tx.query<{ order_id: string; status: string; amount: number }>('SELECT order_id, status, amount FROM payment_sessions WHERE id = $1 FOR UPDATE', [sessionId])).rows[0];
    if (!s) return null;
    if (s.status === 'paid') return s.order_id;
    // A step of its own, marked online: money that really came in is never reverted (nor anything before it).
    await beginStep(tx, s.order_id);
    await tx.query(`UPDATE payment_sessions SET status = 'paid', data = data || $2, updated_at = now() WHERE id = $1`, [sessionId, JSON.stringify(data)]);
    const paid = await tx.query(`INSERT INTO order_transactions (id, order_id, kind, amount, method, reference, note, provider_data) VALUES ($1, $2, 'payment', $3, $4, $5, 'Paid online', $6)
      ON CONFLICT DO NOTHING`, [newId('transaction'), s.order_id, s.amount, method, reference, JSON.stringify(data)]);
    if (paid.rowCount) {
      await tx.query(`INSERT INTO order_events (order_id, kind, data, actor_name) VALUES ($1, 'payment', $2, 'payment gateway')`,
        [s.order_id, JSON.stringify({ amount: Number(s.amount), method, reference, online: true })]);
    }
    const o = (await tx.query<{ status: string }>('SELECT status FROM orders WHERE id = $1', [s.order_id])).rows[0];
    if (o?.status === 'draft') await placeOrder(tx, s.order_id, SYSTEM, emit, { confirm: autoConfirm });
    else if (o?.status === 'cancelled') {
      // Paid after the draft expired: keep the money on record and tell staff (refund_due shows on the order).
      await tx.query(`INSERT INTO order_events (order_id, kind, data, actor_name) VALUES ($1, 'payment_after_expiry', $2, 'payment gateway')`, [s.order_id, JSON.stringify({ reference })]);
    }
    return s.order_id;
  });
}

async function failSession(ctx: Ctx, sessionId: string, status: 'failed' | 'cancelled', data: Record<string, unknown>) {
  await ctx.db.query(`UPDATE payment_sessions SET status = $2, data = data || $3, updated_at = now() WHERE id = $1 AND status = 'pending'`, [sessionId, status, JSON.stringify(data)]);
  return (await ctx.db.query<{ order_id: string }>('SELECT order_id FROM payment_sessions WHERE id = $1', [sessionId])).rows[0]?.order_id ?? null;
}

// SSLCommerz: validate val_id with the gateway; the transaction and amount must match the session we opened.
export async function sslcommerzConfirm(ctx: Ctx, body: Record<string, string>) {
  const sessionId = body.value_a;
  const valId = body.val_id;
  if (!sessionId) return { ok: false as const, order_id: null };
  if (!valId) return { ok: false as const, order_id: await failSession(ctx, sessionId, body.status === 'CANCELLED' ? 'cancelled' : 'failed', { status: body.status }) };
  const s = ctx.config.secrets;
  const url = `${sslBase(ctx)}/validator/api/validationserverAPI.php?val_id=${encodeURIComponent(valId)}&store_id=${encodeURIComponent(s.sslcommerzStoreId ?? '')}&store_passwd=${encodeURIComponent(s.sslcommerzStorePassword ?? '')}&format=json`;
  const res = await ctx.fetch(url);
  const v = await res.json().catch(() => ({})) as { status?: string; tran_id?: string; amount?: string; bank_tran_id?: string; card_type?: string };
  const session = (await ctx.db.query<{ provider_ref: string; amount: number; order_id: string }>('SELECT provider_ref, amount, order_id FROM payment_sessions WHERE id = $1', [sessionId])).rows[0];
  const valid = res.ok && (v.status === 'VALID' || v.status === 'VALIDATED') && session && v.tran_id === session.provider_ref && Number(v.amount) >= Number(session.amount) - 0.01;
  if (!valid) {
    ctx.log.warn({ session: sessionId, status: v.status, tran: v.tran_id }, 'sslcommerz validation refused');
    return { ok: false as const, order_id: session ? await failSession(ctx, sessionId, 'failed', { validation: v.status ?? 'invalid' }) : null };
  }
  const orderId = await settle(ctx, sessionId, v.bank_tran_id || v.tran_id!, 'sslcommerz', { tran_id: v.tran_id, bank_tran_id: v.bank_tran_id, card_type: v.card_type, val_id: valId });
  return { ok: true as const, order_id: orderId };
}

// bKash: the customer comes back with paymentID + status; execute it, and only "Completed" counts.
export async function bkashConfirm(ctx: Ctx, paymentId: string, status: string) {
  const session = (await ctx.db.query<{ id: string; amount: number; order_id: string; status: string }>(
    `SELECT id, amount, order_id, status FROM payment_sessions WHERE provider = 'bkash' AND provider_ref = $1`, [paymentId])).rows[0];
  if (!session) return { ok: false as const, order_id: null };
  if (session.status === 'paid') return { ok: true as const, order_id: session.order_id };
  if (status !== 'success') return { ok: false as const, order_id: await failSession(ctx, session.id, status === 'cancel' ? 'cancelled' : 'failed', { status }) };
  const token = await bkashAuth(ctx);
  const res = await ctx.fetch(`${bkashBase(ctx)}/checkout/execute`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, 'x-app-key': ctx.config.secrets.bkashAppKey ?? '' },
    body: JSON.stringify({ paymentID: paymentId }),
  });
  const j = await res.json().catch(() => ({})) as { statusCode?: string; statusMessage?: string; transactionStatus?: string; trxID?: string; amount?: string; merchantInvoiceNumber?: string };
  const ok = res.ok && j.statusCode === '0000' && j.transactionStatus === 'Completed' && j.merchantInvoiceNumber === session.id && Number(j.amount) >= Number(session.amount) - 0.01;
  if (!ok) {
    ctx.log.warn({ session: session.id, code: j.statusCode, msg: j.statusMessage }, 'bkash execute refused');
    return { ok: false as const, order_id: await failSession(ctx, session.id, 'failed', { statusCode: j.statusCode, statusMessage: j.statusMessage }) };
  }
  const orderId = await settle(ctx, session.id, j.trxID!, 'bkash', { paymentID: paymentId, trxID: j.trxID });
  return { ok: true as const, order_id: orderId };
}
