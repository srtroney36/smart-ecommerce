import Link from 'next/link';
import { store } from '@/lib/api';

export const metadata = { title: 'Blog' };

export default async function Blog({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  const { category } = await searchParams;
  const r = await store<{ posts: { id: string; title: string; slug: string; excerpt: string | null; cover_image: string | null; published_at: string }[]; categories: { name: string; slug: string }[] }>(
    `/store/blog?limit=30${category ? `&category=${encodeURIComponent(category)}` : ''}`);
  return (
    <div className="mx-auto max-w-6xl px-4 py-12">
      <h1 className="text-3xl font-semibold">Journal</h1>
      {r.categories.length > 0 && <div className="mt-4 flex flex-wrap gap-2 text-sm"><Link href="/blog" className={!category ? 'font-medium underline' : 'text-mute'}>All</Link>
        {r.categories.map((c) => <Link key={c.slug} href={`/blog?category=${c.slug}`} className={category === c.slug ? 'font-medium underline' : 'text-mute'}>{c.name}</Link>)}</div>}
      {!r.posts.length ? <p className="py-20 text-center text-mute">No posts yet.</p> : (
        <div className="mt-8 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">{r.posts.map((p) => (
          <Link key={p.id} href={`/blog/${p.slug}`} className="group">
            <div className="aspect-[4/3] overflow-hidden rounded-2xl bg-cream">{p.cover_image && <img src={p.cover_image} alt="" className="h-full w-full object-cover transition group-hover:scale-105" />}</div>
            <div className="mt-3 text-xs text-mute">{new Date(p.published_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}</div>
            <h2 className="mt-1 text-lg font-semibold group-hover:underline">{p.title}</h2>{p.excerpt && <p className="mt-1 line-clamp-2 text-sm text-mute">{p.excerpt}</p>}
          </Link>
        ))}</div>
      )}
    </div>
  );
}
