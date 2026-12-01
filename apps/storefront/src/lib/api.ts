// Talking to the store API. Server components fetch with a short cache (pages stay fast and fresh); client
// components call it from the browser (CORS allows the storefront's origin).
export const API = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:9000').replace(/\/$/, '');

export class StoreError extends Error {
  code: string;
  status: number;
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code; }
}

export async function store<T = any>(path: string, init: { method?: string; body?: unknown; token?: string | null; revalidate?: number | false; headers?: Record<string, string> } = {}): Promise<T> {
  const res = await fetch(`${API}${path}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers: {
      ...(init.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), ...init.headers,
    },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    ...(typeof window === 'undefined' ? { next: { revalidate: init.revalidate === false ? 0 : init.revalidate ?? 30 } } : { cache: 'no-store' as const }),
  });
  const text = await res.text();
  const data = text ? JSON.parse(text) : {};
  if (!res.ok) throw new StoreError(res.status, data.error ?? 'error', data.message ?? 'Something went wrong');
  return data as T;
}

// Server components: a missing resource is null (the page shows its own "not found").
export async function maybe<T>(p: Promise<T>): Promise<T | null> {
  try { return await p; } catch (e) { if (e instanceof StoreError && e.status === 404) return null; throw e; }
}

export type Variant = { id: string; title: string; sku: string | null; options: Record<string, string>; price: number; compare_at_price: number | null; available: number | null; in_stock: boolean; image_url: string | null };
export type Product = {
  id: string; title: string; handle: string; subtitle: string | null; description: string; thumbnail: string | null; is_made_to_order: boolean; is_featured: boolean;
  seo_title: string | null; seo_description: string | null; images: { id: string; url: string; alt: string | null }[]; options: { id: string; title: string; values: string[] }[];
  variants: Variant[]; brand: { name: string; handle: string; logo_url: string | null } | null; categories: { name: string; handle: string }[];
  collection: { title: string; handle: string } | null; rating: { average: number | null; count: number } | null; created_at: string;
};
export type ThemeSettings = {
  primary_color: string;
  primary_text_color: string;
  secondary_color: string;
  secondary_text_color: string;
  header_custom: boolean;
  header_bg_color: string;
  header_text_color: string;
  show_category_bar: boolean;
  category_bar_custom: boolean;
  category_bar_bg_color: string;
  category_bar_text_color: string;
  footer_custom: boolean;
  footer_bg_color: string;
  footer_text_color: string;
};
export type Settings = {
  store: { name: string; tagline: string; logo_url: string; favicon_url: string; primary_color: string; order_phone: string; hotline: string; whatsapp: string; email: string; address: string;
    social: Record<string, string>; announcement: string };
  theme?: ThemeSettings;
  checkout: { methods: { cod: boolean; sslcommerz: boolean; bkash: boolean }; ask_email: boolean; note: string };
  tracking: { meta_pixel_id: string; ga4_id: string; gtm_id: string; tiktok_pixel_id: string };
  auth: { password: boolean; phone_otp: boolean; google: boolean };
  storefront: { card_style: string; card_fields: { brand: boolean; rating: boolean; compare_price: boolean; stock_badge: boolean }; card_action: string; grid_columns: { mobile: number; desktop: number }; show_sold_out: boolean };
  chat: { enabled: boolean; greeting: string; color: string };
};

export const getSettings = () => store<Settings>('/store/settings', { revalidate: 0 });

export const taka = (n: number | null | undefined) => (n === null || n === undefined ? '' : `৳${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);
export const priceRange = (p: Product) => {
  const prices = p.variants.map((v) => v.price);
  return prices.length ? Math.min(...prices) : 0;
};
