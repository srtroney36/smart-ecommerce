// What one agent turn must give back: the reply for the customer AND the agent's judgement for the shop (funnel
// stage, interest, what they want, the order details collected, whether a person must step in). The same contract
// the Messenger engine of the old system used, with the order made structured so the shop can place it.
import { z } from 'zod';

export const STAGES = ['new', 'browsing', 'interested', 'considering', 'ready_to_order', 'ordered', 'support', 'lost'] as const;
export const INTENTS = ['greeting', 'price', 'negotiation', 'product_info', 'availability', 'comparison', 'objection', 'order', 'delivery', 'payment',
  'photo_request', 'image_shared', 'gifting', 'small_talk', 'complaint', 'human_request', 'order_status', 'other'] as const;

export const AgentOutput = z.object({
  messages: z.array(z.string()).max(5),
  show_products: z.array(z.string()).max(10),
  send_image: z.string(),
  quick_replies: z.array(z.string()).max(6),
  product_handle: z.string(),
  intent: z.enum(INTENTS),
  sentiment: z.enum(['positive', 'neutral', 'negative']),
  stage: z.enum(STAGES),
  substage: z.string(),
  interest_score: z.number(),
  customer_name: z.string(),
  preferences: z.string(),
  objections: z.string(),
  summary: z.string(),
  order: z.object({
    name: z.string(), phone: z.string(), address: z.string(), area: z.string(), district: z.string(),
    items: z.array(z.object({ variant_id: z.string(), quantity: z.number() })),
    payment_method: z.enum(['cod', 'bkash', 'unknown']),
    // The customer has said yes to the order (items, total and delivery details agreed).
    confirmed: z.boolean(),
  }),
  needs_human: z.boolean(),
  handoff: z.boolean(),
  handoff_reason: z.string(),
  owner_note: z.string(),
});
export type AgentOutput = z.infer<typeof AgentOutput>;

// The same contract as JSON Schema, in the subset structured outputs accept (every property required, no extra keys).
const str = { type: 'string' };
const strArr = { type: 'array', items: str };
const obj = (properties: Record<string, unknown>) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
export const AGENT_OUTPUT_SCHEMA = obj({
  messages: { ...strArr, description: '1 to 3 chat bubbles to send, in the customer\'s language' },
  show_products: { ...strArr, description: 'product handles to show as cards, best first; [] for none' },
  send_image: { ...str, description: 'a product handle whose photo to send, or ""' },
  quick_replies: { ...strArr, description: 'up to 4 short tap answers (each at most 20 characters), or []' },
  product_handle: { ...str, description: 'the product the customer is asking about, or ""' },
  intent: { type: 'string', enum: [...INTENTS] },
  sentiment: { type: 'string', enum: ['positive', 'neutral', 'negative'] },
  stage: { type: 'string', enum: [...STAGES] },
  substage: str,
  interest_score: { type: 'integer', description: '0-100: how likely they are to buy now' },
  customer_name: str, preferences: str, objections: str,
  summary: { ...str, description: '1-2 lines for the shop: who they are, what they want, where things stand' },
  order: obj({
    name: str, phone: str, address: str, area: str, district: str,
    items: { type: 'array', items: obj({ variant_id: str, quantity: { type: 'integer' } }) },
    payment_method: { type: 'string', enum: ['cod', 'bkash', 'unknown'] },
    confirmed: { type: 'boolean', description: 'true only when the customer agreed to the order and name, phone, address, district and items are all known' },
  }),
  needs_human: { type: 'boolean' },
  handoff: { type: 'boolean' },
  handoff_reason: str,
  owner_note: { ...str, description: 'when needs_human or handoff: 2-3 lines telling staff what the customer wants and how to reply; else ""' },
});
