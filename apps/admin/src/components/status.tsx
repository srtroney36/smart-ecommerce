// Every status as a word plus a colour (never colour alone).
import { Badge, type Tone } from './ui.tsx';
import { label } from '../lib/format.ts';

const ORDER: Record<string, Tone> = { draft: 'grey', pending: 'orange', confirmed: 'blue', completed: 'green', cancelled: 'red' };
const PAYMENT: Record<string, Tone> = { not_paid: 'grey', awaiting: 'orange', partially_paid: 'orange', paid: 'green', partially_refunded: 'purple', refunded: 'purple', refund_due: 'red' };
const FULFIL: Record<string, Tone> = { not_fulfilled: 'grey', partially_fulfilled: 'blue', fulfilled: 'blue', partially_shipped: 'blue', shipped: 'blue', partially_delivered: 'green', delivered: 'green', returned: 'red', cancelled: 'red' };
const PARCEL: Record<string, Tone> = { packed: 'grey', shipped: 'blue', delivered: 'green', returning: 'orange', returned: 'red', cancelled: 'red' };
const STAGE: Record<string, Tone> = { new: 'grey', browsing: 'grey', interested: 'blue', considering: 'orange', ready_to_order: 'brand', ordered: 'green', support: 'purple', lost: 'red' };

export const OrderStatus = ({ s }: { s: string }) => <Badge tone={ORDER[s] ?? 'grey'}>{label(s)}</Badge>;
export const PaymentStatus = ({ s, method }: { s: string; method?: string }) =>
  <Badge tone={PAYMENT[s] ?? 'grey'}>{s === 'awaiting' && method === 'cod' ? 'COD due' : label(s)}</Badge>;
export const FulfilStatus = ({ s }: { s: string }) => <Badge tone={FULFIL[s] ?? 'grey'}>{label(s)}</Badge>;
export const ParcelStatus = ({ s }: { s: string }) => <Badge tone={PARCEL[s] ?? 'grey'}>{label(s)}</Badge>;
export const ChatStage = ({ s }: { s: string }) => <Badge tone={STAGE[s] ?? 'grey'}>{label(s)}</Badge>;

const CHANNEL: Record<string, { label: string; icon: string }> = {
  messenger: { label: 'Messenger', icon: 'ⓜ' }, instagram: { label: 'Instagram', icon: '◎' }, whatsapp: { label: 'WhatsApp', icon: '✆' },
  web: { label: 'Website chat', icon: '◍' }, webchat: { label: 'Website chat', icon: '◍' }, website: { label: 'Website', icon: '⌂' },
  tiktok: { label: 'TikTok', icon: '♪' }, phone: { label: 'Phone', icon: '☎' }, walk_in: { label: 'Walk-in', icon: '⚑' }, facebook: { label: 'Facebook', icon: 'f' }, other: { label: 'Other', icon: '·' },
};
// A channel's name and mark, for places that style it themselves.
export const channelOf = (c: string) => CHANNEL[c] ?? { label: label(c), icon: '·' };
export const Channel = ({ c }: { c: string }) => <span className="inline-flex items-center gap-1 text-xs text-ink-soft"><span aria-hidden>{CHANNEL[c]?.icon ?? '·'}</span>{CHANNEL[c]?.label ?? label(c)}</span>;
