// Read and write settings sections. Reads are cached in memory (one process owns the database writes for this
// shop); a write replaces the cache entry after it commits.
import type { Db, Tx } from '../../db/pool.ts';
import { badRequest } from '../../lib/errors.ts';
import { SECTIONS, type SectionKey, type SectionValue } from './schemas.ts';

export type SettingsService = ReturnType<typeof settingsService>;

export function settingsService(db: Db) {
  const cache = new Map<SectionKey, unknown>();

  function parse<K extends SectionKey>(key: K, raw: unknown): SectionValue<K> {
    // A stored value from an older shape: keep what still fits, default the rest.
    const r = SECTIONS[key].safeParse(raw ?? {});
    if (r.success) return r.data as SectionValue<K>;
    const fallback = SECTIONS[key].parse({}) as Record<string, unknown>;
    const merged: Record<string, unknown> = { ...fallback };
    for (const [k, v] of Object.entries((raw as Record<string, unknown>) ?? {})) {
      const one = SECTIONS[key].safeParse({ ...fallback, [k]: v });
      if (one.success) merged[k] = (one.data as Record<string, unknown>)[k];
    }
    return merged as SectionValue<K>;
  }

  async function get<K extends SectionKey>(key: K, tx?: Tx): Promise<SectionValue<K>> {
    if (!tx && cache.has(key)) return cache.get(key) as SectionValue<K>;
    const r = await (tx ?? db).query<{ value: unknown }>('SELECT value FROM settings WHERE key = $1', [key]);
    const v = parse(key, r.rows[0]?.value);
    if (!tx) cache.set(key, v);
    return v;
  }

  // A patch: top-level keys replace, nested objects merge one level deep (so { email: { enabled: true } } keeps
  // the rest of the email block).
  async function update<K extends SectionKey>(key: K, patch: Record<string, unknown>, actorId: string | null): Promise<SectionValue<K>> {
    const current = (await get(key)) as Record<string, unknown>;
    const next: Record<string, unknown> = { ...current };
    for (const [k, v] of Object.entries(patch)) {
      const was = current[k];
      next[k] = v && typeof v === 'object' && !Array.isArray(v) && was && typeof was === 'object' && !Array.isArray(was)
        ? { ...(was as object), ...(v as object) } : v;
    }
    const r = SECTIONS[key].safeParse(next);
    if (!r.success) {
      throw badRequest('invalid_settings', 'Some settings are not valid', {
        issues: r.error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    await db.tx(async (tx) => {
      await tx.query(`INSERT INTO settings (key, value, updated_by, updated_at) VALUES ($1, $2, $3, now())
        ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [key, JSON.stringify(r.data), actorId]);
      await tx.query(`INSERT INTO audit_log (actor_id, action, entity, entity_id, data) VALUES ($1, 'settings.updated', 'settings', $2, $3)`,
        [actorId, key, JSON.stringify({ keys: Object.keys(patch) })]);
    });
    cache.set(key, r.data);
    return r.data as SectionValue<K>;
  }

  return { get, update, clearCache: () => cache.clear() };
}
