// People and pay. Employees have a monthly salary; paying one writes a 'salary' row in the cash book, tagged with the
// person and the month it is for, so "who is still owed for December" is a SUM, not a status someone must keep in step.
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../../context.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { newId } from '../../lib/ids.ts';
import { shopDay } from '../../lib/time.ts';
import { actorOf, parse, requireStaff } from '../../http.ts';
import { r2, resolveAccount } from './books.ts';

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const month = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const Employee = z.object({
  name: z.string().trim().min(1).max(120), role: z.string().max(80).nullable().optional(), phone: z.string().max(40).nullable().optional(),
  monthly_salary: z.number().min(0).max(1e9).default(0), joined_at: day.nullable().optional(), notes: z.string().max(1000).nullable().optional(), is_active: z.boolean().default(true),
});

export function registerPayroll(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const R = { preHandler: requireStaff('accounting:read') };
  const W = { preHandler: requireStaff('accounting:write') };
  const pid = (req: { params: unknown }) => (req.params as { id: string }).id;

  // Everyone, with what they are owed and have been paid for one month.
  app.get('/admin/accounting/employees', R, async (req) => {
    const q = parse(z.object({ month: month.optional() }), req.query);
    const m = q.month ?? shopDay().slice(0, 7);
    const rows = (await db.query<{ id: string; monthly_salary: number; is_active: boolean; paid: number }>(`SELECT e.id, e.name, e.role, e.phone, e.monthly_salary, e.joined_at::text AS joined_at, e.notes, e.is_active,
      COALESCE((SELECT sum(amount) FROM ledger_entries l WHERE l.employee_id = e.id AND l.category = 'salary' AND l.period = $1), 0) AS paid,
      COALESCE((SELECT sum(amount) FROM ledger_entries l WHERE l.employee_id = e.id AND l.category = 'salary'), 0) AS paid_total
      FROM employees e ORDER BY e.is_active DESC, e.name`, [m])).rows;
    const employees = rows.map((e) => ({ ...e, paid: r2(e.paid), due: e.is_active ? r2(Math.max(0, Number(e.monthly_salary) - Number(e.paid))) : 0 }));
    return {
      month: m, employees,
      totals: { salaries: r2(employees.filter((e) => e.is_active).reduce((s, e) => s + Number(e.monthly_salary), 0)), paid: r2(employees.reduce((s, e) => s + e.paid, 0)), due: r2(employees.reduce((s, e) => s + e.due, 0)) },
    };
  });
  app.post('/admin/accounting/employees', W, async (req) => {
    const b = parse(Employee, req.body);
    const id = newId('employee');
    await db.query('INSERT INTO employees (id, name, role, phone, monthly_salary, joined_at, notes, is_active) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
      [id, b.name, b.role ?? null, b.phone ?? null, b.monthly_salary, b.joined_at ?? null, b.notes ?? null, b.is_active]);
    return { id };
  });
  app.post('/admin/accounting/employees/:id', W, async (req) => {
    const b = parse(Employee, req.body);
    const r = await db.query('UPDATE employees SET name = $2, role = $3, phone = $4, monthly_salary = $5, joined_at = $6, notes = $7, is_active = $8 WHERE id = $1',
      [pid(req), b.name, b.role ?? null, b.phone ?? null, b.monthly_salary, b.joined_at ?? null, b.notes ?? null, b.is_active]);
    if (!r.rowCount) throw notFound('No such employee');
    return { ok: true };
  });

  // Pay a salary (or part of one, or a bonus): money out of an account, an expense in the month it is for.
  app.post('/admin/accounting/payroll/pay', W, async (req) => {
    const b = parse(z.object({ employee_id: z.string(), period: month, amount: z.number().positive().max(1e9), entry_date: day.optional(), account_id: z.string().nullable().optional(),
      note: z.string().max(300).nullable().optional() }), req.body);
    const id = newId('ledger');
    await db.tx(async (tx) => {
      const emp = (await tx.query<{ name: string }>('SELECT name FROM employees WHERE id = $1', [b.employee_id])).rows[0];
      if (!emp) throw badRequest('unknown_employee', 'No such employee');
      const account = await resolveAccount(tx, b.account_id);
      await tx.query(`INSERT INTO ledger_entries (id, entry_date, direction, category, amount, description, account_id, employee_id, period, created_by) VALUES ($1, $2, 'out', 'salary', $3, $4, $5, $6, $7, $8)`,
        [id, b.entry_date ?? shopDay(), b.amount, b.note ? `${emp.name}: ${b.note}` : `Salary: ${emp.name}`, account, b.employee_id, b.period, actorOf(req).id]);
    });
    return { id };
  });
}
