'use client';
import { useState } from 'react';
import { API, store } from '@/lib/api';

export function ReviewForm({ productId }: { productId: string }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ author_name: '', rating: 5, title: '', content: '', phone: '' });
  const [images, setImages] = useState<string[]>([]);
  const [state, setState] = useState<'idle' | 'busy' | 'done'>('idle');
  const [err, setErr] = useState<string | null>(null);
  const uploadPhotos = async (files: FileList) => {
    const fd = new FormData();
    for (const file of Array.from(files).slice(0, 4 - images.length)) fd.append('file', file);
    const res = await fetch(`${API}/store/uploads`, { method: 'POST', body: fd });
    const j = await res.json();
    if (!res.ok) { setErr(j.message); return; }
    setImages([...images, ...j.files.map((x: { url: string }) => x.url)]);
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setState('busy');
    setErr(null);
    try {
      await store(`/store/products/${productId}/reviews`, { body: { ...f, title: f.title || undefined, phone: f.phone || undefined, images } });
      setState('done');
    } catch (x) { setErr((x as Error).message); setState('idle'); }
  };
  if (state === 'done') return <p className="mt-4 rounded-xl bg-cream p-3 text-sm">Thank you! Your review will appear once the shop has seen it.</p>;
  if (!open) return <button className="btn-outline mt-4" onClick={() => setOpen(true)}>Write a review</button>;
  return (
    <form onSubmit={submit} className="mt-4 space-y-3">
      <div className="flex gap-1 text-2xl">{[1, 2, 3, 4, 5].map((n) => <button type="button" key={n} onClick={() => setF({ ...f, rating: n })} className={n <= f.rating ? 'text-amber-500' : 'text-stone-300'} aria-label={`${n} stars`}>★</button>)}</div>
      <input className="input" placeholder="Your name" required value={f.author_name} onChange={(e) => setF({ ...f, author_name: e.target.value })} />
      <input className="input" placeholder="Title (optional)" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      <textarea className="input min-h-[100px]" placeholder="How was it?" required minLength={3} value={f.content} onChange={(e) => setF({ ...f, content: e.target.value })} />
      <input className="input" placeholder="Phone you ordered with (to show 'verified buyer')" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} />
      <div className="flex items-center gap-2">{images.map((u) => <img key={u} src={u} alt="" className="h-14 w-14 rounded object-cover" />)}
        {images.length < 4 && <label className="cursor-pointer text-sm underline">Add photos<input type="file" accept="image/*" multiple className="hidden" onChange={(e) => e.target.files && uploadPhotos(e.target.files)} /></label>}</div>
      {err && <p className="text-sm text-red-600">{err}</p>}
      <button className="btn-primary" disabled={state === 'busy'}>Submit review</button>
    </form>
  );
}
