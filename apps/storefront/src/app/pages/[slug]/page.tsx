import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { maybe, store } from '@/lib/api';

type P = { params: Promise<{ slug: string }> };
const load = (slug: string) => maybe(store<{ page: { title: string; content: string; seo_description: string | null } }>(`/store/pages/${encodeURIComponent(slug)}`, { revalidate: 0 }));

export async function generateMetadata({ params }: P) {
  const { slug } = await params;
  if (slug === 'order-tracking') return { title: 'Order Tracking' };
  const r = await load(slug);
  return r ? { title: r.page.title, description: r.page.seo_description ?? undefined } : { title: 'Not found' };
}

export default async function Page({ params }: P) {
  const { slug } = await params;
  if (slug === 'order-tracking') redirect('/order-tracking');
  const r = await load(slug);
  if (!r) notFound();
  return (
    <div className="mx-auto max-w-3xl px-4 py-12">
      <nav className="mb-4 text-xs text-mute">
        <Link href="/" className="hover:text-ink">Home</Link> <span className="mx-1.5">/</span> <span>{r.page.title}</span>
      </nav>
      <article className="rounded-3xl border border-line bg-white p-6 shadow-sm sm:p-10">
        <h1 className="border-b border-line pb-4 text-2xl font-semibold tracking-tight text-ink sm:text-3xl">{r.page.title}</h1>
        <div className="prose-store mt-6"><ReactMarkdown remarkPlugins={[remarkGfm]}>{r.page.content}</ReactMarkdown></div>
      </article>
    </div>
  );
}
