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
  META_GRAPH_VERSION: z.string().default('v21.0'),
  /** Override only for tests / mocks */
  META_GRAPH_BASE_URL: z.string().url().default('https://graph.facebook.com'),
  /** Whole AI turn budget (§7.3) */
  AI_TURN_TIMEOUT_MS: z.coerce.number().int().positive().default(25_000),

  OPENAI_BASE_URL: z.string().url().default('https://api.openai.com/v1'),
  OPENAI_API_KEY: z.string().default(''),
  LLM_MODEL: z.string().default('gpt-4o-mini'),
  STT_MODEL: z.string().default('whisper-1'),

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
    const missing = (['META_APP_SECRET', 'BULL_BOARD_PASSWORD'] as const).filter((k) => !parsed.data[k]);
    if (missing.length) throw new Error(`Missing required production env vars: ${missing.join(', ')}`);
  }
  return parsed.data;
}
