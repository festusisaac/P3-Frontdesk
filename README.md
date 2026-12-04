# P3 FrontDesk & LineSkip

Multi-tenant AI front desk on WhatsApp, with bookings and walk-in queues, for hotels, salons, clinics and service SMEs.
The spec is [docs/P3 FrontDesk & LineSkip — Technical Documentation.md](docs/P3%20FrontDesk%20&%20LineSkip%20—%20Technical%20Documentation.md); section numbers (§) below refer to it.

## Quick start (local)

Needs Node 22+, pnpm 9 (`npm i -g pnpm@9.15.0`) and Docker.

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

Seed logins (password `DemoPassword123!`): `owner@glow-salon.test`, `owner@palm-suites.test`. The login endpoint is part of the Phase 0 auth work and doesn't exist yet.

Dev Postgres is on **5433**, so it doesn't clash with a local Postgres on 5432.

## Layout

```
apps/api        NestJS API + BullMQ worker (one image, two entrypoints: dist/main.js, dist/worker.js)
  prisma/       schema.prisma (full §4 data model), migrations, dev seed
  src/common/   tenant context, tenant-scoped Prisma, Redis, AES-256-GCM, auth guards, error filter
  src/whatsapp/ Meta webhook: verify, HMAC check on raw body, enqueue (§6.1–6.2)
  src/realtime/ Socket.IO /rt gateway with Redis adapter + publisher usable from the worker
  src/queues/   all six BullMQ queues with §10.3 retry policies, Bull Board
  src/workers/  one processor per queue (wiring only), repeatable reminder + maintenance jobs
  test/         DB integration suite (tenant isolation, last-room race, salon overlap)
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

**Not built yet:** the feature modules (auth endpoints, catalog, bookings, AI agent, notifications, queue logic, the real dashboard screens). They follow the §15 roadmap. The worker processors and dashboard pages are wired up and marked with the spec section they implement.

## Deploying (§14)

1. **VPS:** Ubuntu 24.04, 4 vCPU / 8 GB / 80 GB. Run as root: `SSH_PUBKEY="ssh-ed25519 …" bash infra/scripts/provision-vps.sh`
2. **DNS:** point `APP_DOMAIN` and `API_DOMAIN` at the server.
3. As the deploy user, in `/opt/p3-frontdesk`: create `.env` (`node infra/scripts/init-env.mjs`), then set `NODE_ENV=production`, the domains, the `NEXT_PUBLIC_*` URLs, Meta, OpenAI, Termii and backup values, and `IMAGE_REGISTRY=ghcr.io/<github-owner>`.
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
| Ticket numbers "reset daily" via maintenance job | Unique on `[tenant, queue_date, ticket_no]` | They reset naturally, so no job is needed |

## Version pins

Majors are pinned to proven releases: NestJS 11, Prisma 6, Next.js 15, TypeScript 5.9, zod 3, BullMQ 5. Newer majors exist (Nest 12, Prisma 8 RC, Next 16, TS 7). Dependabot ignores major bumps, so upgrade those deliberately.
