// Keep open screens fresh: the server's event stream says what changed; the matching queries refetch.
import { useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';

const BASE = import.meta.env.VITE_API_URL ?? '';

export function useLiveUpdates() {
  const qc = useQueryClient();
  useEffect(() => {
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let pending = new Set<string>();
    let flush: ReturnType<typeof setTimeout> | null = null;
    // Many events in a burst become one refetch per query family.
    const bump = (key: string) => {
      pending.add(key);
      flush ??= setTimeout(() => {
        for (const k of pending) qc.invalidateQueries({ queryKey: [k] });
        pending = new Set();
        flush = null;
      }, 400);
    };
    const connect = () => {
      es = new EventSource(`${BASE}/admin/live`, { withCredentials: true });
      const on = (name: string, keys: string[]) => es!.addEventListener(name, () => keys.forEach(bump));
      on('order.placed', ['orders', 'processing', 'dashboard']);
      on('order.updated', ['orders', 'order', 'processing', 'dashboard']);
      on('message.received', ['inbox', 'conversation', 'inbox-counts', 'dashboard']);
      on('message.sent', ['inbox', 'conversation']);
      on('conversation.updated', ['inbox', 'conversation', 'inbox-counts']);
      on('draft.updated', ['inbox', 'conversation', 'inbox-counts', 'drafts']);
      es.onerror = () => {
        es?.close();
        retry = setTimeout(connect, 5000);
      };
    };
    connect();
    return () => { es?.close(); if (retry) clearTimeout(retry); if (flush) clearTimeout(flush); };
  }, [qc]);
}
