// Cash-book categories, classified. Most money that goes out is NOT an expense: a restock turns cash into goods
// (an asset, which becomes cost of goods only when it sells), an advance to a supplier is prepaid goods, a fixed
// asset is still owned, a partner drawing is equity, and a transfer between our own accounts is nothing at all.
// Summing every "out" naively would report a loss every time the shop restocks; every aggregate goes through this
// table instead.
export const LEDGER_CATEGORIES = ['opening_balance', 'capital_contribution', 'partner_drawing', 'sales_receipt', 'courier_payout',
  'inventory_purchase', 'supplier_advance', 'fixed_asset', 'marketing', 'packaging', 'salary', 'contractor', 'rent_utilities', 'other_expense',
  'adjustment_out', 'other_income', 'adjustment_in', 'transfer'] as const;
export type LedgerCategory = (typeof LEDGER_CATEGORIES)[number];
export type LedgerClass = 'opening' | 'equity' | 'receipt' | 'asset' | 'expense' | 'income' | 'transfer';

export const CATEGORY_META: Record<LedgerCategory, { label: string; klass: LedgerClass; direction: 'in' | 'out'; help: string;
  needs_partner?: boolean; needs_supplier?: boolean; account_optional?: boolean }> = {
  opening_balance: { label: 'Opening balance', klass: 'opening', direction: 'in', help: 'What the account held when the books started. Set in Setup.' },
  capital_contribution: { label: 'Partner investment', klass: 'equity', direction: 'in', needs_partner: true, help: 'A partner put money in. Equity: not income, not profit.' },
  partner_drawing: { label: 'Partner withdrawal', klass: 'equity', direction: 'out', needs_partner: true, help: 'A partner took money out. Equity: not an expense.' },
  sales_receipt: { label: 'Sales money received', klass: 'receipt', direction: 'in', help: 'Sales money that reached us outside a courier: bKash or bank payments from customers, cash sales, advances. Sales themselves are counted from orders.' },
  courier_payout: { label: 'Courier payout', klass: 'receipt', direction: 'in', help: 'A courier paid out its balance. Recorded in the Courier tab.' },
  inventory_purchase: { label: 'Stock purchase', klass: 'asset', direction: 'out', help: 'Cash became goods. Recorded by Restock; becomes cost of goods only when sold.' },
  supplier_advance: { label: 'Supplier advance / deposit', klass: 'asset', direction: 'out', needs_supplier: true, account_optional: true,
    help: 'Paid ahead for an order or a deposit (e.g. seasoning). Not an expense: it is used up when the goods arrive.' },
  fixed_asset: { label: 'Fixed asset', klass: 'asset', direction: 'out', help: 'Something the business still owns. Added from Assets.' },
  marketing: { label: 'Marketing / ads', klass: 'expense', direction: 'out', help: 'A real expense. Added from Marketing.' },
  packaging: { label: 'Packaging', klass: 'expense', direction: 'out', help: 'Boxes, tape, wrap: expensed the day they are bought.' },
  salary: { label: 'Salary', klass: 'expense', direction: 'out', help: 'Staff pay.' },
  contractor: { label: 'Contractor / project payment', klass: 'expense', direction: 'out', help: 'Craftspeople, designers, photographers.' },
  rent_utilities: { label: 'Rent & utilities', klass: 'expense', direction: 'out', help: 'Rent, electricity, internet.' },
  other_expense: { label: 'Other expense', klass: 'expense', direction: 'out', help: 'Any other running cost.' },
  adjustment_out: { label: 'Cash correction (short)', klass: 'expense', direction: 'out', help: 'The count found less money than the books. Written by Count your money.' },
  other_income: { label: 'Other income', klass: 'income', direction: 'in', help: 'Money earned outside a sale: a courier compensating a lost parcel, scrap sales.' },
  adjustment_in: { label: 'Cash correction (extra)', klass: 'income', direction: 'in', help: 'The count found more money than the books. Written by Count your money.' },
  transfer: { label: 'Transfer', klass: 'transfer', direction: 'out', help: 'Money moved between your own accounts. Not income, not an expense.' },
};

// The classes that reach profit. Everything else is a movement of money or of ownership, never of profit.
export const EXPENSE_CATEGORIES = LEDGER_CATEGORIES.filter((c) => CATEGORY_META[c].klass === 'expense');
export const INCOME_CATEGORIES = LEDGER_CATEGORIES.filter((c) => CATEGORY_META[c].klass === 'income');

// Categories a person may enter by hand in the cash book (the others are written by their own screens, so they
// stay in step: restocks, assets, marketing, courier payouts, transfers, the opening balances, the cash count).
export const MANUAL_CATEGORIES = LEDGER_CATEGORIES.filter((c) => ![
  'opening_balance', 'courier_payout', 'inventory_purchase', 'fixed_asset', 'marketing', 'adjustment_out', 'adjustment_in', 'transfer'].includes(c));
