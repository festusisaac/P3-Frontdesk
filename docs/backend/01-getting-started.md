# 1. Getting started

## Requirements

- Node 22 or newer
- pnpm 9: `npm i -g pnpm@9.15.0`
- Docker Desktop, for Postgres and Redis

## First run

Run each command on its own line. This works in PowerShell, Git Bash, macOS and Linux.

```bash
pnpm install
node infra/scripts/init-env.mjs     # creates .env with generated secrets
pnpm infra:up                       # Postgres on localhost:5433 + Redis on localhost:6379
pnpm db:migrate                     # apply all migrations
pnpm db:seed                        # demo businesses + logins
pnpm dev                            # API :3001 + worker + web :3000
```

> **Windows PowerShell 5.1 has no `&&`.** To chain commands, use `;`:
> `pnpm infra:up; pnpm dev`

Postgres runs on **5433**, not 5432, so it doesn't clash with a Postgres already installed on your machine.

## Logins created by the seed

All passwords are `DemoPassword123!`.

| Email | What it is |
|---|---|
| `owner@glow-salon.test` | Owner of **Glow Salon** (salon), public page `/b/glow-salon` |
| `owner@palm-suites.test` | Owner of **Palm Suites** (hotel), public page `/b/palm-suites` |
| `admin@p3hub.test` | **P3 Hub platform admin** (`/api/platform/*`) |

The seed refuses to run when `NODE_ENV=production`.

## Useful URLs

| URL | What |
|---|---|
| http://localhost:3000/dashboard | Staff dashboard (scaffold) |
| http://localhost:3000/b/glow-salon | Public portal (scaffold) |
| http://localhost:3001/api/health | Health: Postgres, Redis, workers |
| http://localhost:3001/api/docs | OpenAPI / Swagger (not in production) |
| http://localhost:3001/api/ops/queues | Bull Board (basic auth `BULL_BOARD_USER` / `BULL_BOARD_PASSWORD`) |

## Running without external accounts

The backend runs fully without Meta, Gemini or Termii keys:

| Missing | What happens instead |
|---|---|
| Termii key | SMS is written to the log instead of sent |
| Termii key (OTP) | `POST /api/public/:slug/otp/send` returns `devCode` in the response, outside production |
| Gemini key (`GEMINI_API_KEY`) | The AI replies "a team member will get back to you shortly" and hands the chat to staff |
| Meta credentials | WhatsApp sends fail, and delivery falls back to SMS (or the log) |

To exercise WhatsApp and the AI locally, use the mock-server e2e test ([Testing](09-testing.md)).

## Everyday commands

| Command | Does |
|---|---|
| `pnpm dev` | API, worker and web with watch mode |
| `pnpm build` / `pnpm lint` / `pnpm typecheck` / `pnpm test` | Across all packages (Turborepo) |
| `pnpm db:migrate` | Create and apply a migration after editing `schema.prisma` |
| `pnpm db:studio` | Prisma Studio (browse the database) |
| `pnpm infra:down` | Stop Postgres and Redis |
| `pnpm --filter @p3/api test:db` | Database integration tests |
| `pnpm --filter @p3/api test:e2e` | End-to-end business flows (needs `pnpm dev`) |
| `pnpm --filter @p3/api test:e2e:platform` | End-to-end P3 Hub admin (needs `pnpm dev` + seed) |
| `pnpm --filter @p3/api test:e2e:whatsapp` | End-to-end WhatsApp + AI + templates against mock servers |
| `pnpm --filter @p3/api platform:admin -- <email> [name]` | Make someone a platform admin |

## Troubleshooting

| Symptom | Fix |
|---|---|
| `The token '&&' is not a valid statement separator` | PowerShell 5.1: use `;` or run commands one by one |
| `EPERM ... query_engine-windows.dll.node` during install or generate | A running `pnpm dev` holds the Prisma engine. Stop it, then retry |
| Port 5433 or 6379 in use | Another container is using it: `docker ps`, then stop it |
| Login returns 429 | Login is limited to 5 per minute per IP. Wait a minute |
| `Invalid environment configuration` on start | A variable in `.env` is missing or malformed. The message names it ([Configuration](07-configuration.md)) |

## Testing with a real WhatsApp number

Meta must reach the API over public HTTPS. For local testing, run `pnpm tunnel` in its own terminal while the API is running. It:
- opens a free Cloudflare tunnel to the API (`winget install Cloudflare.cloudflared` first);
- points the Meta app's WhatsApp webhook at it through Meta's API (uses `META_APP_ID`, `META_APP_SECRET` and `META_VERIFY_TOKEN` from `.env`);
- watches it, and if Cloudflare drops the tunnel, starts a new one and updates Meta again.

Don't run the e2e suites against the API that the tunnel points at: they use mock AI and Meta servers, and real messages arriving during a run would fail. Start a second API on another port and set `E2E_BASE_URL`.
