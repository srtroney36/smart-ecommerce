// Background work, in-process (one server per shop):
//   every 30 min  follow parcels with the couriers
//   every 5 min   cancel website orders whose online payment never came (their stock goes back on sale)
//   every 5 min   expire AI drafts whose 24-hour reply window closed; alert staff about drafts waiting too long
//   every 6 h     forget old sessions and sign-in codes
import type { Ctx } from './context.ts';
import { SYSTEM } from './http.ts';
import { syncCouriers } from './modules/couriers/service.ts';
import { sendTelegram } from './modules/notifications/handlers.ts';
import { cancelOrder, runOrderTx } from './modules/orders/service.ts';

export async function expireDrafts(ctx: Ctx) {
  const expired = (await ctx.db.query<{ id: string }>(`SELECT id FROM orders WHERE status = 'draft' AND expires_at < now() AND deleted_at IS NULL LIMIT 200`)).rows;
  for (const o of expired) {
    await runOrderTx(ctx, (tx, emit) => cancelOrder(tx, o.id, { reason: 'Online payment not completed in time', refund_later: true }, SYSTEM, emit))
      .catch((e) => ctx.log.warn({ order: o.id, error: String(e?.message ?? e) }, 'draft expiry failed'));
  }
  return expired.length;
}

const alerted = new Set<string>();
async function aiDrafts(ctx: Ctx) {
  await ctx.db.query(`UPDATE ai_drafts SET status = 'expired' WHERE status IN ('ready', 'failed') AND expires_at < now()`);
  const ai = await ctx.settings.get('ai');
  if (!ai.alert_after_minutes) return;
  const waiting = (await ctx.db.query<{ id: string; name: string; channel: string; conversation_id: string }>(`SELECT d.id, c.name, c.channel, d.conversation_id FROM ai_drafts d
    JOIN conversations c ON c.id = d.conversation_id WHERE d.status = 'ready' AND d.created_at < now() - make_interval(mins => $1)`, [ai.alert_after_minutes])).rows;
  const fresh = waiting.filter((w) => !alerted.has(w.id));
  if (!fresh.length) return;
  fresh.forEach((w) => alerted.add(w.id));
  if (alerted.size > 10_000) alerted.clear();
  await sendTelegram(ctx, `⏳ ${fresh.length} AI repl${fresh.length === 1 ? 'y is' : 'ies are'} waiting for a person for over ${ai.alert_after_minutes} minutes:\n${fresh.slice(0, 10).map((w) => `${w.name || 'Customer'} (${w.channel}) ${ctx.config.adminUrl}/inbox/${w.conversation_id}`).join('\n')}`);
}

async function cleanup(ctx: Ctx) {
  await ctx.db.query('DELETE FROM staff_sessions WHERE expires_at < now()');
  await ctx.db.query('DELETE FROM customer_sessions WHERE expires_at < now()');
  await ctx.db.query(`DELETE FROM otp_codes WHERE expires_at < now() - interval '1 day'`);
  await ctx.db.query(`DELETE FROM carts WHERE completed_order_id IS NULL AND updated_at < now() - interval '60 days'`);
  await ctx.db.query(`DELETE FROM ai_runs WHERE created_at < now() - interval '180 days'`);
}

export function startJobs(ctx: Ctx) {
  const every = (ms: number, name: string, fn: () => Promise<unknown>) => {
    let running = false;
    const t = setInterval(async () => {
      if (running) return;
      running = true;
      try { await fn(); } catch (e) { ctx.log.error({ job: name, error: String((e as Error)?.stack ?? e) }, 'job failed'); } finally { running = false; }
    }, ms);
    t.unref?.();
    return t;
  };
  const timers = [
    every(30 * 60_000, 'couriers', () => syncCouriers(ctx)),
    every(5 * 60_000, 'payment-drafts', () => expireDrafts(ctx)),
    every(5 * 60_000, 'ai-drafts', () => aiDrafts(ctx)),
    every(6 * 3600_000, 'cleanup', () => cleanup(ctx)),
  ];
  return () => timers.forEach(clearInterval);
}
