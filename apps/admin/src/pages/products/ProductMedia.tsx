// A product's photos: the main photo (the big one: list, cards, the shop's product grid) and the gallery after it.
// Add by clicking, dropping files or pasting a screenshot; drag to reorder, or onto the main photo to make it the main.
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { clsx } from '../../components/ui.tsx';
import { upload } from '../../lib/api.ts';

export type Img = { url: string; alt?: string | null };

const imageFiles = (list: FileList | File[] | null | undefined) => Array.from(list ?? []).filter((f) => f.type.startsWith('image/'));

export function ProductMedia({ images, onChange, disabled, compact }: { images: Img[]; onChange: (images: Img[]) => void; disabled?: boolean; compact?: boolean }) {
  const [busy, setBusy] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [drag, setDrag] = useState<number | null>(null); // the photo being dragged
  const [over, setOver] = useState<number | 'files' | null>(null);
  const latest = useRef(images);
  latest.current = images;
  // Uploaded files go in after what's there (asMain: the first of them becomes the main photo).
  const add = async (files: File[], asMain = false) => {
    if (!files.length || disabled) return;
    setErr(null); setBusy((n) => n + files.length);
    try {
      const up = (await upload(files, 'products')).map((f) => ({ url: f.url }));
      const cur = latest.current;
      onChange(asMain ? [up[0], ...cur, ...up.slice(1)] : [...cur, ...up]);
    } catch (e) { setErr((e as Error).message); } finally { setBusy((n) => Math.max(0, n - files.length)); }
  };
  // A screenshot pasted anywhere in the window (not into a text box) is added.
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      const files = imageFiles(e.clipboardData?.files);
      if (files.length) { e.preventDefault(); void add(files, !latest.current.length); }
    };
    window.addEventListener('paste', paste);
    return () => window.removeEventListener('paste', paste);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const move = (from: number, to: number) => {
    if (from === to) return;
    const next = [...images];
    const [x] = next.splice(from, 1);
    next.splice(to, 0, x);
    onChange(next);
  };
  const dropOn = (e: DragEvent, at: number | 'end') => {
    e.preventDefault(); e.stopPropagation(); setOver(null);
    const files = imageFiles(e.dataTransfer.files);
    if (files.length) { void add(files, at === 0); return; }
    if (drag !== null) move(drag, at === 'end' ? images.length - 1 : at);
    setDrag(null);
  };
  const allow = (e: DragEvent, at: number | 'files') => { e.preventDefault(); if (over !== at) setOver(at); };
  const main = images[0];
  const gallery = images.slice(1);

  const tileActions = (i: number) => !disabled && (
    <span className="absolute inset-x-1 bottom-1 flex justify-between gap-1 opacity-0 transition group-hover:opacity-100 group-focus-within:opacity-100">
      {i > 0 ? <button type="button" onClick={() => move(i, 0)} title="Make this the main photo"
        className="rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white backdrop-blur hover:bg-black/80">★ Main</button> : <span />}
      <button type="button" onClick={() => onChange(images.filter((_, j) => j !== i))} aria-label="Remove photo" title="Remove"
        className="rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] text-white backdrop-blur hover:bg-red-600">✕</button>
    </span>
  );

  return (
    <div className="space-y-2" onDragOver={(e) => allow(e, 'files')} onDragLeave={() => setOver(null)} onDrop={(e) => dropOn(e, 'end')}>
      <div className="flex gap-3">
        {/* The main photo */}
        <div className={clsx('shrink-0', compact ? 'w-32' : 'w-40 sm:w-44')}>
          <div className="mb-1 flex items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-ink-mute">Main photo</div>
          {main ? (
            <div draggable={!disabled} onDragStart={() => setDrag(0)} onDragEnd={() => setDrag(null)} onDragOver={(e) => allow(e, 0)} onDrop={(e) => dropOn(e, 0)}
              className={clsx('group relative aspect-square overflow-hidden rounded-xl border bg-white shadow-sm', over === 0 ? 'border-brand ring-2 ring-brand-lime/40' : 'border-line')}>
              <img src={main.url} alt={main.alt ?? ''} className="h-full w-full object-cover" />
              <span className="absolute left-1.5 top-1.5 rounded-md bg-brand-lime px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-brand-limeFg">Main</span>
              {!disabled && <label className="absolute right-1.5 top-1.5 cursor-pointer rounded-md bg-black/60 px-1.5 py-0.5 text-[11px] font-medium text-white opacity-0 backdrop-blur transition hover:bg-black/80 group-hover:opacity-100">
                Replace<input type="file" accept="image/*" className="hidden" onChange={async (e) => {
                  const f = imageFiles(e.target.files); e.target.value = '';
                  if (!f.length) return;
                  setBusy((n) => n + 1);
                  try { const [u] = await upload(f.slice(0, 1), 'products'); onChange([{ url: u.url }, ...latest.current.slice(1)]); } catch (x) { setErr((x as Error).message); } finally { setBusy((n) => n - 1); }
                }} /></label>}
              {tileActions(0)}
            </div>
          ) : (
            <label onDragOver={(e) => allow(e, 0)} onDrop={(e) => dropOn(e, 0)}
              className={clsx('flex aspect-square cursor-pointer flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed text-center transition',
                over === 0 || over === 'files' ? 'border-brand bg-brand-soft/40' : 'border-slate-300 bg-white hover:border-brand hover:bg-brand-soft/20', disabled && 'pointer-events-none opacity-60')}>
              <svg viewBox="0 0 24 24" className="h-7 w-7 text-ink-faint" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <rect x="3" y="4" width="18" height="16" rx="2.5" /><circle cx="9" cy="10" r="1.8" /><path d="m21 16-5-5-9 9" /></svg>
              <span className="text-sm font-semibold text-ink">{busy ? 'Uploading…' : 'Add main photo'}</span>
              <span className="px-2 text-[11px] leading-snug text-ink-mute">Click, drop or paste</span>
              <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { const f = imageFiles(e.target.files); e.target.value = ''; void add(f, true); }} />
            </label>
          )}
        </div>

        {/* The gallery */}
        <div className="min-w-0 flex-1">
          <div className="mb-1 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-ink-mute">
            Gallery <span className="font-normal normal-case tracking-normal text-ink-faint">{gallery.length ? `${gallery.length} photo${gallery.length > 1 ? 's' : ''} · drag to reorder` : 'more angles, details, in use'}</span>
          </div>
          <div className={clsx('grid gap-2', compact ? 'grid-cols-[repeat(auto-fill,minmax(3.9rem,1fr))]' : 'grid-cols-[repeat(auto-fill,minmax(4.75rem,1fr))]')}>
            {gallery.map((img, k) => {
              const i = k + 1;
              return (
                <div key={img.url} draggable={!disabled} onDragStart={() => setDrag(i)} onDragEnd={() => setDrag(null)} onDragOver={(e) => allow(e, i)} onDrop={(e) => dropOn(e, i)}
                  className={clsx('group relative aspect-square cursor-grab overflow-hidden rounded-lg border bg-white active:cursor-grabbing', over === i ? 'border-brand ring-2 ring-brand-lime/40' : 'border-line', drag === i && 'opacity-40')}>
                  <img src={img.url} alt={img.alt ?? ''} className="h-full w-full object-cover" draggable={false} />
                  {tileActions(i)}
                </div>
              );
            })}
            {Array.from({ length: main ? busy : Math.max(0, busy - 1) }, (_, k) => <div key={`u${k}`} className="aspect-square animate-pulse rounded-lg bg-slate-200" />)}
            {!disabled && (
              <label className={clsx('flex aspect-square cursor-pointer flex-col items-center justify-center rounded-lg border-2 border-dashed text-ink-mute transition',
                over === 'files' ? 'border-brand bg-brand-soft/40' : 'border-slate-300 hover:border-brand hover:bg-brand-soft/20 hover:text-ink')} title="Add photos">
                <span className="text-xl leading-none">+</span><span className="mt-0.5 text-[11px] font-medium">Add</span>
                <input type="file" accept="image/*" multiple className="hidden" onChange={(e) => { const f = imageFiles(e.target.files); e.target.value = ''; void add(f, !latest.current.length); }} />
              </label>
            )}
          </div>
          {err && <p className="mt-1.5 text-xs text-red-600">{err}</p>}
        </div>
      </div>
    </div>
  );
}
