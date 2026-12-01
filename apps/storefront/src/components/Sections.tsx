// The homepage, built from the sections the shop arranges in the admin, in Buno's style.
import { ArrowRight } from 'lucide-react';
import Link from 'next/link';
import ReactMarkdown from 'react-markdown';
import type { Product, Settings } from '@/lib/api';
import { HeroCarousel } from './HeroCarousel';
import { ProductCard } from './ProductCard';

type Section = {
  id: string; title: string; type: string; layout: string; settings: Record<string, any>;
  slides: { id: string; image_url: string; mobile_image_url: string | null; heading: string | null; subheading: string | null; cta_label: string | null; cta_link: string | null }[];
  products?: Product[]; categories?: { id: string; name: string; handle: string; image_url: string | null }[];
  brands?: { id: string; name: string; handle: string; logo_url: string | null }[];
  reviews?: { id: string; author_name: string; rating: number; title: string | null; content: string; is_verified_buyer: boolean; product_title: string; product_handle: string; thumbnail: string | null }[];
};

function Heading({ s, href }: { s: Section; href?: string }) {
  const title = s.settings.heading || s.title;
  return (
    <div className="mb-8 flex items-center justify-between gap-4">
      <h2 className="text-2xl font-semibold text-ink">{title}</h2>
      {(s.settings.cta_link || href) && <Link href={s.settings.cta_link || href!} className="flex items-center gap-1 text-sm font-medium text-brand-ink underline-offset-4 hover:underline">
        {s.settings.cta_label || 'View all'}<ArrowRight className="h-4 w-4" /></Link>}
    </div>
  );
}

export function Sections({ sections, card }: { sections: Section[]; card?: Settings['storefront'] }) {
  return (
    <>
      {sections.map((s) => {
        switch (s.type) {
          case 'hero_carousel':
            return s.slides.length ? <HeroCarousel key={s.id} slides={s.slides} layout={s.layout} /> : null;
          case 'featured_categories':
            if (!s.categories?.length) return null;
            return (
              <section key={s.id} className="reveal py-12">
                <div className="content-container">
                  <Heading s={s} href="/store" />
                  <div className={s.layout === 'horizontal_scroll' ? 'no-scrollbar flex gap-4 overflow-x-auto pb-2' : s.layout === 'circles' ? 'flex flex-wrap justify-center gap-6' : 'grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6'}>
                    {s.categories.map((c) => (
                      <Link key={c.id} href={`/categories/${c.handle}`} className={`group flex flex-col items-center text-center ${s.layout === 'horizontal_scroll' ? 'w-36 shrink-0' : ''}`}>
                        <div className={`overflow-hidden border border-line bg-gray-50 ${s.layout === 'circles' ? 'aspect-square w-24 rounded-full sm:w-28' : 'aspect-square w-full rounded-2xl'}`}>
                          {c.image_url && <img src={c.image_url} alt="" className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105" />}</div>
                        <span className="mt-3 text-sm font-medium text-ink group-hover:underline">{c.name}</span>
                      </Link>
                    ))}
                  </div>
                </div>
              </section>
            );
          case 'product_showcase':
            if (!s.products?.length) return null;
            return (
              <section key={s.id} className="reveal py-12">
                <div className="content-container">
                  <Heading s={s} href="/store" />
                  {s.layout === 'carousel'
                    ? <div className="no-scrollbar flex gap-4 overflow-x-auto pb-2">{s.products.map((p) => <div key={p.id} className="w-56 shrink-0 sm:w-64"><ProductCard p={p} card={card} /></div>)}</div>
                    : <div className={`grid gap-3 md:gap-6 ${s.layout === 'grid_2' ? 'grid-cols-2' : s.layout === 'list' ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 sm:grid-cols-3 lg:grid-cols-4'}`}>
                      {s.products.map((p) => <ProductCard key={p.id} p={p} card={card} />)}</div>}
                </div>
              </section>
            );
          case 'brand_showcase':
            if (!s.brands?.length) return null;
            return (
              <section key={s.id} className="reveal py-12">
                <div className="content-container">
                  <Heading s={s} />
                  <div className={s.layout === 'horizontal_scroll' ? 'no-scrollbar flex gap-4 overflow-x-auto' : 'grid grid-cols-3 gap-4 sm:grid-cols-4 lg:grid-cols-6'}>{s.brands.map((b) => (
                    <Link key={b.id} href={`/brands/${b.handle}`} className="flex h-24 min-w-[8rem] items-center justify-center rounded-xl border border-line bg-white p-4 transition-shadow hover:shadow-md">
                      {b.logo_url ? <img src={b.logo_url} alt={b.name} className="max-h-full max-w-full object-contain" /> : <span className="text-sm font-semibold">{b.name}</span>}</Link>))}</div>
                </div>
              </section>
            );
          case 'review_showcase':
            if (!s.reviews?.length) return null;
            return (
              <section key={s.id} className="reveal bg-gray-50 py-12">
                <div className="content-container"><Heading s={s} />
                  <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">{s.reviews.map((r) => (
                    <figure key={r.id} className="card-soft card-hover p-5">
                      <div className="text-amber-500" aria-label={`${r.rating} out of 5`}>{'★'.repeat(r.rating)}<span className="text-gray-200">{'★'.repeat(5 - r.rating)}</span></div>
                      {r.title && <div className="mt-2 font-semibold">{r.title}</div>}
                      <blockquote className="mt-1 line-clamp-5 text-sm text-gray-600">{r.content}</blockquote>
                      <figcaption className="mt-4 flex items-center gap-3 border-t border-line pt-3">
                        {r.thumbnail && <img src={r.thumbnail} alt="" className="h-9 w-9 rounded-lg object-cover" />}
                        <span className="text-xs"><b className="block text-ink">{r.author_name}{r.is_verified_buyer ? ' ✓' : ''}</b><Link href={`/products/${r.product_handle}`} className="text-mute hover:underline">{r.product_title}</Link></span>
                      </figcaption>
                    </figure>
                  ))}</div>
                </div>
              </section>
            );
          case 'banner':
            return s.settings.image_url ? (
              <section key={s.id} className="reveal py-6"><div className="content-container">
                <Link href={s.settings.link || '#'}><picture>{s.settings.mobile_image_url && <source media="(max-width: 640px)" srcSet={s.settings.mobile_image_url} />}
                  <img src={s.settings.image_url} alt={s.title} className="w-full rounded-2xl" /></picture></Link>
              </div></section>
            ) : null;
          case 'rich_text':
            return <section key={s.id} className={`reveal py-12 ${s.layout === 'centered' ? 'text-center' : ''}`}><div className="mx-auto max-w-3xl px-4">{s.settings.heading && <h2 className="mb-4 text-2xl font-semibold">{s.settings.heading}</h2>}<div className="prose-store"><ReactMarkdown>{s.settings.markdown ?? ''}</ReactMarkdown></div></div></section>;
          default:
            return null;
        }
      })}
    </>
  );
}
