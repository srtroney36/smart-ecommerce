// Meta Pixel, Google Analytics 4 / Tag Manager and TikTok Pixel, each only when its id is set in Settings → Tracking.
import Script from 'next/script';
import type { Settings } from '@/lib/api';

const safe = (id: string) => /^[A-Za-z0-9_-]{4,40}$/.test(id);

export function Analytics({ t }: { t: Settings['tracking'] }) {
  return (
    <>
      {t.meta_pixel_id && safe(t.meta_pixel_id) && <Script id="meta-pixel" strategy="afterInteractive">{`!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init','${t.meta_pixel_id}');fbq('track','PageView');`}</Script>}
      {t.ga4_id && safe(t.ga4_id) && <>
        <Script src={`https://www.googletagmanager.com/gtag/js?id=${t.ga4_id}`} strategy="afterInteractive" />
        <Script id="ga4" strategy="afterInteractive">{`window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}gtag('js',new Date());gtag('config','${t.ga4_id}');`}</Script>
      </>}
      {t.gtm_id && safe(t.gtm_id) && <Script id="gtm" strategy="afterInteractive">{`(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src='https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);})(window,document,'script','dataLayer','${t.gtm_id}');`}</Script>}
      {t.tiktok_pixel_id && safe(t.tiktok_pixel_id) && <Script id="tiktok" strategy="afterInteractive">{`!function(w,d,t){w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify"];ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.load=function(e){var n=d.createElement("script");n.async=!0;n.src="https://analytics.tiktok.com/i18n/pixel/events.js?sdkid="+e;var a=d.getElementsByTagName("script")[0];a.parentNode.insertBefore(n,a)};ttq.load('${t.tiktok_pixel_id}');ttq.page();}(window,document,'ttq');`}</Script>}
    </>
  );
}

// Fire a purchase to whichever pixels are loaded (the confirmation page calls this once).
export function trackPurchase(value: number, id: string) {
  const w = window as unknown as { fbq?: (...a: unknown[]) => void; gtag?: (...a: unknown[]) => void; ttq?: { track: (...a: unknown[]) => void } };
  w.fbq?.('track', 'Purchase', { value, currency: 'BDT' }, { eventID: id });
  w.gtag?.('event', 'purchase', { value, currency: 'BDT', transaction_id: id });
  w.ttq?.track('CompletePayment', { value, currency: 'BDT' });
}
