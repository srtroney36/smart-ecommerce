// The inbox's channels: what each can show in one reply, and when the shop may write. Pure.
//
// Meta's rule for Messenger, Instagram and WhatsApp: a business may write freely for 24 hours after the customer's
// last message; after that the conversation is closed until they write again. The website chat has no window.
export const CHANNELS = ['messenger', 'instagram', 'whatsapp', 'web', 'simulator'] as const;
export type Channel = (typeof CHANNELS)[number];
export const INBOX_CHANNELS = ['messenger', 'instagram', 'whatsapp', 'web'] as const;

// cards: a carousel of product cards; chips: tap-to-answer buttons; buttons_max: how many chips a reply may carry.
export type Capabilities = { cards: boolean; chips: boolean; images: boolean; buttons_max: number };
export const CAPABILITIES: Record<Channel, Capabilities> = {
  messenger: { cards: true, chips: true, images: true, buttons_max: 3 },
  instagram: { cards: true, chips: true, images: true, buttons_max: 3 },
  // No carousel on WhatsApp outside approved templates: cards become text with a link. Chips are reply buttons.
  whatsapp: { cards: false, chips: true, images: true, buttons_max: 3 },
  web: { cards: true, chips: true, images: true, buttons_max: 5 },
  simulator: { cards: true, chips: true, images: true, buttons_max: 5 },
};

const WINDOW_HOURS: Record<Channel, number | null> = { messenger: 24, instagram: 24, whatsapp: 24, web: null, simulator: null };

export function windowEndsAt(channel: Channel, lastInboundAt: Date | string | null | undefined): Date | null {
  const h = WINDOW_HOURS[channel];
  if (h == null || !lastInboundAt) return null;
  return new Date(new Date(lastInboundAt).getTime() + h * 3600_000);
}

export function windowOpen(channel: Channel, lastInboundAt: Date | string | null | undefined, now = new Date()) {
  if (WINDOW_HOURS[channel] == null) return true;
  const ends = windowEndsAt(channel, lastInboundAt);
  return !!ends && ends.getTime() > now.getTime();
}

// Where an order taken in a chat comes from (orders.source).
export const ORDER_SOURCE: Record<Channel, 'messenger' | 'instagram' | 'whatsapp' | 'webchat' | 'other'> = {
  messenger: 'messenger', instagram: 'instagram', whatsapp: 'whatsapp', web: 'webchat', simulator: 'other',
};

// ----- a reply, and its shape for one channel -----
export type Card = { handle: string; title: string; price: number | null; image_url: string | null; url: string | null };
export type Reply = { messages: string[]; images: string[]; cards: Card[]; chips: string[] };

const taka = (n: number) => `৳${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const CHIP_CHARS = 20;

// Fit a reply to what the channel can show: cards become text where there are none, chips are cut to the channel's
// number and length (Messenger's quick replies and WhatsApp's buttons stop at 20 characters).
export function shapeReply(r: Reply, caps: Capabilities): Reply {
  const out: Reply = { messages: r.messages.map((m) => m.trim()).filter(Boolean), images: [], cards: [], chips: [] };
  if (caps.images) out.images = r.images.slice(0, 5);
  else if (r.images.length) out.messages.push(r.images.join('\n'));
  if (caps.cards) out.cards = r.cards.slice(0, 10);
  else for (const c of r.cards) out.messages.push([c.title, c.price != null ? taka(c.price) : '', c.url ?? ''].filter(Boolean).join('\n'));
  const chips = [...new Set(r.chips.map((c) => c.trim()).filter(Boolean))];
  if (caps.chips && caps.buttons_max > 0) out.chips = chips.slice(0, caps.buttons_max).map((c) => (c.length > CHIP_CHARS ? `${c.slice(0, CHIP_CHARS - 1)}…` : c));
  else if (chips.length) out.messages.push(chips.map((c) => `• ${c}`).join('\n'));
  return out;
}

export const isEmptyReply = (r: Reply) => !r.messages.length && !r.images.length && !r.cards.length && !r.chips.length;
