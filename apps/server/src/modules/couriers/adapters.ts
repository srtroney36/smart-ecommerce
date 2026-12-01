// Bangladeshi couriers behind one interface. Credentials come from the environment (src/config.ts); each adapter
// takes the parcel as we know it and gives back the consignment, and reads a consignment's status in the
// courier's words plus our reading of them.
//
// The request and status shapes are the ones the previous system (Buno) used in production; only the input type
// changed. Verify against each courier's current docs before changing a field name.
import type { Config } from '../../config.ts';

export type CourierState = 'pending' | 'in_transit' | 'delivered' | 'returned' | 'cancelled' | 'unknown';
export type ParcelForCourier = {
  invoice: string; name: string; phone: string; alt_phone?: string | null; address: string; area: string | null; district: string;
  cod_amount: number; note: string; weight_kg: number; item_count: number; description: string;
};
export type Booked = { consignment_id: string; tracking_code: string; tracking_url: string | null; delivery_charge?: number; raw: unknown };
export type StatusResult = { state: CourierState; raw_status: string };

export interface CourierAdapter {
  readonly id: 'steadfast' | 'redx' | 'pathao';
  readonly name: string;
  configured(config: Config): boolean;
  book(config: Config, p: ParcelForCourier, f: typeof fetch): Promise<Booked>;
  status(config: Config, consignmentId: string, f: typeof fetch): Promise<StatusResult>;
  trackingUrl(trackingCode: string): string | null;
}

const num = (v: unknown) => { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : undefined; };

// ----- Steadfast (packzy) -----
// Their public API gives one current status string, no history. `pending` is their PICKUP signal (a parcel booked
// by API sits in `in_review` until they collect it, then stays `pending` for the whole journey), so it reads as in
// transit. Only final states move cash or stock: delivered, cancelled (an RTO), returned.
const STEADFAST: Record<string, CourierState> = {
  in_review: 'pending', pending: 'in_transit', hold: 'in_transit', out_for_delivery: 'in_transit', partial_delivered: 'in_transit',
  partially_delivered: 'in_transit', delivered_approval_pending: 'in_transit', partial_delivered_approval_pending: 'in_transit',
  cancelled_approval_pending: 'in_transit', unknown_approval_pending: 'unknown', delivered: 'delivered', returned: 'returned',
  cancelled: 'cancelled', unknown: 'unknown',
};
export const steadfast: CourierAdapter = {
  id: 'steadfast', name: 'Steadfast',
  configured: (c) => !!(c.secrets.steadfastApiKey && c.secrets.steadfastSecretKey),
  async book(c, p, f) {
    const res = await f('https://portal.packzy.com/api/v1/create_order', {
      method: 'POST',
      headers: { 'Api-Key': c.secrets.steadfastApiKey ?? '', 'Secret-Key': c.secrets.steadfastSecretKey ?? '', 'Content-Type': 'application/json' },
      body: JSON.stringify({ invoice: p.invoice, recipient_name: p.name, recipient_phone: p.phone, alternative_phone: p.alt_phone || undefined,
        recipient_address: [p.address, p.area, p.district].filter(Boolean).join(', '), cod_amount: p.cod_amount, note: p.note }),
    });
    const j = await res.json().catch(() => ({})) as { status?: number; message?: string; consignment?: Record<string, unknown> };
    if (!res.ok || j.status !== 200 || !j.consignment) throw new Error(`Steadfast: ${j.message ?? `HTTP ${res.status}`}`);
    const code = String(j.consignment.tracking_code ?? j.consignment.consignment_id ?? '');
    return { consignment_id: String(j.consignment.consignment_id ?? ''), tracking_code: code, tracking_url: steadfast.trackingUrl(code),
      delivery_charge: num(j.consignment.delivery_charge ?? j.consignment.delivery_fee), raw: j };
  },
  async status(c, id, f) {
    const res = await f(`https://portal.packzy.com/api/v1/status_by_cid/${encodeURIComponent(id)}`, {
      headers: { 'Api-Key': c.secrets.steadfastApiKey ?? '', 'Secret-Key': c.secrets.steadfastSecretKey ?? '', 'Content-Type': 'application/json' },
    });
    if (!res.ok) return { state: 'unknown', raw_status: `http_${res.status}` };
    const j = await res.json().catch(() => ({})) as { delivery_status?: string; consignment?: { delivery_status?: string } };
    const raw = String(j.delivery_status ?? j.consignment?.delivery_status ?? '').toLowerCase();
    return { state: STEADFAST[raw] ?? 'unknown', raw_status: raw };
  },
  trackingUrl: (code) => (code ? `https://steadfast.com.bd/t/${encodeURIComponent(code)}` : null),
};

// ----- RedX -----
// Area ids are looked up by name and cached for the life of the process.
const REDX: Record<string, CourierState> = {
  'pickup-pending': 'pending', 'pickup-assigned': 'pending', 'picked-up': 'in_transit', 'in-transit': 'in_transit',
  'out-for-delivery': 'in_transit', 'partially-delivered': 'in_transit', delivered: 'delivered', returned: 'returned',
  'return-in-transit': 'returned', cancelled: 'cancelled',
};
const redxBase = (c: Config) => (c.secrets.redxSandbox ? 'https://sandbox.redx.com.bd' : 'https://openapi.redx.com.bd');
const redxAreas = new Map<string, { district_id: number; area_id: number }>();
export const redx: CourierAdapter = {
  id: 'redx', name: 'RedX',
  configured: (c) => !!c.secrets.redxApiToken,
  async book(c, p, f) {
    const auth = { Authorization: `Bearer ${c.secrets.redxApiToken}` };
    const key = p.district.toLowerCase();
    let area = redxAreas.get(key);
    if (!area) {
      const r = await f(`${redxBase(c)}/v1.0.0-beta/areas?name=${encodeURIComponent(p.district)}`, { headers: auth }).catch(() => null);
      const j = r?.ok ? await r.json().catch(() => ({})) as { areas?: Record<string, number>[]; data?: Record<string, number>[] } : {};
      const a = (j.areas ?? j.data ?? [])[0];
      if (a) redxAreas.set(key, (area = { district_id: a.district_id ?? a.districtId ?? 0, area_id: a.id ?? a.area_id ?? 0 }));
    }
    const res = await f(`${redxBase(c)}/v1.0.0-beta/parcel`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: p.name, phone: p.phone, address: [p.address, p.area].filter(Boolean).join(', ') || p.district,
        cash_on_delivery: p.cod_amount, invoice_id: p.invoice, parcel_weight: Math.max(0.5, p.weight_kg),
        ...(area ? { area_id: area.area_id, district_id: area.district_id } : {}) }),
    });
    const j = await res.json().catch(() => ({})) as Record<string, unknown> & { parcel?: Record<string, unknown>; message?: string };
    if (!res.ok) throw new Error(`RedX: ${j.message ?? `HTTP ${res.status}`}`);
    const parcel = j.parcel ?? j;
    const tracking = String(parcel.tracking_id ?? parcel.trackingId ?? '');
    return { consignment_id: String(parcel.id ?? parcel.parcel_id ?? tracking), tracking_code: tracking, tracking_url: redx.trackingUrl(tracking), raw: j };
  },
  async status(c, id, f) {
    const res = await f(`${redxBase(c)}/v1.0.0-beta/parcel/info?tracking_id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${c.secrets.redxApiToken}` } });
    if (!res.ok) return { state: 'unknown', raw_status: `http_${res.status}` };
    const j = await res.json().catch(() => ({})) as { parcel?: { status?: string }; status?: string };
    const raw = String(j.parcel?.status ?? j.status ?? '').toLowerCase();
    return { state: REDX[raw] ?? 'unknown', raw_status: raw };
  },
  trackingUrl: (code) => (code ? `https://redx.com.bd/track-parcel/?trackingId=${encodeURIComponent(code)}` : null),
};

// ----- Pathao -----
// A password-grant token, then city / zone / area ids looked up by name (district → city; area → zone and area)
// and cached for the life of the process.
const PATHAO: Record<string, CourierState> = {
  'Pickup Requested': 'pending', 'Pickup Completed': 'in_transit', 'Pickup Cancelled': 'cancelled', 'Picked Up': 'in_transit',
  'In Transit': 'in_transit', 'Out For Delivery': 'in_transit', Delivered: 'delivered', Returned: 'returned', 'Partial Delivery': 'in_transit',
  Hold: 'in_transit', Cancelled: 'cancelled',
};
const pathaoBase = (c: Config) => (c.secrets.pathaoSandbox ? 'https://hermes-sandbox.pathao.com' : 'https://api-hermes.pathao.com');
let pathaoToken: { token: string; until: number } | null = null;
const pathaoIds = new Map<string, number>();
async function pathaoAuth(c: Config, f: typeof fetch) {
  if (pathaoToken && Date.now() < pathaoToken.until) return pathaoToken.token;
  const res = await f(`${pathaoBase(c)}/aladdin/api/v1/issue-token`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: c.secrets.pathaoClientId, client_secret: c.secrets.pathaoClientSecret, username: c.secrets.pathaoUsername,
      password: c.secrets.pathaoPassword, grant_type: 'password' }),
  });
  const j = await res.json().catch(() => ({})) as { access_token?: string; expires_in?: number; message?: string; error?: string };
  if (!res.ok || !j.access_token) throw new Error(`Pathao sign-in: ${j.message ?? j.error ?? `HTTP ${res.status}`}`);
  pathaoToken = { token: j.access_token, until: Date.now() + (Number(j.expires_in ?? 3600) - 60) * 1000 };
  return j.access_token;
}
// Fill the cache from one list endpoint and return the id for `name` (null when Pathao doesn't know it).
async function pathaoLookup(c: Config, f: typeof fetch, token: string, path: string, prefix: string, nameKey: string, idKey: string, name: string) {
  const key = `${prefix}:${name.toLowerCase()}`;
  if (pathaoIds.has(key)) return pathaoIds.get(key)!;
  const res = await f(`${pathaoBase(c)}${path}`, { headers: { Authorization: `Bearer ${token}` } }).catch(() => null);
  if (res?.ok) {
    const j = await res.json().catch(() => ({})) as { data?: { data?: Record<string, unknown>[] } | Record<string, unknown>[] };
    const rows = (Array.isArray(j.data) ? j.data : j.data?.data) ?? [];
    for (const r of rows) pathaoIds.set(`${prefix}:${String(r[nameKey] ?? '').toLowerCase()}`, Number(r[idKey]));
  }
  return pathaoIds.get(key) ?? null;
}
export const pathao: CourierAdapter = {
  id: 'pathao', name: 'Pathao',
  configured: (c) => !!(c.secrets.pathaoClientId && c.secrets.pathaoClientSecret && c.secrets.pathaoUsername && c.secrets.pathaoPassword),
  async book(c, p, f) {
    const token = await pathaoAuth(c, f);
    const zoneName = p.area || p.district;
    const cityId = (await pathaoLookup(c, f, token, '/aladdin/api/v1/countries/cities', 'city', 'city_name', 'city_id', p.district)) ?? 1;
    const zoneId = (await pathaoLookup(c, f, token, `/aladdin/api/v1/cities/${cityId}/zone-list`, `zone${cityId}`, 'zone_name', 'zone_id', zoneName)) ?? 1;
    const areaId = (await pathaoLookup(c, f, token, `/aladdin/api/v1/zones/${zoneId}/area-list`, `area${zoneId}`, 'area_name', 'area_id', zoneName)) ?? 1;
    const res = await f(`${pathaoBase(c)}/aladdin/api/v1/orders/`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ store_id: Number(c.secrets.pathaoStoreId ?? 0) || undefined, merchant_order_id: p.invoice, recipient_name: p.name,
        recipient_phone: p.phone, recipient_secondary_phone: p.alt_phone || undefined, recipient_address: [p.address, p.area].filter(Boolean).join(', ') || p.district, recipient_city: cityId,
        recipient_zone: zoneId, recipient_area: areaId, delivery_type: 48, item_type: 2, special_instruction: p.note, item_quantity: p.item_count,
        item_weight: Math.max(0.5, p.weight_kg), amount_to_collect: Math.round(p.cod_amount), item_description: p.description || 'E-commerce order' }),
    });
    const j = await res.json().catch(() => ({})) as { data?: Record<string, unknown>; message?: string; errors?: unknown };
    if (!res.ok) throw new Error(`Pathao: ${j.message ?? JSON.stringify(j.errors ?? j).slice(0, 200)}`);
    const d = (j.data ?? j) as Record<string, unknown>;
    const id = String(d.consignment_id ?? d.order_consignment_id ?? '');
    return { consignment_id: id, tracking_code: id, tracking_url: pathao.trackingUrl(id), delivery_charge: num(d.delivery_fee), raw: j };
  },
  async status(c, id, f) {
    const token = await pathaoAuth(c, f);
    const res = await f(`${pathaoBase(c)}/aladdin/api/v1/orders/summary?consignment_id=${encodeURIComponent(id)}`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return { state: 'unknown', raw_status: `http_${res.status}` };
    const j = await res.json().catch(() => ({})) as { data?: { order_status?: string; status?: string } };
    const raw = String(j.data?.order_status ?? j.data?.status ?? '');
    return { state: PATHAO[raw] ?? 'unknown', raw_status: raw };
  },
  trackingUrl: (code) => (code ? `https://merchant.pathao.com/tracking?consignment_id=${encodeURIComponent(code)}` : null),
};

export const COURIER_ADAPTERS = { steadfast, redx, pathao } as const;
export type CourierId = keyof typeof COURIER_ADAPTERS;
export const isCourier = (c: string): c is CourierId => c in COURIER_ADAPTERS;
