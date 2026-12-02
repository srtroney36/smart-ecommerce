// Live updates for open admin tabs (Server-Sent Events): which order, conversation or draft changed, so the
// processing queue and the inbox refresh themselves. Only ids and event names travel here, never content: each tab
// re-reads what it is allowed to see through the normal routes.
import type { ServerResponse } from 'node:http';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Ctx } from '../context.ts';
import { requireStaff } from '../http.ts';

const FORWARD = new Set(['order.placed', 'order.updated', 'message.received', 'message.sent', 'conversation.updated', 'draft.updated']);

// An event stream never finishes by itself, and the server's close waits for open requests: without ending them a
// stop (a `node --watch` restart, Ctrl-C) waits forever while any admin tab is open.
const streams = new Set<ServerResponse>();

// Start a stream: headers, a first line, a ping every 25s. `onClose` runs once the client goes (or the server stops).
export function openStream(req: FastifyRequest, reply: FastifyReply, headers: Record<string, string>, onClose: () => void) {
  reply.raw.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform', Connection: 'keep-alive', 'X-Accel-Buffering': 'no', ...headers });
  reply.raw.write(': connected\n\n');
  streams.add(reply.raw);
  const ping = setInterval(() => reply.raw.write(': ping\n\n'), 25_000);
  req.raw.on('close', () => { streams.delete(reply.raw); clearInterval(ping); onClose(); });
}

export function registerLiveRoutes(app: FastifyInstance, ctx: Ctx) {
  app.addHook('preClose', async () => { for (const s of streams) s.end(); });

  app.get('/admin/live', { preHandler: requireStaff() }, async (req, reply) => {
    const origin = req.headers.origin && ctx.config.corsOrigins.includes(req.headers.origin) ? req.headers.origin : null;
    const off = ctx.events.tap((name, payload) => {
      if (FORWARD.has(name)) reply.raw.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`);
    });
    openStream(req, reply, origin ? { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Credentials': 'true' } : {}, off);
    return reply;
  });
}
