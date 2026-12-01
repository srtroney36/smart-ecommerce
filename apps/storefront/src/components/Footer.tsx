// Buno's footer: a brand column (logo, blurb, contact, round social icons) and four link columns.
import { Mail, MapPin, Phone } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { Settings } from '@/lib/api';

const Facebook = ({ className }: { className?: string }) => <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M13.5 21v-7.5h2.5l.4-3h-2.9V8.6c0-.9.3-1.5 1.5-1.5h1.5V4.4a20 20 0 0 0-2.2-.1c-2.2 0-3.7 1.3-3.7 3.8v2.4H8.1v3h2.5V21h2.9z" /></svg>;
const Instagram = ({ className }: { className?: string }) => <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.75" aria-hidden="true"><rect x="2" y="2" width="20" height="20" rx="5" /><circle cx="12" cy="12" r="4" /><circle cx="17.5" cy="6.5" r="0.5" fill="currentColor" stroke="none" /></svg>;
const TikTok = ({ className }: { className?: string }) => <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M16.6 5.82a4.28 4.28 0 0 1-1.05-2.82h-3.2v12.86a2.59 2.59 0 0 1-2.59 2.46 2.59 2.59 0 0 1-.96-5 2.59 2.59 0 0 1 1.14-.14V9.9a5.8 5.8 0 0 0-5.92 5.8 5.8 5.8 0 0 0 11.6 0V9.01a7.45 7.45 0 0 0 4.34 1.39V7.2a4.28 4.28 0 0 1-3.4-1.38z" /></svg>;
const YouTube = ({ className }: { className?: string }) => <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M23.5 6.2a3 3 0 0 0-2.11-2.13C19.5 3.56 12 3.56 12 3.56s-7.5 0-9.39.51A3 3 0 0 0 .5 6.2 31.4 31.4 0 0 0 0 12a31.4 31.4 0 0 0 .5 5.8 3 3 0 0 0 2.11 2.13c1.89.51 9.39.51 9.39.51s7.5 0 9.39-.51A3 3 0 0 0 23.5 17.8 31.4 31.4 0 0 0 24 12a31.4 31.4 0 0 0-.5-5.8zM9.6 15.6V8.4l6.2 3.6-6.2 3.6z" /></svg>;
const SOCIAL: Record<string, { label: string; Icon: (p: { className?: string }) => ReactNode }> = {
  facebook: { label: 'Facebook', Icon: Facebook }, instagram: { label: 'Instagram', Icon: Instagram }, tiktok: { label: 'TikTok', Icon: TikTok }, youtube: { label: 'YouTube', Icon: YouTube },
};
// Pages about returns, refunds, delivery and the like go under "Policies"; the rest under "Information".
const POLICY = /return|refund|exchange|cancel|privacy|terms|shipping|delivery|payment|pre-?order|policy/;

function Column({ title, links }: { title: string; links: { label: string; href: string }[] }) {
  if (!links.length) return null;
  return (
    <nav aria-label={title}>
      <h3 className="mb-4 text-sm font-semibold uppercase tracking-wide text-ink">{title}</h3>
      <ul className="flex flex-col gap-2.5">{links.map((l) => <li key={l.href}><Link href={l.href} className="text-sm text-mute transition-colors hover:text-brand">{l.label}</Link></li>)}</ul>
    </nav>
  );
}

export function Footer({ settings, pages, categories }: { settings: Settings | null; pages: { slug: string; title: string }[]; categories: { id: string; name: string; handle: string }[] }) {
  const s = settings?.store;
  const social = Object.entries(s?.social ?? {}).filter(([k, v]) => v && SOCIAL[k]);
  const phone = s?.order_phone || s?.hotline;
  return (
    <footer className="mt-16 w-full border-t border-line bg-gray-50" aria-label="Site footer">
      <div className="content-container py-16">
        <div className="grid grid-cols-1 gap-12 lg:grid-cols-[300px_1fr] lg:gap-16">
          <div className="flex flex-col gap-6">
            <Link href="/" className="self-start">{s?.logo_url ? <img src={s.logo_url} alt={s.name} className="h-12 w-auto" /> : <span className="text-xl font-semibold uppercase tracking-wide">{s?.name}</span>}</Link>
            {s?.tagline && <p className="max-w-xs text-sm leading-relaxed text-mute">{s.tagline}</p>}
            <address className="flex flex-col gap-3 text-sm not-italic text-mute">
              {s?.address && <div className="flex items-start gap-2.5"><MapPin className="mt-0.5 h-4 w-4 shrink-0 text-gray-400" /><span className="whitespace-pre-line">{s.address}</span></div>}
              {phone && <a href={`tel:${phone}`} className="flex items-center gap-2.5 transition-colors hover:text-brand"><Phone className="h-4 w-4 shrink-0 text-gray-400" />{phone}</a>}
              {s?.hotline && s.hotline !== phone && <div className="flex items-center gap-2.5"><Phone className="h-4 w-4 shrink-0 text-gray-400" /><span><span className="text-gray-400">Hotline: </span>{s.hotline}</span></div>}
              {s?.email && <a href={`mailto:${s.email}`} className="flex items-center gap-2.5 transition-colors hover:text-brand"><Mail className="h-4 w-4 shrink-0 text-gray-400" />{s.email}</a>}
            </address>
            {social.length > 0 && <div className="flex gap-3" aria-label="Social media links">{social.map(([k, v]) => {
              const { label, Icon } = SOCIAL[k];
              return <a key={k} href={v} target="_blank" rel="noopener noreferrer" aria-label={`Follow us on ${label}`}
                className="flex h-9 w-9 items-center justify-center rounded-full border border-line text-mute transition-colors hover:border-transparent hover:bg-brand hover:text-white"><Icon className="h-4 w-4" /></a>;
            })}</div>}
          </div>
          <div className="grid grid-cols-2 gap-8 md:grid-cols-4">
            <Column title="Information" links={[...pages.filter((p) => !POLICY.test(p.slug)).map((p) => ({ label: p.title, href: `/pages/${p.slug}` })), { label: 'Blog', href: '/blog' }]} />
            <Column title="Support" links={[{ label: 'Order Tracking', href: '/order-tracking' }, { label: 'My Account', href: '/account' }, { label: 'Cart', href: '/checkout' }]} />
            <Column title="Policies" links={pages.filter((p) => POLICY.test(p.slug)).map((p) => ({ label: p.title, href: `/pages/${p.slug}` }))} />
            <Column title="Categories" links={categories.slice(0, 8).map((c) => ({ label: c.name, href: `/categories/${c.handle}` }))} />
          </div>
        </div>
      </div>
      <div className="border-t border-line py-5 text-center text-xs text-mute">© {new Date().getFullYear()} {s?.name}. All rights reserved.</div>
    </footer>
  );
}
