import { Suspense } from 'react';
import { Checkout } from '@/components/Checkout';
import { getSettings } from '@/lib/api';

export const metadata = { title: 'Checkout' };

export default async function CheckoutPage() {
  const settings = await getSettings();
  return <Suspense><Checkout checkout={settings.checkout} /></Suspense>;
}
