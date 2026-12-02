// Prefixed, time-sortable ids: "ord_01JD8Z4K9S2X7M3QF5R6T8V0WY". 10 chars of millisecond time then 16 of
// randomness, Crockford base32, so ids sort by creation and say what they are in logs and URLs.
import { randomBytes } from 'node:crypto';

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export const ID_PREFIXES = {
  product: 'prod', variant: 'var', option: 'opt', image: 'img', category: 'pcat', collection: 'pcol', brand: 'brand',
  customer: 'cus', address: 'addr', cart: 'cart', cartItem: 'citem', promotion: 'promo', zone: 'zone',
  order: 'ord', orderItem: 'oitem', fulfillment: 'ful', transaction: 'txn', paymentSession: 'pay', return: 'ret',
  flag: 'flag', batch: 'batch', movement: 'smv', supplier: 'sup', staff: 'usr', role: 'role', media: 'med',
  section: 'hsec', slide: 'hsld', post: 'post', blogCategory: 'bcat', page: 'page', review: 'rev',
  ledger: 'led', partner: 'prt', asset: 'fxa', marketing: 'mkt', account: 'acc', employee: 'emp', payout: 'cpo', courierAdjustment: 'cadj', transfer: 'xfer', conversation: 'conv', draft: 'drft', customItem: 'custom',
} as const;
export type IdKind = keyof typeof ID_PREFIXES;

function encodeTime(ms: number) {
  let out = '';
  for (let i = 0; i < 10; i++) {
    out = ALPHABET[ms % 32] + out;
    ms = Math.floor(ms / 32);
  }
  return out;
}

function encodeRandom(n: number) {
  const bytes = randomBytes(n);
  let out = '';
  for (let i = 0; i < n; i++) out += ALPHABET[bytes[i] % 32];
  return out;
}

export function newId(kind: IdKind): string {
  return `${ID_PREFIXES[kind]}_${encodeTime(Date.now())}${encodeRandom(16)}`;
}

// An opaque random token (sessions, web-chat visitors, share links).
export const newToken = (bytes = 32) => randomBytes(bytes).toString('base64url');

// URL handle from a title: "Ceramic Vase — Large" → "ceramic-vase-large". Bangla and other scripts are kept
// out of handles (URLs stay ASCII); a title with no latin letters falls back to the id-ish suffix.
export function slugify(text: string, fallback = 'item') {
  const s = text.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80).replace(/-+$/, '');
  return s || `${fallback}-${encodeRandom(6).toLowerCase()}`;
}
