import { Listing } from '@/components/Listing';

export const metadata = { title: 'Search' };

export default async function Search({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const q = typeof params.q === 'string' ? params.q.slice(0, 100) : '';
  return <Listing title={q ? `Results for “${q}”` : 'Search'} filter={q ? { q } : {}} params={params} base="/search" />;
}
