'use client';
// The cart lives on the server (so the price, stock and delivery charge are always the shop's); the browser keeps
// only its id. Signed-in customers send their token too.
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { store } from './api';

export type CartItem = { id: string; variant_id: string; quantity: number; title: string; variant_title: string | null; handle: string; thumbnail: string | null;
  price: number; compare_at_price: number | null; available: number | null; problem: 'unavailable' | 'low_stock' | null };
export type Cart = { id: string; items: CartItem[]; subtotal: number; shipping_total: number | null; discount_total: number; total: number; promo_code: string | null; promo_error: string | null;
  name: string | null; phone: string | null; email: string | null; address: string | null; area: string | null; district: string | null; note: string | null; payment_method: string | null };

type Ctx = { cart: Cart | null; count: number; open: boolean; setOpen: (v: boolean) => void; add: (variantId: string, qty?: number) => Promise<void>;
  update: (itemId: string, qty: number) => Promise<void>; patch: (b: Record<string, unknown>) => Promise<Cart | null>; reset: () => void; busy: boolean; error: string | null };
const CartCtx = createContext<Ctx | null>(null);
const KEY = 'cart_id';

export const customerToken = () => (typeof window === 'undefined' ? null : localStorage.getItem('customer_token'));

export function CartProvider({ children }: { children: ReactNode }) {
  const [cart, setCart] = useState<Cart | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const id = localStorage.getItem(KEY);
    if (id) store<{ cart: Cart }>(`/store/carts/${id}`).then((r) => setCart(r.cart)).catch(() => localStorage.removeItem(KEY));
  }, []);
  const ensure = useCallback(async () => {
    if (cart) return cart.id;
    const r = await store<{ cart: Cart }>('/store/carts', { method: 'POST', body: {}, token: customerToken() });
    localStorage.setItem(KEY, r.cart.id);
    setCart(r.cart);
    return r.cart.id;
  }, [cart]);
  const run = async <T,>(fn: () => Promise<T>) => {
    setBusy(true);
    setError(null);
    try { return await fn(); } catch (e) { setError((e as Error).message); throw e; } finally { setBusy(false); }
  };
  const add = async (variantId: string, qty = 1) => run(async () => {
    const id = await ensure();
    const r = await store<{ cart: Cart }>(`/store/carts/${id}/items`, { body: { variant_id: variantId, quantity: qty } });
    setCart(r.cart);
    setOpen(true);
  });
  const update = async (itemId: string, qty: number) => run(async () => {
    if (!cart) return;
    setCart((await store<{ cart: Cart }>(`/store/carts/${cart.id}/items/${itemId}`, { body: { quantity: qty } })).cart);
  });
  const patch = async (b: Record<string, unknown>) => run(async () => {
    const id = await ensure();
    const r = await store<{ cart: Cart }>(`/store/carts/${id}`, { body: b, token: customerToken() });
    setCart(r.cart);
    return r.cart;
  });
  const reset = () => { localStorage.removeItem(KEY); setCart(null); };
  const count = cart?.items.reduce((s, i) => s + i.quantity, 0) ?? 0;
  return <CartCtx.Provider value={{ cart, count, open, setOpen, add, update, patch, reset, busy, error }}>{children}</CartCtx.Provider>;
}

export function useCart() {
  const c = useContext(CartCtx);
  if (!c) throw new Error('useCart outside CartProvider');
  return c;
}
