import { notFound } from 'next/navigation';
import { Listing } from '@/components/Listing';
import { maybe, store } from '@/lib/api';

type P = { params: Promise<{ handle: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };
const load = (handle: string) => maybe(store<{ brand: { name: string; description: string | null } }>(`/store/brands/${encodeURIComponent(handle)}`, { revalidate: 120 }));

export async function generateMetadata({ params }: P) {
  const b = await load((await params).handle);
  return { title: b?.brand.name ?? 'Brand' };
}

export default async function Brand({ params, searchParams }: P) {
  const { handle } = await params;
  const b = await load(handle);
  if (!b) notFound();
  return <Listing title={b.brand.name} intro={b.brand.description} filter={{ brand: handle }} params={await searchParams} base={`/brands/${handle}`} />;
}
