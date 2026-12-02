// The books, end to end: accounts, opening balances, courier payouts, payroll, supplier advances, transfers, the cash
// count, and the figures that matter (cash, what couriers owe, stock, net worth, monthly profit), with the check
// that net worth and profit tell the same story.
import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { body, seedProduct, testApp, type TestApp } from './helpers.ts';

let t: TestApp;
before(async () => { t = await testApp(); });
after(async () => { await t.close(); });

type Row = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const today = new Date(Date.now() + 6 * 3600_000).toISOString().slice(0, 10);
const thisMonth = today.slice(0, 7);
const dash = async () => body<Row>(await t.admin('GET', `/admin/accounting/dashboard?from=${today.slice(0, 8)}01&to=${today}`));
const bal = (d: Row, id: string) => d.accounts.find((a: Row) => a.id === id).balance as number;
const entry = (b: Record<string, unknown>) => t.admin('POST', '/admin/accounting/ledger', { entry_date: today, ...b });

describe('the books', () => {
  let vid = '';
  let orderId = '';
  let parcelId = '';

  it('starts empty, then takes opening balances for accounts and couriers', async () => {
    const d0 = await dash();
    assert.deepEqual([d0.cash_on_hand, d0.net_worth], [0, 0]);
    assert.deepEqual(d0.accounts.map((a: Row) => a.id), ['acc_cash', 'acc_bank', 'acc_bkash']);
    body(await t.admin('POST', '/admin/accounting/setup', { start_date: today, accounts: [{ account_id: 'acc_cash', amount: 10000 }, { account_id: 'acc_bank', amount: 50000 }], couriers: [{ courier: 'steadfast', amount: 2000 }] }));
    const d = await dash();
    assert.equal(bal(d, 'acc_cash'), 10000);
    assert.equal(bal(d, 'acc_bank'), 50000);
    assert.equal(d.courier_balance, 2000);
    assert.equal(d.net_worth, 62000);
    assert.equal(d.start_date, today);
    // Setting the same opening again replaces it, never adds to it.
    body(await t.admin('POST', '/admin/accounting/setup', { start_date: today, accounts: [{ account_id: 'acc_cash', amount: 10000 }], couriers: [] }));
    assert.equal(bal(await dash(), 'acc_cash'), 10000);
    body(await t.admin('POST', '/admin/accounting/setup', { start_date: today, accounts: [{ account_id: 'acc_cash', amount: 10000 }, { account_id: 'acc_bank', amount: 50000 }], couriers: [{ courier: 'steadfast', amount: 2000 }] }));
  });

  it('a delivered courier parcel raises what the courier owes, not cash; stock and net worth follow', async () => {
    const p = await seedProduct(t, { price: 1000, cost: 400, stock: 10 });
    vid = p.variants[0].id;
    const o = body<{ order: Row }>(await t.admin('POST', '/admin/orders', { source: 'phone', customer: { name: 'Buyer', phone: '01755111222' },
      shipping: { address: 'Road 1, Dhanmondi', district: 'Dhaka' }, items: [{ variant_id: vid, quantity: 2 }], shipping_total: 100 })).order;
    orderId = o.id;
    parcelId = body<{ order: Row }>(await t.admin('POST', `/admin/orders/${o.id}/parcels`, { courier: 'steadfast', courier_fee: 70 })).order.parcels[0].id;
    body(await t.admin('POST', `/admin/parcels/${parcelId}/ship`, {}));
    let d = await dash();
    assert.equal(d.courier_balance, 2000); // not delivered yet
    body(await t.admin('POST', `/admin/parcels/${parcelId}/deliver`, {}));
    await t.ctx.db.query(`UPDATE fulfillments SET consignment_id = 'SF-1001' WHERE id = $1`, [parcelId]);
    d = await dash();
    assert.equal(d.courier_balance, 2000 + 2100 - 70, 'opening + COD collected − the courier fee');
    assert.equal(d.cash_on_hand, 60000, 'cash did not move: the courier still holds the money');
    assert.equal(d.stock_value, 3200);
    assert.equal(d.net_worth, 60000 + 4030 + 3200);
  });

  it('the courier tab lists the parcel as waiting, then a payout clears it into the bank', async () => {
    let c = body<Row>(await t.admin('GET', '/admin/accounting/couriers'));
    assert.deepEqual(c.awaiting.map((a: Row) => [a.ref, a.expected]), [['SF-1001', 2030]]);
    const r = await t.admin('POST', '/admin/accounting/couriers/payouts', { courier: 'steadfast', paid_date: today, amount: 2000, account_id: 'acc_bank', reference: 'STMT-9', consignments: ['sf-1001', 'SF-9999'] });
    body(r);
    c = body<Row>(await t.admin('GET', '/admin/accounting/couriers'));
    assert.equal(c.awaiting.length, 0, 'the listed consignment is no longer waiting (matching ignores case)');
    const payout = c.payouts[0];
    assert.deepEqual([payout.parcels, payout.unmatched, payout.expected, payout.difference], [1, ['SF-9999'], 2030, -30], 'received 30 less than the parcel was worth');
    const d = await dash();
    assert.equal(bal(d, 'acc_bank'), 52000);
    assert.equal(d.courier_balance, 4030 - 2000);
    assert.equal(d.net_worth, 67230, 'cashing a payout out changes where the money is, not what the business is worth');
    // Editing the payout moves its cash-book row with it; deleting removes both.
    body(await t.admin('POST', `/admin/accounting/couriers/payouts/${payout.id}`, { courier: 'steadfast', paid_date: today, amount: 2030, account_id: 'acc_bank', consignments: ['SF-1001'] }));
    assert.equal(bal(await dash(), 'acc_bank'), 52030);
    assert.equal(body<Row>(await t.admin('GET', '/admin/accounting/couriers')).payouts[0].difference, 0);
  });

  it("matching the courier app's balance writes the gap down as a visible correction", async () => {
    const r = body<Row>(await t.admin('POST', '/admin/accounting/couriers/adjustments', { courier: 'steadfast', target_balance: 1950, note: 'return charge' }));
    assert.equal(r.difference, -50, 'we thought 2000; the app says 1950');
    const d = await dash();
    assert.equal(d.courier_balance, 1950);
    assert.equal(d.period.profit.courier_adjustments, -50);
    assert.equal((await t.admin('POST', '/admin/accounting/couriers/adjustments', { courier: 'steadfast', amount: 5, target_balance: 1 })).statusCode, 400);
  });

  it('expenses, partners and salaries move the right account and the right part of profit', async () => {
    const partner = body<{ id: string }>(await t.admin('POST', '/admin/accounting/partners', { name: 'Partner One' })).id;
    body(await entry({ category: 'capital_contribution', amount: 5000, partner_id: partner, account_id: 'acc_bank' }));
    body(await entry({ category: 'partner_drawing', amount: 1000, partner_id: partner, account_id: 'acc_cash' }));
    assert.equal((await entry({ category: 'capital_contribution', amount: 1 })).statusCode, 400, 'a partner is needed');
    body(await entry({ category: 'packaging', amount: 500, account_id: 'acc_cash', description: 'Boxes' }));
    body(await entry({ category: 'rent_utilities', amount: 3000, account_id: 'acc_bank' }));
    body(await t.admin('POST', '/admin/accounting/marketing', { spend_date: today, platform: 'facebook', amount: 2000, account_id: 'acc_bkash' }));
    const emp = body<{ id: string }>(await t.admin('POST', '/admin/accounting/employees', { name: 'Karim', role: 'Packer', monthly_salary: 15000 })).id;
    let list = body<Row>(await t.admin('GET', `/admin/accounting/employees?month=${thisMonth}`));
    assert.deepEqual([list.employees[0].due, list.totals.due], [15000, 15000]);
    body(await t.admin('POST', '/admin/accounting/payroll/pay', { employee_id: emp, period: thisMonth, amount: 9000, account_id: 'acc_bank' }));
    list = body<Row>(await t.admin('GET', `/admin/accounting/employees?month=${thisMonth}`));
    assert.deepEqual([list.employees[0].paid, list.employees[0].due], [9000, 6000]);
    const d = await dash();
    assert.equal(bal(d, 'acc_cash'), 10000 - 1000 - 500);
    assert.equal(bal(d, 'acc_bkash'), -2000, 'ad money left an account that held nothing: visible, not hidden');
    assert.equal(bal(d, 'acc_bank'), 52030 + 5000 - 3000 - 9000);
    assert.deepEqual(d.capital, { invested: 5000, drawn: 1000, net: 4000 });
    const p = d.period.profit;
    assert.equal(p.revenue, 2100);
    assert.equal(p.cost_of_goods, 800);
    assert.equal(p.courier_cost, 70);
    assert.equal(p.gross_profit, 1230);
    assert.deepEqual(Object.fromEntries(p.expenses.map((e: Row) => [e.category, e.amount])), { salary: 9000, rent_utilities: 3000, marketing: 2000, packaging: 500 });
    assert.equal(p.net_profit, 1230 - 14500 - 50, 'expenses and the courier correction reduce profit; capital and drawings do not');
    // The cash book says the same, as a timeline with a running balance.
    const book = body<Row>(await t.admin('GET', `/admin/accounting/ledger?from=${today}&to=${today}`));
    assert.equal(book.closing_balance, d.cash_on_hand);
    assert.equal(book.opening_balance, 0);
  });

  it('a transfer between accounts changes balances, not net worth or profit; the cash count writes any gap down', async () => {
    const before = await dash();
    body(await t.admin('POST', '/admin/accounting/transfers', { from_account_id: 'acc_bank', to_account_id: 'acc_cash', amount: 1500, entry_date: today }));
    let d = await dash();
    assert.equal(bal(d, 'acc_cash'), bal(before, 'acc_cash') + 1500);
    assert.equal(bal(d, 'acc_bank'), bal(before, 'acc_bank') - 1500);
    assert.equal(d.net_worth, before.net_worth);
    assert.equal(d.period.profit.net_profit, before.period.profit.net_profit);
    assert.equal(d.period.cash_out, before.period.cash_out, 'a transfer is not money out of the business');
    // Deleting one side removes both.
    const book = body<Row>(await t.admin('GET', `/admin/accounting/ledger?from=${today}&to=${today}&category=transfer`));
    assert.equal(book.count, 2);
    body(await t.admin('DELETE', `/admin/accounting/ledger/${book.entries[0].id}`));
    assert.equal(body<Row>(await t.admin('GET', `/admin/accounting/ledger?category=transfer`)).count, 0);
    // Count: the cash drawer holds 100 less than the books say.
    const cash = bal(await dash(), 'acc_cash');
    const r = body<Row>(await t.admin('POST', '/admin/accounting/reconcile', { account_id: 'acc_cash', counted: cash - 100 }));
    assert.equal(r.difference, -100);
    d = await dash();
    assert.equal(bal(d, 'acc_cash'), cash - 100);
    assert.equal(d.period.profit.expenses.find((e: Row) => e.category === 'adjustment_out').amount, 100);
    assert.equal(body<Row>(await t.admin('POST', '/admin/accounting/reconcile', { account_id: 'acc_cash', counted: cash - 100 })).difference, 0, 'nothing to write down the second time');
  });

  it('an advance to a supplier is an asset until the goods arrive; the restock then pays only the rest', async () => {
    const sup = body<{ id: string }>(await t.admin('POST', '/admin/suppliers', { name: 'Woodworks' })).id;
    const before = await dash();
    body(await entry({ category: 'supplier_advance', amount: 1000, supplier_id: sup, account_id: 'acc_bank', description: 'Seasoning deposit' }));
    let d = await dash();
    assert.equal(d.net_worth, before.net_worth, 'cash became a prepaid asset: worth the same');
    assert.equal(d.supplier_advances, 1000);
    assert.equal(d.period.profit.net_profit, before.period.profit.net_profit, 'not an expense');
    assert.equal(body<Row>(await t.admin('GET', `/admin/accounting/supplier-advances/${sup}`)).balance, 1000);
    // Using more advance than was paid is refused.
    const over = await t.admin('POST', '/admin/inventory/restock', { variant_id: vid, quantity: 5, unit_cost: 300, supplier_id: sup, advance_applied: 1200 });
    assert.equal(over.statusCode, 409);
    const bankBefore = bal(d, 'acc_bank');
    body(await t.admin('POST', '/admin/inventory/restock', { variant_id: vid, quantity: 5, unit_cost: 300, supplier_id: sup, advance_applied: 1000, account_id: 'acc_bank' }));
    d = await dash();
    assert.equal(bal(d, 'acc_bank'), bankBefore - 500, 'total 1500 less the 1000 already paid');
    assert.equal(d.supplier_advances, 0);
    assert.equal(d.stock_value, 3200 + 1500);
    assert.equal(d.net_worth, before.net_worth - 500 + 500, 'cash 500 less, stock 1500 more, advance 1000 less: net zero');
  });

  it('books check: what net worth says was earned matches the profit report, until money goes unrecorded', async () => {
    const d = await dash();
    assert.equal(d.check.difference, 0, JSON.stringify(d.check));
    // A prepaid bKash sale whose money was never recorded in an account shows up as a gap, and recording it closes the gap.
    const o = body<{ order: Row }>(await t.admin('POST', '/admin/orders', { source: 'phone', customer: { name: 'Prepaid', phone: '01755111333' },
      shipping: { address: 'Road 2', district: 'Dhaka' }, items: [{ variant_id: vid, quantity: 1 }], shipping_total: 100 })).order;
    body(await t.admin('POST', `/admin/orders/${o.id}/payments`, { amount: 1100, method: 'bkash', reference: 'TX1' }));
    let after = await dash();
    assert.equal(after.check.difference, -1100, 'profit counts the sale, the accounts do not hold its money yet');
    body(await entry({ category: 'sales_receipt', amount: 1100, account_id: 'acc_bkash', description: 'bKash TX1' }));
    after = await dash();
    assert.equal(after.check.difference, 0, JSON.stringify(after.check));
    assert.equal(after.period.profit.net_profit, d.period.profit.net_profit + 1100, 'receiving the money is not itself profit: the order is');
  });

  it('the monthly report and the profit report agree; setup and accounts are guarded', async () => {
    const m = body<{ months: Row[] }>(await t.admin('GET', '/admin/accounting/monthly?months=2'));
    assert.equal(m.months.length, 2);
    assert.equal(m.months[0].month, thisMonth);
    assert.equal(m.months[0].net_profit, (await dash()).period.profit.net_profit);
    // The default account cannot be switched off.
    assert.equal((await t.admin('POST', '/admin/accounting/accounts/acc_cash', { name: 'Cash in hand', kind: 'cash', is_active: false })).statusCode, 400);
    // A new account can be added and used.
    const acc = body<{ id: string }>(await t.admin('POST', '/admin/accounting/accounts', { name: 'Nagad', kind: 'mobile' })).id;
    body(await entry({ category: 'other_income', amount: 300, account_id: acc, description: 'Scrap' }));
    assert.equal(bal(await dash(), acc), 300);
    // Rows made by registers cannot be edited as plain entries.
    const book = body<Row>(await t.admin('GET', `/admin/accounting/ledger?category=courier_payout`));
    assert.equal((await t.admin('DELETE', `/admin/accounting/ledger/${book.entries[0].id}`)).statusCode, 404);
  });
});
