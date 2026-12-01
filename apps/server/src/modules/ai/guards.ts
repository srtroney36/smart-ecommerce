// Hard guards on every agent reply, after the model and before anything reaches a customer. Pure functions.
//   - words: no markdown, no links, at most 3 bubbles, banned words removed
//   - money: every amount in the reply must be one the shop's data produced (a price, a delivery charge, a total
//     from order_total). An amount nobody computed is "unverified": in Automatic mode that reply becomes a draft
//     for a person instead of being sent.
//   - money safety: a customer talking about money they sent always goes to a person
//   - cards, photos, chips and the order only reference products and variants that exist
import { normalizePhone, toLatinDigits } from '../../lib/phone.ts';
import { canonicalDistrict } from '../commerce/pricing.ts';
import type { AgentOutput } from './contract.ts';

export type GuardFlag = string;

export function cleanMessages(messages: string[], banned: string[]): { messages: string[]; flags: GuardFlag[] } {
  const flags: GuardFlag[] = [];
  let out = messages.map((m) => String(m).normalize('NFC')
    .replace(/\*\*|__|`/g, '').replace(/^#+\s*/gm, '').replace(/^\s*[-•*]\s+/gm, '')
    .replace(/\s*https?:\/\/\S+/g, '').replace(/\s+—\s+|—/g, ', ').trim());
  for (const w of banned) {
    const re = new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi');
    if (out.some((m) => re.test(m))) { flags.push(`banned_word:${w}`); out = out.map((m) => m.replace(re, '').replace(/\s{2,}/g, ' ').trim()); }
  }
  out = out.filter(Boolean).map((m) => m.slice(0, 1000));
  if (out.length > 3) { out = [...out.slice(0, 2), out.slice(2).join(' ').slice(0, 1000)]; flags.push('merged_bubbles'); }
  return { messages: out, flags };
}

// Amounts of money written in a reply: "৳2,150", "2150 টাকা", "২১৫০ টাকা", "Tk 120", "120tk".
export function moneyAmounts(text: string): number[] {
  const t = toLatinDigits(text).replace(/(\d),(\d{2,3})/g, '$1$2');
  const out: number[] = [];
  for (const m of t.matchAll(/(?:৳|tk\.?|taka|টাকা|bdt)\s*(\d{2,7}(?:\.\d{1,2})?)|(\d{2,7}(?:\.\d{1,2})?)\s*(?:৳|tk\b|taka|টাকা|bdt)/gi)) out.push(Number(m[1] ?? m[2]));
  return out;
}

export function checkMoney(messages: string[], allowed: Set<number>): GuardFlag[] {
  const bad = [...new Set(messages.flatMap(moneyAmounts))].filter((n) => ![...allowed].some((a) => Math.abs(a - n) < 0.01));
  return bad.map((n) => `price_unverified:${n}`);
}

// The customer says they sent money, sends a payment proof, or wants money back.
const MONEY_CLAIM = /(টাকা|taka|tk|money|payment|পেমেন্ট|bkash|বিকাশ|nagad|নগদ|rocket|রকেট)[^\n]{0,25}(পাঠিয়েছি|পাঠাইছি|পাঠালাম|দিয়েছি|দিলাম|pathaisi|pathaichi|pathiyechi|pathalam|pathiye|dilam|disi|sent|send kor|transfer|ফেরত|ferot|refund|return)|(refund|ফেরত দিন|money back|taka ferot)/i;
export const isMoneyClaim = (customerText: string) => MONEY_CLAIM.test(customerText);

export type Catalog = { handles: Set<string>; variants: Map<string, { handle: string; price: number; available: boolean }> };

export type CleanOrder = { name: string; phone: string | null; address: string; area: string; district: string | null;
  items: { variant_id: string; quantity: number }[]; payment_method: 'cod' | 'bkash' | 'unknown'; confirmed: boolean; complete: boolean };

export function cleanOrder(o: AgentOutput['order'], catalog: Catalog): CleanOrder {
  const items = o.items
    .map((i) => ({ variant_id: String(i.variant_id), quantity: Math.max(1, Math.min(50, Math.round(Number(i.quantity) || 1))) }))
    .filter((i) => catalog.variants.has(i.variant_id));
  const phone = normalizePhone(o.phone);
  const district = canonicalDistrict(o.district);
  const name = o.name.trim().slice(0, 100);
  const address = o.address.trim().slice(0, 500);
  const complete = !!(name && phone && address.length >= 3 && district && items.length);
  return { name, phone, address, area: o.area.trim().slice(0, 100), district, items, payment_method: o.payment_method, confirmed: o.confirmed && complete, complete };
}

export type Guarded = {
  messages: string[]; show_products: string[]; send_image: string | null; quick_replies: string[];
  handoff: boolean; handoff_reason: string; needs_human: boolean; owner_note: string; order: CleanOrder; flags: GuardFlag[];
  // The reply must wait for a person even in Automatic mode.
  hold_for_review: boolean;
};

export function guardReply(out: AgentOutput, o: { banned: string[]; allowedAmounts: Set<number>; catalog: Catalog; customerText: string; sentCards: Set<string> }): Guarded {
  const { messages, flags } = cleanMessages(out.messages, o.banned);
  let handoff = out.handoff;
  let handoffReason = out.handoff_reason;
  let ownerNote = out.owner_note;
  if (!handoff && isMoneyClaim(o.customerText)) {
    handoff = true;
    handoffReason = handoffReason || 'Customer is talking about money they sent';
    ownerNote = ownerNote || 'Check the payment app before answering. If the money is not there, say so calmly. Be careful: "I sent money by mistake, please send it back" is a common scam. Never send money back without seeing it arrive.';
    flags.push('money_claim_handoff');
  }
  const moneyFlags = handoff ? [] : checkMoney(messages, o.allowedAmounts);
  flags.push(...moneyFlags);
  const products = [...new Set(out.show_products)].filter((h) => o.catalog.handles.has(h)).slice(0, 5);
  if (products.length && products.every((h) => o.sentCards.has(h))) flags.push('repeated_cards');
  const order = cleanOrder(out.order, o.catalog);
  if (out.order.confirmed && !order.confirmed) flags.push('order_incomplete');
  if (!messages.length && !products.length) flags.push('empty_reply');
  return {
    messages,
    show_products: flags.includes('repeated_cards') ? [] : products,
    send_image: out.send_image && o.catalog.handles.has(out.send_image) ? out.send_image : null,
    quick_replies: handoff ? [] : out.quick_replies.map((q) => q.trim()).filter(Boolean).slice(0, 4).map((q) => q.slice(0, 20)),
    handoff, handoff_reason: handoffReason, needs_human: out.needs_human || handoff || moneyFlags.length > 0, owner_note: ownerNote,
    order, flags, hold_for_review: moneyFlags.length > 0 || flags.includes('empty_reply'),
  };
}
