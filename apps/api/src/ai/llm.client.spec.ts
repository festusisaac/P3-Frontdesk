import { AppConfig } from '../config/app-config';
import { envSchema } from '../config/env';
import { AiProvider, ChatMessage, LlmClient, SttClient } from './llm.client';

const base = { DATABASE_URL: 'postgres://x@h/db', REDIS_URL: 'redis://h', JWT_SECRET: 'x'.repeat(32), JWT_REFRESH_SECRET: 'y'.repeat(32), ENCRYPTION_KEY: Buffer.alloc(32).toString('base64'), META_VERIFY_TOKEN: 'verify-token', APP_URL: 'http://a', API_URL: 'http://b' };

function make(env: Record<string, string>) {
  const parsed = envSchema.parse({ ...base, ...env });
  const cfg = { get: (k: keyof typeof parsed) => parsed[k] } as unknown as AppConfig;
  const ai = new AiProvider(cfg);
  return { llm: new LlmClient(ai, cfg), stt: new SttClient(ai, cfg) };
}

const fetchMock = jest.fn();
beforeAll(() => (global.fetch = fetchMock as unknown as typeof fetch));
afterEach(() => fetchMock.mockReset());
const json = (o: unknown) => ({ ok: true, json: async () => o, text: async () => JSON.stringify(o) });
const fail = (status: number) => ({ ok: false, status, text: async () => 'nope' });
const call = (i: number) => ({ url: fetchMock.mock.calls[i][0] as string, init: fetchMock.mock.calls[i][1], body: JSON.parse(fetchMock.mock.calls[i][1].body) });

const messages: ChatMessage[] = [
  { role: 'system', content: 'You are the front desk' },
  { role: 'user', content: 'How much is a haircut?' },
  { role: 'system', content: 'Correction: quote only tool prices' },
];
const tools = [{ type: 'function' as const, function: { name: 'list_services', description: 'd', parameters: {} } }];
const BOTH = { GROQ_API_KEY: 'gq-key', GEMINI_API_KEY: 'g-key' };

describe('LlmClient', () => {
  it('uses Groq first by default', async () => {
    const { llm } = make(BOTH);
    fetchMock.mockResolvedValue(json({ choices: [{ message: { content: 'Hi' } }], usage: { prompt_tokens: 3, completion_tokens: 1 } }));
    const r = await llm.chat({ messages, tools, temperature: 0.3 });
    const { url, init, body } = call(0);
    expect(url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(init.headers.Authorization).toBe('Bearer gq-key');
    expect(body.model).toBe('openai/gpt-oss-120b');
    expect(body.reasoning_effort).toBe('low');
    expect(body.temperature).toBe(0.3);
    expect(body.parallel_tool_calls).toBeUndefined();
    expect(body.messages.map((m: ChatMessage) => m.role)).toEqual(['system', 'user', 'system']);
    expect(r.servedBy).toBe('groq:openai/gpt-oss-120b');
  });

  it('falls back to Gemini when Groq is rate-limited', async () => {
    const { llm } = make(BOTH);
    fetchMock.mockResolvedValueOnce(fail(429)).mockResolvedValueOnce(json({ choices: [{ message: { content: 'Hi' } }] }));
    const r = await llm.chat({ messages, tools });
    const second = call(1);
    expect(second.url).toBe('https://generativelanguage.googleapis.com/v1beta/openai/chat/completions');
    expect(second.init.headers.Authorization).toBe('Bearer g-key');
    expect(second.body.model).toBe('gemini-3.1-flash-lite');
    expect(second.body.reasoning_effort).toBe('minimal');
    expect(second.body.temperature).toBeUndefined();
    // Gemini keeps one system instruction
    expect(second.body.messages.map((m: ChatMessage) => m.role)).toEqual(['system', 'user', 'user']);
    expect(r.servedBy).toBe('gemini:gemini-3.1-flash-lite');
  });

  it('skips Groq when it has no key', async () => {
    const { llm } = make({ GEMINI_API_KEY: 'g-key' });
    fetchMock.mockResolvedValue(json({ choices: [{ message: { content: 'Hi' } }] }));
    await llm.chat({ messages });
    expect(call(0).url).toContain('generativelanguage.googleapis.com');
  });

  it('sends Gemini thought signatures back to Gemini, but not to Groq', () => {
    const { llm } = make(BOTH);
    const sig = { google: { thought_signature: 'abc' } };
    const history: ChatMessage[] = [{ role: 'assistant', content: null, reasoning: 'thinking', tool_calls: [{ id: '1', type: 'function', function: { name: 'f', arguments: '{}' }, extra_content: sig }] }];
    const toGemini = llm.buildBody({ messages: history }, { provider: 'gemini', model: 'gemini-3.1-flash-lite' });
    const toGroq = llm.buildBody({ messages: history }, { provider: 'groq', model: 'openai/gpt-oss-120b' });
    expect((toGemini.messages[0] as { tool_calls: { extra_content: unknown }[] }).tool_calls[0]!.extra_content).toEqual(sig);
    expect(toGroq.messages[0]).toEqual({ role: 'assistant', content: null, tool_calls: [{ id: '1', type: 'function', function: { name: 'f', arguments: '{}' } }] });
  });

  it('gives Groq-made tool calls a placeholder signature when Gemini takes over', () => {
    const { llm } = make(BOTH);
    const body = llm.buildBody({ messages: [{ role: 'assistant', content: null, tool_calls: [{ id: '1', type: 'function', function: { name: 'f', arguments: '{}' } }] }] }, { provider: 'gemini', model: 'gemini-3.1-flash-lite' });
    expect((body.messages[0] as { tool_calls: { extra_content: unknown }[] }).tool_calls[0]!.extra_content).toEqual({ google: { thought_signature: 'context_engineering_is_the_way_to_go' } });
  });

  it('sends Groq loose tool schemas (it rejects whole requests on strict ones)', () => {
    const { llm } = make(BOTH);
    const strict = [{ type: 'function' as const, function: { name: 'check_availability', description: 'd', parameters: { type: 'object', properties: { service_id: { type: 'string', format: 'uuid' }, date: { type: 'string', pattern: '^[0-9]{4}', description: 'YYYY-MM-DD' } }, required: ['service_id'], additionalProperties: false } } }];
    const groq = llm.buildBody({ messages, tools: strict }, { provider: 'groq', model: 'openai/gpt-oss-120b' }) as unknown as { tools: { function: { parameters: Record<string, any> } }[] };
    const p = groq.tools[0]!.function.parameters;
    expect(p.additionalProperties).toBeUndefined();
    expect(p.required).toEqual(['service_id']);
    expect(p.properties.service_id).toEqual({ type: 'string', description: 'a UUID copied exactly from a tool result' });
    expect(p.properties.date).toEqual({ type: 'string', description: 'YYYY-MM-DD' });
    // Gemini still gets the original
    const gem = llm.buildBody({ messages, tools: strict }, { provider: 'gemini', model: 'gemini-3.1-flash-lite' }) as unknown as { tools: unknown };
    expect(gem.tools).toEqual(strict);
  });

  it('tries Groq once more after Groq and Gemini both fail', async () => {
    const { llm } = make(BOTH);
    fetchMock.mockResolvedValueOnce(fail(429)).mockResolvedValueOnce(fail(503)).mockResolvedValueOnce(json({ choices: [{ message: { content: 'Hi' } }] }));
    const r = await llm.chat({ messages });
    expect(fetchMock.mock.calls.map((c) => (c[0] as string).includes('groq') ? 'groq' : 'gemini')).toEqual(['groq', 'gemini', 'groq']);
    expect(r.message.content).toBe('Hi');
  });

  it('still supports OpenAI', async () => {
    const { llm } = make({ LLM_PROVIDER: 'openai', LLM_FALLBACK_PROVIDER: 'none', OPENAI_API_KEY: 'sk-1' });
    fetchMock.mockResolvedValue(json({ choices: [{ message: { content: 'Hi' } }] }));
    await llm.chat({ messages, tools, temperature: 0.3 });
    const { url, body } = call(0);
    expect(url).toBe('https://api.openai.com/v1/chat/completions');
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.parallel_tool_calls).toBe(true);
  });

  it('retries the same provider when there is no fallback', async () => {
    const { llm } = make({ GROQ_API_KEY: 'gq-key', LLM_FALLBACK_PROVIDER: 'none' });
    fetchMock.mockResolvedValueOnce(fail(500)).mockResolvedValueOnce(json({ choices: [{ message: { content: 'Hi' } }] }));
    await llm.chat({ messages });
    expect(call(1).url).toContain('api.groq.com');
  });

  it('is not configured without any key', async () => {
    const { llm } = make({});
    expect(llm.configured).toBe(false);
    await expect(llm.chat({ messages })).rejects.toThrow('GROQ_API_KEY is not set');
  });
});

describe('SttClient', () => {
  it('transcribes WhatsApp OGG voice notes with Gemini by default', async () => {
    const { stt } = make(BOTH);
    fetchMock.mockResolvedValue(json({ candidates: [{ content: { parts: [{ text: 'thinking…', thought: true }, { text: ' Abeg, how much be haircut? ' }] } }] }));
    const text = await stt.transcribe(Buffer.from('OggS-audio'), 'audio/ogg; codecs=opus');
    const { url, init, body } = call(0);
    expect(url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-3.1-flash-lite:generateContent');
    expect(init.headers['x-goog-api-key']).toBe('g-key');
    expect(body.contents[0].parts[1].inline_data).toEqual({ mime_type: 'audio/ogg', data: Buffer.from('OggS-audio').toString('base64') });
    expect(text).toBe('Abeg, how much be haircut?');
  });

  it('can use Groq Whisper, falling back to Gemini', async () => {
    const { stt } = make({ ...BOTH, STT_PROVIDER: 'groq' });
    fetchMock.mockResolvedValueOnce(fail(503)).mockResolvedValueOnce(json({ candidates: [{ content: { parts: [{ text: 'hello' }] } }] }));
    expect(await stt.transcribe(Buffer.from('a'))).toBe('hello');
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.groq.com/openai/v1/audio/transcriptions');
    expect(fetchMock.mock.calls[0][1].body.get('model')).toBe('whisper-large-v3-turbo');
    expect(fetchMock.mock.calls[1][0]).toContain(':generateContent');
  });
});
