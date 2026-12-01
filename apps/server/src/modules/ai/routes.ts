// Admin AI: status (configured? which modes?), the "try as a customer" simulator, and usage.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { badRequest, unavailable } from '../../lib/errors.ts';
import { parse, qInt, requireStaff } from '../../http.ts';
import { simulate } from './agent.ts';
import { aiConfigured } from './provider.ts';

export function registerAiRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/admin/ai/status', { preHandler: requireStaff('ai:read') }, async () => {
    const ai = await ctx.settings.get('ai');
    const today = (await ctx.db.query<{ runs: number; failed: number; tokens: number }>(`SELECT count(*)::int AS runs, count(*) FILTER (WHERE outcome = 'failed')::int AS failed,
      COALESCE(sum(input_tokens + output_tokens), 0)::int AS tokens FROM ai_runs WHERE created_at > now() - interval '1 day'`)).rows[0];
    return { configured: aiConfigured(ctx), provider: ctx.config.secrets.ai.provider, model: ctx.config.secrets.ai.model ?? (ctx.config.secrets.ai.provider === 'anthropic' ? 'claude-opus-5-5' : null),
      fallback: !!ctx.config.secrets.aiFallback, replies: ai.replies, orders: ai.orders, last_24h: today };
  });

  app.post('/admin/ai/simulate', { preHandler: requireStaff('ai:read') }, async (req) => {
    const b = parse(z.object({ transcript: z.array(z.object({ role: z.enum(['customer', 'shop']), text: z.string().max(4000) })).min(1).max(40) }), req.body);
    try {
      return await simulate(ctx, b.transcript);
    } catch (e) {
      const code = (e as { code?: string }).code;
      if (code === 'no_provider') throw unavailable('no_provider', (e as Error).message);
      if (code === 'empty') throw badRequest('empty', (e as Error).message);
      throw unavailable('model_error', `The AI could not answer: ${(e as Error).message}`);
    }
  });

  app.get('/admin/ai/usage', { preHandler: requireStaff('ai:read') }, async (req) => {
    const q = parse(z.object({ days: qInt(30, 1, 365) }), req.query);
    const byDay = (await ctx.db.query(`SELECT to_char(created_at AT TIME ZONE 'Asia/Dhaka', 'YYYY-MM-DD') AS day, feature, outcome, count(*)::int AS runs,
      sum(input_tokens)::int AS input_tokens, sum(output_tokens)::int AS output_tokens, round(avg(latency_ms))::int AS avg_ms
      FROM ai_runs WHERE created_at > now() - make_interval(days => $1) GROUP BY 1, 2, 3 ORDER BY 1 DESC`, [q.days])).rows;
    const recent = (await ctx.db.query(`SELECT r.*, c.name AS conversation_name, c.channel FROM ai_runs r LEFT JOIN conversations c ON c.id = r.conversation_id ORDER BY r.created_at DESC LIMIT 100`)).rows;
    const orders = (await ctx.db.query<{ n: number; v: number }>(`SELECT count(*)::int AS n, COALESCE(sum(total), 0) AS v FROM orders WHERE created_via = 'ai' AND status NOT IN ('draft', 'cancelled')
      AND deleted_at IS NULL AND placed_at > now() - make_interval(days => $1)`, [q.days])).rows[0];
    return { by_day: byDay, recent, ai_orders: { count: orders.n, value: Number(orders.v) } };
  });
}
