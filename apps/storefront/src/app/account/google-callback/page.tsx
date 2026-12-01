'use client';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useEffect, useState } from 'react';
import { store } from '@/lib/api';

function Callback() {
  const params = useSearchParams();
  const router = useRouter();
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    const code = params.get('code');
    const state = params.get('state');
    if (!code || !state) { setErr('Sign-in was cancelled'); return; }
    store<{ token: string }>('/store/auth/google/callback', { body: { code, state } })
      .then((r) => { localStorage.setItem('customer_token', r.token); router.replace('/account'); })
      .catch((e) => setErr(e.message));
  }, []);
  return <div className="py-24 text-center text-mute">{err ?? 'Signing you in…'}</div>;
}

export default function GoogleCallback() {
  return <Suspense><Callback /></Suspense>;
}
