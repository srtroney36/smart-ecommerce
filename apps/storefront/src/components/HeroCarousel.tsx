'use client';
// Buno's hero: full-bleed photos, centred bold white heading over a soft dark wash, a solid button, arrows and dots.
import { ChevronLeft, ChevronRight } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';

type Slide = { id: string; image_url: string; mobile_image_url: string | null; heading: string | null; subheading: string | null; cta_label: string | null; cta_link: string | null };

export function HeroCarousel({ slides, layout }: { slides: Slide[]; layout: string }) {
  const [i, setI] = useState(0);
  const [paused, setPaused] = useState(false);
  useEffect(() => {
    if (slides.length < 2 || paused) return;
    const t = setInterval(() => setI((n) => (n + 1) % slides.length), 5000);
    return () => clearInterval(t);
  }, [slides.length, paused]);
  const go = (d: number) => setI((n) => (n + d + slides.length) % slides.length);
  const boxed = layout === 'boxed';
  return (
    <section className={boxed ? 'content-container pt-6' : ''} onMouseEnter={() => setPaused(true)} onMouseLeave={() => setPaused(false)} aria-roledescription="carousel">
      <div className={`relative h-[260px] overflow-hidden bg-gray-100 sm:h-[420px] lg:h-[560px] ${boxed ? 'rounded-2xl' : ''}`}>
        {slides.map((s, k) => (
          <div key={s.id} className={`absolute inset-0 transition-opacity duration-700 ${k === i ? 'opacity-100' : 'pointer-events-none opacity-0'}`} aria-hidden={k !== i}>
            <picture className="block h-full w-full">
              {s.mobile_image_url && <source media="(max-width: 640px)" srcSet={s.mobile_image_url} />}
              <img src={s.image_url} alt={s.heading ?? ''} className="h-full w-full object-cover" />
            </picture>
            {(s.heading || s.subheading || s.cta_label) && <>
              <div className="pointer-events-none absolute inset-0 bg-black/30" />
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-6 text-center">
                {s.heading && <h2 className="max-w-3xl text-3xl font-bold leading-tight text-white drop-shadow-lg md:text-6xl">{s.heading}</h2>}
                {s.subheading && <p className="max-w-xl text-base text-white/90 drop-shadow md:text-xl">{s.subheading}</p>}
                {s.cta_label && <Link href={s.cta_link || '/store'} className="mt-1 inline-flex items-center rounded-full bg-brand px-6 py-2.5 text-sm font-semibold text-brand-fg shadow-md transition hover:brightness-95">{s.cta_label}</Link>}
              </div>
            </>}
          </div>
        ))}
        {slides.length > 1 && <>
          <button onClick={() => go(-1)} className="absolute left-4 top-1/2 z-10 hidden -translate-y-1/2 rounded-full bg-black/30 p-2 text-white transition-colors hover:bg-black/50 sm:flex" aria-label="Previous slide"><ChevronLeft className="h-5 w-5" /></button>
          <button onClick={() => go(1)} className="absolute right-4 top-1/2 z-10 hidden -translate-y-1/2 rounded-full bg-black/30 p-2 text-white transition-colors hover:bg-black/50 sm:flex" aria-label="Next slide"><ChevronRight className="h-5 w-5" /></button>
          <div className="absolute bottom-4 left-1/2 z-10 flex -translate-x-1/2 gap-2">{slides.map((s, k) => (
            <button key={s.id} onClick={() => setI(k)} className={`h-2 rounded-full transition-all ${k === i ? 'w-6 bg-brand' : 'w-2 bg-white/60 hover:bg-white/80'}`} aria-label={`Slide ${k + 1}`} />))}</div>
        </>}
      </div>
    </section>
  );
}
