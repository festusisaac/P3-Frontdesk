import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../config/app-config';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
  /** Gemini 3+: carries the thought signature; must be sent back unchanged on the next request */
  extra_content?: unknown;
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[]; extra_content?: unknown; reasoning?: unknown }
  | { role: 'tool'; content: string; tool_call_id: string };

export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatResult {
  message: { content: string | null; tool_calls?: ToolCall[]; extra_content?: unknown; reasoning?: unknown };
  usage: { prompt_tokens: number; completion_tokens: number };
  /** Which provider/model answered (for logs) */
  servedBy?: string;
}

export class LlmError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
}

export type ProviderName = 'groq' | 'gemini' | 'openai';

/** Pause before the last attempt, so a short rate-limit window or demand spike can pass */
const RETRY_PAUSE_MS = 1_500;

/** Placeholder thought signature Google documents for function calls Gemini didn't generate */
const FOREIGN_SIGNATURE = { google: { thought_signature: 'context_engineering_is_the_way_to_go' } };

/** Strict JSON-schema keywords Groq enforces server-side; their meaning moves into the description instead */
const STRICT_KEYS = ['format', 'pattern', 'minLength', 'maxLength', 'minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'additionalProperties', 'minItems', 'maxItems'];

function relaxSchema(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(relaxSchema);
  if (!node || typeof node !== 'object') return node;
  const src = node as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const hints: string[] = [];
  for (const [k, v] of Object.entries(src)) {
    if (STRICT_KEYS.includes(k)) {
      if (k === 'format' && typeof v === 'string') hints.push(v === 'uuid' ? 'a UUID copied exactly from a tool result' : v);
      if (k === 'pattern' && src.description === undefined) hints.push(`pattern ${String(v)}`);
      continue;
    }
    out[k] = k === 'properties' && v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([p, s]) => [p, relaxSchema(s)])) : relaxSchema(v);
  }
  if (hints.length) out.description = [out.description, ...hints].filter(Boolean).join('; ');
  return out;
}

export function relaxTool(t: ToolSpec): ToolSpec {
  return { ...t, function: { ...t.function, parameters: relaxSchema(t.function.parameters) as Record<string, unknown> } };
}

export const DEFAULT_MODELS: Record<ProviderName, { llm: string; stt: string }> = {
  // Groq: production, ~500 tokens/s, tool calling (Dec 2026)
  groq: { llm: 'openai/gpt-oss-120b', stt: 'whisper-large-v3-turbo' },
  // 3.1-flash-lite measured ~2 s per round; 3.5-flash-lite swung between 1 s and 10 s (Dec 2026)
  gemini: { llm: 'gemini-3.1-flash-lite', stt: 'gemini-3.1-flash-lite' },
  openai: { llm: 'gpt-4o-mini', stt: 'whisper-1' },
};

export interface Target {
  provider: ProviderName;
  model: string;
}

/**
 * Who does what (§7), from the environment:
 *   chat:    LLM_PROVIDER / LLM_MODEL, then LLM_FALLBACK_PROVIDER / LLM_FALLBACK_MODEL
 *   voice:   STT_PROVIDER / STT_MODEL (falls back to Gemini when that fails)
 * A provider without an API key is skipped.
 */
@Injectable()
export class AiProvider {
  constructor(private readonly cfg: AppConfig) {}

  key(p: ProviderName) {
    return p === 'groq' ? this.cfg.get('GROQ_API_KEY') : p === 'gemini' ? this.cfg.get('GEMINI_API_KEY') : this.cfg.get('OPENAI_API_KEY');
  }
  keyVar(p: ProviderName) {
    return `${p.toUpperCase()}_API_KEY`;
  }
  /** OpenAI-compatible base URL (chat/completions, audio/transcriptions) */
  baseUrl(p: ProviderName) {
    return p === 'groq' ? this.cfg.get('GROQ_BASE_URL') : p === 'gemini' ? `${this.cfg.get('GEMINI_BASE_URL')}/openai` : this.cfg.get('OPENAI_BASE_URL');
  }

  /** Chat targets in order, skipping providers with no key. */
  chatChain(): Target[] {
    const primary: Target = { provider: this.cfg.get('LLM_PROVIDER'), model: this.cfg.get('LLM_MODEL') || DEFAULT_MODELS[this.cfg.get('LLM_PROVIDER')].llm };
    const fp = this.cfg.get('LLM_FALLBACK_PROVIDER');
    const fallback: Target | null = fp === 'none' ? null : { provider: fp, model: this.cfg.get('LLM_FALLBACK_MODEL') || DEFAULT_MODELS[fp].llm };
    return [primary, fallback].filter((t): t is Target => !!t && !!this.key(t.provider));
  }

  /** Voice-note targets in order, skipping providers with no key. */
  sttChain(): Target[] {
    const p = this.cfg.get('STT_PROVIDER');
    const list: Target[] = [{ provider: p, model: this.cfg.get('STT_MODEL') || DEFAULT_MODELS[p].stt }];
    if (p !== 'gemini') list.push({ provider: 'gemini', model: DEFAULT_MODELS.gemini.stt });
    return list.filter((t) => !!this.key(t.provider));
  }

  /** For the error message when nothing is configured */
  get missingChatKey() {
    return this.keyVar(this.cfg.get('LLM_PROVIDER'));
  }
}

/**
 * Chat Completions with tool calling (§7), over each provider's OpenAI-compatible API:
 *  - groq (default): fastest; the free tier has low per-minute token limits, so 429s go to the fallback
 *  - gemini (default fallback): generativelanguage.googleapis.com/v1beta/openai
 *  - openai
 * The first attempt is cut off after LLM_ATTEMPT_TIMEOUT_MS; then the fallback (or the same target again)
 * gets the rest of the turn budget (§7.3).
 */
@Injectable()
export class LlmClient {
  private readonly logger = new Logger(LlmClient.name);

  constructor(
    private readonly ai: AiProvider,
    private readonly cfg: AppConfig,
  ) {}

  get configured() {
    return this.ai.chatChain().length > 0;
  }

  /** Request body for one provider. Exported for tests. */
  buildBody(opts: { messages: ChatMessage[]; tools?: ToolSpec[]; temperature?: number }, target: Target) {
    const { provider, model } = target;
    const tools = opts.tools?.length ? { tools: opts.tools, tool_choice: 'auto' } : {};
    if (provider === 'gemini') {
      return {
        model,
        messages: opts.messages.map((m, i) => {
          // Gemini keeps one system instruction: later system notes (e.g. the price correction) go as user turns
          if (m.role === 'system' && i > 0) return { role: 'user' as const, content: `[Instruction from the system] ${m.content}` };
          // Tool calls made by another provider (Groq) in this turn have no thought signature, which Gemini 3+
          // rejects; Google documents this placeholder for calls it didn't generate.
          if (m.role === 'assistant' && m.tool_calls?.length) {
            return { ...m, tool_calls: m.tool_calls.map((tc) => (tc.extra_content ? tc : { ...tc, extra_content: FOREIGN_SIGNATURE })) };
          }
          return m;
        }),
        ...tools,
        // Gemini 3+ always reasons; keep it light. Google advises its default temperature.
        reasoning_effort: this.cfg.get('AI_REASONING_EFFORT'),
      };
    }
    // Groq / OpenAI: send back only standard fields (drop Gemini's extra_content and any `reasoning` text)
    const messages = opts.messages.map((m) =>
      m.role === 'assistant'
        ? { role: 'assistant' as const, content: m.content ?? null, ...(m.tool_calls?.length ? { tool_calls: m.tool_calls.map(({ id, type, function: f }) => ({ id, type, function: f })) } : {}) }
        : m,
    );
    const reasoning = provider === 'groq' && /gpt-oss|qwen/.test(model) ? { reasoning_effort: this.cfg.get('GROQ_REASONING_EFFORT') } : {};
    return {
      model,
      messages,
      // Groq validates tool arguments itself and fails the whole request on a mismatch; give it loose
      // schemas and let our own validation send any mistake back to the model to fix (§7.2)
      ...(provider === 'groq' && opts.tools?.length ? { tools: opts.tools.map(relaxTool), tool_choice: 'auto' } : tools),
      ...(provider === 'openai' && opts.tools?.length ? { parallel_tool_calls: true } : {}),
      temperature: opts.temperature ?? 0.3,
      ...reasoning,
    };
  }

  private async once(target: Target, opts: { messages: ChatMessage[]; tools?: ToolSpec[]; temperature?: number }, signal?: AbortSignal): Promise<ChatResult> {
    const res = await fetch(`${this.ai.baseUrl(target.provider)}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.ai.key(target.provider)}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(this.buildBody(opts, target)),
      signal,
    });
    if (!res.ok) throw new LlmError(`${target.provider} HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
    const body = (await res.json()) as { choices?: { message: ChatResult['message'] }[]; usage?: ChatResult['usage'] };
    const message = body.choices?.[0]?.message;
    if (!message) throw new LlmError(`${target.provider} returned no choices`);
    return { message, usage: body.usage ?? { prompt_tokens: 0, completion_tokens: 0 }, servedBy: `${target.provider}:${target.model}` };
  }

  async chat(opts: { messages: ChatMessage[]; tools?: ToolSpec[]; temperature?: number; signal?: AbortSignal }): Promise<ChatResult> {
    const chain = this.ai.chatChain();
    if (!chain.length) throw new LlmError(`${this.ai.missingChatKey} is not set`);
    // Primary, then fallback (or primary again when there is no fallback), then — after a short pause, for
    // brief rate limits or "high demand" spikes — primary once more, all within the turn budget
    const attempts = chain[1] ? [chain[0]!, chain[1], chain[0]!] : [chain[0]!, chain[0]!];
    const attemptMs = this.cfg.get('LLM_ATTEMPT_TIMEOUT_MS');
    let lastErr: unknown;
    for (let i = 0; i < attempts.length; i++) {
      const target = attempts[i]!;
      const signals = [opts.signal, i === 0 ? AbortSignal.timeout(attemptMs) : undefined].filter((s): s is AbortSignal => !!s);
      if (i === 2) await new Promise((r) => setTimeout(r, RETRY_PAUSE_MS));
      if (opts.signal?.aborted) break;
      try {
        return await this.once(target, opts, signals.length ? AbortSignal.any(signals) : undefined);
      } catch (err) {
        lastErr = err;
        if (opts.signal?.aborted) break;
        const next = attempts[i + 1];
        this.logger.warn(`${target.provider}:${target.model} failed (${(err as Error).message.slice(0, 200)})${next ? `; retrying on ${next.provider}:${next.model}` : ''}`);
      }
    }
    throw lastErr instanceof Error ? lastErr : new LlmError(String(lastErr));
  }
}

const TRANSCRIBE_PROMPT =
  'Transcribe this WhatsApp voice note exactly as spoken, in the original language (English, Nigerian Pidgin, Yoruba, Igbo or Hausa). ' +
  'Return only the transcript, with no notes or translation. If there is no speech, return nothing.';

/**
 * Speech to text for voice notes (§6.4). WhatsApp's OGG/Opus is sent as is — no ffmpeg.
 *  - gemini (default): generateContent with the audio inline; handles Yoruba, Igbo, Hausa and Pidgin
 *  - groq / openai: Whisper (/audio/transcriptions); Groq is very fast, but doesn't list Nigerian languages
 * If the chosen provider fails, Gemini is tried.
 */
@Injectable()
export class SttClient {
  private readonly logger = new Logger(SttClient.name);

  constructor(
    private readonly ai: AiProvider,
    private readonly cfg: AppConfig,
  ) {}

  async transcribe(audio: Buffer, mimeType = 'audio/ogg'): Promise<string> {
    const chain = this.ai.sttChain();
    if (!chain.length) throw new LlmError(`${this.ai.keyVar(this.cfg.get('STT_PROVIDER'))} is not set`);
    const mime = mimeType.split(';')[0]!.trim() || 'audio/ogg';
    let lastErr: unknown;
    for (const t of chain) {
      try {
        return t.provider === 'gemini' ? await this.gemini(t.model, audio, mime) : await this.whisper(t, audio, mime);
      } catch (err) {
        lastErr = err;
        this.logger.warn(`transcription on ${t.provider} failed: ${(err as Error).message.slice(0, 160)}`);
      }
    }
    throw lastErr instanceof Error ? lastErr : new LlmError(String(lastErr));
  }

  private async gemini(model: string, audio: Buffer, mime: string) {
    const url = `${this.cfg.get('GEMINI_BASE_URL')}/models/${encodeURIComponent(model)}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'x-goog-api-key': this.ai.key('gemini'), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: TRANSCRIBE_PROMPT }, { inline_data: { mime_type: mime, data: audio.toString('base64') } }] }],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new LlmError(`STT HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
    const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    return (body.candidates?.[0]?.content?.parts ?? [])
      .filter((p) => p.text && !p.thought)
      .map((p) => p.text)
      .join('')
      .trim();
  }

  private async whisper(t: Target, audio: Buffer, mime: string) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), 'voice.ogg');
    form.append('model', t.model);
    form.append('response_format', 'json');
    const res = await fetch(`${this.ai.baseUrl(t.provider)}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.ai.key(t.provider)}` },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new LlmError(`STT HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`, res.status);
    const body = (await res.json()) as { text?: string };
    return (body.text ?? '').trim();
  }
}
