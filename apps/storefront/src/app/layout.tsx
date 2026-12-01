import type { Metadata } from 'next';
import { Hind_Siliguri, Inter } from 'next/font/google';
import type { ReactNode } from 'react';
import { Analytics } from '@/components/Analytics';
import { CartDrawer } from '@/components/CartDrawer';
import { ChatWidget } from '@/components/ChatWidget';
import { Footer } from '@/components/Footer';
import { Header, type NavCategory } from '@/components/Header';
import { getSettings, store, type Settings } from '@/lib/api';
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

function parseRgb(hex: string | undefined, fallback: [number, number, number]): [number, number, number] {
  const s = (hex ?? '').trim().replace(/^#/, '');
  const full = s.length === 3 ? s.split('').map((c) => c + c).join('') : s;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return fallback;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Convert Settings → Theme & colours into CSS RGB variables for buttons, badges, and readable inline links.
function themeVars(settings: Settings | null) {
  const t = settings?.theme;
  const [pr, pg, pb] = parseRgb(t?.primary_color || settings?.store.primary_color, [121, 214, 1]);
  const [pfr, pfg, pfb] = parseRgb(t?.primary_text_color, [20, 25, 11]);
  const [sr, sg, sb] = parseRgb(t?.secondary_color, [24, 24, 26]);
  const [sfr, sfg, sfb] = parseRgb(t?.secondary_text_color, [255, 255, 255]);
  const light = (0.299 * pr + 0.587 * pg + 0.114 * pb) / 255 > 0.52;
  const ink = light ? `${Math.round(pr * 0.54)} ${Math.round(pg * 0.57)} ${Math.round(pb * 0.1)}` : `${pr} ${pg} ${pb}`;
  return {
    '--brand': `${pr} ${pg} ${pb}`,
    '--brand-fg': `${pfr} ${pfg} ${pfb}`,
    '--brand-ink': ink,
    '--secondary': `${sr} ${sg} ${sb}`,
    '--secondary-fg': `${sfr} ${sfg} ${sfb}`,
  } as Record<string, string>;
}

type Cat = { id: string; name: string; handle: string; parent_id: string | null };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const [settings, cats, pages] = await Promise.all([
    getSettings().catch(() => null),
    store<{ categories: Cat[] }>('/store/categories', { revalidate: 120 }).catch(() => ({ categories: [] as Cat[] })),
    store<{ pages: { slug: string; title: string; show_in_footer: boolean; footer_group?: string; position?: number }[] }>('/store/pages', { revalidate: 0 }).catch(() => ({ pages: [] })),
  ]);
  const top = cats.categories.filter((c) => !c.parent_id);
  const tree: NavCategory[] = top.map((c) => ({ ...c, children: cats.categories.filter((x) => x.parent_id === c.id) }));
  return (
    <html lang="en" className={`${sans.variable} ${bangla.variable}`} style={themeVars(settings)}>
      <body>
        <CartProvider>
          {settings?.store.announcement && <div className="bg-brand px-4 py-2 text-center text-xs font-semibold text-brand-fg">{settings.store.announcement}</div>}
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
