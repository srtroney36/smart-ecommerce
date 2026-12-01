import { notFound } from 'next/navigation';
import { Listing } from '@/components/Listing';
import { maybe, store } from '@/lib/api';

type P = { params: Promise<{ handle: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
const load = (handle: string) => maybe(store<{ collection: { title: string; description: string | null } }>(`/store/collections/${encodeURIComponent(handle)}`, { revalidate: 120 }));

export async function generateMetadata({ params }: P) {
  const c = await load((await params).handle);
  return { title: c?.collection.title ?? 'Collection' };
}

export default async function Collection({ params, searchParams }: P) {
  const { handle } = await params;
  const c = await load(handle);
  if (!c) notFound();
  return <Listing title={c.collection.title} intro={c.collection.description} filter={{ collection: handle }} params={await searchParams} base={`/collections/${handle}`} />;
}
