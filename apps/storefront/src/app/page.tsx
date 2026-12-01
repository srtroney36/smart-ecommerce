import Link from 'next/link';
import { Sections } from '@/components/Sections';
import { getSettings, store } from '@/lib/api';

export default async function Home() {
  const [home, settings] = await Promise.all([store<{ sections: any[] }>('/store/homepage'), getSettings()]);
  if (!home.sections.length) {
    return (
      <div className="mx-auto max-w-3xl px-4 py-24 text-center">
        <h1 className="text-3xl font-semibold">{settings.store.name}</h1>
        <p className="mt-3 text-mute">{settings.store.tagline}</p>
        <Link href="/store" className="btn-primary mt-8">Shop all products</Link>
      </div>
    );
  }
  return <Sections sections={home.sections} card={settings.storefront} />;
}
