// Paste to fill: a customer's confirmation message (or a screenshot of the chat) fills the New order form. ⌘V anywhere
// in the form that isn't a field, the Paste button, or an image dropped on it. The server reads it (rules, or the AI
// when it's set up) and the form is filled for staff to check; Undo puts the form back as it was.
import { useMutation } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { Button, Textarea, clsx } from '../../components/ui.tsx';
import { post } from '../../lib/api.ts';
import type { Line, OrderDraft } from './OrderForm.tsx';

type Fill = {
  customer: { name: string | null; phone: string | null; alt_phone: string | null };
  shipping: { address: string | null; area: string | null; district: string | null };
  items: (Omit<Line, 'thumbnail'> & { thumbnail: string | null })[];
  unmatched: string[]; customer_note: string | null; delivery_charge: number | null; discount: number | null;
  advance: { amount: number; method: string; reference: string | null } | null;
};
type Read = { text?: string; image?: { data: string; media_type: string } };

// The form with what the message said put in (items added to what's there), and what was filled, in words.
export function applyFill(d: OrderDraft, f: Fill): { next: OrderDraft; filled: string[] } {
  const filled: string[] = [];
  const next: OrderDraft = { ...d, customer: { ...d.customer }, shipping: { ...d.shipping }, advance: { ...d.advance }, items: [...d.items] };
  const put = (ok: unknown, what: string, fn: () => void) => { if (ok) { fn(); filled.push(what); } };
  put(f.customer.name, 'name', () => { next.customer.name = f.customer.name!; });
  put(f.customer.phone, 'mobile', () => { next.customer.phone = f.customer.phone!; });
  put(f.customer.alt_phone, 'alternative number', () => { next.customer.alt_phone = f.customer.alt_phone!; });
  put(f.shipping.address, 'address', () => { next.shipping.address = f.shipping.address!; });
  put(f.shipping.area, 'area', () => { next.shipping.area = f.shipping.area!; });
  put(f.shipping.district, 'district', () => { next.shipping.district = f.shipping.district!; });
  const added = f.items.filter((i) => !next.items.some((x) => x.variant_id && x.variant_id === i.variant_id));
  put(added.length, `${added.length} item${added.length === 1 ? '' : 's'}`, () => { next.items.push(...added); });
  put(f.delivery_charge !== null, 'delivery charge', () => { next.shipping_override = String(f.delivery_charge); });
  put(f.discount, 'discount', () => { next.discount = String(f.discount); });
  put(f.advance, 'advance', () => { next.advance = { amount: String(f.advance!.amount), method: f.advance!.method, reference: f.advance!.reference ?? '' }; });
  put(f.customer_note, 'note', () => { next.customer_note = d.customer_note.trim() ? `${d.customer_note.trim()} · ${f.customer_note}` : f.customer_note!; });
  return { next, filled };
}

// A screenshot, made small enough to send (long side 1600px, JPEG).
async function shrink(blob: Blob): Promise<NonNullable<Read['image']>> {
  const bmp = await createImageBitmap(blob);
  const k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  const g = c.getContext('2d')!;
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.drawImage(bmp, 0, 0, c.width, c.height);
  return { data: c.toDataURL('image/jpeg', 0.85).split(',')[1], media_type: 'image/jpeg' };
}

const BN = '০১২৩৪৫৬৭৮৯';
// A whole message pasted into one field (several lines and a mobile number): read it rather than drop it in there.
const wholeMessage = (text: string, multiline: boolean) => {
  const t = text.replace(/[০-৯]/g, (c) => String(BN.indexOf(c)));
  return /01[3-9]\d{2}[\s-]?\d{6}/.test(t) && text.split(/\n/).filter((l) => l.trim()).length >= (multiline ? 3 : 2);
};
const KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘V' : 'Ctrl+V';

export function PasteBar({ draft, setDraft }: { draft: OrderDraft; setDraft: (d: OrderDraft) => void }) {
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const [result, setResult] = useState<{ filled: string[]; via: string; unmatched: string[]; before: OrderDraft } | null>(null);
  const [typing, setTyping] = useState(false);
  const [typed, setTyped] = useState('');
  const [shot, setShot] = useState<string | null>(null); // the screenshot being read, as a preview
  const [bad, setBad] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const read = useMutation({
    mutationFn: (b: Read) => post<{ fill: Fill; via: string }>('/admin/orders/read-paste', b),
    onSuccess: (r) => {
      const before = draftRef.current;
      const { next, filled } = applyFill(before, r.fill);
      setDraft(next);
      setResult({ filled, via: r.via, unmatched: r.fill.unmatched, before });
      setTyping(false); setTyped('');
    },
  });
  const go = useRef<(b: Read) => void>(() => {});
  go.current = (b) => { setResult(null); setBad(null); setShot(null); read.mutate(b); };
  const image = useRef<(blob: Blob) => void>(() => {});
  image.current = (blob) => {
    setShot((old) => { if (old) URL.revokeObjectURL(old); return URL.createObjectURL(blob); });
    setResult(null); setBad(null); read.reset();
    shrink(blob).then((img) => read.mutate({ image: img })).catch(() => setBad('That image couldn\'t be opened. Try a PNG or JPEG screenshot.'));
  };
  const shotRef = useRef(shot);
  shotRef.current = shot;
  useEffect(() => () => { if (shotRef.current) URL.revokeObjectURL(shotRef.current); }, []);

  // ⌘V: an image always; text when it isn't going into a field (or is a whole message pasted into one). Dropped images too.
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const dt = e.clipboardData;
      if (!dt) return;
      const t = e.target as HTMLElement;
      const img = [...dt.files].find((f) => f.type.startsWith('image/'));
      if (img) { e.preventDefault(); image.current(img); return; }
      const text = dt.getData('text/plain');
      if (!text.trim()) return;
      const field = t.closest?.('input, textarea, select, [contenteditable=true]') as HTMLElement | null;
      if (!field || field.dataset.pasteBox !== undefined || wholeMessage(text, field.tagName === 'TEXTAREA')) { e.preventDefault(); go.current({ text }); }
    };
    const onOver = (e: DragEvent) => { if ([...(e.dataTransfer?.items ?? [])].some((i) => i.kind === 'file')) e.preventDefault(); };
    const onDrop = (e: DragEvent) => {
      const f = [...(e.dataTransfer?.files ?? [])].find((x) => x.type.startsWith('image/'));
      if (f) { e.preventDefault(); image.current(f); }
    };
    document.addEventListener('paste', onPaste);
    document.addEventListener('dragover', onOver);
    document.addEventListener('drop', onDrop);
    return () => { document.removeEventListener('paste', onPaste); document.removeEventListener('dragover', onOver); document.removeEventListener('drop', onDrop); };
  }, []);

  // The Paste button: what's on the clipboard (the browser may ask once); else a box to paste into.
  const fromClipboard = async () => {
    try {
      if (navigator.clipboard?.read) {
        const items = await navigator.clipboard.read();
        for (const it of items) {
          const type = it.types.find((x) => x.startsWith('image/'));
          if (type) { image.current(await it.getType(type)); return; }
        }
        for (const it of items) {
          if (it.types.includes('text/plain')) {
            const text = await (await it.getType('text/plain')).text();
            if (text.trim()) { go.current({ text }); return; }
          }
        }
      } else if (navigator.clipboard?.readText) {
        const text = await navigator.clipboard.readText();
        if (text.trim()) { go.current({ text }); return; }
      }
    } catch { /* not allowed: paste by hand below */ }
    setTyping(true);
  };

  const nothing = result && !result.filled.length;
  const err = read.error as (Error & { code?: string }) | null;
  return (
    <section className={clsx('rounded-xl border border-dashed px-3 py-2 transition',
      read.isPending ? 'border-brand bg-brand-soft/40' : result && !nothing ? 'border-[#B9E58A] bg-[#F3FBEA]' : 'border-slate-300 bg-white/70 hover:border-brand/60')}>
      <div className="flex items-center gap-2.5">
        {shot && (read.isPending || result) ? <img src={shot} alt="" className="h-8 w-8 shrink-0 rounded-md object-cover ring-1 ring-black/10" />
          : <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-brand-lime/25 text-brand-dark" aria-hidden><ClipIcon /></span>}
        <span className="min-w-0 flex-1 text-sm leading-tight">
          {read.isPending ? <><b>Reading{shot ? ' the screenshot' : ' the message'}…</b><span className="block text-xs text-ink-mute">Filling in what it says</span></>
            : result && !nothing ? <><b className="text-[#2F5B06]">✓ Filled {result.filled.join(', ')}</b><span className="block text-xs text-ink-mute">Check them, then create the order{result.via === 'ai' ? ' · read by the AI' : ''}</span></>
              : <><b>Paste a confirmation message or a screenshot</b><span className="block text-xs text-ink-mute">{KEY} anywhere here, or drop an image: the form fills itself</span></>}
        </span>
        {result && !read.isPending ? (
          <Button size="sm" type="button" onClick={() => { setDraft(result.before); setResult(null); }}>Undo</Button>
        ) : !read.isPending && <>
          <Button size="sm" type="button" variant="primary" onClick={fromClipboard}>Paste</Button>
          <Button size="sm" type="button" title="Choose a screenshot" onClick={() => file.current?.click()}><ImageIcon /><span className="sr-only">Choose a screenshot</span></Button>
        </>}
        <input ref={file} type="file" accept="image/*" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) image.current(f); e.target.value = ''; }} />
      </div>
      {typing && !read.isPending && (
        <div className="mt-2 space-y-1.5">
          <Textarea data-paste-box autoFocus rows={3} className="!min-h-[64px] text-[13px]" placeholder={`Paste the message here (${KEY}), or type it`} value={typed} onChange={(e) => setTyped(e.target.value)} />
          <div className="flex justify-end gap-1.5">
            <Button size="sm" type="button" variant="ghost" onClick={() => { setTyping(false); setTyped(''); }}>Cancel</Button>
            <Button size="sm" type="button" variant="primary" disabled={!typed.trim()} onClick={() => go.current({ text: typed })}>Fill the form</Button>
          </div>
        </div>
      )}
      {nothing && <p className="mt-1.5 text-xs text-amber-800">Nothing to fill was found in that. Paste the customer's message with their name, number and address, or fill it in by hand.</p>}
      {result && result.unmatched.length > 0 && (
        <p className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-amber-800">
          <span>Not in your products: <b>{result.unmatched.join(', ')}</b>.</span>
          <button type="button" className="font-semibold text-brand hover:underline"
            onClick={() => { setDraft({ ...draftRef.current, items: [...draftRef.current.items, ...result.unmatched.map((title) => ({ variant_id: null, title, variant_title: null, quantity: 1, unit_price: 0, available: null }))] });
              setResult({ ...result, unmatched: [] }); }}>
            + Add as custom item{result.unmatched.length > 1 ? 's' : ''}</button>
        </p>
      )}
      {(bad || err) && !read.isPending && <p className="mt-1.5 text-xs text-red-600">{bad ?? err!.message}</p>}
    </section>
  );
}

const ClipIcon = () => (
  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="5" y="4" width="10" height="13" rx="2" /><path d="M8 4V3h4v1" /><path d="M8 9h4M8 12h3" />
  </svg>
);
const ImageIcon = () => (
  <svg viewBox="0 0 20 20" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <rect x="3" y="4" width="14" height="12" rx="2" /><circle cx="7.5" cy="8.5" r="1.3" /><path d="m4 15 4.5-4.5 3 3 2-2L17 14" />
  </svg>
);
