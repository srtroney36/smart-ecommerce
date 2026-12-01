// The in-process event bus. Modules publish what happened (order.placed, message.received, ...); others react
// (notifications, the AI agent, live updates to open admin tabs over SSE) without the publisher knowing them.
//
// Handlers run after the publisher's transaction has committed (publish is called after it), never inside it, and
// a failing handler is logged, never thrown back at the publisher: an SMS that cannot be sent must not undo an order.
export type EventMap = {
  'order.placed': { order_id: string };
  'order.confirmed': { order_id: string };
  'order.cancelled': { order_id: string };
  'order.shipped': { order_id: string; fulfillment_id: string };
  'order.delivered': { order_id: string; fulfillment_id: string };
  'order.updated': { order_id: string };
  'message.received': { conversation_id: string; message_id: number };
  'message.sent': { conversation_id: string; message_id: number };
  'conversation.updated': { conversation_id: string };
  'draft.updated': { conversation_id: string };
  'customer.password_reset': { customer_id: string; token: string };
};
export type EventName = keyof EventMap;
type Handler<K extends EventName> = (payload: EventMap[K]) => void | Promise<void>;
type AnyHandler = (name: EventName, payload: unknown) => void;

export class EventBus {
  private handlers = new Map<EventName, Set<Handler<never>>>();
  private taps = new Set<AnyHandler>();
  private pending = new Set<Promise<unknown>>();
  private readonly onError: (name: string, err: unknown) => void;

  constructor(onError: (name: string, err: unknown) => void = (n, e) => console.error(`event ${n}:`, e)) {
    this.onError = onError;
  }

  on<K extends EventName>(name: K, fn: Handler<K>): () => void {
    let set = this.handlers.get(name);
    if (!set) this.handlers.set(name, (set = new Set()));
    set.add(fn as Handler<never>);
    return () => set!.delete(fn as Handler<never>);
  }

  // Every event (the SSE stream to the admin uses this).
  tap(fn: AnyHandler): () => void {
    this.taps.add(fn);
    return () => this.taps.delete(fn);
  }

  publish<K extends EventName>(name: K, payload: EventMap[K]) {
    for (const t of this.taps) {
      try { t(name, payload); } catch (e) { this.onError(name, e); }
    }
    for (const fn of this.handlers.get(name) ?? []) {
      const p = Promise.resolve().then(() => (fn as Handler<K>)(payload)).catch((e) => this.onError(name, e));
      this.pending.add(p);
      void p.finally(() => this.pending.delete(p));
    }
  }

  // Wait for every handler started so far (tests, and a clean shutdown).
  async drain() {
    while (this.pending.size) await Promise.all([...this.pending]);
  }
}
