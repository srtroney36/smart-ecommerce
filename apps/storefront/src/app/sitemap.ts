import type { MetadataRoute } from 'next';
import { store } from '@/lib/api';

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:8000').replace(/\/$/, '');

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const [products, cats, cols, posts, pages] = await Promise.all([
    store<{ products: { handle: string }[] }>('/store/products?limit=100', { revalidate: 3600 }).catch(() => ({ products: [] })),
    store<{ categories: { handle: string }[] }>('/store/categories', { revalidate: 3600 }).catch(() => ({ categories: [] })),
    store<{ collections: { handle: string }[] }>('/store/collections', { revalidate: 3600 }).catch(() => ({ collections: [] })),
    store<{ posts: { slug: string }[] }>('/store/blog?limit=50', { revalidate: 3600 }).catch(() => ({ posts: [] })),
    store<{ pages: { slug: string }[] }>('/store/pages', { revalidate: 3600 }).catch(() => ({ pages: [] })),
  ]);
  return [
    { url: SITE, priority: 1 }, { url: `${SITE}/store`, priority: 0.9 },
    ...products.products.map((p) => ({ url: `${SITE}/products/${p.handle}`, priority: 0.8 })),
    ...cats.categories.map((c) => ({ url: `${SITE}/categories/${c.handle}`, priority: 0.7 })),
    ...cols.collections.map((c) => ({ url: `${SITE}/collections/${c.handle}`, priority: 0.6 })),
    ...posts.posts.map((p) => ({ url: `${SITE}/blog/${p.slug}`, priority: 0.5 })),
    ...pages.pages.map((p) => ({ url: `${SITE}/pages/${p.slug}`, priority: 0.3 })),
  ];
}
