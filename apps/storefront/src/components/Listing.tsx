// A product listing: sort, "in stock only", pagination, all in the URL so every view can be shared and indexed.
import Link from 'next/link';
import { getSettings, store, type Product } from '@/lib/api';
import { ProductCard } from './ProductCard';

const PER_PAGE = 24;
const SORTS: [string, string][] = [['featured', 'Featured'], ['newest', 'Newest'], ['price_asc', 'Price: low to high'], ['price_desc', 'Price: high to low']];

export async function Listing({ title, intro, filter, params, base }: {
  title: string; intro?: string | null; filter: Record<string, string>; params: Record<string, string | string[] | undefined>; base: string;
}) {
  const page = Math.max(1, Number(params.page ?? 1) || 1);
  const sort = typeof params.sort === 'string' && SORTS.some(([k]) => k === params.sort) ? params.sort : 'featured';
  const inStock = params.in_stock === 'true';
  const qs = new URLSearchParams({ ...filter, sort, limit: String(PER_PAGE), offset: String((page - 1) * PER_PAGE), ...(inStock ? { in_stock: 'true' } : {}) });
  const [r, settings] = await Promise.all([store<{ products: Product[]; count: number }>(`/store/products?${qs}`), getSettings()]);
  const pages = Math.ceil(r.count / PER_PAGE);
  const link = (p: Record<string, string>) => {
    const n = new URLSearchParams(Object.entries({ ...params, ...p }).filter(([, v]) => typeof v === 'string' && v) as [string, string][]);
    return `${base}?${n}`;
  };
  const cols = settings.storefront.grid_columns;
  const products = settings.storefront.show_sold_out ? r.products : r.products.filter((p) => p.variants.some((v) => v.in_stock));
  return (
    <div className="content-container py-10">
      <h1 className="text-2xl font-semibold md:text-3xl">{title}</h1>
      {intro && <p className="mt-2 max-w-2xl text-mute">{intro}</p>}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-3 border-b border-line pb-4 text-sm">
        <span className="text-mute">{r.count} product{r.count === 1 ? '' : 's'}</span>
        <div className="flex flex-wrap items-center gap-2">
          <Link href={link({ in_stock: inStock ? '' : 'true', page: '' })} className={`rounded-lg border px-3 py-1.5 ${inStock ? 'border-secondary bg-secondary text-secondary-fg' : 'border-line'}`}>In stock only</Link>
          {SORTS.map(([k, l]) => <Link key={k} href={link({ sort: k, page: '' })} className={`rounded-lg px-3 py-1.5 ${sort === k ? 'bg-cream font-medium' : 'text-mute hover:text-ink'}`}>{l}</Link>)}
        </div>
      </div>
      {!products.length ? <p className="py-20 text-center text-mute">Nothing here yet.</p> : (
        <div className="mt-8 grid gap-x-4 gap-y-10" style={{ gridTemplateColumns: `repeat(var(--cols), minmax(0, 1fr))` }}>
          <style>{`:root{--cols:${cols.mobile}}@media(min-width:1024px){:root{--cols:${cols.desktop}}}`}</style>
          {products.map((p) => <ProductCard key={p.id} p={p} card={settings.storefront} />)}
        </div>
      )}
      {pages > 1 && <nav className="mt-12 flex justify-center gap-2 text-sm">
        {Array.from({ length: pages }, (_, k) => k + 1).map((n) => <Link key={n} href={link({ page: String(n) })} className={`flex h-9 w-9 items-center justify-center rounded-lg ${n === page ? 'bg-secondary text-secondary-fg' : 'border border-line'}`}>{n}</Link>)}
      </nav>}
    </div>
  );
}
