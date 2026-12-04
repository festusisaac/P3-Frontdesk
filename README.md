# P3 FrontDesk & LineSkip

Multi-tenant AI front desk on WhatsApp, with bookings and walk-in queues, for hotels, salons, clinics and service SMEs.
The spec is [docs/P3 FrontDesk & LineSkip — Technical Documentation.md](docs/P3%20FrontDesk%20&%20LineSkip%20—%20Technical%20Documentation.md); section numbers (§) below refer to it.

**Full backend documentation: [docs/backend/](docs/backend/README.md)** (setup, architecture, API reference, business rules, platform admin, data model, configuration, operations, testing).

## Quick start (local)

Needs Node 22+, pnpm 9 (`npm i -g pnpm@9.15.0`) and Docker.

Run each line on its own (works in PowerShell, Git Bash, macOS and Linux). Windows PowerShell 5.1 has no `&&`: chain with `;` instead, e.g. `pnpm infra:up; pnpm dev`.

```bash
pnpm install
node infra/scripts/init-env.mjs     # creates .env with generated secrets
pnpm infra:up                       # Postgres (localhost:5433) + Redis (localhost:6379)
pnpm db:migrate                     # apply migrations
pnpm db:seed                        # demo tenants: glow-salon (salon), palm-suites (hotel)
pnpm dev                            # API :3001 + worker + web :3000
```

| URL | What |
| --- | --- |
| http://localhost:3000/dashboard | Staff dashboard |
| http://localhost:3000/b/glow-salon | Public portal |
| http://localhost:3001/api/health | Health: Postgres, Redis, workers |
| http://localhost:3001/api/docs | OpenAPI (non-production only) |
| http://localhost:3001/api/ops/queues | Bull Board (basic auth: `BULL_BOARD_USER` / `BULL_BOARD_PASSWORD`) |

Seed logins (password `DemoPassword123!`): `owner@glow-salon.test`, `owner@palm-suites.test`, and the P3 Hub platform admin `admin@p3hub.test`.

Without Meta, Gemini or Termii keys the backend still runs. SMS is logged instead of sent, the OTP endpoint returns `devCode` outside production, and the AI agent falls back to a polite "a staff member will reply" message and escalates.

Dev Postgres is on **5433**, so it doesn't clash with a local Postgres on 5432.

## Layout

```
apps/api        NestJS API + BullMQ worker (one image, two entrypoints: dist/main.js, dist/worker.js)
  prisma/       schema.prisma (full §4 data model), migrations, dev seed
  src/common/   tenant context, tenant-scoped Prisma, Redis, AES-256-GCM, auth guards, error filter
  src/auth/     register, login, refresh rotation with reuse detection, switch-tenant, invites (§5)
  src/tenants/  business profile + settings, WhatsApp connection, team (§12)
  src/catalog/  services, staff/chairs/room types, working hours, blackouts, rate plans
  src/bookings/ availability engine (slots + room nights), create/cancel/reschedule/status (§8)
  src/customers/ customer list/search, CSV export, NDPA export + erase (§13)
  src/whatsapp/ Meta webhook (§6.1–6.2), Graph client, inbound pipeline: idempotency, STOP/START, voice notes, echoes (§6)
  src/ai/       agent loop, 13 tools, price guardrail, Gemini chat + voice-note transcription clients (§7)
  src/conversations/ inbox, staff replies, takeover/release, handoff keywords + auto-release (§6.4)
  src/notifications/ WhatsApp → template → SMS delivery, reminders, quiet hours, owner alerts (§9)
  src/queue/    LineSkip: join, wait estimates, call next, no-show expiry, "almost your turn" alerts (§10)
  src/knowledge/ KB articles + ranking used by the AI, "test a question" preview
  src/public/   public portal API: OTP, booking with manage links, queue tickets (§11)
  src/reports/  dashboard summary
  src/platform/ P3 Hub admin API (/api/platform): businesses, plans + usage caps, admins, users, audit, ops
  src/cli/      platform-admin bootstrap script
  src/realtime/ Socket.IO /rt gateway with Redis adapter + publisher usable from the worker
  src/queues/   all six BullMQ queues with §10.3 retry policies, Bull Board
  src/workers/  one processor per queue, repeatable reminder + maintenance jobs
  test/         DB integration suite (tenant isolation, last-room race, salon overlap)
  test/e2e/     HTTP end-to-end scripts against a running API
apps/web        Next.js 15: dashboard (/dashboard/*) + public portal (/b/[tenantSlug]/*)
packages/shared enums, role→permission matrix, error codes, queue/room names, money helpers, zod schemas
packages/config shared tsconfig + ESLint
infra/          docker-compose.yml (prod), docker-compose.dev.yml, nginx/, scripts/
```

## Scripts

| Command | Does |
| --- | --- |
| `pnpm dev` / `build` / `lint` / `typecheck` / `test` | Turborepo across all packages |
| `pnpm --filter @p3/api test:db` | DB integration suite (needs `pnpm infra:up`) |
| `pnpm --filter @p3/api test:e2e` | End-to-end over HTTP (needs `pnpm dev`): salon + hotel booking, OTP, queue, cross-tenant isolation |
| `pnpm --filter @p3/api test:e2e:platform` | P3 Hub admin end to end (needs `pnpm dev` + `pnpm db:seed`): onboarding, plans and seat caps, support session, suspension, disabling users, admins, audit |
| `pnpm --filter @p3/api platform:admin -- <email> [name]` | Make someone a P3 Hub platform admin; a new account takes its password from `PLATFORM_ADMIN_PASSWORD` |
| `pnpm --filter @p3/api test:e2e:onboarding` | Embedded Signup (cloud and coexistence), P3 Hub credit line attach and verify, `PARTNER_REMOVED`, payment refusal, platform billing view (mock Meta on :4599; variables in [docs/backend/09-testing.md](docs/backend/09-testing.md)) |
| `pnpm --filter @p3/api test:e2e:whatsapp` | Signed webhook → AI → WhatsApp reply, handoff, staff reply, using mock Gemini/Graph on :4599 (start the API with `GEMINI_BASE_URL=http://localhost:4599/v1beta`, `GEMINI_API_KEY=test-key`, `META_GRAPH_BASE_URL=http://localhost:4599`) |
| `pnpm db:migrate` | `prisma migrate dev` with the root `.env` |
| `pnpm db:studio` | Prisma Studio |

## What is in place

**Data model (§4).** Every table from the spec, plus `refresh_tokens`, `invites` and `leads`, which the auth flow and the `capture_lead` tool need. These rules are enforced in Postgres, in the init migration's hand-written section:
- the salon **exclusion constraint** (no overlapping active bookings per staff member or chair),
- **room-night capacity** (`units_booked ≤ resources.total_units`). A `CHECK` can't read another table, so a trigger enforces it and raises `check_violation`,
- one active queue ticket per customer, one open conversation per customer per channel, and price/duration sanity checks.

**Tenant isolation (§5).** `TenantContext` uses AsyncLocalStorage. `PrismaService.db` forces `tenantId` into every query and create on tenant-owned models, and throws if no tenant is set. `PrismaService.system` is the deliberate unscoped escape hatch; review every use. A unit test fails if a new tenant-owned model is missing from the scope list.

**Proven by tests:**
- 20 parallel bookings for the last room give exactly one booking (Phase 1 gate),
- overlapping salon bookings are rejected,
- one tenant can't read or update another tenant's rows, even by ID,
- webhook signatures are checked, and job IDs are stable per event.

**Infrastructure:** the production compose file (Postgres and Redis on an internal-only network), Nginx (TLS, WebSocket upgrade, 10 MB bodies, rate limit on `/api/public`), Let's Encrypt with auto-renewal, VPS hardening, deploy with health check and rollback, encrypted off-site backups with 14 daily and 8 weekly copies, a restore drill script, and CI with a schema-drift check.

**Backend (§5–§13, roadmap phases 0–4): complete.** Every route in §12 is implemented, plus the realtime events and all six background queues. Highlights:
- **Bookings:** slot engine (hours, buffers, blackouts, lead time, staff choice) and hotel room-night engine with rate plans. Double-booking and overbooking are blocked by the database, not just the code. Cancel and reschedule follow the tenant policy; no-show can only be marked after the start time.
- **WhatsApp + AI:** every inbound message is deduplicated, the 24-hour window is respected, voice notes are transcribed, and the agent books, cancels, reschedules, joins the queue and answers from the knowledge base through tools. Replies that quote a price not in the catalog are replaced with a safe reply. Staff can take over at any time, and the conversation returns to the AI after inactivity.
- **Notifications:** booking confirmations, 24 h / 2 h reminders (hotels: the day before), cancellations, queue alerts and owner alerts. Each goes out as WhatsApp text inside the window, an approved template outside it, then SMS, with retries and quiet hours.
- **WhatsApp templates (§6.5), automatic:** connecting WhatsApp submits the five reminder templates (`TEMPLATE_DEFS` in `src/notifications/templates.ts`) to the business's WhatsApp Business Account. Meta's decision arrives by webhook, and an hourly sync covers any missed webhooks. A template is used only while it is approved and still Utility; otherwise reminders go by SMS. Rejected or paused templates can be edited and resubmitted from `POST /api/admin/integrations/whatsapp/templates/submit {"resubmit": true}`, or by P3 Hub under `/api/platform/tenants/:id/integrations/whatsapp/templates`. **In the Meta app's webhook settings, subscribe to `message_template_status_update` and `template_category_update` as well as `messages`.**
- **Public portal API:** phone OTP, booking with a signed manage link, and queue tickets with live status.
- **Connect WhatsApp, P3 Hub pays (§16):** each business connects **its own number** through Meta's Embedded Signup, including coexistence with the WhatsApp Business app. No tokens to paste, and **businesses never add a card**: P3 Hub's Solution Partner credit line is attached to every business's account (`META_BILLING_MODE`), verified, and rechecked hourly. Payment refusals (Meta 131042) alert P3 Hub, and reminders fall back to SMS. AI and SMS already run on P3 Hub's own Gemini and Termii keys. Routes: `GET /api/admin/integrations/whatsapp/signup-config`, `POST /api/admin/integrations/whatsapp/embedded-signup`, `GET /api/platform/billing`. Setup: [docs/backend/08-operations.md](docs/backend/08-operations.md#meta-whatsapp-cloud-api).
- **Security (§13):** hashed rotating refresh tokens, per-route rate limits, the WhatsApp token encrypted at rest, audit log, CSV formula-injection protection, and NDPA export/erase.

**P3 Hub platform admin (§5 super-admin, §16): API complete** at `/api/platform`, for platform admins only. Every change is written to `audit_logs`.
- **Businesses:** search and filter, a detail view with an onboarding checklist and usage against plan caps, create a business for someone (returns an owner invite link), edit plan, notes and timezone, suspend with a reason, reactivate, delete (the slug must be typed to confirm). Also invite or remove members and connect or disconnect WhatsApp for them.
- **Support sessions:** a 60-minute owner-level token into one business, with the reason recorded. Actions taken with it are tagged `viaSupportSession` in the audit log, and the token can't reach platform routes.
- **Plans and caps:** CRUD for plans (pilot, starter, growth and pro are seeded as starting values; adjust the prices). Caps apply live:
  - from 90% of the WhatsApp message cap, reminders go by SMS instead of paid templates;
  - at the AI reply cap, chats go to staff;
  - staff seats limit invites.
  P3 Hub and the owner are alerted at 80% and 100% (audit entry, realtime `platform.alert`, and SMS to `PLATFORM_ALERT_PHONE` when it's set).
- **Usage:** WhatsApp messages (templates vs service), SMS, AI replies, tokens and bookings per business per month in Lagos time, plus each business's monthly history.
- **People:** add or remove platform admins (never the last one, never yourself), search users, disable or enable an account, sign a user out everywhere.
- **Ops:** an overview (businesses by status, vertical and plan, MRR, active businesses, businesses near their caps), queue health, retrying failed jobs, and listing and retrying failed notifications.
- **Live enforcement:** each request rechecks suspension, disabled accounts, membership and role, and the platform-admin flag (cached in Redis for 20 seconds). Changes apply within seconds, not when the 15-minute token expires.

**Not built yet:** the dashboard, portal and P3 Hub admin screens beyond the scaffold (the API they need is in place), and real accounts: a Meta app with an approved number and the five message templates from §9, a Gemini API key, and a Termii key and sender ID.

## Deploying (§14)

1. **VPS:** Ubuntu 24.04, 4 vCPU / 8 GB / 80 GB. Run as root: `SSH_PUBKEY="ssh-ed25519 …" bash infra/scripts/provision-vps.sh`
2. **DNS:** point `APP_DOMAIN` and `API_DOMAIN` at the server.
3. As the deploy user, in `/opt/p3-frontdesk`: create `.env` (`node infra/scripts/init-env.mjs`), then set `NODE_ENV=production`, the domains, the `NEXT_PUBLIC_*` URLs, Meta, Gemini, Termii and backup values, and `IMAGE_REGISTRY=ghcr.io/<github-owner>`.
4. `bash infra/scripts/init-letsencrypt.sh` (add `--staging` for a dry run)
5. `bash infra/scripts/deploy.sh <git-sha>` pulls the images, runs migrations, starts the stack and checks `/api/health`.

CI builds and pushes `ghcr.io/<owner>/p3-api` and `p3-web`, tagged with the commit SHA and `latest`, on every push to `main`. Set the repository variables `NEXT_PUBLIC_API_URL` and `NEXT_PUBLIC_APP_URL`, because they are baked into the web bundle. To roll back, run `deploy.sh <previous-sha>`.

Uptime monitoring (UptimeRobot or Better Stack on `https://API_DOMAIN/api/health`) and Sentry (`SENTRY_DSN`) are accounts to create; the code side is ready.

## Deviations from the doc

| Doc | Here | Why |
| --- | --- | --- |
| Bull Board at `/admin/queues` | `/api/ops/queues`, basic auth | Keeps it out of the tenant `/api/admin/*` namespace. The production boot refuses to start without a password. |
| `postgres:16` | `pgvector/pgvector:pg16` | Same Postgres 16, with pgvector available for the optional KB embeddings |
| `room_nights` CHECK `units_booked <= total_units` | Trigger | A CHECK constraint can't reference `resources` |
| Webhook `jobId` = first message/status id | `msg_<id>` / `status_<id>_<status>` | Statuses reuse the message ID (sent → delivered → read), and BullMQ forbids `:` |
| KB search with embeddings (optional) | Keyword ranking | Good enough for small KBs, with no extra API calls. pgvector is ready if needed |
| Booking → customer/resource FKs | `ON DELETE NO ACTION` | A single customer or resource with bookings can't be deleted, but deleting a whole tenant still cascades |
| Ticket numbers "reset daily" via maintenance job | Unique on `[tenant, queue_date, ticket_no]` | They reset naturally, so no job is needed |

## Version pins

Majors are pinned to proven releases: NestJS 11, Prisma 6, Next.js 15, TypeScript 5.9, zod 3, BullMQ 5. Newer majors exist (Nest 12, Prisma 8 RC, Next 16, TS 7). Dependabot ignores major bumps, so upgrade those deliberately.
