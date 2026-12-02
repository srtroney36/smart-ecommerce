// The books. Money in real places (cash, bank, bKash), what the couriers hold for us, stock, and what the business is
// worth; the cash book (every taka in and out), courier payouts, payroll, partners, marketing, packaging, assets.
// Profit and stock value are read from orders and stock; nothing here changes an order.
import { useState } from 'react';
import { Input, PageHeader, Tabs } from '../../components/ui.tsx';
import { useCan } from '../../lib/auth.tsx';
import { todayStr } from '../../lib/format.ts';
import { Assets } from './Assets.tsx';
import { CashBook } from './CashBook.tsx';
import { Couriers } from './Couriers.tsx';
import { Marketing } from './Marketing.tsx';
import { Overview } from './Overview.tsx';
import { Packaging } from './Packaging.tsx';
import { Partners } from './Partners.tsx';
import { Payroll } from './Payroll.tsx';
import { Setup } from './Setup.tsx';
import { StockPayments } from './StockPayments.tsx';

const monthStart = () => `${todayStr().slice(0, 8)}01`;
type Tab = 'overview' | 'cash' | 'couriers' | 'stock' | 'payroll' | 'partners' | 'marketing' | 'packaging' | 'assets' | 'setup';
const usesRange: Tab[] = ['overview', 'cash', 'stock', 'marketing', 'packaging'];

export function Accounting() {
  const can = useCan();
  const [tab, setTab] = useState<Tab>('overview');
  const [range, setRange] = useState({ from: monthStart(), to: todayStr() });
  const tabs: { value: Tab; label: string }[] = [
    { value: 'overview', label: 'Overview' }, { value: 'cash', label: 'Cash book' }, { value: 'couriers', label: 'Couriers' }, { value: 'stock', label: 'Stock payments' },
    { value: 'payroll', label: 'Payroll' }, { value: 'partners', label: 'Partners' }, { value: 'marketing', label: 'Marketing' }, { value: 'packaging', label: 'Packaging' },
    { value: 'assets', label: 'Assets' }, ...(can('accounting:manage') ? [{ value: 'setup' as const, label: 'Setup' }] : []),
  ];
  return (
    <>
      <PageHeader title="Accounting" subtitle="Where the money is, what you spent, what you earned and what the business is worth." actions={usesRange.includes(tab) && <>
        <Input type="date" className="w-40" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} aria-label="From" />
        <Input type="date" className="w-40" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} aria-label="To" /></>} />
      <Tabs value={tab} onChange={setTab} tabs={tabs} />
      <div className="mt-4">
        {tab === 'overview' && <Overview range={range} goto={setTab} />}
        {tab === 'cash' && <CashBook range={range} />}
        {tab === 'couriers' && <Couriers />}
        {tab === 'stock' && <StockPayments range={range} />}
        {tab === 'payroll' && <Payroll />}
        {tab === 'partners' && <Partners />}
        {tab === 'marketing' && <Marketing range={range} />}
        {tab === 'packaging' && <Packaging range={range} />}
        {tab === 'assets' && <Assets />}
        {tab === 'setup' && <Setup />}
      </div>
    </>
  );
}
