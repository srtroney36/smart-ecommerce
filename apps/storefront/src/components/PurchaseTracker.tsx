'use client';
import { useEffect } from 'react';
import { trackPurchase } from './Analytics';

// Once per order and browser, so a refresh doesn't count the sale twice.
export function PurchaseTracker({ id, value }: { id: string; value: number }) {
  useEffect(() => {
    const key = `tracked_${id}`;
    if (localStorage.getItem(key)) return;
    localStorage.setItem(key, '1');
    trackPurchase(value, id);
  }, [id, value]);
  return null;
}
