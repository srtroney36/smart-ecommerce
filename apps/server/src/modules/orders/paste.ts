// Paste to fill: a confirmation message (or a screenshot of one) read into a new order's fields: who, where, what,
// and the money said in it. Text is read by rules (labelled lines in English or Bangla, any 01XXXXXXXXX number, the
// shop's own product names, district and Dhaka area names), so it works with no AI. With the AI configured it reads
// text and screenshots alike, and the rules fill whatever it left out. Nothing is saved: staff check the form first.
import type { Ctx } from '../../context.ts';
import type { Tx } from '../../db/pool.ts';
import { badRequest, conflict } from '../../lib/errors.ts';
import { normalizePhone } from '../../lib/phone.ts';
import { aiConfigured, extractJson } from '../ai/provider.ts';
import { canonicalDistrict, DISTRICTS } from '../commerce/pricing.ts';

type Q = Pick<Tx, 'query'>;
export type PasteItem = { variant_id: string | null; title: string; variant_title: string | null; quantity: number; unit_price: number; available: number | null; thumbnail: string | null };
export type PasteFill = {
  customer: { name: string | null; phone: string | null; alt_phone: string | null };
  shipping: { address: string | null; area: string | null; district: string | null };
  items: PasteItem[];
  unmatched: string[]; // products the message names that aren't in the catalog
  customer_note: string | null;
  delivery_charge: number | null; discount: number | null;
  advance: { amount: number; method: string; reference: string | null } | null;
};
type Variant = { id: string; product_title: string; title: string; sku: string | null; price: number; available: number | null; thumbnail: string | null };

const BN_DIGITS = '০১২৩৪৫৬৭৮৯';
const ascii = (s: string) => s.replace(/[০-৯]/g, (c) => String(BN_DIGITS.indexOf(c)));
const words = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length >= 2);
const STOP = new Set(['the', 'and', 'of', 'with', 'for', 'a', 'an', 'set', 'default']);
// Words a product line carries besides the product: how many, the price, politeness.
const NOISE = /^(\d+|x\d+|\d+x|\d+(pcs?|টি|টা|পিস)|[০-৯]+(টি|টা)?|টি|টা|পিস)$/;
const FILLER = new Set(['pcs', 'pc', 'piece', 'pieces', 'qty', 'quantity', 'size', 'color', 'colour', 'tk', 'taka', 'bdt', 'please', 'plz', 'one', 'two', 'three', 'and', 'with', 'the', 'টাকা']);
const num = (s: string | undefined) => { const m = ascii(s ?? '').replace(/,/g, '').match(/\d+(?:\.\d+)?/); return m ? Number(m[0]) : null; };

// The shop's products, as the form adds them (what's free on the shelf, when tracked).
async function catalog(db: Q): Promise<Variant[]> {
  return (await db.query<Variant>(`SELECT v.id, p.title AS product_title, v.title, v.sku, v.price::float AS price, COALESCE(v.image_url, p.thumbnail) AS thumbnail,
      CASE WHEN NOT v.manage_inventory OR v.allow_backorder OR p.is_made_to_order THEN NULL ELSE GREATEST(0, v.stock_on_hand - v.stock_reserved) END AS available
    FROM variants v JOIN products p ON p.id = v.product_id WHERE v.deleted_at IS NULL AND p.deleted_at IS NULL AND p.status <> 'archived'
    ORDER BY p.title, v.position NULLS LAST, v.title LIMIT 2000`)).rows;
}
const toItem = (v: Variant, quantity: number, unit_price?: number | null): PasteItem => ({
  variant_id: v.id, title: v.product_title, variant_title: v.title === 'Default' ? null : v.title, quantity,
  unit_price: unit_price && unit_price > 0 ? unit_price : Number(v.price), available: v.available, thumbnail: v.thumbnail,
});

// ---------------------------------------------------------------- places

const BN_DISTRICTS: Record<string, string> = {
  'ঢাকা': 'Dhaka', 'চট্টগ্রাম': 'Chattogram', 'চট্রগ্রাম': 'Chattogram', 'গাজীপুর': 'Gazipur', 'নারায়ণগঞ্জ': 'Narayanganj', 'নারায়নগঞ্জ': 'Narayanganj',
  'সিলেট': 'Sylhet', 'খুলনা': 'Khulna', 'রাজশাহী': 'Rajshahi', 'বরিশাল': 'Barishal', 'রংপুর': 'Rangpur', 'ময়মনসিংহ': 'Mymensingh',
  'কুমিল্লা': 'Cumilla', 'বগুড়া': 'Bogura', 'যশোর': 'Jashore', 'কক্সবাজার': "Cox's Bazar", 'নোয়াখালী': 'Noakhali', 'ফেনী': 'Feni', 'টাঙ্গাইল': 'Tangail',
  'নরসিংদী': 'Narsingdi', 'মুন্সিগঞ্জ': 'Munshiganj', 'মানিকগঞ্জ': 'Manikganj', 'দিনাজপুর': 'Dinajpur', 'পাবনা': 'Pabna', 'কুষ্টিয়া': 'Kushtia',
};
// Dhaka's areas (and the district's towns): an address naming one is in Dhaka.
const DHAKA_AREAS = ['Mirpur', 'Uttara', 'Dhanmondi', 'Gulshan', 'Banani', 'Mohammadpur', 'Badda', 'Rampura', 'Motijheel', 'Khilgaon', 'Bashundhara',
  'Mohakhali', 'Tejgaon', 'Farmgate', 'Jatrabari', 'Demra', 'Shyamoli', 'Lalbagh', 'Malibagh', 'Moghbazar', 'Baridhara', 'Cantonment', 'Wari',
  'Keraniganj', 'Savar', 'Banasree', 'Basabo', 'Khilkhet', 'Pallabi', 'Kafrul', 'Agargaon', 'Azimpur', 'Hazaribagh', 'Shahbagh', 'Paltan',
  'Ramna', 'Sabujbagh', 'Shantinagar', 'Mugda', 'Kalabagan', 'Adabor', 'Shewrapara', 'Kazipara', 'Aftabnagar', 'Niketan', 'Lalmatia', 'Gabtoli',
  'Ashulia', 'Dohar', 'Nawabganj', 'Dhamrai', 'Bashabo', 'Nikunja', 'Kuril', 'Notun Bazar', 'Mohakhali DOHS', 'Banani DOHS', 'Baridhara DOHS', 'Mirpur DOHS'];
const BN_DHAKA_AREAS: Record<string, string> = { 'মিরপুর': 'Mirpur', 'উত্তরা': 'Uttara', 'ধানমন্ডি': 'Dhanmondi', 'গুলশান': 'Gulshan', 'বনানী': 'Banani',
  'মোহাম্মদপুর': 'Mohammadpur', 'বাড্ডা': 'Badda', 'রামপুরা': 'Rampura', 'মতিঝিল': 'Motijheel', 'খিলগাঁও': 'Khilgaon', 'বসুন্ধরা': 'Bashundhara',
  'মহাখালী': 'Mohakhali', 'তেজগাঁও': 'Tejgaon', 'যাত্রাবাড়ী': 'Jatrabari', 'সাভার': 'Savar', 'কেরানীগঞ্জ': 'Keraniganj', 'বাসাবো': 'Basabo' };
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The district a text names (the last one wins: addresses end with it), else Dhaka when it names a Dhaka area.
export function districtIn(text: string): { district: string | null; area: string | null } {
  let best: { d: string; at: number } | null = null;
  const consider = (d: string, at: number) => { if (at >= 0 && (!best || at > best.at)) best = { d, at }; };
  const lower = text.toLowerCase();
  for (const d of DISTRICTS) {
    const m = [...lower.matchAll(new RegExp(`(?<![\\p{L}])${escape(d.toLowerCase())}(?![\\p{L}])`, 'gu'))].pop();
    if (m) consider(d, m.index!);
  }
  for (const a of ['chittagong', 'comilla', 'barisal', 'bogra', 'jessore', 'coxs bazar', 'cox bazar']) {
    const at = lower.lastIndexOf(a);
    if (at >= 0) consider(canonicalDistrict(a.replace('cox bazar', 'coxs bazar')) ?? 'Dhaka', at);
  }
  for (const [bn, d] of Object.entries(BN_DISTRICTS)) consider(d, text.lastIndexOf(bn));
  let area: string | null = null;
  for (const a of [...DHAKA_AREAS].sort((x, y) => y.length - x.length)) {
    if (new RegExp(`(?<![\\p{L}])${escape(a.toLowerCase())}(?![\\p{L}])`, 'u').test(lower)) { area = a; break; }
  }
  if (!area) for (const [bn, a] of Object.entries(BN_DHAKA_AREAS)) if (text.includes(bn)) { area = a; break; }
  const found = best as { d: string; at: number } | null;
  return { district: found?.d ?? (area ? 'Dhaka' : null), area };
}

// ---------------------------------------------------------------- products

// The catalog product a piece of text names: most of its title's words there (or its SKU), the colour or size it
// names picking the variant. Returns the variant and how sure (share of the title's words found).
function matchProduct(text: string, vs: Variant[]): { v: Variant; score: number } | null {
  const have = new Set(words(text));
  const raw = text.toLowerCase();
  let best: { v: Variant; score: number; vscore: number } | null = null;
  for (const v of vs) {
    // A SKU names it only when it reads as a code (a digit or a dash in it, like TBV-RED-M): one that's a plain word
    // (LAMP, made from a one-word title) would catch "Bamboo Lamp"; its title is matched below anyway.
    if (v.sku && v.sku.length >= 3 && /[\d-]/.test(v.sku) && new RegExp(`(?<![\\p{L}\\p{N}])${escape(v.sku.toLowerCase())}(?![\\p{L}\\p{N}])`, 'u').test(raw)) {
      return { v, score: 1 };
    }
    const tw = words(v.product_title).filter((w) => !STOP.has(w));
    if (!tw.length) continue;
    const hit = tw.filter((w) => have.has(w) || (w.length >= 5 && [...have].some((h) => h.length >= 4 && (h.startsWith(w.slice(0, -1)) || w.startsWith(h)))));
    const score = hit.length / tw.length;
    if (score < 0.6 || !hit.some((w) => w.length >= 4)) continue;
    const vw = v.title === 'Default' ? [] : words(v.title);
    // And most of what the text says is this product (so "Bamboo Lamp" isn't the shop's "Lamp"), unless it names a
    // longer title in full.
    const said = [...have].filter((w) => !NOISE.test(w) && !FILLER.has(w));
    const coverage = said.filter((w) => tw.includes(w) || vw.includes(w) || hit.some((h) => h.length >= 5 && (w.startsWith(h.slice(0, -1)) || h.startsWith(w)))).length / Math.max(1, said.length);
    if (coverage < 0.6 && !(score === 1 && tw.length >= 2)) continue;
    const vscore = vw.length ? vw.filter((w) => have.has(w)).length / vw.length : 0;
    if (!best || score > best.score || (score === best.score && (vscore > best.vscore || (vscore === best.vscore && (v.available ?? 1) > (best.v.available ?? 1))))) {
      best = { v, score, vscore };
    }
  }
  return best ? { v: best.v, score: best.score } : null;
}
// How many: "x2", "2 pcs", "2টি", "qty 2", or a number leading the line; else 1.
function quantityIn(text: string): number {
  const t = ascii(text);
  const m = t.match(/(?:^|\s)(?:x|×|\*)\s*(\d{1,3})(?!\d)/i) ?? t.match(/(?<![\d.])(\d{1,3})\s*(?:x|×|pcs?\b|pieces?\b|units?\b|টি|টা|পিস|সেট)/i)
    ?? t.match(/(?:qty|quantity|পরিমাণ|পরিমান)\s*[:=]?\s*(\d{1,3})/i) ?? t.match(/^\s*(\d{1,2})\s+(?=\p{L})/u);
  const n = m ? Number(m[1]) : 1;
  return n >= 1 && n <= 1000 ? n : 1;
}

// ---------------------------------------------------------------- the rules

const LABELS: [keyof typeof FIELDS, RegExp][] = [
  ['alt_phone', /(alt|alternative|another|second|other|2nd|বিকল্প|অন্য|আরেকটি)\b.*(phone|mobile|number|no\b|নম্বর|নাম্বার|ফোন|মোবাইল)/i],
  ['phone', /phone|mobile|number|contact|cell|whats\s?app|imo|মোবাইল|ফোন|নম্বর|নাম্বার|যোগাযোগ/i],
  ['name', /^(customer\s*|full\s*|receiver'?s?\s*|recipient\s*)?name$|^নাম|কাস্টমার|গ্রাহক|প্রাপক/i],
  ['address', /address|addr|location|ঠিকানা|এড্রেস|অ্যাড্রেস|লোকেশন/i],
  ['area', /^(area|thana|upazila|upozila|police\s*station|ps|এলাকা|থানা|উপজেলা)$/i],
  ['district', /^(district|city|zilla|zila|জেলা|জিলা|শহর)$/i],
  ['delivery', /delivery|shipping|courier|ডেলিভারি|ডেলিভারী|কুরিয়ার/i],
  ['advance', /advance|paid|payment|অগ্রিম|পেইড|পরিশোধ/i],
  ['discount', /discount|less|ছাড়|ছাড়|ডিসকাউন্ট/i],
  ['reference', /trx|txn|transaction|trxid|ট্রানজেকশন/i],
  ['note', /note|remark|comment|instruction|নোট|মন্তব্য/i],
  ['variant', /^(size|colou?r|variant|সাইজ|কালার|রং|রঙ)$/i],
  ['quantity', /^(qty|quantity|pcs|পরিমাণ|পরিমান)$/i],
  ['product', /product|item|order|প্রোডাক্ট|পণ্য|পন্য|অর্ডার|আইটেম/i],
  ['total', /total|সর্বমোট|মোট/i],
];
const FIELDS = { name: 1, phone: 1, alt_phone: 1, address: 1, area: 1, district: 1, delivery: 1, advance: 1, discount: 1, reference: 1, note: 1, variant: 1, quantity: 1, product: 1, total: 1 };
const GREETING = /^(hi|hello|salam|assalamu?|আসসালামু|সালাম|thanks?|thank you|ধন্যবাদ|ok|okay|জি|ji|dear|sir|apu|vai|bhai|ভাই|আপু)\b/i;
const ADDRESS_WORDS = /\b(house|road|rd|sector|block|flat|lane|holding|village|vill|post|para|bazar|avenue|street|floor|tower|dohs|mosque|school|near|opposite)\b|বাসা|বাড়ি|রোড|সেক্টর|ব্লক|গ্রাম|পোস্ট|বাজার|মোড়|ফ্ল্যাট|তলা|লেন|পাড়া/i;

export function readByRules(text: string, vs: Variant[]): PasteFill {
  const fill: PasteFill = { customer: { name: null, phone: null, alt_phone: null }, shipping: { address: null, area: null, district: null }, items: [], unmatched: [],
    customer_note: null, delivery_charge: null, discount: null, advance: null };
  // One field per line; a label then ":", "=", or a spaced dash; emoji and bullets in front are dropped.
  const lines = text.split(/\r?\n/).map((l) => l.replace(/^[^\p{L}\p{N}]+/u, '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  const labelled: { field: keyof typeof FIELDS; value: string; line: number }[] = [];
  const free: { text: string; line: number }[] = [];
  lines.forEach((l, i) => {
    const m = l.match(/^([^\d:：=]{2,32}?)\s*[:：=]\s*(.*)$/) ?? l.match(/^([^\d]{2,24}?)\s+[-–—]\s+(.+)$/);
    const key = m && LABELS.find(([, re]) => re.test(m[1].trim()))?.[0];
    if (m && key) labelled.push({ field: key, value: m[2].trim(), line: i });
    else free.push({ text: l, line: i });
  });
  const get = (f: keyof typeof FIELDS) => labelled.filter((x) => x.field === f && x.value);

  // Numbers: every 01XXXXXXXXX in the text; the labelled ones decide which is which.
  const phonesIn = (s: string) => [...ascii(s).replace(/(\d)[\s-](?=\d)/g, '$1').matchAll(/(?:\+?88)?01[3-9]\d{8}/g)].map((m) => normalizePhone(m[0])).filter((p): p is string => !!p);
  const all = [...new Set(phonesIn(text))];
  const main = get('phone').flatMap((x) => phonesIn(x.value))[0] ?? all[0] ?? null;
  const alt = get('alt_phone').flatMap((x) => phonesIn(x.value))[0] ?? all.find((p) => p !== main) ?? null;
  fill.customer.phone = main;
  fill.customer.alt_phone = alt && alt !== main ? alt : null;

  // Name: labelled, else a short line of words beside the number (not a greeting, a place or a product).
  fill.customer.name = get('name')[0]?.value.replace(/\d+/g, '').trim() || null;
  if (!fill.customer.name) {
    const phoneLine = lines.findIndex((l) => main && phonesIn(l).includes(main));
    const near = free.filter((f) => Math.abs(f.line - phoneLine) <= 2 || phoneLine < 0).map((f) => f.text.replace(/(?:\+?88)?0?1[3-9][\d\s-]{8,12}/g, '').trim());
    fill.customer.name = near.find((s) => /^[\p{L}.\s]{2,40}$/u.test(s) && s.split(' ').length <= 4 && !GREETING.test(s) && !ADDRESS_WORDS.test(s)
      && !districtIn(s).district && !matchProduct(s, vs)) ?? null;
  }

  // Address: labelled (with what follows it, up to the next label), else the line that reads most like one.
  const addr = get('address')[0];
  if (addr) {
    const more = free.filter((f) => f.line > addr.line && f.line <= addr.line + 2 && !labelled.some((x) => x.line > addr.line && x.line < f.line) && !phonesIn(f.text).length && !matchProduct(f.text, vs));
    fill.shipping.address = [addr.value, ...more.map((f) => f.text)].join(', ');
  } else {
    const cand = free.map((f) => f.text).filter((s) => !phonesIn(s).length && (ADDRESS_WORDS.test(s) || (s.includes(',') && districtIn(s).district)) && !matchProduct(s, vs));
    fill.shipping.address = cand.sort((a, b) => b.length - a.length)[0] ?? null;
  }
  const placeText = [get('district')[0]?.value, get('area')[0]?.value, fill.shipping.address].filter(Boolean).join(', ');
  const place = districtIn(placeText || text);
  fill.shipping.district = canonicalDistrict(get('district')[0]?.value) ?? place.district;
  fill.shipping.area = get('area')[0]?.value || place.area;

  // Items: labelled product lines (with a size / colour or quantity line after them), else any line naming a product.
  const productLines = get('product').map((x) => ({ text: x.value, line: x.line }));
  const scan = productLines.length ? productLines : free.filter((f) => !phonesIn(f.text).length);
  const seen = new Map<string, PasteItem>();
  for (const p of scan) {
    // "2 vases, 1 bowl" or "vase + bowl": each part on its own.
    const parts = p.text.split(/\s*(?:,|\+|&|;|\band\b|এবং|\sও\s)\s*/).filter((s) => s.trim());
    const after = labelled.filter((x) => x.line > p.line && x.line <= p.line + 3);
    const variantWords = after.filter((x) => x.field === 'variant').map((x) => x.value).join(' ');
    const qtyLine = after.find((x) => x.field === 'quantity');
    let any = false;
    for (const part of parts.length > 1 ? parts : [p.text]) {
      const m = matchProduct(`${part} ${variantWords}`, vs);
      // A named product the shop doesn't have is said (in a product line), never guessed.
      if (!m) { if (productLines.length && parts.length > 1 && /\p{L}{3}/u.test(part)) fill.unmatched.push(part.trim()); continue; }
      any = true;
      const q = parts.length === 1 && qtyLine ? quantityIn(`qty ${qtyLine.value}`) : quantityIn(part);
      const prev = seen.get(m.v.id);
      if (!prev) seen.set(m.v.id, toItem(m.v, q));
      else if (productLines.length) prev.quantity += q;
    }
    if (!any && productLines.length && p.text.length >= 3) fill.unmatched.push(p.text);
  }
  fill.items = [...seen.values()];

  // Money and the rest.
  fill.delivery_charge = num(get('delivery')[0]?.value);
  fill.discount = num(get('discount')[0]?.value);
  const adv = get('advance')[0];
  const advAmount = num(adv?.value);
  if (advAmount && advAmount > 0) {
    const how = `${adv!.value} ${text}`.toLowerCase();
    const method = /nagad|নগদ/.test(how) ? 'nagad' : /bkash|bikash|বিকাশ/.test(how) ? 'bkash' : /bank|ব্যাংক/.test(how) ? 'bank' : /cash|ক্যাশ|নগদে/.test(how) ? 'cash' : 'bkash';
    const ref = get('reference')[0]?.value.match(/[A-Z0-9]{8,14}/i)?.[0] ?? adv!.value.match(/\b[A-Z0-9]{10}\b/)?.[0] ?? null;
    fill.advance = { amount: advAmount, method, reference: ref };
  }
  fill.customer_note = get('note').map((x) => x.value).join(' · ') || null;
  return fill;
}

// ---------------------------------------------------------------- the AI

const str = { type: 'string' };
const numT = { type: 'number' };
const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const SCHEMA = obj({
  name: { ...str, description: 'the customer\'s name, or ""' },
  phone: { ...str, description: 'the main mobile number (01XXXXXXXXX), or ""' },
  alt_phone: { ...str, description: 'a second number, or ""' },
  address: { ...str, description: 'the delivery address as written (house, road, area), or ""' },
  area: { ...str, description: 'the area or thana, or ""' },
  district: { ...str, description: 'one of Bangladesh\'s 64 districts in English, or ""' },
  items: { type: 'array', items: obj({
    variant_id: { ...str, description: 'the catalog id of the product and variant ordered, or "" when it is not in the catalog' },
    title: { ...str, description: 'the product as the message names it' },
    quantity: { type: 'integer' },
    unit_price: { ...numT, description: 'the unit price the message agrees on, or 0 when it gives none' },
  }) },
  delivery_charge: { ...numT, description: 'the delivery charge stated, or -1 when none is' },
  discount: { ...numT, description: 'a discount stated, or 0' },
  advance_amount: { ...numT, description: 'money already paid (advance), or 0' },
  advance_method: { type: 'string', enum: ['bkash', 'nagad', 'bank', 'cash', ''] },
  advance_reference: { ...str, description: 'the payment\'s transaction id, or ""' },
  note: { ...str, description: 'a delivery instruction or note for the order, or ""' },
});
type AiOut = { name: string; phone: string; alt_phone: string; address: string; area: string; district: string;
  items: { variant_id: string; title: string; quantity: number; unit_price: number }[];
  delivery_charge: number; discount: number; advance_amount: number; advance_method: string; advance_reference: string; note: string };

async function readByAi(ctx: Ctx, vs: Variant[], input: { text?: string; image?: { data: string; media_type: string } }): Promise<PasteFill> {
  const list = vs.slice(0, 600).map((v) => `${v.id} | ${v.product_title}${v.title !== 'Default' ? ` — ${v.title}` : ''} | ৳${v.price}${v.sku ? ` | ${v.sku}` : ''}`).join('\n');
  const system = `You read an order confirmation (a chat message, or a screenshot of one) for a Bangladeshi online shop and pull out the order's details for staff to check.
The text may be in English, Bangla or both, with Bangla digits. Take only what it says: never invent a name, number, address or product. Phone numbers are Bangladeshi mobiles (01XXXXXXXXX).
For each product ordered, give the catalog id of the matching product and variant (colour or size) from the list below; when nothing in the list matches, give "" and the product as written.
The shop's catalog (id | product — variant | price | sku):
${list}`;
  const o = await extractJson<AiOut>(ctx, { system, text: input.text?.trim() || 'Read the order in this screenshot.', image: input.image, schema: SCHEMA });
  const byId = new Map(vs.map((v) => [v.id, v]));
  const items: PasteItem[] = [];
  const unmatched: string[] = [];
  for (const it of o.items ?? []) {
    const v = byId.get(it.variant_id) ?? matchProduct(it.title, vs)?.v;
    const q = Number.isInteger(it.quantity) && it.quantity > 0 && it.quantity <= 1000 ? it.quantity : 1;
    if (v) items.push(toItem(v, q, it.unit_price));
    else if (it.title?.trim()) unmatched.push(it.title.trim());
  }
  const phone = normalizePhone(o.phone || '');
  const alt = normalizePhone(o.alt_phone || '');
  return {
    customer: { name: o.name?.trim() || null, phone, alt_phone: alt && alt !== phone ? alt : null },
    shipping: { address: o.address?.trim() || null, area: o.area?.trim() || null, district: canonicalDistrict(o.district) ?? (o.address ? districtIn(`${o.address}, ${o.area}`).district : null) },
    items, unmatched, customer_note: o.note?.trim() || null,
    delivery_charge: o.delivery_charge >= 0 ? o.delivery_charge : null, discount: o.discount > 0 ? o.discount : null,
    advance: o.advance_amount > 0 ? { amount: o.advance_amount, method: o.advance_method || 'bkash', reference: o.advance_reference?.trim() || null } : null,
  };
}

// What the AI left empty, the rules fill (text only).
function merge(a: PasteFill, b: PasteFill): PasteFill {
  return {
    customer: { name: a.customer.name ?? b.customer.name, phone: a.customer.phone ?? b.customer.phone, alt_phone: a.customer.alt_phone ?? b.customer.alt_phone },
    shipping: { address: a.shipping.address ?? b.shipping.address, area: a.shipping.area ?? b.shipping.area, district: a.shipping.district ?? b.shipping.district },
    items: a.items.length ? a.items : b.items, unmatched: a.items.length ? a.unmatched : [...a.unmatched, ...b.unmatched],
    customer_note: a.customer_note ?? b.customer_note, delivery_charge: a.delivery_charge ?? b.delivery_charge, discount: a.discount ?? b.discount, advance: a.advance ?? b.advance,
  };
}

export async function readPaste(ctx: Ctx, db: Q, input: { text?: string; image?: { data: string; media_type: string } }) {
  const text = input.text?.trim() ?? '';
  if (!text && !input.image) throw badRequest('nothing_pasted', 'Paste a message or a screenshot');
  const vs = await catalog(db);
  if (aiConfigured(ctx)) {
    try {
      const ai = await readByAi(ctx, vs, input);
      return { fill: text ? merge(ai, readByRules(text, vs)) : ai, via: 'ai' as const };
    } catch (e) {
      ctx.log.warn({ error: String((e as Error).message).slice(0, 300) }, 'paste: the AI could not read it');
      if (!text) throw conflict('not_read', 'The screenshot couldn\'t be read just now. Try again, or paste the message as text.');
    }
  } else if (!text) {
    throw conflict('ai_not_configured', 'Reading screenshots needs the AI (set AI_API_KEY on the server). Paste the message as text instead.');
  }
  return { fill: readByRules(text, vs), via: 'rules' as const };
}
