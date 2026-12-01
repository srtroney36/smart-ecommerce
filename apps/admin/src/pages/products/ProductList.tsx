import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Badge, Button, Card, Empty, Input, PageHeader, Select, Spinner, Table, Td } from '../../components/ui.tsx';
import { api } from '../../lib/api.ts';
import { useCan } from '../../lib/auth.tsx';
import { taka } from '../../lib/format.ts';

type P = { id: string; title: string; handle: string; status: string; thumbnail: string | null; is_made_to_order: boolean; is_featured: boolean;
  categories: { name: string }[]; variants: { price: number; available: number | null; stock_on_hand: number; manage_inventory: boolean }[] };

export function ProductList() {
  const can = useCan();
  const [q, setQ] = useState('');
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  const list = useQuery({ queryKey: ['products', q, status, offset], queryFn: () => api<{ products: P[]; count: number }>('/admin/products', { query: { q, status, limit: 50, offset } }) });
  return (
    <>
      <PageHeader title="Products" actions={<><Link to="/products/taxonomy"><Button>Categories, collections, brands</Button></Link>
        {can('products:write') && <Link to="/products/new"><Button variant="primary">+ Add product</Button></Link>}</>} />
      <div className="mb-3 flex gap-2">
        <Input placeholder="Search by name, SKU, model…" value={q} onChange={(e) => { setQ(e.target.value); setOffset(0); }} />
        <Select className="w-40" value={status} onChange={(e) => setStatus(e.target.value)}><option value="">Any status</option><option value="published">Published</option><option value="draft">Draft</option><option value="archived">Archived</option></Select>
      </div>
      <Card padded={false}>
        {list.isLoading ? <Spinner /> : !list.data?.products.length ? <Empty title="No products yet">Add your first product to start selling.</Empty> : (
          <Table head={['', 'Product', 'Status', 'Price', 'Stock', 'Category']}>
            {list.data.products.map((p) => {
              const prices = p.variants.map((v) => v.price);
              const stock = p.variants.reduce((s, v) => s + (v.manage_inventory ? v.stock_on_hand : 0), 0);
              const tracked = p.variants.some((v) => v.manage_inventory) && !p.is_made_to_order;
              return (
                <tr key={p.id} className="hover:bg-slate-50">
                  <Td className="w-14">{p.thumbnail ? <img src={p.thumbnail} alt="" className="h-10 w-10 rounded object-cover" /> : <div className="h-10 w-10 rounded bg-slate-100" />}</Td>
                  <Td><Link to={`/products/${p.id}`} className="font-medium hover:text-brand">{p.title}</Link><div className="text-xs text-ink-mute">{p.variants.length > 1 ? `${p.variants.length} variants` : ''}{p.is_featured ? ' · featured' : ''}</div></Td>
                  <Td><Badge tone={p.status === 'published' ? 'green' : p.status === 'draft' ? 'grey' : 'orange'}>{p.status}</Badge></Td>
                  <Td className="tabular-nums">{prices.length ? (Math.min(...prices) === Math.max(...prices) ? taka(prices[0]) : `${taka(Math.min(...prices))}–${taka(Math.max(...prices))}`) : '—'}</Td>
                  <Td>{p.is_made_to_order ? <span className="text-xs text-ink-mute">made to order</span> : tracked ? <span className={stock <= 0 ? 'text-red-600' : ''}>{stock}</span> : <span className="text-xs text-ink-mute">not tracked</span>}</Td>
                  <Td className="text-ink-mute">{p.categories.map((c) => c.name).join(', ')}</Td>
                </tr>
              );
            })}
          </Table>
        )}
        {list.data && list.data.count > 50 && <div className="flex justify-end gap-2 border-t border-line p-2">
          <Button size="sm" disabled={!offset} onClick={() => setOffset(offset - 50)}>Previous</Button><Button size="sm" disabled={offset + 50 >= list.data.count} onClick={() => setOffset(offset + 50)}>Next</Button></div>}
      </Card>
    </>
  );
}
