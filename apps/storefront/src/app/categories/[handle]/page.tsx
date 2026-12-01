import { notFound } from 'next/navigation';
import { Listing } from '@/components/Listing';
import { maybe, store } from '@/lib/api';

type P = { params: Promise<{ handle: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
const load = (handle: string) => maybe(store<{ category: { name: string; description: string | null } }>(`/store/categories/${encodeURIComponent(handle)}`, { revalidate: 120 }));

export async function generateMetadata({ params }: P) {
  const c = await load((await params).handle);
  return { title: c?.category.name ?? 'Category', description: c?.category.description ?? undefined };
}

export default async function Category({ params, searchParams }: P) {
  const { handle } = await params;
  const c = await load(handle);
  if (!c) notFound();
  return <Listing title={c.category.name} intro={c.category.description} filter={{ category: handle }} params={await searchParams} base={`/categories/${handle}`} />;
}
