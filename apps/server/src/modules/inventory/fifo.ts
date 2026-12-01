// FIFO costing, pure (no database): replay a variant's cost layers against the units that left, oldest batch first.
//
// Inputs are facts only: batches (what came in, when, at what landed cost) and outflows (what left, when, why).
// Everything else is derived here: what each outflow cost, what is left of each batch, the value of the stock on
// the shelf. Nothing derived is ever stored, so the books can always be recomputed from scratch.
//
// Units that leave when no layer is left (sold before the restock was recorded, or a shop that never records
// restocks) are costed at the variant's fallback cost price and counted as `uncosted`, so the shop sees it.
// Units that come back (a returned parcel) re-enter at the cost they left at, as a layer of their own.
export type Batch = { id: string; received_at: Date; quantity: number; landed_unit_cost: number };
export type Outflow = { key: string; at: Date; quantity: number };   // quantity > 0: units out; < 0: units back
export type OutflowCost = { key: string; quantity: number; cost: number; uncosted_units: number };

export type FifoResult = {
  outflows: Map<string, OutflowCost>;
  batches: { id: string; received_at: Date; quantity: number; remaining: number; landed_unit_cost: number; depleted_at: Date | null }[];
  remaining_units: number;
  remaining_value: number;
  uncosted_units: number;
};

type Layer = { id: string; received_at: Date; quantity: number; remaining: number; cost: number; depleted_at: Date | null; synthetic: boolean };

export function replayFifo(batches: Batch[], outflows: Outflow[], fallbackUnitCost: number): FifoResult {
  type Ev = { at: Date; order: number; kind: 'in'; batch: Batch } | { at: Date; order: number; kind: 'out'; out: Outflow };
  // Same instant: receipts first, so goods that arrived "at the same time" as a sale cost it.
  const events: Ev[] = [
    ...batches.map((b) => ({ at: new Date(b.received_at), order: 0, kind: 'in' as const, batch: b })),
    ...outflows.map((o) => ({ at: new Date(o.at), order: 1, kind: 'out' as const, out: o })),
  ].sort((a, b) => a.at.getTime() - b.at.getTime() || a.order - b.order);

  const layers: Layer[] = [];
  const result = new Map<string, OutflowCost>();
  // What each outflow took, per layer cost, so units that come back re-enter at those costs (last taken first).
  const taken = new Map<string, { cost: number; qty: number }[]>();
  let uncosted = 0;

  for (const e of events) {
    if (e.kind === 'in') {
      layers.push({ id: e.batch.id, received_at: e.at, quantity: e.batch.quantity, remaining: e.batch.quantity, cost: e.batch.landed_unit_cost, depleted_at: null, synthetic: false });
      continue;
    }
    const o = e.out;
    const acc = result.get(o.key) ?? { key: o.key, quantity: 0, cost: 0, uncosted_units: 0 };
    if (o.quantity > 0) {
      let need = o.quantity;
      const parts = taken.get(o.key) ?? [];
      for (const l of layers) {
        if (need <= 0) break;
        if (l.remaining <= 0) continue;
        const n = Math.min(need, l.remaining);
        l.remaining -= n;
        need -= n;
        acc.cost += n * l.cost;
        parts.push({ cost: l.cost, qty: n });
        if (l.remaining === 0 && !l.depleted_at) l.depleted_at = e.at;
      }
      if (need > 0) {
        acc.cost += need * fallbackUnitCost;
        acc.uncosted_units += need;
        uncosted += need;
        parts.push({ cost: fallbackUnitCost, qty: need });
      }
      acc.quantity += o.quantity;
      taken.set(o.key, parts);
    } else {
      // Units back: undo the most recent takes of this outflow (or of the fallback cost when none are known).
      let back = -o.quantity;
      const parts = taken.get(o.key) ?? [];
      while (back > 0) {
        const p = parts[parts.length - 1];
        const cost = p ? p.cost : fallbackUnitCost;
        const n = p ? Math.min(back, p.qty) : back;
        if (p) { p.qty -= n; if (p.qty === 0) parts.pop(); }
        acc.cost -= n * cost;
        acc.quantity -= n;
        layers.push({ id: `return:${o.key}`, received_at: e.at, quantity: n, remaining: n, cost, depleted_at: null, synthetic: true });
        back -= n;
      }
    }
    result.set(o.key, acc);
  }

  // Returned units re-entered as layers at the end of the line: sort them back into date order for display.
  const real = layers.filter((l) => !l.synthetic);
  const remaining_units = layers.reduce((s, l) => s + l.remaining, 0);
  const remaining_value = layers.reduce((s, l) => s + l.remaining * l.cost, 0);
  return {
    outflows: result,
    batches: real.map((l) => ({ id: l.id, received_at: l.received_at, quantity: l.quantity, remaining: l.remaining, landed_unit_cost: l.cost, depleted_at: l.depleted_at })),
    remaining_units,
    remaining_value: round2(remaining_value),
    uncosted_units: uncosted,
  };
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
