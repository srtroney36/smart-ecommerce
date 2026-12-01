// Cash-book categories, classified. Most money that goes out is NOT an expense: a restock turns cash into goods
// (an asset, which becomes cost of goods only when it sells), a fixed asset is still owned, a partner drawing is
// equity. Summing every "out" naively would report a loss every time the shop restocks; every aggregate goes
// through this table instead.
export const LEDGER_CATEGORIES = ['capital_contribution', 'partner_drawing', 'inventory_purchase', 'fixed_asset', 'marketing', 'packaging',
  'salary', 'contractor', 'rent_utilities', 'other_expense', 'other_income'] as const;
export type LedgerCategory = (typeof LEDGER_CATEGORIES)[number];
export type LedgerClass = 'equity' | 'asset' | 'expense' | 'income';

export const CATEGORY_META: Record<LedgerCategory, { label: string; klass: LedgerClass; direction: 'in' | 'out'; help: string; needs_partner?: boolean }> = {
  capital_contribution: { label: 'Capital contribution', klass: 'equity', direction: 'in', needs_partner: true, help: 'A partner put money in. Equity: not income, not profit.' },
  partner_drawing: { label: 'Partner drawing', klass: 'equity', direction: 'out', needs_partner: true, help: 'A partner took money out. Equity: not an expense.' },
  inventory_purchase: { label: 'Inventory purchase', klass: 'asset', direction: 'out', help: 'Cash became goods. Recorded by Restock; becomes cost of goods only when sold.' },
  fixed_asset: { label: 'Fixed asset', klass: 'asset', direction: 'out', help: 'Something the business still owns. Added from Fixed assets.' },
  marketing: { label: 'Marketing / ads', klass: 'expense', direction: 'out', help: 'A real expense. Added from Marketing.' },
  packaging: { label: 'Packaging', klass: 'expense', direction: 'out', help: 'Boxes, tape, wrap: expensed the day they are bought.' },
  salary: { label: 'Salary', klass: 'expense', direction: 'out', help: 'Staff pay.' },
  contractor: { label: 'Contractor / project payment', klass: 'expense', direction: 'out', help: 'Craftspeople, designers, photographers.' },
  rent_utilities: { label: 'Rent & utilities', klass: 'expense', direction: 'out', help: 'Rent, electricity, internet.' },
  other_expense: { label: 'Other expense', klass: 'expense', direction: 'out', help: 'Any other running cost.' },
  other_income: { label: 'Other income', klass: 'income', direction: 'in', help: 'Money earned outside a sale: a courier compensating a lost parcel, scrap sales.' },
};

// Categories a person may enter by hand (the others are written by their registers, so they stay in step).
export const MANUAL_CATEGORIES = LEDGER_CATEGORIES.filter((c) => !['inventory_purchase', 'fixed_asset', 'marketing'].includes(c));
