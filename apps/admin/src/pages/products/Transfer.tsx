// Products as a spreadsheet: download them all (CSV, one row per variant), or bring a file in. An import is looked at
// first (what would be added, updated, made, and any row that's wrong), then done in one go: all of it or none.
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ContentDialog } from '../../components/ContentDialog.tsx';
import { Info } from '../../components/Info.tsx';
import { Button, ErrorNote, clsx } from '../../components/ui.tsx';
import { download, post } from '../../lib/api.ts';

type Result = {
  products: { handle: string; title: string; action: 'add' | 'update'; rows: [number, number]; variants_added: number; variants_updated: number;
    stock: { variant: string; from: number | null; to: number }[]; errors: string[] }[];
  made: { categories: string[]; collections: string[]; brands: string[] };
  errors: { row: number | null; message: string }[];
  totals: { add: number; update: number; variants_added: number; variants_updated: number; stock_changes: number };
  applied: boolean;
};

export function TransferDialog({ onClose, onDone }: { onClose: () => void; onDone: (said: string) => void }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<{ name: string; text: string } | null>(null);
  const [over, setOver] = useState(false);
  const [dl, setDl] = useState<string | null>(null);
  const [dlErr, setDlErr] = useState<unknown>(null);
  const look = useMutation({ mutationFn: (text: string) => post<Result>('/admin/products/import', { csv: text, apply: false }) });
  const run = useMutation({
    mutationFn: () => post<Result>('/admin/products/import', { csv: file!.text, apply: true }),
    onSuccess: (r) => {
      if (!r.applied) return;
      for (const k of ['products', 'products-summary', 'taxonomy', 'inventory', 'product']) qc.invalidateQueries({ queryKey: [k] });
      onDone(`Imported: ${r.totals.add} added, ${r.totals.update} updated${r.totals.stock_changes ? `, ${r.totals.stock_changes} stock change${r.totals.stock_changes > 1 ? 's' : ''}` : ''}`);
      onClose();
    },
  });
  const read = async (f: File | undefined) => {
    if (!f) return;
    const text = await f.text();
    setFile({ name: f.name, text });
    run.reset();
    look.mutate(text);
  };
  const get = async (path: string, name: string) => {
    setDl(path); setDlErr(null);
    try { await download(path, name); } catch (e) { setDlErr(e); } finally { setDl(null); }
  };
  const r = run.data && !run.data.applied ? run.data : look.data;
  const made = r ? [...r.made.categories.map((x) => `category ${x}`), ...r.made.collections.map((x) => `collection ${x}`), ...r.made.brands.map((x) => `brand ${x}`)] : [];
  return (
    <ContentDialog label="Import and export" onClose={() => !run.isPending && onClose()} maxWidth={720}>
      <header className="flex shrink-0 items-center gap-2.5 bg-[#151517] px-4 py-2.5 text-white">
        <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-white/10 text-sm text-zinc-200" aria-hidden>⇅</span>
        <div className="min-w-0"><h2 className="text-[15px] font-bold leading-tight tracking-tight">Import & export</h2>
          <p className="text-xs text-zinc-400">Products as a spreadsheet (CSV): Excel, Google Sheets</p></div>
        <button onClick={onClose} className="ml-auto rounded-lg p-1.5 text-zinc-400 transition hover:bg-white/10 hover:text-white" aria-label="Close">✕</button>
      </header>
      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto bg-canvas p-4">
        {/* Out */}
        <section className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-white p-3.5 shadow-sm">
          <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-sky-50 text-lg text-sky-700" aria-hidden>↓</span>
          <span className="min-w-0 flex-1"><span className="block text-sm font-semibold">Export every product</span>
            <span className="block text-xs text-ink-mute">One row per variant: prices, cost, SKU, barcode, stock, photos, where it's filed.</span></span>
          <Button variant="primary" loading={dl === '/admin/products/export.csv'} onClick={() => get('/admin/products/export.csv', 'products.csv')}>Download CSV</Button>
        </section>
        {/* In */}
        <section className="space-y-3 rounded-xl border border-line bg-white p-3.5 shadow-sm">
          <div className="flex flex-wrap items-center gap-2">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#EAF9D6] text-lg text-[#2F5B06]" aria-hidden>↑</span>
            <span className="min-w-0 flex-1"><span className="flex items-center gap-1 text-sm font-semibold">Import products
              <Info wide>A product is matched by its Handle (updated) or added. Its variants by SKU, else by their option values; variants the file doesn't list stay as they are.
                Empty cells leave what's there. Categories, collections and brands that don't exist are made. Stock: opening stock for a new variant; a different number for one
                that exists is recorded as a stock count. A Shopify export works too.</Info></span>
              <span className="block text-xs text-ink-mute">You'll see what changes before anything does.</span></span>
            <button type="button" onClick={() => get('/admin/products/import-template.csv', 'products-template.csv')} className="text-xs font-medium text-brand hover:underline">Download a template</button>
          </div>
          <label onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)}
            onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]); }}
            className={clsx('flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border-2 border-dashed px-4 py-6 text-center transition',
              over ? 'border-brand bg-brand-soft/40' : 'border-slate-300 hover:border-brand hover:bg-brand-soft/20')}>
            <span className="text-sm font-semibold">{file ? file.name : 'Drop a CSV here, or click to choose'}</span>
            <span className="text-xs text-ink-mute">{file ? `${file.text.split('\n').length - 1} rows · choose another to replace it` : 'Columns: Handle, Title, Price, SKU, Option 1, Value 1… (see the template)'}</span>
            <input type="file" accept=".csv,text/csv" className="hidden" onChange={(e) => { void read(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {look.isPending && <p className="text-sm text-ink-mute">Reading it…</p>}
          <ErrorNote error={look.error ?? run.error ?? dlErr} />
          {r && (
            <div className="space-y-2.5">
              <div className="flex flex-wrap gap-1.5 text-xs font-medium">
                <span className="rounded-md bg-[#EAF9D6] px-2 py-0.5 text-[#2F5B06]">+{r.totals.add} new product{r.totals.add === 1 ? '' : 's'}</span>
                <span className="rounded-md bg-sky-50 px-2 py-0.5 text-sky-800">{r.totals.update} updated</span>
                {r.totals.variants_added > 0 && <span className="rounded-md bg-slate-100 px-2 py-0.5 text-ink-soft">+{r.totals.variants_added} variant{r.totals.variants_added === 1 ? '' : 's'}</span>}
                {r.totals.stock_changes > 0 && <span className="rounded-md bg-amber-50 px-2 py-0.5 text-amber-900">{r.totals.stock_changes} stock change{r.totals.stock_changes === 1 ? '' : 's'}</span>}
                {made.length > 0 && <span className="rounded-md bg-purple-50 px-2 py-0.5 text-purple-800" title={made.join(', ')}>New: {made.length} categor{made.length === 1 ? 'y/brand' : 'ies & brands'}</span>}
              </div>
              {r.errors.length > 0 && (
                <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-800">
                  <b className="block">{r.errors.length} thing{r.errors.length > 1 ? 's' : ''} to fix first (nothing is imported until then):</b>
                  <ul className="mt-1 max-h-32 list-disc space-y-0.5 overflow-y-auto pl-4">{r.errors.map((e, i) => <li key={i}>{e.row ? `Row ${e.row}: ` : ''}{e.message}</li>)}</ul>
                </div>
              )}
              <div className="max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line">
                {r.products.map((p) => (
                  <div key={p.handle} className={clsx('flex items-start gap-2.5 px-3 py-2 text-[13px]', p.errors.length && 'bg-red-50/50')}>
                    <span className={clsx('mt-px rounded px-1.5 text-[10px] font-bold uppercase', p.errors.length ? 'bg-red-100 text-red-700' : p.action === 'add' ? 'bg-[#EAF9D6] text-[#2F5B06]' : 'bg-sky-50 text-sky-800')}>
                      {p.errors.length ? 'fix' : p.action === 'add' ? 'new' : 'update'}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{p.title || p.handle} <span className="font-normal text-ink-faint">· rows {p.rows[0]}{p.rows[1] !== p.rows[0] ? `–${p.rows[1]}` : ''}</span></span>
                      {p.errors.length ? <span className="block text-xs text-red-700">{p.errors.join(' · ')}</span>
                        : <span className="block text-xs text-ink-mute">{[p.variants_added && `+${p.variants_added} variant${p.variants_added > 1 ? 's' : ''}`, p.variants_updated && `${p.variants_updated} updated`,
                          ...p.stock.map((s) => `${s.variant === 'Default' ? 'stock' : s.variant}: ${s.from === null ? '' : `${s.from} → `}${s.to}`)].filter(Boolean).join(' · ') || 'details only'}</span>}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>
      <footer className="flex shrink-0 items-center gap-2 border-t border-line bg-white px-4 py-2.5">
        <span className="mr-auto text-xs text-ink-mute">{r && !r.errors.length ? 'All or nothing: it\'s imported in one go.' : ''}</span>
        <Button onClick={onClose}>Close</Button>
        <Button variant="primary" loading={run.isPending} disabled={!r || r.errors.length > 0 || !(r.totals.add + r.totals.update)} onClick={() => run.mutate()}>
          {r ? `Import ${r.totals.add + r.totals.update} product${r.totals.add + r.totals.update === 1 ? '' : 's'}` : 'Import'}</Button>
      </footer>
    </ContentDialog>
  );
}
