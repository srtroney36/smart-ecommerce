import { notFound } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { maybe, store } from '@/lib/api';

type Post = { title: string; content: string; cover_image: string | null; author_name: string | null; published_at: string; seo_title: string | null; seo_description: string | null; excerpt: string | null };
type P = { params: Promise<{ slug: string }> };
const load = (slug: string) => maybe(store<{ post: Post }>(`/store/blog/${encodeURIComponent(slug)}`, { revalidate: 120 }));

export async function generateMetadata({ params }: P) {
  const r = await load((await params).slug);
  return r ? { title: r.post.seo_title || r.post.title, description: r.post.seo_description || r.post.excerpt || undefined, openGraph: { images: r.post.cover_image ? [r.post.cover_image] : [] } } : { title: 'Not found' };
}

export default async function PostPage({ params }: P) {
  const r = await load((await params).slug);
  if (!r) notFound();
  const p = r.post;
  return (
    <article className="mx-auto max-w-3xl px-4 py-12">
      <div className="text-sm text-mute">{new Date(p.published_at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' })}{p.author_name ? ` · ${p.author_name}` : ''}</div>
      <h1 className="mt-2 text-3xl font-semibold leading-tight">{p.title}</h1>
      {p.cover_image && <img src={p.cover_image} alt="" className="mt-8 w-full rounded-3xl" />}
      <div className="prose-store mt-8"><ReactMarkdown remarkPlugins={[remarkGfm]}>{p.content}</ReactMarkdown></div>
    </article>
  );
}
