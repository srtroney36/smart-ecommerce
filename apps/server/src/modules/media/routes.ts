// Uploads: the admin media library (any folder), and small public uploads for review photos and chat pictures.
import { resolve } from 'node:path';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { actorOf, parse, qInt, requireStaff } from '../../http.ts';
import { storageFor } from './storage.ts';

const IMAGE_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/avif': 'avif', 'image/svg+xml': 'svg' };
const FILE_TYPES: Record<string, string> = { ...IMAGE_TYPES, 'application/pdf': 'pdf', 'video/mp4': 'mp4' };

// Magic bytes: the declared type must match what the file actually is (SVG is text and admin-only).
function sniff(buf: Buffer, mime: string) {
  const b = buf.subarray(0, 12);
  if (mime === 'image/jpeg') return b[0] === 0xff && b[1] === 0xd8;
  if (mime === 'image/png') return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (mime === 'image/gif') return b.subarray(0, 4).toString() === 'GIF8';
  if (mime === 'image/webp') return b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP';
  if (mime === 'image/avif') return b.subarray(4, 8).toString() === 'ftyp';
  if (mime === 'application/pdf') return b.subarray(0, 4).toString() === '%PDF';
  if (mime === 'video/mp4') return b.subarray(4, 8).toString() === 'ftyp';
  return true;
}

async function save(ctx: Ctx, req: FastifyRequest, opts: { folder: string; types: Record<string, string>; maxFiles: number; maxBytes: number; actor: string | null }) {
  const storage = await storageFor(ctx.config);
  const out: { id: string; url: string; mime: string }[] = [];
  for await (const part of req.files({ limits: { files: opts.maxFiles, fileSize: opts.maxBytes } })) {
    const ext = opts.types[part.mimetype];
    if (!ext) throw badRequest('unsupported_file', `Files of type ${part.mimetype} are not allowed`);
    const buf = await part.toBuffer();
    if (part.file.truncated) throw badRequest('file_too_large', `Files must be under ${Math.round(opts.maxBytes / 1024 / 1024)} MB`);
    if (!sniff(buf, part.mimetype)) throw badRequest('unsupported_file', 'The file is not what its type says');
    const id = newId('media');
    const day = new Date().toISOString().slice(0, 7);
    const stored = await storage.put(`${opts.folder}/${day}/${id}.${ext}`, buf, part.mimetype);
    await ctx.db.query(`INSERT INTO media (id, url, storage_key, mime, size_bytes, folder, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, stored.url, stored.key, part.mimetype, buf.length, opts.folder, opts.actor]);
    out.push({ id, url: stored.url, mime: part.mimetype });
  }
  if (!out.length) throw badRequest('no_file', 'Choose a file to upload');
  return out;
}

export function registerMediaRoutes(app: FastifyInstance, ctx: Ctx) {
  if (!ctx.config.s3) {
    void app.register(fastifyStatic, { root: resolve(ctx.config.uploadsDir), prefix: '/uploads/', decorateReply: false, maxAge: '365d', immutable: true });
  }

  app.post('/admin/media', { preHandler: requireStaff() }, async (req) => {
    const folder = parse(z.object({ folder: z.enum(['products', 'content', 'blog', 'brands', 'general', 'chat']).default('general') }), req.query).folder;
    return { files: await save(ctx, req, { folder, types: FILE_TYPES, maxFiles: 20, maxBytes: 10 * 1024 * 1024, actor: actorOf(req).id }) };
  });

  app.get('/admin/media', { preHandler: requireStaff() }, async (req) => {
    const q = parse(z.object({ folder: z.string().max(40).optional(), limit: qInt(60, 1, 200), offset: qInt(0, 0, 1e6) }), req.query);
    const r = await ctx.db.query(`SELECT * FROM media ${q.folder ? 'WHERE folder = $1' : ''} ORDER BY created_at DESC LIMIT ${q.limit} OFFSET ${q.offset}`, q.folder ? [q.folder] : []);
    return { media: r.rows };
  });

  app.delete('/admin/media/:id', { preHandler: requireStaff('content:delete') }, async (req) => {
    const m = (await ctx.db.query<{ storage_key: string }>('DELETE FROM media WHERE id = $1 RETURNING storage_key', [(req.params as { id: string }).id])).rows[0];
    if (!m) throw notFound();
    await (await storageFor(ctx.config)).remove(m.storage_key);
    return { ok: true };
  });

  // Public: review photos and chat pictures (images only, small, few).
  app.post('/store/uploads', { config: { rateLimit: 'review' } }, async (req) => {
    const types = Object.fromEntries(Object.entries(IMAGE_TYPES).filter(([m]) => m !== 'image/svg+xml'));
    return { files: await save(ctx, req, { folder: 'public', types, maxFiles: 4, maxBytes: 5 * 1024 * 1024, actor: null }) };
  });
}
