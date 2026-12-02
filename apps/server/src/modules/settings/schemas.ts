// Every settings section, its shape and its defaults. ONE store for the whole shop (settings table): a section is
// read with its defaults filled in, and written as a validated patch. Secrets are never here (src/config.ts).
import { z } from 'zod';

const url = z.string().trim().max(2000);
const text = (max = 500) => z.string().trim().max(max);
const money = z.number().min(0).max(1e9);

export const StoreSettings = z.object({
  name: text(120).default('My Store'),
  tagline: text(200).default(''),
  logo_url: url.default(''),
  favicon_url: url.default(''),
  primary_color: text(20).default('#79d601'),
  currency: z.literal('BDT').default('BDT'),
  // The "Call to order" button, the hotline and WhatsApp shown on the storefront.
  order_phone: text(40).default(''),
  hotline: text(40).default(''),
  whatsapp: text(40).default(''),
  email: text(200).default(''),
  address: text(500).default(''),
  social: z.object({
    facebook: url.default(''), instagram: url.default(''), tiktok: url.default(''), youtube: url.default(''),
  }).default({}),
  // Printed on invoices and packing slips; each falls back to the storefront contact when blank.
  invoice_phone: text(40).default(''),
  invoice_email: text(200).default(''),
  invoice_address: text(500).default(''),
  announcement: text(300).default(''),
});

export const CheckoutSettings = z.object({
  methods: z.object({
    cod: z.boolean().default(true),
    sslcommerz: z.boolean().default(false),
    bkash: z.boolean().default(false),
  }).default({}),
  // Ask for an email at checkout (phone is always required).
  ask_email: z.boolean().default(false),
  // Minutes an order waiting for its online payment holds stock before it is cancelled.
  online_payment_minutes: z.number().int().min(10).max(1440).default(60),
  // Text under the place-order button (COD terms, opening the parcel before paying, ...).
  note: text(1000).default(''),
});

export const FlagType = z.object({ key: z.string().regex(/^[a-z0-9_]{2,40}$/), name: text(80).min(1) });
export const OrderSettings = z.object({
  flag_types: z.array(FlagType).max(30).default([
    { key: 'customer_not_answering', name: 'Customer not answering' },
    { key: 'address_problem', name: 'Address problem' },
    { key: 'payment_issue', name: 'Payment to check' },
    { key: 'courier_issue', name: 'Courier issue' },
    { key: 'wrong_item', name: 'Wrong or damaged item' },
    { key: 'customer_return', name: 'Customer wants to return' },
    { key: 'customer_delay', name: 'Customer asked to wait' },
    { key: 'follow_up', name: 'Follow up' },
    { key: 'other', name: 'Other' },
  ]),
  // Website orders skip "to confirm" and land confirmed (most shops phone first, so off by default).
  auto_confirm_website: z.boolean().default(false),
  // Default packaging cost per parcel, counted in each order's profit.
  packaging_cost_per_order: money.default(0),
});

export const COURIERS = ['steadfast', 'redx', 'pathao'] as const;
export const CourierSettings = z.object({
  // The courier "Book" uses unless staff pick another.
  default: z.enum([...COURIERS, 'manual']).default('manual'),
  enabled: z.object({ steadfast: z.boolean().default(false), redx: z.boolean().default(false), pathao: z.boolean().default(false) }).default({}),
  // What each courier charges us per parcel, by zone (filled into the parcel's courier fee when booked).
  rates: z.record(z.string(), z.object({ inside_dhaka: money.default(0), outside_dhaka: money.default(0) })).default({}),
  pickup_note: text(300).default(''),
});

export const NotificationSettings = z.object({
  email: z.object({
    enabled: z.boolean().default(false),
    from_name: text(100).default(''),
    from_email: text(200).default(''),
    order_placed: z.boolean().default(true),
    order_shipped: z.boolean().default(true),
    order_cancelled: z.boolean().default(true),
  }).default({}),
  sms: z.object({
    enabled: z.boolean().default(false),
    // Generic HTTP gateway (most Bangladeshi SMS providers): GET/POST to api_url with the key, sender, number and text.
    api_url: url.default(''),
    sender_id: text(40).default(''),
    order_placed: z.boolean().default(true),
    order_confirmed: z.boolean().default(false),
    order_shipped: z.boolean().default(true),
  }).default({}),
  // Staff alerts (new order, AI hand-off, a draft waiting too long) to a Telegram chat.
  telegram: z.object({
    enabled: z.boolean().default(false),
    chat_id: text(60).default(''),
    new_order: z.boolean().default(true),
    handoff: z.boolean().default(true),
  }).default({}),
});

export const TrackingSettings = z.object({
  meta_pixel_id: text(40).default(''),
  capi_enabled: z.boolean().default(false),
  capi_test_event_code: text(60).default(''),
  ga4_id: text(40).default(''),
  gtm_id: text(40).default(''),
  tiktok_pixel_id: text(40).default(''),
});

export const AuthSettings = z.object({
  password: z.boolean().default(true),
  phone_otp: z.boolean().default(false),
  google: z.boolean().default(false),
  otp_length: z.number().int().min(4).max(8).default(6),
  otp_expiry_seconds: z.number().int().min(60).max(1800).default(300),
  otp_max_attempts: z.number().int().min(1).max(10).default(5),
  otp_resend_seconds: z.number().int().min(15).max(600).default(60),
});

export const StorefrontSettings = z.object({
  card_style: z.enum(['minimal', 'bordered', 'elevated']).default('minimal'),
  card_fields: z.object({
    brand: z.boolean().default(false), rating: z.boolean().default(true), compare_price: z.boolean().default(true),
    stock_badge: z.boolean().default(true),
  }).default({}),
  card_action: z.enum(['view', 'add_to_cart', 'buy_now']).default('add_to_cart'),
  grid_columns: z.object({ mobile: z.number().int().min(1).max(3).default(2), desktop: z.number().int().min(2).max(6).default(4) }).default({}),
  show_sold_out: z.boolean().default(true),
});

// The AI sales agent: how much it may do on its own, and what it knows about the shop beyond the catalog.
//   replies  off: nothing is sent; staff answer. suggest: a draft waits for a person. automatic: it replies itself.
//   orders   off: a chat ready to order is flagged for a person. suggest: it drafts the order for approval.
//            act_tell: it places the order and tells staff. automatic: it places the order quietly.
export const REPLY_MODES = ['off', 'suggest', 'automatic'] as const;
export const ORDER_MODES = ['off', 'suggest', 'act_tell', 'automatic'] as const;
export const AiSettings = z.object({
  replies: z.enum(REPLY_MODES).default('suggest'),
  orders: z.enum(ORDER_MODES).default('suggest'),
  assistant_name: text(60).default('Ayesha'),
  // "the sales assistant", "the shop owner" ...
  assistant_role: text(80).default('the sales assistant'),
  what_we_sell: text(300).default(''),
  // auto: answer in the customer's language (Bangla script for Banglish); bn / en: always that language.
  language: z.enum(['auto', 'bn', 'en']).default('auto'),
  tone: text(500).default('Warm, short and natural, like a real person texting from a small shop. Never pushy.'),
  rules: text(6000).default(''),
  faqs: z.array(z.object({ q: text(300).min(1), a: text(1500).min(1) })).max(100).default([]),
  delivery_policy: text(1500).default(''),
  payment_policy: text(1500).default(''),
  return_policy: text(1500).default(''),
  // Words the agent must never use (other shops, marketplaces).
  banned_words: z.array(text(60).min(1)).max(50).default([]),
  // Pause before answering, so a burst of messages gets one reply.
  burst_pause_ms: z.number().int().min(0).max(20_000).default(2500),
  per_chat_daily_limit: z.number().int().min(1).max(1000).default(40),
  daily_limit: z.number().int().min(1).max(100_000).default(2000),
  // A draft waiting longer than this alerts staff (Telegram).
  alert_after_minutes: z.number().int().min(0).max(1440).default(15),
});

export const ChannelSettings = z.object({
  messenger: z.object({ enabled: z.boolean().default(false), page_id: text(40).default('') }).default({}),
  instagram: z.object({ enabled: z.boolean().default(false), account_id: text(40).default('') }).default({}),
  whatsapp: z.object({ enabled: z.boolean().default(false) }).default({}),
  web: z.object({
    enabled: z.boolean().default(true),
    greeting: text(300).default('Hi! Ask us anything about our products 👋'),
    away_message: text(300).default('Thanks! We will reply here shortly.'),
    color: text(20).default(''),
  }).default({}),
});

export const ThemeSettings = z.object({
  primary_color: text(20).default('#79d601'),
  primary_text_color: text(20).default('#14190b'),
  secondary_color: text(20).default('#18181a'),
  secondary_text_color: text(20).default('#ffffff'),
  header_custom: z.boolean().default(true),
  header_bg_color: text(20).default('#18181a'),
  header_text_color: text(20).default('#ffffff'),
  show_category_bar: z.boolean().default(true),
  category_bar_custom: z.boolean().default(true),
  category_bar_bg_color: text(20).default('#232326'),
  category_bar_text_color: text(20).default('#e4e4e7'),
  footer_custom: z.boolean().default(true),
  footer_bg_color: text(20).default('#f2f1ec'),
  footer_text_color: text(20).default('#141513'),
});

export const SECTIONS = {
  store: StoreSettings,
  theme: ThemeSettings,
  checkout: CheckoutSettings,
  orders: OrderSettings,
  couriers: CourierSettings,
  notifications: NotificationSettings,
  tracking: TrackingSettings,
  auth: AuthSettings,
  storefront: StorefrontSettings,
  ai: AiSettings,
  channels: ChannelSettings,
} as const;
export type SectionKey = keyof typeof SECTIONS;
export type SectionValue<K extends SectionKey> = z.infer<(typeof SECTIONS)[K]>;
export const SECTION_KEYS = Object.keys(SECTIONS) as SectionKey[];
export const isSection = (k: string): k is SectionKey => k in SECTIONS;

// What the storefront may read without signing in (no internal choices such as AI rules or courier rates).
export const PUBLIC_SECTIONS: SectionKey[] = ['store', 'theme', 'checkout', 'tracking', 'auth', 'storefront'];
