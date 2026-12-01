// Who is signed in and what they may do (mirrors the server's permission rules, for showing or hiding controls;
// the server still checks every request).
import { createContext, useContext, type ReactNode } from 'react';

export type Me = { user: { id: string; name: string; email: string; is_owner: boolean }; permissions: string[] };

const HIGH_RISK = ['refund', 'delete_order', 'reset'];
export function allows(granted: string[], required: string) {
  if (granted.includes('*')) return true;
  const [res, act] = required.split(':');
  if (granted.includes(required) || granted.includes(`${res}:*`)) return true;
  if (HIGH_RISK.includes(act)) return false;
  if (granted.includes(`${res}:manage`)) return true;
  return act === 'read' && granted.includes(`${res}:write`);
}

const Ctx = createContext<Me | null>(null);
export const MeProvider = ({ me, children }: { me: Me; children: ReactNode }) => <Ctx.Provider value={me}>{children}</Ctx.Provider>;
export function useMe() {
  const me = useContext(Ctx);
  if (!me) throw new Error('useMe outside MeProvider');
  return me;
}
export function useCan() {
  const me = useMe();
  return (p: string) => allows(me.permissions, p);
}
