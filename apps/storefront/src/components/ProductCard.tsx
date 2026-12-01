// Buno's classic card: a bordered rounded card, a 4:5 photo, the name, the price (sale prices in gold), and the
// black Add to Cart beside the yellow Buy Now.
import Link from 'next/link';
import { priceRange, taka, type Product, type Settings } from '@/lib/api';
import { CardActions } from './CardActions';

export function ProductCard({ p, card }: { p: Product; card?: Settings['storefront'] }) {
  const price = priceRange(p);
  const compare = p.variants.find((v) => v.price === price)?.compare_at_price ?? null;
  const onSale = !!compare && compare > price;
  const soldOut = !p.variants.some((v) => v.in_stock);
  const fields = card?.card_fields ?? { rating: true, compare_price: true, stock_badge: true, brand: false };
  const isNew = Date.now() - new Date(p.created_at ?? 0).getTime() < 30 * 86400_000;
  const style = card?.card_style ?? 'minimal';
  const frame = style === 'minimal' ? 'rounded-2xl border border-line shadow-sm hover:shadow-md' : style === 'elevated' ? 'card-soft card-hover' : 'rounded-2xl border border-line';
  return (
    <div className={`group flex flex-col overflow-hidden bg-white transition-shadow duration-200 ${frame}`}>
      <Link href={`/products/${p.handle}`} className="relative block aspect-[4/5] overflow-hidden bg-gray-50">
        {p.thumbnail && <img src={p.thumbnail} alt={p.title} loading="lazy" className="h-full w-full object-cover object-center transition-transform duration-300 ease-out group-hover:scale-105" />}
        <div className="absolute left-2 top-2 flex flex-col gap-1">
          {onSale && <span className="rounded-md bg-red-500 px-2 py-0.5 text-[11px] font-semibold text-white">-{Math.round((1 - price / compare!) * 100)}%</span>}
          {isNew && !soldOut && <span className="rounded-md bg-emerald-500 px-2 py-0.5 text-[11px] font-semibold text-white">New</span>}
        </div>
        {fields.stock_badge && soldOut && <span className="absolute inset-x-0 bottom-0 bg-black/70 py-1.5 text-center text-xs font-semibold text-white">Out of stock</span>}
        {fields.stock_badge && !soldOut && p.is_made_to_order && <span className="absolute inset-x-0 bottom-0 bg-white/90 py-1.5 text-center text-xs font-semibold">Made to order</span>}
      </Link>
      <div className="flex flex-1 flex-col gap-y-1.5 p-3">
        {fields.brand && p.brand && <span className="text-[11px] uppercase tracking-wide text-mute">{p.brand.name}</span>}
        <Link href={`/products/${p.handle}`}><p className="line-clamp-2 text-sm font-semibold leading-snug text-ink transition-colors hover:text-gray-600">{p.title}</p></Link>
        {fields.rating && !!p.rating?.count && <span className="text-xs text-amber-500">{'★'.repeat(Math.round(p.rating.average ?? 0))}<span className="ml-1 text-mute">({p.rating.count})</span></span>}
        <div className="mt-0.5 flex items-center gap-x-2">
          <span className={`text-sm font-semibold ${onSale ? 'text-buy-text' : 'text-ink'}`}>{p.variants.length > 1 && Math.min(...p.variants.map((v) => v.price)) !== Math.max(...p.variants.map((v) => v.price)) ? 'From ' : ''}{taka(price)}</span>
          {fields.compare_price && onSale && <span className="text-xs text-mute line-through">{taka(compare)}</span>}
        </div>
        {card?.card_action !== 'view' && <div className="mt-auto"><CardActions product={p} soldOut={soldOut} /></div>}
      </div>
    </div>
  );
}
