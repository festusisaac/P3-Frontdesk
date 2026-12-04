# 7. Configuration

All configuration comes from environment variables, which are validated at start-up ([`apps/api/src/config/env.ts`](../../apps/api/src/config/env.ts)). If anything is missing or malformed, the process refuses to start and names the variable.

- **Locally:** `node infra/scripts/init-env.mjs` creates `.env` with generated secrets.
- **Template:** [`.env.example`](../../.env.example).
- `.env` is git-ignored. **Never commit it.**

## Core

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `NODE_ENV` | | `development` | `production` turns on production checks and hides Swagger |
| `LOG_LEVEL` | | `info` | pino log level |
| `API_PORT` | | `3001` | |
| `DATABASE_URL` | ✓ | | Postgres. Dev: `postgresql://…@localhost:5433/…` |
| `REDIS_URL` | ✓ | | Redis: queues, cache, rate limits, realtime |
| `APP_URL` | ✓ | | Web app URL, used in manage links, invite links and the public page |
| `API_URL` | ✓ | | Public API URL |
| `CORS_ORIGINS` | | empty | Comma-separated origins allowed to call the API and sockets |

## Secrets

| Variable | Required | Purpose |
|---|---|---|
| `JWT_SECRET` | ✓ (32+ chars) | Signs access tokens |
| `JWT_REFRESH_SECRET` | ✓ (32+ chars) | HMAC for stored refresh tokens. Also derives the OTP-token key |
| `JWT_ACCESS_TTL` | | Access token lifetime (default `15m`) |
| `JWT_REFRESH_TTL_DAYS` | | Refresh token lifetime (default `30`) |
| `ENCRYPTION_KEY` | ✓ | 32 bytes, base64. AES-256-GCM for WhatsApp access tokens at rest |

> Rotating `ENCRYPTION_KEY` makes stored WhatsApp tokens unreadable; every business would have to reconnect. Back it up together with the database backup passphrase.

## WhatsApp (Meta)

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `META_APP_SECRET` | ✓ in production | | Verifies webhook signatures |
| `META_VERIFY_TOKEN` | ✓ (8+ chars) | | Your own string, also entered in Meta's webhook setup |
| `META_GRAPH_VERSION` | | `v27.0` | Graph API version |
| `META_GRAPH_BASE_URL` | | `https://graph.facebook.com` | Change only for tests (the mock server) |
| `META_APP_ID` | for Embedded Signup | empty | P3 Hub's Meta app id |
| `META_ES_CONFIG_ID` | for Embedded Signup | empty | The Embedded Signup configuration id (App Dashboard → Facebook Login for Business → Configurations) |
| `META_SOLUTION_ID` | | empty | Multi-Partner Solution id, when onboarding through a BSP's joint solution |
| `META_BILLING_MODE` | | `none` | Who pays Meta: `solution_partner`, `partner_solution` or `none` ([§4.8a](04-business-rules.md#48a-connecting-whatsapp-and-who-pays-meta-16)) |
| `META_SYSTEM_USER_TOKEN` | ✓ in production with `solution_partner` | empty | P3 Hub's system-user token (Admin, `business_management`) for the credit-line calls |
| `META_CREDIT_LINE_ID` | ✓ in production with `solution_partner` | empty | P3 Hub's credit line id (`GET /<business_id>/extendedcredits`) |
| `META_CREDIT_CURRENCY` | | `USD` | Currency for each business's account: `USD`, `EUR`, `GBP`, `AUD`, `IDR` or `INR`. Meta offers no NGN |

Embedded Signup is enabled when `META_APP_ID`, `META_ES_CONFIG_ID` and `META_APP_SECRET` are all set.

Each business's phone number id, WABA id and access token are **not** environment variables. They're saved per business by Embedded Signup (or `PUT /api/admin/integrations/whatsapp`) and stored encrypted.

## AI

| Variable | Default | Purpose |
|---|---|---|
| `AI_PROVIDER` | `gemini` | `gemini` (Google) or `openai` (OpenAI or any compatible API) |
| `GEMINI_API_KEY` | empty | From Google AI Studio. Empty means the AI sends a fallback reply and hands the chat to staff |
| `GEMINI_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta` | Change only for tests (the mock server) |
| `LLM_MODEL` | empty → `gemini-3.5-flash-lite` | Chat model. `gemini-3.8-flash` gives stronger answers at a higher price |
| `STT_MODEL` | empty → `gemini-3.5-flash-lite` | Voice-note transcription model |
| `AI_REASONING_EFFORT` | `low` | `minimal`, `low`, `medium` or `high`. Gemini 3+ always reasons; higher is slower and costs more |
| `OPENAI_BASE_URL` | `https://api.openai.com/v1` | Only with `AI_PROVIDER=openai` |
| `OPENAI_API_KEY` | empty | Only with `AI_PROVIDER=openai` (models then default to `gpt-4o-mini` and `whisper-1`) |
| `AI_TURN_TIMEOUT_MS` | `25000` | Time budget for one AI turn |

## SMS (Termii)

| Variable | Default | Purpose |
|---|---|---|
| `TERMII_BASE_URL` | `https://api.ng.termii.com` | |
| `TERMII_API_KEY` | empty | Empty means SMS is logged instead of sent |
| `TERMII_SENDER_ID` | `P3Hub` | Default sender id (must be registered with Termii). A business can have its own |

## Platform and operations

| Variable | Default | Purpose |
|---|---|---|
| `PLATFORM_ALERT_PHONE` | empty | P3 Hub ops phone (E.164) for usage-limit SMS alerts |
| `PLATFORM_ADMIN_PASSWORD` | (CLI only) | Password for a new account created by `platform:admin` |
| `BULL_BOARD_USER` / `BULL_BOARD_PASSWORD` | `admin` / empty | Bull Board basic auth. **The password is required in production** |
| `SENTRY_DSN` | empty | Error reporting |

## Web app (build time)

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_API_URL` | API base URL baked into the web bundle |
| `NEXT_PUBLIC_APP_URL` | Web app URL |

In CI these are GitHub repository variables.

## Production-only (deploy)

These are set in `/opt/p3-frontdesk/.env` on the server:

| Variable | Purpose |
|---|---|
| `POSTGRES_USER` / `POSTGRES_PASSWORD` / `POSTGRES_DB` | The Postgres container |
| `APP_DOMAIN` / `API_DOMAIN` / `LETSENCRYPT_EMAIL` | Nginx and TLS certificates |
| `IMAGE_REGISTRY` / `IMAGE_TAG` | e.g. `ghcr.io/<owner>`; the tag is the commit SHA to run |
| `BACKUP_S3_ENDPOINT`, `BACKUP_S3_BUCKET`, `BACKUP_S3_ACCESS_KEY_ID`, `BACKUP_S3_SECRET_ACCESS_KEY`, `BACKUP_S3_REGION` | Off-site backup storage (Backblaze B2, Cloudflare R2, …) |
| `BACKUP_ENCRYPTION_PASSPHRASE` | GPG passphrase for backups. **Store it somewhere other than the server** |
| `NEXT_PUBLIC_SENTRY_DSN` | Web error reporting |

See [Operations](08-operations.md).
