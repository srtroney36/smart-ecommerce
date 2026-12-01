import type { Metadata } from 'next';
import { Hind_Siliguri, Inter } from 'next/font/google';
import type { ReactNode } from 'react';
import { Analytics } from '@/components/Analytics';
import { CartDrawer } from '@/components/CartDrawer';
import { ChatWidget } from '@/components/ChatWidget';
import { Footer } from '@/components/Footer';
import { Header, type NavCategory } from '@/components/Header';
import { getSettings, store } from '@/lib/api';
import { CartProvider } from '@/lib/cart';
import './globals.css';

const sans = Inter({ subsets: ['latin'], variable: '--font-sans' });
const bangla = Hind_Siliguri({ subsets: ['bengali'], weight: ['400', '500', '600', '700'], variable: '--font-bangla' });

export async function generateMetadata(): Promise<Metadata> {
  const s = await getSettings().catch(() => null);
  return {
    title: { default: s?.store.name ?? 'Store', template: `%s · ${s?.store.name ?? 'Store'}` },
    description: s?.store.tagline,
    icons: s?.store.favicon_url ? [{ url: s.store.favicon_url }] : undefined,
    metadataBase: new URL(process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:8000'),
  };
}

// "#4f46e5" → "79 70 229" for rgb(var(--brand) / alpha) in Tailwind. Black, as Buno, when unset.
const rgb = (hex: string) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return '0 0 0';
  const n = parseInt(m[1], 16);
  return `${(n >> 16) & 255} ${(n >> 8) & 255} ${n & 255}`;
};

type Cat = { id: string; name: string; handle: string; parent_id: string | null };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [settings, cats, pages] = await Promise.all([
    getSettings().catch(() => null),
    store<{ categories: Cat[] }>('/store/categories', { revalidate: 120 }).catch(() => ({ categories: [] as Cat[] })),
    store<{ pages: { slug: string; title: string; show_in_footer: boolean }[] }>('/store/pages', { revalidate: 300 }).catch(() => ({ pages: [] })),
  ]);
  const top = cats.categories.filter((c) => !c.parent_id);
  const tree: NavCategory[] = top.map((c) => ({ ...c, children: cats.categories.filter((x) => x.parent_id === c.id) }));
  return (
    <html lang="en" className={`${sans.variable} ${bangla.variable}`} style={{ ['--brand' as string]: rgb(settings?.store.primary_color ?? '') }}>
      <body>
        <CartProvider>
          {settings?.store.announcement && <div className="bg-gray-900 px-4 py-2 text-center text-xs font-medium text-white">{settings.store.announcement}</div>}
          <Header settings={settings} categories={tree} />
          <main className="min-h-[60vh]">{children}</main>
          <Footer settings={settings} pages={pages.pages.filter((p) => p.show_in_footer)} categories={top} />
          <CartDrawer />
          {settings?.chat.enabled && <ChatWidget greeting={settings.chat.greeting} storeName={settings.store.name} />}
        </CartProvider>
        {settings && <Analytics t={settings.tracking} />}
      </body>
    </html>
  );
}
