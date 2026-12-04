import { AppConfig } from '../config/app-config';
import { envSchema } from '../config/env';
import { AiProvider, ChatMessage, LlmClient, SttClient } from './llm.client';

const base = { DATABASE_URL: 'postgres://x@h/db', REDIS_URL: 'redis://h', JWT_SECRET: 'x'.repeat(32), JWT_REFRESH_SECRET: 'y'.repeat(32), ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), META_VERIFY_TOKEN: 'verify-token', APP_URL: 'http://a', API_URL: 'http://b' };

function make(env: Record<string, string>) {
  const parsed = envSchema.parse({ ...base, ...env });
  const cfg = { get: (k: keyof typeof parsed) => parsed[k] } as unknown as AppConfig;
  const provider = new AiProvider(cfg);
  return { llm: new LlmClient(provider, cfg), stt: new SttClient(provider, cfg) };
}

const fetchMock = jest.fn();
beforeAll(() => (global.fetch = fetchMock as unknown as typeof fetch));
afterEach(() => fetchMock.mockReset());
const json = (o: unknown) => ({ ok: true, json: async () => o, text: async () => JSON.stringify(o) });

const messages: ChatMessage[] = [
  { role: 'system', content: 'You are the front desk' },
  { role: 'user', content: 'How much is a haircut?' },
  { role: 'system', content: 'Correction: quote only tool prices' },
];

describe('LlmClient', () => {
  it('uses Gemini’s OpenAI-compatible endpoint by default', async () => {
    const { llm } = make({ GEMINI_API_KEY: 'g-key' });
    fetchMock.mockResolvedValue(json({ choices: [{ message: { content: 'Hi' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
    const tools = [{ type: 'function' as const, function: { name: 'list_services', description: 'd', parameters: {} } }];
    const r = await llm.chat({ messages, tools, temperature: 0.3 });
    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer g-key');
    expect(body.model).toBe('gemini-3.5-flash-lite');
    expect(body.reasoning_effort).toBe('low');
    expect(body.temperature).toBeUndefined();
    expect(body.parallel_tool_calls).toBeUndefined();
    expect(body.tool_choice).toBe('auto');
    // only the first system message stays a system message
    expect(body.messages.map((m: ChatMessage) => m.role)).toEqual(['system', 'user', 'user']);
    expect(r.usage.prompt_tokens).toBe(3);
  });

  it('keeps Gemini thought signatures on tool calls when sent back', () => {
    const { llm } = make({ GEMINI_API_KEY: 'g-key' });
    const sig = { google: { thought_signature: 'abc' } };
    const body = llm.buildBody({ messages: [{ role: 'assistant', content: null, tool_calls: [{ id: '1', type: 'function', function: { name: 'f', arguments: '{}' }, extra_content: sig }] }] });
    expect((body.messages[0] as { tool_calls: { extra_content: unknown }[] }).tool_calls[0]!.extra_content).toEqual(sig);
  });

  it('still supports OpenAI', async () => {
    const { llm } = make({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-1' });
    fetchMock.mockResolvedValue(json({ choices: [{ message: { content: 'Hi' } }] }));
    await llm.chat({ messages, temperature: 0.3 });
    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.temperature).toBe(0.3);
    expect(body.messages.at(-1).role).toBe('system');
  });

  it('is not configured without the provider key', async () => {
    const { llm } = make({ OPENAI_API_KEY: 'sk-1' });
    expect(llm.configured).toBe(false);
    await expect(llm.chat({ messages })).rejects.toThrow('GEMINI_API_KEY is not set');
  });
});

describe('SttClient', () => {
  it('transcribes WhatsApp OGG voice notes with Gemini generateContent', async () => {
    const { stt } = make({ GEMINI_API_KEY: 'g-key', STT_MODEL: 'gemini-3.8-flash' });
    fetchMock.mockResolvedValue(json({ candidates: [{ content: { parts: [{ text: 'thinking…', thought: true }, { text: ' Abeg, how much be haircut? ' }] } }] }));
    const text = await stt.transcribe(Buffer.from('OggS-audio'), 'audio/ogg; codecs=opus');
    const [url, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent');
    expect(init.headers['x-goog-api-key']).toBe('g-key');
    expect(body.contents[0].parts[1].inline_data).toEqual({ mime_type: 'audio/ogg', data: Buffer.from('OggS-audio').toString('base64') });
    expect(text).toBe('Abeg, how much be haircut?');
  });

  it('uses Whisper with the OpenAI provider', async () => {
    const { stt } = make({ AI_PROVIDER: 'openai', OPENAI_API_KEY: 'sk-1' });
    fetchMock.mockResolvedValue(json({ text: ' hello ' }));
    expect(await stt.transcribe(Buffer.from('a'))).toBe('hello');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.openai.com/v1/audio/transcriptions');
  });
});
