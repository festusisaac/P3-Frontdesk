import { Injectable } from '@nestjs/common';
import { AppConfig } from '../config/app-config';

export interface ToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; content: string; tool_call_id: string };

export interface ToolSpec {
  type: 'function';
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

export interface ChatResult {
  message: { content: string | null; tool_calls?: ToolCall[] };
  usage: { prompt_tokens: number; completion_tokens: number };
}

export class LlmError extends Error {}

/**
 * Any OpenAI-compatible Chat Completions provider (§3: OPENAI_BASE_URL, OPENAI_API_KEY, LLM_MODEL).
 * Retries once on failure (§7.3).
 */
@Injectable()
export class LlmClient {
  constructor(private readonly cfg: AppConfig) {}

  get configured() {
    return !!this.cfg.get('OPENAI_API_KEY');
  }

  async chat(opts: { messages: ChatMessage[]; tools?: ToolSpec[]; temperature?: number; signal?: AbortSignal }): Promise<ChatResult> {
    if (!this.configured) throw new LlmError('OPENAI_API_KEY is not set');
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await fetch(`${this.cfg.get('OPENAI_BASE_URL')}/chat/completions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${this.cfg.get('OPENAI_API_KEY')}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: this.cfg.get('LLM_MODEL'),
            messages: opts.messages,
            ...(opts.tools?.length ? { tools: opts.tools, tool_choice: 'auto', parallel_tool_calls: true } : {}),
            temperature: opts.temperature ?? 0.3,
          }),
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

/** Whisper-compatible speech to text (§6.4). OGG/Opus is accepted directly — no ffmpeg. */
@Injectable()
export class SttClient {
  constructor(private readonly cfg: AppConfig) {}

  async transcribe(audio: Buffer, mimeType = 'audio/ogg'): Promise<string> {
    if (!this.cfg.get('OPENAI_API_KEY')) throw new LlmError('OPENAI_API_KEY is not set');
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio)], { type: mimeType.split(';')[0] }), 'voice.ogg');
    form.append('model', this.cfg.get('STT_MODEL'));
    form.append('response_format', 'json');
    const res = await fetch(`${this.cfg.get('OPENAI_BASE_URL')}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.cfg.get('OPENAI_API_KEY')}` },
      body: form,
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new LlmError(`STT HTTP ${res.status}: ${(await res.text()).slice(0, 300)}`);
    const body = (await res.json()) as { text?: string };
    return (body.text ?? '').trim();
  }
}
