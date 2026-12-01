import { notFound } from 'next/navigation';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { maybe, store } from '@/lib/api';

type P = { params: Promise<{ slug: string }> };
const load = (slug: string) => maybe(store<{ page: { title: string; content: string; seo_description: string | null } }>(`/store/pages/${encodeURIComponent(slug)}`, { revalidate: 300 }));

export async function generateMetadata({ params }: P) {
  const r = await load((await params).slug);
  return r ? { title: r.page.title, description: r.page.seo_description ?? undefined } : { title: 'Not found' };
}

export default async function Page({ params }: P) {
  const r = await load((await params).slug);
  if (!r) notFound();
  return (
    <div className="mx-auto max-w-3xl px-4 py-12">
      <h1 className="text-3xl font-semibold">{r.page.title}</h1>
      <div className="prose-store mt-8"><ReactMarkdown remarkPlugins={[remarkGfm]}>{r.page.content}</ReactMarkdown></div>
    </div>
  );
}
