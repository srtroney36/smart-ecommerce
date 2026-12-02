// The permission catalogue: code, not data. A role stores permission keys "<resource>:<action>".
//
//   "*"                 everything (the Owner role)
//   "<resource>:*"      every action on a resource, high-risk ones included
//   "<resource>:manage" read + write + delete on a resource, NOT its high-risk actions
//
// High-risk actions (refund, delete an order, reset the store) must be granted by name, so they never ride in on
// a broad "manage".
export const ACTIONS = ['read', 'write', 'delete', 'manage', 'refund', 'delete_order', 'reset'] as const;
export type Action = (typeof ACTIONS)[number];
export const HIGH_RISK: Action[] = ['refund', 'delete_order', 'reset'];

export type Group = 'sales' | 'inbox' | 'catalog' | 'customers' | 'marketing' | 'content' | 'finance' | 'settings' | 'team';

export type ResourceDef = { key: string; label: string; group: Group; actions: Action[] };
const STD: Action[] = ['read', 'write', 'delete', 'manage'];

export const RESOURCES: ResourceDef[] = [
  { key: 'orders', label: 'Orders, processing and delivery', group: 'sales', actions: [...STD, 'refund', 'delete_order'] },
  { key: 'inbox', label: 'Inbox (reply to customers)', group: 'inbox', actions: STD },
  { key: 'ai', label: 'AI agent (modes, rules, test chat)', group: 'inbox', actions: ['read', 'write', 'manage'] },
  { key: 'products', label: 'Products, categories, collections, brands', group: 'catalog', actions: STD },
  { key: 'inventory', label: 'Stock, restocks and suppliers', group: 'catalog', actions: STD },
  { key: 'customers', label: 'Customers', group: 'customers', actions: STD },
  { key: 'promotions', label: 'Promotions', group: 'marketing', actions: STD },
  { key: 'content', label: 'Homepage, blog, pages, reviews', group: 'content', actions: STD },
  { key: 'accounting', label: 'Accounts, cash book, courier payouts, payroll, partners, assets, marketing', group: 'finance', actions: STD },
  { key: 'insights', label: 'Reports and profit', group: 'finance', actions: ['read'] },
  { key: 'settings', label: 'Store settings and integrations', group: 'settings', actions: ['read', 'write', 'manage', 'reset'] },
  { key: 'team', label: 'Team members and roles', group: 'team', actions: ['read', 'manage'] },
];

const BY_KEY = new Map(RESOURCES.map((r) => [r.key, r]));
export const isPermission = (p: string) => {
  if (p === '*') return true;
  const [res, act] = p.split(':');
  const def = BY_KEY.get(res);
  return !!def && (act === '*' || def.actions.includes(act as Action));
};

// Does a set of granted keys allow "<resource>:<action>"?
export function allows(granted: readonly string[], required: string): boolean {
  if (granted.includes('*')) return true;
  const [res, act] = required.split(':') as [string, Action];
  if (granted.includes(required) || granted.includes(`${res}:*`)) return true;
  if (HIGH_RISK.includes(act)) return false;
  // manage implies read / write / delete; write implies read.
  if (granted.includes(`${res}:manage`)) return true;
  return act === 'read' && granted.includes(`${res}:write`);
}

export const SYSTEM_ROLES = [
  { slug: 'owner', name: 'Owner', description: 'Everything, including refunds, deleting orders and resetting the store.', permissions: ['*'] },
  {
    slug: 'manager', name: 'Store manager', description: 'Runs the shop day to day. No team, store reset or order deletion.',
    permissions: ['orders:manage', 'orders:refund', 'inbox:manage', 'ai:manage', 'products:manage', 'inventory:manage',
      'customers:manage', 'promotions:manage', 'content:manage', 'accounting:read', 'insights:read', 'settings:read'],
  },
  {
    slug: 'sales', name: 'Sales & support', description: 'Answers the inbox and takes and processes orders.',
    permissions: ['orders:write', 'inbox:write', 'ai:read', 'products:read', 'inventory:read', 'customers:write'],
  },
  {
    slug: 'packer', name: 'Packing & dispatch', description: 'Packs, books couriers and ships.',
    permissions: ['orders:write', 'products:read', 'inventory:read'],
  },
  {
    slug: 'accountant', name: 'Accountant', description: 'The books and the reports.',
    permissions: ['accounting:manage', 'insights:read', 'orders:read', 'inventory:read', 'products:read'],
  },
] as const;
