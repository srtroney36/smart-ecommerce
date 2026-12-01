// Cost of goods from the stock ledger: one FIFO replay per variant (fifo.ts) over its batches and its "out" movements.
//   sale (order item)               units out, costed FIFO; keyed by the order item
//   sale_reversed / return          units back on that order item: they re-enter at the cost they left at
//   damage / shrinkage / count / -adjustment   units out (a write-off), costed FIFO
//   +adjustment                     units in with no cost layer: re-enter at the fallback cost
// A variant with no batches at all costs at its cost_price: one system, no "basic / advanced" mode.
import type { Tx } from '../../db/pool.ts';
import { replayFifo, round2, type Batch, type Outflow } from './fifo.ts';

type Q = Pick<Tx, 'query'>;

export type VariantCosting = {
  variant_id: string;
  item_costs: Map<string, number>;          // order_item_id → cost of its net units out
  write_off_cost: number;                   // damage / shrinkage / count corrections
  write_offs: { id: string; at: Date; cost: number; reason: string }[];
  remaining_units: number;
  remaining_value: number;
  uncosted_units: number;
  batches: ReturnType<typeof replayFifo>['batches'];
};

export async function costVariants(tx: Q, variantIds: string[]): Promise<Map<string, VariantCosting>> {
  const out = new Map<string, VariantCosting>();
  if (!variantIds.length) return out;
  const ids = [...new Set(variantIds)];
  const batches = (await tx.query<Batch & { variant_id: string }>(
    'SELECT id, variant_id, received_at, quantity, landed_unit_cost FROM stock_batches WHERE variant_id = ANY($1) ORDER BY received_at, id', [ids])).rows;
  const moves = (await tx.query<{ id: string; variant_id: string; delta: number; reason: string; ref_type: string | null; ref_id: string | null; at: Date }>(
    `SELECT id, variant_id, delta, reason, ref_type, ref_id, at FROM stock_movements
     WHERE variant_id = ANY($1) AND reason NOT IN ('restock', 'opening', 'found') ORDER BY at, id`, [ids])).rows;
  const costs = (await tx.query<{ id: string; cost_price: number }>('SELECT id, cost_price FROM variants WHERE id = ANY($1)', [ids])).rows;
  for (const vid of ids) {
    const fallback = costs.find((c) => c.id === vid)?.cost_price ?? 0;
    const flows: Outflow[] = [];
    const writeOffKeys = new Map<string, { at: Date; reason: string }>();
    for (const m of moves) {
      if (m.variant_id !== vid) continue;
      if (m.ref_type === 'order_item' && m.ref_id) {
        flows.push({ key: `oi:${m.ref_id}`, at: m.at, quantity: -m.delta });
      } else if (m.delta < 0) {
        flows.push({ key: `mv:${m.id}`, at: m.at, quantity: -m.delta });
        writeOffKeys.set(`mv:${m.id}`, { at: m.at, reason: m.reason });
      } else {
        flows.push({ key: `in:${m.id}`, at: m.at, quantity: -m.delta });
      }
    }
    const r = replayFifo(batches.filter((b) => b.variant_id === vid), flows, fallback);
    const item_costs = new Map<string, number>();
    const write_offs: VariantCosting['write_offs'] = [];
    let writeOff = 0;
    for (const [k, v] of r.outflows) {
      if (k.startsWith('oi:')) item_costs.set(k.slice(3), round2(v.cost));
      else if (writeOffKeys.has(k)) {
        writeOff += v.cost;
        write_offs.push({ id: k.slice(3), at: writeOffKeys.get(k)!.at, cost: round2(v.cost), reason: writeOffKeys.get(k)!.reason });
      }
    }
    out.set(vid, { variant_id: vid, item_costs, write_off_cost: round2(writeOff), write_offs, remaining_units: r.remaining_units,
      remaining_value: r.remaining_value, uncosted_units: r.uncosted_units, batches: r.batches });
  }
  return out;
}
