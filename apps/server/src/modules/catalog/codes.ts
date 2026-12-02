// SKUs and barcodes. Every variant has a SKU (one is made when none is given: the product's initials, then a short
// code for each option value, e.g. TBV-RED-M) and SKUs are unique, whatever their case. A barcode is optional and
// unique too; a GTIN (EAN-13, UPC-A, EAN-8, GTIN-14) must have the right check digit, anything else is a free code
// (Code 128). Barcodes made here are EAN-13s in the in-store range (20…), from a counter, so they never clash with a
// manufacturer's. The admin has the same rules (src/pages/products/codes.ts) to show them as you type.
import type { Tx } from '../../db/pool.ts';
import { badRequest } from '../../lib/errors.ts';

type Q = Pick<Tx, 'query'>;

const words = (s: string) => s.normalize('NFKD').replace(/[^A-Za-z0-9 ]+/g, ' ').trim().split(/\s+/).filter(Boolean);

// "Terracotta Bud Vase" → TBV, "Brass Lamp" → BRALAM, "Lamp" → LAMP.
export function skuPrefix(title: string) {
  const w = words(title);
  if (!w.length) return 'SKU';
  const p = w.length >= 3 ? w.slice(0, 4).map((x) => x[0]).join('') : w.length === 2 ? w.map((x) => x.slice(0, 3)).join('') : w[0].slice(0, 4);
  return p.toUpperCase();
}
// An option value's code: short ones as they are (S, XL, 500ML), longer ones their first three letters (Charcoal → CHA).
export function optionCode(value: string) {
  const c = words(value).join('').toUpperCase();
  return c.length <= 4 ? c : c.slice(0, 3);
}
export const skuFor = (prefix: string, values: string[]) => [prefix, ...values.map(optionCode)].filter(Boolean).join('-');

// GTIN check digit: from the right, digits weigh 3, 1, 3, 1…
export function checkDigit(body: string) {
  let sum = 0;
  for (let i = 0; i < body.length; i++) sum += Number(body[body.length - 1 - i]) * (i % 2 === 0 ? 3 : 1);
  return (10 - (sum % 10)) % 10;
}
// null: fine. Otherwise what's wrong with it.
export function barcodeProblem(code: string): string | null {
  if (!/^[\x21-\x7E]{1,48}$/.test(code)) return 'use letters, digits and - . / + only (no spaces), up to 48';
  if (/^\d+$/.test(code) && [8, 12, 13, 14].includes(code.length)) {
    const want = checkDigit(code.slice(0, -1));
    if (Number(code.at(-1)) !== want) return `the last digit should be ${want} (its check digit)`;
  }
  return null;
}

// Barcodes nobody uses yet, from the counter.
export async function newBarcodes(db: Q, n: number) {
  const out: string[] = [];
  while (out.length < n) {
    const seq = Number((await db.query<{ n: string }>(`SELECT nextval('barcode_seq')::text AS n`)).rows[0].n);
    const body = `20${String(seq).padStart(10, '0')}`;
    const code = `${body}${checkDigit(body)}`;
    const used = await db.query('SELECT 1 FROM variants WHERE barcode = $1 AND deleted_at IS NULL', [code]);
    if (!used.rows[0]) out.push(code);
  }
  return out;
}

// SKUs and barcodes already used by another product's variants (or another variant than `keep`): who has each.
export async function codesTaken(db: Q, productId: string | null, skus: string[], barcodes: string[]) {
  const r = await db.query<{ sku: string | null; barcode: string | null; who: string }>(
    `SELECT v.sku, v.barcode, p.title || CASE WHEN v.title = 'Default' THEN '' ELSE ' · ' || v.title END AS who
     FROM variants v JOIN products p ON p.id = v.product_id
     WHERE v.deleted_at IS NULL AND p.deleted_at IS NULL AND ($1::text IS NULL OR v.product_id <> $1)
       AND (lower(v.sku) = ANY($2) OR v.barcode = ANY($3))`, [productId, skus.map((s) => s.toLowerCase()), barcodes]);
  const sku: Record<string, string> = {}, barcode: Record<string, string> = {};
  for (const x of r.rows) {
    const s = skus.find((k) => k.toLowerCase() === x.sku?.toLowerCase());
    if (s) sku[s] = x.who;
    if (x.barcode && barcodes.includes(x.barcode)) barcode[x.barcode] = x.who;
  }
  return { sku, barcode };
}

type V = { title: string; sku?: string | null; barcode?: string | null; options: Record<string, string> };

// Tidy, check and complete a product's SKUs and barcodes before they're written: blank SKUs are made, a duplicate
// (here or on another product) or a wrong check digit is refused, saying which.
export async function settleCodes<T extends V>(db: Q, productId: string | null, title: string, options: { title: string }[], variants: T[]): Promise<T[]> {
  const out = variants.map((v) => ({ ...v, sku: v.sku?.trim() || null, barcode: v.barcode?.replace(/\s+/g, '') || null }));
  const seenSku = new Map<string, string>(), seenBar = new Map<string, string>();
  for (const v of out) {
    if (v.barcode) {
      const bad = barcodeProblem(v.barcode);
      if (bad) throw badRequest('invalid_barcode', `Barcode ${v.barcode} (${v.title}): ${bad}`);
      if (seenBar.has(v.barcode)) throw badRequest('duplicate_barcode', `${seenBar.get(v.barcode)} and ${v.title} have the same barcode ${v.barcode}`);
      seenBar.set(v.barcode, v.title);
    }
    if (v.sku) {
      const k = v.sku.toLowerCase();
      if (seenSku.has(k)) throw badRequest('duplicate_sku', `${seenSku.get(k)} and ${v.title} have the same SKU ${v.sku}`);
      seenSku.set(k, v.title);
    }
  }
  const given = out.filter((v) => v.sku).map((v) => v.sku!);
  const taken = await codesTaken(db, productId, given, [...seenBar.keys()]);
  for (const [s, who] of Object.entries(taken.sku)) throw badRequest('sku_taken', `SKU ${s} is already used by ${who}`);
  for (const [b, who] of Object.entries(taken.barcode)) throw badRequest('barcode_taken', `Barcode ${b} is already used by ${who}`);
  // Blank SKUs: made from the title and the options, kept unique (…-2, …-3 when needed).
  const prefix = skuPrefix(title);
  for (const v of out) {
    if (v.sku) continue;
    const base = skuFor(prefix, options.map((o) => v.options[o.title] ?? '').filter(Boolean));
    for (let i = 1; ; i++) {
      const s = i === 1 ? base : `${base}-${i}`;
      if (seenSku.has(s.toLowerCase())) continue;
      if (Object.keys((await codesTaken(db, productId, [s], [])).sku).length) continue;
      v.sku = s;
      seenSku.set(s.toLowerCase(), v.title);
      break;
    }
  }
  return out as T[];
}
