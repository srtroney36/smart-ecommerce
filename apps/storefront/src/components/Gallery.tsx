'use client';
import { useState } from 'react';

export function Gallery({ images, title }: { images: string[]; title: string }) {
  const [i, setI] = useState(0);
  if (!images.length) return <div className="aspect-square rounded-2xl bg-cream" />;
  return (
    <div className="space-y-3">
      <div className="aspect-square overflow-hidden rounded-2xl bg-cream"><img src={images[i]} alt={title} className="h-full w-full object-cover" /></div>
      {images.length > 1 && <div className="flex gap-2 overflow-x-auto">{images.map((u, k) => (
        <button key={u} onClick={() => setI(k)} className={`h-20 w-20 shrink-0 overflow-hidden rounded-lg border-2 ${k === i ? 'border-ink' : 'border-transparent'}`} aria-label={`Photo ${k + 1}`}>
          <img src={u} alt="" className="h-full w-full object-cover" /></button>))}</div>}
    </div>
  );
}
