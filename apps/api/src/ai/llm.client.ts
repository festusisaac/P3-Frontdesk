import { Injectable } from '@nestjs/common';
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
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[]; extra_content?: unknown }
  | { role: 'tool'; content: string; tool_call_id: string };

export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatResult {
  message: { content: string | null; tool_calls?: ToolCall[]; extra_content?: unknown };
  usage: { prompt_tokens: number; completion_tokens: number };
}

export class LlmError extends Error {}

export const DEFAULT_MODELS = {
  gemini: { llm: 'gemini-3.5-flash-lite', stt: 'gemini-3.5-flash-lite' },
  openai: { llm: 'gpt-4o-mini', stt: 'whisper-1' },
} as const;

/** Provider settings resolved from the environment (AI_PROVIDER, GEMINI_* / OPENAI_*, LLM_MODEL, STT_MODEL). */
@Injectable()
export class AiProvider {
  constructor(private readonly cfg: AppConfig) {}

  get name() {
    return this.cfg.get('AI_PROVIDER');
  }
  get apiKey() {
    return this.name === 'gemini' ? this.cfg.get('GEMINI_API_KEY') : this.cfg.get('OPENAI_API_KEY');
  }
  get keyVar() {
    return this.name === 'gemini' ? 'GEMINI_API_KEY' : 'OPENAI_API_KEY';
  }
  /** OpenAI-compatible Chat Completions base URL */
  get chatBaseUrl() {
    return this.name === 'gemini' ? `${this.cfg.get('GEMINI_BASE_URL')}/openai` : this.cfg.get('OPENAI_BASE_URL');
  }
  get llmModel() {
    return this.cfg.get('LLM_MODEL') || DEFAULT_MODELS[this.name].llm;
  }
  get sttModel() {
    return this.cfg.get('STT_MODEL') || DEFAULT_MODELS[this.name].stt;
  }
}

/**
 * Chat Completions with tool calling (§7). Gemini (default) through its OpenAI-compatible endpoint
 * (generativelanguage.googleapis.com/v1beta/openai), or OpenAI / any compatible API. Retries once (§7.3).
 */
@Injectable()
export class LlmClient {
  constructor(
    private readonly provider: AiProvider,
    private readonly cfg: AppConfig,
  ) {}

  get configured() {
    return !!this.provider.apiKey;
  }

  /** Request body for the provider. Exported for tests. */
  buildBody(opts: { messages: ChatMessage[]; tools?: ToolSpec[]; temperature?: number }) {
    const gemini = this.provider.name === 'gemini';
    return {
      model: this.provider.llmModel,
      // Gemini keeps one system instruction: later system notes (e.g. the price correction) go as user turns
      messages: gemini
        ? opts.messages.map((m, i) => (m.role === 'system' && i > 0 ? { role: 'user' as const, content: `[Instruction from the system] ${m.content}` } : m))
        : opts.messages,
      ...(opts.tools?.length ? { tools: opts.tools, tool_choice: 'auto', ...(gemini ? {} : { parallel_tool_calls: true }) } : {}),
      // Gemini 3+ always reasons; keep it light for chat latency and cost. Google advises its default temperature.
      ...(gemini ? { reasoning_effort: this.cfg.get('AI_REASONING_EFFORT') } : { temperature: opts.temperature ?? 0.3 }),
    };
  }

  async chat(opts: { messages: ChatMessage[]; tools?: ToolSpec[]; temperature?: number; signal?: AbortSignal }): Promise<ChatResult> {
    if (!this.configured) throw new LlmError(`${this.provider.keyVar} is not set`);
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(`${this.provider.chatBaseUrl}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.provider.apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify(this.buildBody(opts)),
          signal: opts.signal,
        });
        if (!res.ok) throw new LlmError(`LLM HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
        const body = (await res.json()) as {
          choices?: { message: ChatResult['message'] }[];
          usage?: ChatResult['usage'];
        };
        const message = body.choices?.[0]?.message;
        if (!message) throw new LlmError('LLM returned no choices');
        return { message, usage: body.usage ?? { prompt_tokens: 0, completion_tokens: 0 } };
      } catch (err) {
        lastErr = err;
        if (opts.signal?.aborted) break;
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
 *  - gemini: generateContent with the audio inline (audio/ogg is supported)
 *  - openai: Whisper-compatible /audio/transcriptions
 */
@Injectable()
export class SttClient {
  constructor(
    private readonly provider: AiProvider,
    private readonly cfg: AppConfig,
  ) {}

  async transcribe(audio: Buffer, mimeType = 'audio/ogg'): Promise<string> {
    if (!this.provider.apiKey) throw new LlmError(`${this.provider.keyVar} is not set`);
    const mime = mimeType.split(';')[0]!.trim() || 'audio/ogg';
    return this.provider.name === 'gemini' ? this.gemini(audio, mime) : this.whisper(audio, mime);
  }

  private async gemini(audio: Buffer, mime: string) {
    const url = `${this.cfg.get('GEMINI_BASE_URL')}/models/${encodeURIComponent(this.provider.sttModel)}:generateContent`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'x-goog-api-key': this.provider.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: TRANSCRIBE_PROMPT }, { inline_data: { mime_type: mime, data: audio.toString('base64') } }] }],
      }),
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new LlmError(`STT HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] } }[] };
    return (body.candidates?.[0]?.content?.parts ?? [])
      .filter((p) => p.text && !p.thought)
      .map((p) => p.text)
      .join('')
      .trim();
  }

  private async whisper(audio: Buffer, mime: string) {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio)], { type: mime }), 'voice.ogg');
    form.append('model', this.provider.sttModel);
    form.append('response_format', 'json');
    const res = await fetch(`${this.cfg.get('OPENAI_BASE_URL')}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.provider.apiKey}` },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new LlmError(`STT HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const body = (await res.json()) as { text?: string };
    return (body.text ?? '').trim();
  }
}
