// The model behind the agent, provider-neutral. One call runs a whole turn: the model may look things up with the
// shop's tools (products, stock, delivery charges, an order's status) as many times as it needs, then answers in
// the agent contract (contract.ts).
//
//   anthropic  Claude through the official SDK (default model claude-opus-5-5): the stable instructions are cached
//              (cache_control), the answer comes back as structured output, tools are strict, effort is low (a chat
//              reply, not a research task), and a refused request is retried on a fallback model server-side.
//   openai     any OpenAI-compatible chat-completions API (OpenAI, Gemini's OpenAI endpoint, OpenRouter, Ollama),
//              which is what shops on the old n8n engine ran: tools as functions, the answer as a JSON object.
// AI_FALLBACK_* names a second provider tried when the first fails.
import Anthropic from '@anthropic-ai/sdk';
import type { Ctx } from '../../context.ts';
import { AGENT_OUTPUT_SCHEMA, AgentOutput } from './contract.ts';

export type ToolDef = { name: string; description: string; input_schema: Record<string, unknown> };
export type ToolExec = (name: string, input: Record<string, unknown>) => Promise<unknown>;
// images: https URLs of photos the customer sent (the model looks at them: screenshots of products, outfits ...).
export type ChatMessage = { role: 'user' | 'assistant'; content: string; images?: string[] };
export type TurnInput = { stable: string; facts: string; messages: ChatMessage[]; tools: ToolDef[]; exec: ToolExec; signal?: AbortSignal };
export type TurnResult = {
  output: AgentOutput; provider: string; model: string; input_tokens: number; output_tokens: number; tool_calls: number;
  trace: { tool: string; input: unknown; output: unknown }[];
};
type ProviderConfig = { provider: 'anthropic' | 'openai'; apiKey?: string; model?: string; baseUrl?: string };

export class ModelError extends Error {}
const MAX_STEPS = 6;
const DEFAULT_MODELS = { anthropic: 'claude-opus-5-5', openai: 'gpt-4o-mini' };
// Server-side refusal fallback: available on these models; on others the request goes out without it.
const FALLBACK_MODELS = /^claude-(opus-5-5|opus-5|sonnet-5-5|fable-5-[12])$/;

export function aiConfigured(ctx: Ctx) {
  return !!ctx.config.secrets.ai.apiKey || ctx.config.secrets.ai.provider === 'openai' && !!ctx.config.secrets.ai.baseUrl;
}

function parseOutput(text: string): AgentOutput {
  const json = text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
  let raw: unknown;
  try { raw = JSON.parse(json); } catch { throw new ModelError('the model did not answer in JSON'); }
  const r = AgentOutput.safeParse(raw);
  if (!r.success) throw new ModelError(`the answer did not match the contract: ${r.error.issues.slice(0, 3).map((i) => i.path.join('.')).join(', ')}`);
  return r.data;
}

async function runAnthropic(ctx: Ctx, cfg: ProviderConfig, t: TurnInput): Promise<TurnResult> {
  const client = new Anthropic({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl, maxRetries: 1, timeout: 60_000, fetch: ctx.fetch });
  const model = cfg.model || DEFAULT_MODELS.anthropic;
  const messages: Anthropic.Beta.BetaMessageParam[] = t.messages.map((m) => (m.images?.length && m.role === 'user'
    ? { role: m.role, content: [...m.images.map((url) => ({ type: 'image' as const, source: { type: 'url' as const, url } })), { type: 'text' as const, text: m.content || '(photo)' }] }
    : { role: m.role, content: m.content }));
  const tools: Anthropic.Beta.BetaTool[] = t.tools.map((x) => ({ name: x.name, description: x.description, input_schema: x.input_schema as Anthropic.Beta.BetaTool.InputSchema, strict: true }));
  const effort = (process.env.AI_EFFORT as 'low' | 'medium' | 'high' | undefined) || 'low';
  const trace: TurnResult['trace'] = [];
  let input = 0;
  let output = 0;
  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await client.beta.messages.create({
      model, max_tokens: 4000,
      ...(FALLBACK_MODELS.test(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
      // Stable instructions first, then the shop's facts; the cache breakpoint covers both (tools render before them).
      system: [{ type: 'text', text: t.stable }, { type: 'text', text: t.facts, cache_control: { type: 'ephemeral' } }],
      tools, messages, output_config: { effort, format: { type: 'json_schema', schema: AGENT_OUTPUT_SCHEMA } },
    }, { signal: t.signal });
    input += (res.usage.input_tokens ?? 0) + (res.usage.cache_read_input_tokens ?? 0) + (res.usage.cache_creation_input_tokens ?? 0);
    output += res.usage.output_tokens ?? 0;
    if (res.stop_reason === 'refusal') throw new ModelError(`the model declined (${res.stop_details?.category ?? 'refusal'})`);
    if (res.stop_reason === 'max_tokens') throw new ModelError('the answer was cut off');
    const uses = res.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (!uses.length) {
      const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('');
      return { output: parseOutput(text), provider: 'anthropic', model: res.model, input_tokens: input, output_tokens: output, tool_calls: trace.length, trace };
    }
    messages.push({ role: 'assistant', content: res.content });
    // All results of one step go back in one message.
    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const u of uses) {
      try {
        const out = await t.exec(u.name, u.input as Record<string, unknown>);
        trace.push({ tool: u.name, input: u.input, output: out });
        results.push({ type: 'tool_result', tool_use_id: u.id, content: JSON.stringify(out) });
      } catch (e) {
        results.push({ type: 'tool_result', tool_use_id: u.id, content: String((e as Error).message), is_error: true });
      }
    }
    messages.push({ role: 'user', content: results });
  }
  throw new ModelError('too many tool steps');
}

async function runOpenAi(ctx: Ctx, cfg: ProviderConfig, t: TurnInput): Promise<TurnResult> {
  const base = (cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
  const model = cfg.model || DEFAULT_MODELS.openai;
  type Msg = { role: string; content: string | null | unknown[]; tool_calls?: { id: string; type: 'function'; function: { name: string; arguments: string } }[]; tool_call_id?: string };
  const messages: Msg[] = [
    { role: 'system', content: `${t.stable}\n\n${t.facts}\n\nAnswer with ONE JSON object matching this JSON Schema, and nothing else:\n${JSON.stringify(AGENT_OUTPUT_SCHEMA)}` },
    ...t.messages.map((m) => (m.images?.length && m.role === 'user'
      ? { role: m.role, content: [{ type: 'text', text: m.content || '(photo)' }, ...m.images.map((url) => ({ type: 'image_url', image_url: { url } }))] }
      : { role: m.role, content: m.content })),
  ];
  const tools = t.tools.map((x) => ({ type: 'function', function: { name: x.name, description: x.description, parameters: x.input_schema } }));
  const trace: TurnResult['trace'] = [];
  let input = 0;
  let output = 0;
  for (let step = 0; step < MAX_STEPS; step++) {
    const res = await ctx.fetch(`${base}/chat/completions`, {
      method: 'POST', signal: t.signal,
      headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) },
      body: JSON.stringify({ model, messages, tools, ...(step === MAX_STEPS - 1 ? { tool_choice: 'none' } : {}), response_format: { type: 'json_object' }, temperature: 0.4 }),
    });
    if (!res.ok) throw new ModelError(`provider answered HTTP ${res.status}`);
    const j = await res.json() as { model?: string; usage?: { prompt_tokens?: number; completion_tokens?: number };
      choices?: { message?: Msg }[] };
    input += j.usage?.prompt_tokens ?? 0;
    output += j.usage?.completion_tokens ?? 0;
    const msg = j.choices?.[0]?.message;
    if (!msg) throw new ModelError('empty answer');
    if (msg.tool_calls?.length) {
      messages.push({ role: 'assistant', content: msg.content ?? null, tool_calls: msg.tool_calls });
      for (const call of msg.tool_calls) {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(call.function.arguments || '{}'); } catch { /* the tool reports the bad input */ }
        let out: unknown;
        try { out = await t.exec(call.function.name, args); trace.push({ tool: call.function.name, input: args, output: out }); } catch (e) { out = { error: String((e as Error).message) }; }
        messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(out) });
      }
      continue;
    }
    return { output: parseOutput(typeof msg.content === 'string' ? msg.content : ''), provider: 'openai', model: j.model ?? model, input_tokens: input, output_tokens: output, tool_calls: trace.length, trace };
  }
  throw new ModelError('too many tool steps');
}

// One structured answer, no tools: read some text and/or a pasted image (base64) into the given JSON Schema (the
// subset structured outputs accept). Used to read an order confirmation into the New order form. Same providers and
// fallback as the agent.
export type ExtractInput = { system: string; text: string; image?: { data: string; media_type: string }; schema: Record<string, unknown> };
async function extractAnthropic<T>(ctx: Ctx, cfg: ProviderConfig, x: ExtractInput): Promise<T> {
  const client = new Anthropic({ apiKey: cfg.apiKey, baseURL: cfg.baseUrl, maxRetries: 1, timeout: 60_000, fetch: ctx.fetch });
  const model = cfg.model || DEFAULT_MODELS.anthropic;
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    ...(x.image ? [{ type: 'image' as const, source: { type: 'base64' as const, media_type: x.image.media_type as 'image/jpeg', data: x.image.data } }] : []),
    { type: 'text' as const, text: x.text },
  ];
  const res = await client.beta.messages.create({
    model, max_tokens: 3000,
    ...(FALLBACK_MODELS.test(model) ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
    system: x.system, messages: [{ role: 'user', content }],
    output_config: { effort: 'low', format: { type: 'json_schema', schema: x.schema } },
  });
  if (res.stop_reason === 'refusal') throw new ModelError('the model declined');
  if (res.stop_reason === 'max_tokens') throw new ModelError('the answer was cut off');
  const text = res.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('');
  try { return JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) as T; } catch { throw new ModelError('the model did not answer in JSON'); }
}
async function extractOpenAi<T>(ctx: Ctx, cfg: ProviderConfig, x: ExtractInput): Promise<T> {
  const base = (cfg.baseUrl || 'https://api.openai.com/v1').replace(/\/$/, '');
  const res = await ctx.fetch(`${base}/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(cfg.apiKey ? { Authorization: `Bearer ${cfg.apiKey}` } : {}) },
    body: JSON.stringify({
      model: cfg.model || DEFAULT_MODELS.openai, response_format: { type: 'json_object' }, temperature: 0,
      messages: [
        { role: 'system', content: `${x.system}\n\nAnswer with ONE JSON object matching this JSON Schema, and nothing else:\n${JSON.stringify(x.schema)}` },
        { role: 'user', content: [{ type: 'text', text: x.text }, ...(x.image ? [{ type: 'image_url', image_url: { url: `data:${x.image.media_type};base64,${x.image.data}` } }] : [])] },
      ],
    }),
  });
  if (!res.ok) throw new ModelError(`provider answered HTTP ${res.status}`);
  const j = await res.json() as { choices?: { message?: { content?: string } }[] };
  try { return JSON.parse((j.choices?.[0]?.message?.content ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) as T; } catch { throw new ModelError('the model did not answer in JSON'); }
}
export async function extractJson<T>(ctx: Ctx, x: ExtractInput): Promise<T> {
  const chain: ProviderConfig[] = [];
  for (const c of [ctx.config.secrets.ai, ctx.config.secrets.aiFallback]) if (c && (c.apiKey || (c.provider === 'openai' && c.baseUrl))) chain.push(c);
  if (!chain.length) throw new ModelError('no AI provider is configured (AI_API_KEY)');
  let last: unknown;
  for (const cfg of chain) {
    try { return cfg.provider === 'anthropic' ? await extractAnthropic<T>(ctx, cfg, x) : await extractOpenAi<T>(ctx, cfg, x); } catch (e) {
      last = e;
      ctx.log.warn({ provider: cfg.provider, error: String((e as Error).message).slice(0, 300) }, 'ai extraction failed');
    }
  }
  throw last instanceof Error ? last : new ModelError(String(last));
}

export async function runModelTurn(ctx: Ctx, t: TurnInput): Promise<TurnResult> {
  const chain: ProviderConfig[] = [];
  for (const c of [ctx.config.secrets.ai, ctx.config.secrets.aiFallback]) if (c && (c.apiKey || (c.provider === 'openai' && c.baseUrl))) chain.push(c);
  if (!chain.length) throw new ModelError('no AI provider is configured (AI_API_KEY)');
  let last: unknown;
  for (const cfg of chain) {
    try {
      return cfg.provider === 'anthropic' ? await runAnthropic(ctx, cfg, t) : await runOpenAi(ctx, cfg, t);
    } catch (e) {
      if (t.signal?.aborted) throw e;
      last = e;
      ctx.log.warn({ provider: cfg.provider, error: String((e as Error).message).slice(0, 300) }, 'ai provider failed');
    }
  }
  throw last instanceof Error ? last : new ModelError(String(last));
}
