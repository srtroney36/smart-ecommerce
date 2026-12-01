'use client';
// The website chat: the visitor's side of the shop's unified inbox. Replies (from the AI or a person) arrive live
// over Server-Sent Events, with product cards and tap-to-answer chips.
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { API, store, taka } from '@/lib/api';

type Msg = { id: number; direction: 'in' | 'out'; author: string; text: string; attachments: { type: string; url: string }[];
  payload: { images?: string[]; cards?: { handle: string; title: string; price: number | null; image_url: string | null; url: string | null }[]; chips?: string[] } | null };

export function ChatWidget({ greeting, storeName }: { greeting: string; storeName: string }) {
  const [open, setOpen] = useState(false);
  const [token, setToken] = useState<string | null>(null);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [unread, setUnread] = useState(0);
  const path = usePathname();
  const bottom = useRef<HTMLDivElement>(null);
  const openRef = useRef(open);
  openRef.current = open;

  // A returning visitor keeps their conversation (the token is remembered on this device).
  useEffect(() => {
    store<{ token: string; messages: Msg[] }>('/store/chat/session', { body: { token: localStorage.getItem('chat_token') ?? undefined } })
      .then((r) => { localStorage.setItem('chat_token', r.token); setToken(r.token); setMsgs(r.messages); }).catch(() => {});
  }, []);
  useEffect(() => {
    if (!token) return;
    const es = new EventSource(`${API}/store/chat/stream?token=${encodeURIComponent(token)}`);
    es.addEventListener('message', (e) => {
      const m = JSON.parse((e as MessageEvent).data) as Msg;
      setMsgs((prev) => (prev.some((x) => x.id === m.id) ? prev : [...prev, m]));
      if (m.direction === 'out' && !openRef.current) setUnread((n) => n + 1);
    });
    return () => es.close();
  }, [token]);
  useEffect(() => { if (open) { setUnread(0); bottom.current?.scrollIntoView({ block: 'end' }); } }, [open, msgs.length]);

  const send = async (t: string) => {
    if (!t.trim() || !token) return;
    setSending(true);
    setText('');
    try {
      await store('/store/chat/messages', { body: { text: t.trim(), page: path }, headers: { 'x-chat-token': token } });
      // The stream delivers it; fetch as a fallback in case the stream reconnects late.
      const after = msgs.length ? msgs[msgs.length - 1].id : 0;
      const r = await store<{ messages: Msg[] }>(`/store/chat/messages?after=${after}`, { headers: { 'x-chat-token': token } });
      setMsgs((prev) => [...prev, ...r.messages.filter((m) => !prev.some((x) => x.id === m.id))]);
    } finally { setSending(false); }
  };
  const lastChips = [...msgs].reverse().find((m) => m.direction === 'out')?.payload?.chips ?? [];
  const lastIsShop = msgs.length > 0 && msgs[msgs.length - 1].direction === 'out';

  return (
    <div className="fixed bottom-4 right-4 z-40 max-md:bottom-16">
      {open && (
        <div className="mb-3 flex h-[min(560px,75vh)] w-[min(380px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-line bg-white shadow-2xl">
          <header className="flex items-center justify-between bg-secondary px-4 py-3 text-secondary-fg">
            <div className="flex items-center gap-2.5">
              <span className="h-2.5 w-2.5 rounded-full bg-brand shadow-[0_0_8px_rgb(var(--brand))]" />
              <div><div className="font-medium">{storeName}</div><div className="text-xs opacity-75">We usually reply in a few minutes</div></div>
            </div>
            <button onClick={() => setOpen(false)} className="opacity-75 hover:opacity-100" aria-label="Close chat">✕</button>
          </header>
          <div className="flex-1 space-y-2 overflow-y-auto bg-canvas p-3">
            <div className="max-w-[85%] rounded-2xl rounded-tl-sm border border-line/70 bg-white px-3 py-2 text-sm shadow-sm">{greeting}</div>
            {msgs.map((m) => (
              <div key={m.id} className={m.direction === 'in' ? 'flex justify-end' : ''}>
                <div className="max-w-[85%] space-y-1.5">
                  {m.text && <div className={`whitespace-pre-wrap rounded-2xl px-3 py-2 text-sm ${m.direction === 'in' ? 'rounded-tr-sm bg-secondary text-secondary-fg' : 'rounded-tl-sm border border-line/70 bg-white shadow-sm'}`}>{m.text}</div>}
                  {m.attachments?.map((a, i) => a.type === 'image' && <img key={i} src={a.url} alt="" className="max-h-40 rounded-xl" />)}
                  {m.payload?.images?.map((u) => <img key={u} src={u} alt="" className="max-h-48 rounded-xl" />)}
                  {!!m.payload?.cards?.length && <div className="flex gap-2 overflow-x-auto pb-1">{m.payload.cards.map((c) => (
                    <div key={c.handle} className="w-36 shrink-0 overflow-hidden rounded-xl border border-line bg-white text-xs">
                      {c.image_url && <img src={c.image_url} alt="" className="h-24 w-full object-cover" />}
                      <div className="space-y-1 p-2"><div className="line-clamp-2 font-medium">{c.title}</div>{c.price !== null && <div>{taka(c.price)}</div>}
                        <button className="w-full rounded-full bg-brand py-1 font-semibold text-brand-fg" onClick={() => send(`I want to order this [tap: order ${c.handle}]`)}>Order this</button>
                        <Link href={`/products/${c.handle}`} className="block text-center text-brand-ink underline">View</Link></div>
                    </div>
                  ))}</div>}
                </div>
              </div>
            ))}
            {lastIsShop && lastChips.length > 0 && <div className="flex flex-wrap gap-1.5">{lastChips.map((c) => (
              <button key={c} onClick={() => send(c)} className="rounded-full border border-brand-ink/35 bg-white px-3 py-1 text-xs font-medium text-brand-ink hover:bg-cream">{c}</button>))}</div>}
            <div ref={bottom} />
          </div>
          <form className="flex gap-2 border-t border-line bg-white p-2" onSubmit={(e) => { e.preventDefault(); send(text); }}>
            <input className="input rounded-full" placeholder="Write a message…" value={text} onChange={(e) => setText(e.target.value)} aria-label="Message" />
            <button className="btn-primary rounded-full px-4" disabled={sending || !text.trim()}>Send</button>
          </form>
        </div>
      )}
      <button onClick={() => setOpen(!open)} className="relative ml-auto flex h-14 w-14 items-center justify-center rounded-full bg-secondary text-xl text-secondary-fg ring-2 ring-brand/70 shadow-xl transition hover:scale-105" aria-label="Chat with us">
        {open ? '✕' : '💬'}
        {unread > 0 && <span className="absolute -right-1 -top-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-brand px-1 text-xs font-bold text-brand-fg">{unread}</span>}
      </button>
    </div>
  );
}
