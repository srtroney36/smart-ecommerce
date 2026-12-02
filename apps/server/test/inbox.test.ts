// The unified inbox and the AI agent, with the Claude API faked: a turn that looks a product up, answers, and takes
// the order; the money guard; hand-offs; staff replies; Meta's webhook.
import assert from 'node:assert/strict';
import { after, before, beforeEach, describe, it } from 'node:test';
import { hmacSha256 } from '../src/lib/crypto.ts';
import { runTurn } from '../src/modules/ai/agent.ts';
import type { AgentOutput } from '../src/modules/ai/contract.ts';
import { body, json, seedProduct, testApp, type TestApp } from './helpers.ts';

let t: TestApp;
let variantId = '';
let handle = '';
// What the fake Claude answers next: tool calls first, then the final structured reply.
let script: ({ tool: string; input: Record<string, unknown> } | Partial<AgentOutput>)[] = [];
const requests: { system: { text: string; cache_control?: unknown }[]; output_config: unknown; model: string; messages: unknown[] }[] = [];

const reply = (o: Partial<AgentOutput>): AgentOutput => ({
  messages: ['জি আছে'], show_products: [], send_image: '', quick_replies: [], product_handle: '', intent: 'price', sentiment: 'neutral', stage: 'browsing',
  substage: 'price_question', interest_score: 40, customer_name: '', preferences: '', objections: '', summary: 'Asked the price',
  order: { name: '', phone: '', address: '', area: '', district: '', items: [], payment_method: 'unknown', confirmed: false },
  needs_human: false, handoff: false, handoff_reason: '', owner_note: '', ...o,
});

before(async () => {
  t = await testApp({ AI_PROVIDER: 'anthropic', AI_API_KEY: 'sk-test', META_APP_SECRET: 'appsecret', META_VERIFY_TOKEN: 'verify', META_PAGE_ACCESS_TOKEN: 'pagetoken' });
  const p = await seedProduct(t, { title: 'Clay Vase', price: 850, cost: 300, stock: 10 });
  variantId = p.variants[0].id;
  handle = p.handle;
  let n = 0;
  t.routes.push(async (url, init) => {
    if (!url.startsWith('https://api.anthropic.com/v1/messages')) return null;
    requests.push(JSON.parse(String(init.body)));
    const step = script.shift() ?? {};
    const usage = { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 };
    if ('tool' in step) {
      return json(200, { id: `msg_${++n}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', usage,
        content: [{ type: 'tool_use', id: `tu_${n}`, name: step.tool, input: step.input }] });
    }
    return json(200, { id: `msg_${++n}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn', usage,
      content: [{ type: 'text', text: JSON.stringify(reply(step as Partial<AgentOutput>)) }] });
  });
  // Meta's Send API (Messenger replies)
  let mid = 0;
  t.routes.push((url) => url.startsWith('https://graph.facebook.com/v21.0/me/messages') ? json(200, { message_id: `m_out_${++mid}` }) : null);
  t.routes.push((url) => url.startsWith('https://graph.facebook.com/v21.0/') ? json(200, { first_name: 'Nadia', last_name: 'Islam' }) : null);
});
after(() => t.close());
beforeEach(() => { script = []; requests.length = 0; });

async function webVisitorSays(text: string, token?: string) {
  const s = body<{ token: string }>(await t.store('POST', '/store/chat/session', { token }));
  body(await t.store('POST', '/store/chat/messages', { text, page: `/products/${handle}` }, { 'x-chat-token': s.token }));
  const conv = (await t.ctx.db.query<{ id: string }>(`SELECT id FROM conversations WHERE channel = 'web' AND external_id = $1`, [s.token.split('.')[0]])).rows[0];
  return { token: s.token, conversation: conv.id };
}

describe('the AI agent', () => {
  it('answers on its own in automatic mode, after looking the product up, with the prompt cached', async () => {
    await t.admin('POST', '/admin/settings/ai', { replies: 'automatic', orders: 'act_tell' });
    const { conversation } = await webVisitorSays('dam koto?');
    script = [{ tool: 'get_product', input: { handle } }, { messages: ['এটা ৮৫০ টাকা'], product_handle: handle, show_products: [handle] }];
    const r = await runTurn(t.ctx, conversation);
    assert.equal(r.outcome, 'answered');
    const msgs = (await t.ctx.db.query<{ author: string; text: string; payload: { cards: unknown[] } | null }>(`SELECT author, text, payload FROM messages WHERE conversation_id = $1 ORDER BY id`, [conversation])).rows;
    const last = msgs[msgs.length - 1];
    assert.equal(last.author, 'ai');
    assert.equal(last.text, 'এটা ৮৫০ টাকা');
    assert.equal(last.payload?.cards.length, 1);
    // Two model calls (tool, answer); the facts block carries the cache breakpoint and the answer is structured.
    assert.equal(requests.length, 2);
    assert.equal(requests[0].model, 'claude-opus-5-5');
    assert.deepEqual(requests[0].system[1].cache_control, { type: 'ephemeral' });
    assert.equal((requests[0].output_config as { format: { type: string } }).format.type, 'json_schema');
    const conv = (await t.ctx.db.query<{ stage: string; interested_product_id: string | null }>('SELECT stage, interested_product_id FROM conversations WHERE id = $1', [conversation])).rows[0];
    assert.equal(conv.stage, 'browsing');
    assert.ok(conv.interested_product_id);
  });

  it('takes the order the customer agreed to (act & tell), linked to the chat and the customer', async () => {
    const { conversation } = await webVisitorSays('Rahim, 01711000111, House 2 Road 4 Mirpur, Dhaka. 2 ta dien');
    script = [
      { tool: 'order_total', input: { items: [{ variant_id: variantId, quantity: 2 }], district: 'Dhaka' } },
      { messages: ['ধন্যবাদ! ২টা ভাস, ডেলিভারি সহ মোট ১৮৫০ টাকা। অর্ডার কনফার্ম।'], intent: 'order', stage: 'ready_to_order', substage: 'details_complete', interest_score: 95,
        order: { name: 'Rahim', phone: '01711000111', address: 'House 2 Road 4', area: 'Mirpur', district: 'Dhaka', items: [{ variant_id: variantId, quantity: 2 }], payment_method: 'cod', confirmed: true } },
    ];
    const r = await runTurn(t.ctx, conversation);
    assert.equal(r.outcome, 'answered');
    assert.ok('order_id' in r && r.order_id);
    const o = (await t.ctx.db.query<{ status: string; created_via: string; source: string; total: number; customer_id: string; conversation_id: string }>(
      'SELECT status, created_via, source, total, customer_id, conversation_id FROM orders WHERE id = $1', [(r as { order_id: string }).order_id])).rows[0];
    assert.deepEqual([o.status, o.created_via, o.source, o.total, o.conversation_id], ['pending', 'ai', 'webchat', 1850, conversation]);
    const conv = (await t.ctx.db.query<{ customer_id: string; stage: string }>('SELECT customer_id, stage FROM conversations WHERE id = $1', [conversation])).rows[0];
    assert.equal(conv.customer_id, o.customer_id);
    assert.equal(conv.stage, 'ordered');
  });

  it('holds a reply with a price nobody computed for a person, and a person sends it', async () => {
    const { conversation } = await webVisitorSays('discount hobe?');
    script = [{ messages: ['আপনার জন্য ৭০০ টাকা'], intent: 'negotiation' }];
    const r = await runTurn(t.ctx, conversation);
    assert.equal(r.outcome, 'drafted');
    assert.ok('flags' in r && r.flags?.includes('price_unverified:700'));
    const drafts = body<{ drafts: { id: string; reason: string }[] }>(await t.admin('GET', '/admin/inbox/drafts')).drafts;
    const d = drafts.find((x) => x.reason === 'price_check')!;
    body(await t.admin('POST', `/admin/inbox/drafts/${d.id}/send`, { messages: ['দাম ফিক্সড, ৮৫০ টাকা'] }));
    const last = (await t.ctx.db.query<{ author: string; text: string }>(`SELECT author, text FROM messages WHERE conversation_id = $1 ORDER BY id DESC LIMIT 1`, [conversation])).rows[0];
    assert.deepEqual([last.author, last.text], ['staff', 'দাম ফিক্সড, ৮৫০ টাকা']);
  });

  it('hands money questions to a person and pauses itself for that chat', async () => {
    const { conversation } = await webVisitorSays('bkash e taka pathaisi, check koren');
    script = [{ messages: ['একটু দেখে জানাচ্ছি'], intent: 'payment' }];
    const r = await runTurn(t.ctx, conversation);
    assert.equal(r.outcome, 'handoff');
    const c = (await t.ctx.db.query<{ ai_paused: boolean; needs_human: boolean }>('SELECT ai_paused, needs_human FROM conversations WHERE id = $1', [conversation])).rows[0];
    assert.deepEqual([c.ai_paused, c.needs_human], [true, true]);
    assert.equal((await runTurn(t.ctx, conversation)).outcome, 'skipped');
  });

  it('in suggest mode the reply waits as a draft', async () => {
    await t.admin('POST', '/admin/settings/ai', { replies: 'suggest' });
    const { conversation } = await webVisitorSays('ache?');
    script = [{ messages: ['জি আছে'] }];
    assert.equal((await runTurn(t.ctx, conversation)).outcome, 'drafted');
    const out = (await t.ctx.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM messages WHERE conversation_id = $1 AND author = 'ai'`, [conversation])).rows[0].n;
    assert.equal(out, 0);
  });

  it('the simulator answers without touching any chat', async () => {
    script = [{ messages: ['জি, ৮৫০ টাকা'] }];
    const r = body<{ reply: { messages: string[] }; would: string }>(await t.admin('POST', '/admin/ai/simulate', { transcript: [{ role: 'customer', text: 'dam?' }] }));
    assert.deepEqual(r.reply.messages, ['জি, ৮৫০ টাকা']);
    assert.equal(r.would, 'wait as a draft');
  });
});

describe('Meta webhook and the inbox', () => {
  const post = (payload: unknown, secret = 'appsecret') => {
    const raw = JSON.stringify(payload);
    return t.app.inject({ method: 'POST', url: '/webhooks/meta', payload: raw,
      headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${hmacSha256(secret, raw)}` } });
  };
  const msg = (mid: string, text: string, extra: Record<string, unknown> = {}) => ({ object: 'page', entry: [{ messaging: [{ sender: { id: 'PSID1' }, recipient: { id: 'PAGE' }, timestamp: Date.now(), message: { mid, text }, ...extra }] }] });

  it('verifies the subscription and rejects a bad signature', async () => {
    const v = await t.app.inject({ method: 'GET', url: '/webhooks/meta?hub.mode=subscribe&hub.verify_token=verify&hub.challenge=42' });
    assert.equal(v.body, '42');
    assert.equal((await post(msg('m1', 'hi'), 'wrong')).statusCode, 401);
  });

  it('records a Messenger message once, with the customer\'s name, and staff can answer', async () => {
    await t.admin('POST', '/admin/settings/channels', { messenger: { enabled: true } });
    assert.equal((await post(msg('m1', 'hello'))).statusCode, 200);
    assert.equal((await post(msg('m1', 'hello'))).statusCode, 200); // Meta retries: stored once
    const list = body<{ conversations: { id: string; name: string; channel: string; unread_count: number }[] }>(await t.admin('GET', '/admin/inbox/conversations?channel=messenger'));
    const c = list.conversations[0];
    assert.deepEqual([c.name, c.unread_count], ['Nadia Islam', 1]);
    body(await t.admin('POST', `/admin/inbox/conversations/${c.id}/messages`, { text: 'Hi Nadia!' }));
    const conv = body<{ conversation: { ai_paused: boolean; ai_paused_reason: string }; messages: { author: string; delivery: string }[] }>(await t.admin('GET', `/admin/inbox/conversations/${c.id}`));
    assert.equal(conv.messages.at(-1)!.delivery, 'sent');
    assert.deepEqual([conv.conversation.ai_paused, conv.conversation.ai_paused_reason], [true, 'staff_replied']);
    // Meta echoes our own message back: recognised, not recorded twice.
    await post({ object: 'page', entry: [{ messaging: [{ sender: { id: 'PAGE' }, recipient: { id: 'PSID1' }, timestamp: Date.now(), message: { mid: 'm_out_1', text: 'Hi Nadia!', is_echo: true } }] }] });
    const after = body<{ messages: unknown[] }>(await t.admin('GET', `/admin/inbox/conversations/${c.id}`)).messages;
    assert.equal(after.length, 2);
  });

  it('a card\'s "Order this" tap reaches the agent as an order request', async () => {
    await post({ object: 'page', entry: [{ messaging: [{ sender: { id: 'PSID2' }, recipient: { id: 'PAGE' }, timestamp: Date.now(), postback: { mid: 'pb1', title: 'Order this', payload: `ORDER ${handle}` } }] }] });
    const m = (await t.ctx.db.query<{ text: string }>(`SELECT m.text FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.external_id = 'PSID2'`)).rows[0];
    assert.equal(m.text, `Order this [tap: order ${handle}]`);
  });

  it('refuses to write after Meta\'s 24-hour window', async () => {
    const c = (await t.ctx.db.query<{ id: string }>(`SELECT id FROM conversations WHERE external_id = 'PSID2'`)).rows[0];
    await t.ctx.db.query(`UPDATE conversations SET last_inbound_at = now() - interval '25 hours' WHERE id = $1`, [c.id]);
    const r = await t.admin('POST', `/admin/inbox/conversations/${c.id}/messages`, { text: 'still there?' });
    assert.equal(r.json().error, 'window_closed');
  });
});

describe('paste to fill with the AI', () => {
  it('reads a screenshot into the form: the catalog id it picks, the number and district made right', async () => {
    let seen: { system: string; messages: { content: { type: string; source?: { type: string } }[] }[]; output_config: { format: { type: string } } } | null = null;
    t.routes.unshift(async (url, init) => {
      if (!url.startsWith('https://api.anthropic.com/v1/messages')) return null;
      const b = JSON.parse(String(init.body));
      if (typeof b.system !== 'string' || !b.system.includes('order confirmation')) return null;
      seen = b;
      const out = { name: 'Nadia Islam', phone: '+8801712-345678', alt_phone: '', address: 'House 4, Road 2, Banani', area: 'Banani', district: 'dhaka',
        items: [{ variant_id: variantId, title: 'Clay Vase', quantity: 2, unit_price: 0 }, { variant_id: '', title: 'Brass Candle', quantity: 1, unit_price: 0 }],
        delivery_charge: 60, discount: 0, advance_amount: 0, advance_method: '', advance_reference: '', note: '' };
      return json(200, { id: 'msg_paste', type: 'message', role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'end_turn',
        usage: { input_tokens: 10, output_tokens: 10 }, content: [{ type: 'text', text: JSON.stringify(out) }] });
    });
    type Fill = { customer: { name: string; phone: string }; shipping: { district: string }; items: { variant_id: string; quantity: number; unit_price: number }[]; unmatched: string[]; delivery_charge: number };
    const r = body<{ fill: Fill; via: string }>(await t.admin('POST', '/admin/orders/read-paste', { image: { data: 'aGVsbG8=', media_type: 'image/png' } }));
    assert.equal(r.via, 'ai');
    assert.deepEqual([r.fill.customer.name, r.fill.customer.phone, r.fill.shipping.district, r.fill.delivery_charge], ['Nadia Islam', '01712345678', 'Dhaka', 60]);
    assert.deepEqual(r.fill.items.map((i) => [i.variant_id, i.quantity, i.unit_price]), [[variantId, 2, 850]]);
    assert.deepEqual(r.fill.unmatched, ['Brass Candle']);
    // The picture went as an image, and the answer was asked for in the schema.
    assert.equal(seen!.messages[0].content[0].source?.type, 'base64');
    assert.equal(seen!.output_config.format.type, 'json_schema');
  });
});
