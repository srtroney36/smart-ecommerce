import type { MetadataRoute } from 'next';

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? 'http://localhost:8000').replace(/\/$/, '');

export default function robots(): MetadataRoute.Robots {
  return { rules: [{ userAgent: '*', allow: '/', disallow: ['/checkout', '/account', '/order/'] }], sitemap: `${SITE}/sitemap.xml` };
}
