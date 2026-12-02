import Link from 'next/link';
import { notFound } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { Gallery } from '@/components/Gallery';
import { ProductBuy } from '@/components/ProductBuy';
import { ProductCard } from '@/components/ProductCard';
import { ReviewForm } from '@/components/ReviewForm';
import { VariantImageProvider } from '@/components/VariantImage';
import { getSettings, maybe, priceRange, store, type Product } from '@/lib/api';

type P = { params: Promise<{ handle: string }> };
const load = (handle: string) => maybe(store<{ product: Product; related: Product[] }>(`/store/products/${encodeURIComponent(handle)}`));

export async function generateMetadata({ params }: P) {
  const r = await load((await params).handle);
  if (!r) return { title: 'Not found' };
  const p = r.product;
  return { title: p.seo_title || p.title, description: p.seo_description || p.subtitle || p.description.slice(0, 160),
    openGraph: { title: p.title, images: p.thumbnail ? [p.thumbnail] : [] } };
}

export default async function ProductPage({ params }: P) {
  const { handle } = await params;
  const [r, settings] = await Promise.all([load(handle), getSettings()]);
  if (!r) notFound();
  const p = r.product;
  const reviews = await store<{ reviews: { id: string; author_name: string; rating: number; title: string | null; content: string; images: string[]; is_verified_buyer: boolean; reply: string | null; created_at: string }[];
    summary: { count: number; average: number | null; histogram: Record<string, number> } }>(`/store/products/${p.id}/reviews?limit=20`);
  const inStock = p.variants.some((v) => v.in_stock);
  const jsonLd = {
    '@context': 'https://schema.org', '@type': 'Product', name: p.title, image: p.images.map((i) => i.url), description: p.description.slice(0, 500),
    brand: p.brand ? { '@type': 'Brand', name: p.brand.name } : undefined,
    offers: { '@type': 'Offer', priceCurrency: 'BDT', price: priceRange(p), availability: inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock' },
    ...(reviews.summary.count ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: reviews.summary.average, reviewCount: reviews.summary.count } } : {}),
  };
  return (
    <div className="content-container py-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }} />
      <nav className="mb-6 text-xs text-mute"><Link href="/">Home</Link> / {p.categories[0] ? <><Link href={`/categories/${p.categories[0].handle}`}>{p.categories[0].name}</Link> / </> : null}<span className="text-ink">{p.title}</span></nav>
      <VariantImageProvider><div className="grid gap-10 lg:grid-cols-2">
        <Gallery images={p.images.length ? p.images.map((i) => i.url) : p.thumbnail ? [p.thumbnail] : []} title={p.title} />
        <div>
          {p.brand && <Link href={`/brands/${p.brand.handle}`} className="text-xs uppercase tracking-widest text-mute">{p.brand.name}</Link>}
          <h1 className="mt-1 text-2xl font-semibold md:text-3xl">{p.title}</h1>
          {p.subtitle && <p className="mt-2 text-mute">{p.subtitle}</p>}
          {reviews.summary.count > 0 && <a href="#reviews" className="mt-2 inline-block text-sm text-amber-600">★ {reviews.summary.average} <span className="text-mute">({reviews.summary.count} reviews)</span></a>}
          <ProductBuy product={p} phone={settings.store.order_phone || settings.store.hotline} whatsapp={settings.store.whatsapp} />
          {p.description && <div className="prose-store mt-8 border-t border-line pt-6"><ReactMarkdown remarkPlugins={[remarkGfm]}>{p.description}</ReactMarkdown></div>}
        </div>
      </div></VariantImageProvider>

      <section id="reviews" className="mt-16 grid gap-8 border-t border-line pt-10 lg:grid-cols-[1fr_2fr]">
        <div>
          <h2 className="text-xl font-semibold">Reviews</h2>
          {reviews.summary.count ? <>
            <div className="mt-2 text-4xl">{reviews.summary.average}<span className="text-base text-mute"> / 5</span></div>
            <div className="mt-3 space-y-1">{[5, 4, 3, 2, 1].map((n) => {
              const c = reviews.summary.histogram[n] ?? 0;
              return <div key={n} className="flex items-center gap-2 text-xs"><span className="w-3">{n}</span><div className="h-1.5 flex-1 rounded bg-cream"><div className="h-1.5 rounded bg-amber-500" style={{ width: `${(c / reviews.summary.count) * 100}%` }} /></div><span className="w-6 text-right text-mute">{c}</span></div>;
            })}</div>
          </> : <p className="mt-2 text-sm text-mute">No reviews yet. Be the first.</p>}
          <ReviewForm productId={p.id} />
        </div>
        <div className="space-y-6">{reviews.reviews.map((rv) => (
          <article key={rv.id} className="border-b border-line pb-6">
            <div className="flex items-center gap-2 text-sm"><span className="text-amber-500" aria-label={`${rv.rating} out of 5`}>{'★'.repeat(rv.rating)}{'☆'.repeat(5 - rv.rating)}</span><b>{rv.author_name}</b>{rv.is_verified_buyer && <span className="text-xs text-emerald-700">✓ Verified buyer</span>}</div>
            {rv.title && <h3 className="mt-1 font-medium">{rv.title}</h3>}<p className="mt-1 text-sm text-stone-700">{rv.content}</p>
            {rv.images.length > 0 && <div className="mt-2 flex gap-2">{rv.images.map((u) => <img key={u} src={u} alt="" className="h-20 w-20 rounded-lg object-cover" />)}</div>}
            {rv.reply && <p className="mt-2 rounded-lg bg-cream p-3 text-sm"><b>Shop:</b> {rv.reply}</p>}
          </article>
        ))}</div>
      </section>

      {r.related.length > 0 && <section className="mt-16"><h2 className="mb-6 text-xl font-semibold">You may also like</h2>
        <div className="grid grid-cols-2 gap-x-4 gap-y-8 md:grid-cols-4">{r.related.slice(0, 4).map((x) => <ProductCard key={x.id} p={x} card={settings.storefront} />)}</div></section>}
    </div>
  );
}
