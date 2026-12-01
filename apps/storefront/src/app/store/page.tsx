import { Listing } from '@/components/Listing';

export const metadata = { title: 'Shop all' };

export default async function Store({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  return <Listing title="Shop all" filter={{}} params={await searchParams} base="/store" />;
}
