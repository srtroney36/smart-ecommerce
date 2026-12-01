// Live updates for open admin tabs (Server-Sent Events): which order, conversation or draft changed, so the
// processing queue and the inbox refresh themselves. Only ids and event names travel here, never content: each tab
// re-reads what it is allowed to see through the normal routes.
import type { FastifyInstance } from 'fastify';
import type { Ctx } from '../context.ts';
import { requireStaff } from '../http.ts';

const FORWARD = new Set(['order.placed', 'order.updated', 'message.received', 'message.sent', 'conversation.updated', 'draft.updated']);

export function registerLiveRoutes(app: FastifyInstance, ctx: Ctx) {
  app.get('/admin/live', { preHandler: requireStaff() }, async (req, reply) => {
    reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no',
      ...(req.headers.origin && ctx.config.corsOrigins.includes(req.headers.origin) ? { 'Access-Control-Allow-Origin': req.headers.origin, 'Access-Control-Allow-Credentials': 'true' } : {}) });
    reply.raw.write(': connected\n\n');
    const off = ctx.events.tap((name, payload) => {
      if (FORWARD.has(name)) reply.raw.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
    });
    const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
    req.raw.on('close', () => { off(); clearInterval(ping); });
    return reply;
  });
}
