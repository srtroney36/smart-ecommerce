'use client';
import { useEffect } from 'react';
import { API } from '@/lib/api';

// A page that crashed: tell the customer kindly, and the shop (Settings → Error log) with the details.
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    fetch(`${API}/store/client-errors`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: error.message.slice(0, 2000), digest: error.digest, path: location.pathname, stack: error.stack?.slice(0, 8000) }),
    }).catch(() => {});
  }, [error]);
  return (
    <div className="mx-auto max-w-md px-4 py-24 text-center">
      <h1 className="text-2xl font-semibold md:text-3xl">Something went wrong</h1>
      <p className="mt-3 text-mute">Sorry about that. Please try again.</p>
      <button onClick={reset} className="btn-primary mt-8">Try again</button>
    </div>
  );
}
