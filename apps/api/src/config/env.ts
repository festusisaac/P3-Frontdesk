import { z } from 'zod';

/**
 * Environment schema (Technical Documentation §3). The process refuses to start
 * when a required variable is missing or malformed, instead of failing later.
 */
const csv = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );

const base64Key32 = z
  .string()
  .refine((v) => Buffer.from(v, 'base64').length === 32, 'ENCRYPTION_KEY must be 32 bytes, base64-encoded');

export const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  API_PORT: z.coerce.number().int().default(3001),

  DATABASE_URL: z.string().url(),
  REDIS_URL: z.string().url(),

  JWT_SECRET: z.string().min(32),
  JWT_REFRESH_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.string().default('15m'),
  JWT_REFRESH_TTL_DAYS: z.coerce.number().int().positive().default(30),
  ENCRYPTION_KEY: base64Key32,

  META_APP_SECRET: z.string().default(''),
  META_VERIFY_TOKEN: z.string().min(8),
  META_GRAPH_VERSION: z.string().default('v27.0'),
  /** Override only for tests / mocks */
  META_GRAPH_BASE_URL: z.string().url().default('https://graph.facebook.com'),
  /** Embedded Signup (§16): Meta app id + the Embedded Signup configuration id from the App Dashboard */
  META_APP_ID: z.string().default(''),
  META_ES_CONFIG_ID: z.string().default(''),
  /** Multi-Partner Solution id, when P3 Hub onboards through a Solution Partner's joint solution */
  META_SOLUTION_ID: z.string().default(''),
  /**
   * Who pays Meta for each business's messages (§16 "P3 Hub pays"):
   *  - solution_partner: P3 Hub is a Solution Partner; we attach P3's credit line to every new WABA
   *  - partner_solution: a BSP shares its credit line through the Multi-Partner Solution; we verify it
   *  - none: businesses add their own payment method (not recommended)
   */
  META_BILLING_MODE: z.enum(['solution_partner', 'partner_solution', 'none']).default('none'),
  /** P3 Hub system-user token (business_management, Admin or Financial Editor) — credit line calls */
  META_SYSTEM_USER_TOKEN: z.string().default(''),
  /** P3 Hub's extended credit line id (GET /<business_id>/extendedcredits) */
  META_CREDIT_LINE_ID: z.string().default(''),
  /** Credit line currency: Meta accepts AUD, EUR, GBP, IDR, INR, USD (no NGN) */
  META_CREDIT_CURRENCY: z.enum(['USD', 'EUR', 'GBP', 'AUD', 'IDR', 'INR']).default('USD'),
  /** Whole AI turn budget (§7.3) */
  AI_TURN_TIMEOUT_MS: z.coerce.number().int().positive().default(25_000),

  /**
   * AI (§7). Chat: LLM_PROVIDER, retried on LLM_FALLBACK_PROVIDER. Voice notes: STT_PROVIDER (then Gemini).
   * A provider without an API key is skipped.
   */
  LLM_PROVIDER: z.enum(['groq', 'gemini', 'openai']).default('groq'),
  LLM_FALLBACK_PROVIDER: z.enum(['groq', 'gemini', 'openai', 'none']).default('gemini'),
  STT_PROVIDER: z.enum(['groq', 'gemini', 'openai']).default('gemini'),
  GROQ_API_KEY: z.string().default(''),
  /** Override only for tests / mocks */
  GROQ_BASE_URL: z.string().url().default('https://api.groq.com/openai/v1'),
  /** For Groq reasoning models (gpt-oss: low, medium, high) */
  GROQ_REASONING_EFFORT: z.enum(['none', 'default', 'low', 'medium', 'high']).default('low'),
  GEMINI_API_KEY: z.string().default(''),
  /** Override only for tests / mocks */
  GEMINI_BASE_URL: z.string().url().default('https://generativelanguage.googleapis.com/v1beta'),
  /** Gemini 3+ always reasons; this sets how much (latency and cost). gemini-3.8-flash needs low or above */
  AI_REASONING_EFFORT: z.enum(['minimal', 'low', 'medium', 'high']).default('minimal'),
  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  OPENAI_API_KEY: z.string().default(''),
  /** Empty = provider default: groq openai/gpt-oss-120b, gemini gemini-3.1-flash-lite, openai gpt-4o-mini */
  LLM_MODEL: z.string().default(''),
  /** Model on LLM_FALLBACK_PROVIDER, tried when the main one fails, is rate-limited (429), overloaded (503) or stalls. Empty = provider default */
  LLM_FALLBACK_MODEL: z.string().default(''),
  /** Give up on a stalled first LLM attempt after this long and retry (turn budget: AI_TURN_TIMEOUT_MS) */
  LLM_ATTEMPT_TIMEOUT_MS: z.coerce.number().int().positive().default(8_000),
  /** Empty = provider default: gemini gemini-3.1-flash-lite, groq whisper-large-v3-turbo, openai whisper-1 */
  STT_MODEL: z.string().default(''),

  TERMII_BASE_URL: z.string().url().default('https://api.ng.termii.com'),
  TERMII_API_KEY: z.string().default(''),
  TERMII_SENDER_ID: z.string().default('P3Hub'),
  /** P3 Hub ops phone (E.164) for usage-cap alerts by SMS; optional */
  PLATFORM_ALERT_PHONE: z.union([z.literal('').transform(() => undefined), z.string().regex(/^\+[1-9]\d{7,14}$/)]).optional(),

  APP_URL: z.string().url(),
  API_URL: z.string().url(),
  CORS_ORIGINS: csv,

  BULL_BOARD_USER: z.string().default('admin'),
  BULL_BOARD_PASSWORD: z.string().default(''),

  SENTRY_DSN: z.string().default(''),
});

export type Env = z.infer<typeof envSchema>;

export function validateEnv(raw: Record<string, unknown>): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  if (parsed.data.NODE_ENV === 'production') {
    const missing: string[] = (['META_APP_SECRET', 'BULL_BOARD_PASSWORD'] as const).filter((k) => !parsed.data[k]);
    if (parsed.data.META_BILLING_MODE === 'solution_partner') {
      missing.push(...(['META_SYSTEM_USER_TOKEN', 'META_CREDIT_LINE_ID'] as const).filter((k) => !parsed.data[k]));
    }
    if (missing.length) throw new Error(`Missing required production env vars: ${missing.join(', ')}`);
  }
  return parsed.data;
}
