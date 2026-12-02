// Pieces every accounting tab uses: the accounts list, the account picker, the types the API returns, and one way
// to refresh everything after money moves.
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Select } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';

export type Account = { id: string; name: string; kind: string; is_default: boolean; is_active: boolean; balance: number };
export type Range = { from: string; to: string };
export type Entry = {
  id: string; entry_date: string; direction: 'in' | 'out'; category: string; amount: number; description: string | null; reference: string | null; source_type: string; period: string | null;
  transfer_group: string | null; account_id: string | null; account_name: string | null; partner_id: string | null; partner_name: string | null; supplier_id: string | null; supplier_name: string | null;
  employee_id: string | null; employee_name: string | null; running?: number | null;
};
export type Ledger = { entries: Entry[]; count: number; cash_in: number; cash_out: number; opening_balance: number | null; closing_balance: number | null };
export type Cat = { key: string; label: string; klass: string; direction: string; help: string; manual: boolean; needs_partner?: boolean; needs_supplier?: boolean; account_optional?: boolean };

// Every accounting query is keyed under 'books', so one call refreshes all of it after any change.
export function useRefreshBooks() {
  const qc = useQueryClient();
  return () => { qc.invalidateQueries({ queryKey: ['books'] }); qc.invalidateQueries({ queryKey: ['inventory'] }); };
}

export const useAccounts = () => useQuery({ queryKey: ['books', 'accounts'], queryFn: () => api<{ accounts: Account[] }>('/admin/accounting/accounts') });
export const useCategories = () => useQuery({ queryKey: ['books', 'categories'], queryFn: () => api<{ categories: Cat[] }>('/admin/accounting/categories'), staleTime: Infinity });

export const NO_ACCOUNT = '__none';

// Which account the money moves through. Blank = the default account. `allowNone` adds "paid before the books started".
export function AccountSelect({ value, onChange, allowNone, includeAll }: { value: string; onChange: (v: string) => void; allowNone?: boolean; includeAll?: string }) {
  const q = useAccounts();
  const accounts = q.data?.accounts.filter((a) => a.is_active || a.id === value) ?? [];
  const def = accounts.find((a) => a.is_default);
  if (includeAll !== undefined) {
    return <Select value={value} onChange={(e) => onChange(e.target.value)}><option value="">{includeAll}</option>{accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>;
  }
  // The default account is the blank choice, so an entry saved with it stays on "whatever is default".
  return (
    <Select value={value === def?.id ? '' : value} onChange={(e) => onChange(e.target.value)}>
      <option value="">{def ? `${def.name} (default)` : 'Default account'}</option>
      {accounts.filter((a) => !a.is_default).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      {allowNone && <option value={NO_ACCOUNT}>Paid before the books started (no account)</option>}
    </Select>
  );
}

// "" → leave out (default account); NO_ACCOUNT → null; an id → that account.
export const accountParam = (v: string): string | null | undefined => (v === NO_ACCOUNT ? null : v || undefined);

export const monthOf = (d: string) => d.slice(0, 7);
export const monthLabel = (m: string) => new Date(`${m}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });
export const splitRefs = (text: string) => [...new Set(text.split(/[\s,;]+/).map((x) => x.trim()).filter(Boolean))];
