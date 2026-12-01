// HTTP plumbing shared by every module: input validation, who is calling (staff or customer), and guards.
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { allows } from './auth/permissions.ts';
import { badRequest, forbidden, unauthorized } from './lib/errors.ts';

export type StaffPrincipal = { id: string; name: string; email: string; is_owner: boolean; permissions: string[]; session_id: string };
export type CustomerPrincipal = { id: string; name: string; phone: string | null; email: string | null; session_id: string };

declare module 'fastify' {
  interface FastifyRequest {
    staff: StaffPrincipal | null;
    customer: CustomerPrincipal | null;
  }
}

// Validate input against a zod schema; a failure is a 400 listing what is wrong (field paths, never values).
export function parse<S extends z.ZodTypeAny>(schema: S, data: unknown): z.infer<S> {
  const r = schema.safeParse(data ?? {});
  if (r.success) return r.data;
  throw badRequest('invalid_input', 'Some fields are not valid', {
    issues: r.error.issues.slice(0, 20).map((i) => ({ path: i.path.join('.'), message: i.message })),
  });
}

// Query-string helpers: numbers and booleans arrive as text.
export const qInt = (def: number, min = 0, max = 1000) =>
  z.preprocess((v) => (v === undefined || v === '' ? undefined : Number(v)), z.number().int().min(min).max(max).default(def));
export const qBool = z.preprocess((v) => (v === undefined || v === '' ? undefined : v === 'true' || v === '1'), z.boolean().optional());
export const qList = z.preprocess((v) => (typeof v === 'string' ? v.split(',').map((s) => s.trim()).filter(Boolean) : v), z.array(z.string()).optional());

export function staffOf(req: FastifyRequest): StaffPrincipal {
  if (!req.staff) throw unauthorized();
  return req.staff;
}

// preHandler: the caller is signed-in staff holding `permission` ("orders:write").
export function requireStaff(permission?: string) {
  return async (req: FastifyRequest) => {
    const s = staffOf(req);
    if (permission && !allows(s.permissions, permission)) throw forbidden(undefined, { required: permission });
  };
}

export const can = (req: FastifyRequest, permission: string) => !!req.staff && allows(req.staff.permissions, permission);

export function customerOf(req: FastifyRequest): CustomerPrincipal {
  if (!req.customer) throw unauthorized('Please sign in to your account');
  return req.customer;
}

export const actorOf = (req: FastifyRequest) => (req.staff ? { id: req.staff.id, name: req.staff.name } : { id: null, name: 'system' });
export type Actor = { id: string | null; name: string };
export const SYSTEM: Actor = { id: null, name: 'system' };
export const AI_ACTOR: Actor = { id: null, name: 'AI agent' };

export const noStore = (reply: FastifyReply) => reply.header('Cache-Control', 'no-store');
