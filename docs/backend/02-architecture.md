# 2. Architecture

## Repository layout

```
apps/api          NestJS 11 API + BullMQ worker: one codebase, one Docker image, two entry points
  prisma/         schema.prisma, migrations, dev seed
  src/main.ts     HTTP API process
  src/worker.ts   background worker process (no HTTP server)
  src/cli/        platform-admin bootstrap script
  test/           database integration tests and end-to-end scripts
apps/web          Next.js 15: staff dashboard (/dashboard/*) and public portal (/b/[tenantSlug]/*), scaffold only
packages/shared   code shared by API and web: enums, permission matrix, error codes, queue names,
                  realtime names, money helpers, and zod schemas for every request
packages/config   shared tsconfig and ESLint config
infra/            docker-compose (dev + prod), nginx, deploy / backup / restore / VPS scripts
.github/workflows CI: lint, typecheck, tests, DB suite, schema-drift check, image build
```

Pinned majors: NestJS 11, Prisma 6, Next.js 15, TypeScript 5.9, zod 3, BullMQ 5.

## Processes

```
                 ┌──────────────┐  HTTPS   ┌─────────┐
 Browser ───────▶│    Nginx     │─────────▶│   web   │  Next.js
 WhatsApp/Meta ─▶│ TLS, limits  │─────────▶│   api   │  NestJS: REST, webhook, Socket.IO
                 └──────────────┘          └────┬────┘
                                                │ enqueue / publish
                          ┌─────────────────────┼──────────────────┐
                          ▼                     ▼                  ▼
                     ┌─────────┐          ┌──────────┐       ┌──────────┐
                     │ Postgres│◀────────▶│  Redis   │◀─────▶│  worker  │  BullMQ consumers
                     │   16    │          │ queues,  │       │ AI, sends,│
                     └─────────┘          │ cache, rt│       │ reminders │
                                          └──────────┘       └──────────┘
```

- **api** (`dist/main.js`) serves every HTTP route, the Meta webhook and the Socket.IO gateway. Slow work is never done in the request: it is queued.
- **worker** (`dist/worker.js`) consumes the six queues, runs the recurring jobs, and writes a heartbeat key to Redis every 10 seconds. `/api/health` reports `workers: down` when the heartbeat stops.
- Both processes load the same `DomainModule`, so they apply exactly the same business rules.

## Modules (apps/api/src)

| Folder | Responsibility | Spec |
|---|---|---|
| `common/` | tenant context, tenant-scoped Prisma, Redis, AES-256-GCM encryption, auth guards, live access checks, error filter, audit log, time helpers | §5, §13 |
| `config/` | environment validation (zod): the process refuses to start on bad config | §3 |
| `auth/` | register, login, refresh rotation, switch business, invites, support sessions | §5 |
| `tenants/` | business profile and settings, WhatsApp connection, team | §12 |
| `catalog/` | services, resources (staff, chair, consult slot, room type), hours, blackouts, rate plans | §8 |
| `bookings/` | availability engine (pure functions) and booking service | §8 |
| `customers/` | customer records, CSV export, NDPA export and erase | §13 |
| `whatsapp/` | webhook, signature check, Graph API client, inbound pipeline, template automation | §6 |
| `conversations/` | conversation store, inbox, staff replies, handoff and auto-release | §6.4 |
| `ai/` | agent loop, 13 tools, price guardrail, LLM and speech-to-text clients | §7 |
| `notifications/` | delivery chain (WhatsApp text → template → SMS), reminders, quiet hours, Termii client, templates | §9 |
| `queue/` | LineSkip walk-in queue | §10 |
| `knowledge/` | knowledge-base articles and ranking | §7 |
| `public/` | public portal API, OTP | §11 |
| `reports/` | business dashboard summary | §12 |
| `platform/` | P3 Hub admin API, plans, usage and caps | §5, §16 |
| `realtime/` | Socket.IO gateway, Redis adapter, publisher usable from the worker | §12 |
| `queues/` | BullMQ queue registration, retry policies, Bull Board | §10.3 |
| `workers/` | one processor per queue, recurring job schedules | §10.3 |
| `health/` | `/api/health` | §14 |

## Tenant isolation (§5)

A leak between businesses is the worst failure this system can have, so isolation is enforced in several layers:

1. **`TenantContext`** (AsyncLocalStorage) holds the current tenant, user and role for the whole request or job.
   - The JWT guard sets it for admin routes.
   - `PublicTenantGuard` sets it from `:slug` for public routes.
   - The worker sets it per job from the tenant id in the job data.
2. **`PrismaService.db`** is a Prisma client extension. On every tenant-owned model it adds `tenantId` to the filter and stamps it on every create. With no tenant in context it **throws** rather than run an unscoped query.
3. **`PrismaService.system`** is the deliberate unscoped client, for auth, webhook routing, platform admin and cross-tenant jobs. Every use should be reviewed.
4. A unit test fails if a new tenant-owned model is missing from the scope list (`TENANT_MODELS` in `tenant-scope.ts`).
5. A database test and an end-to-end test prove that one business can't read or change another business's rows, even by id.

`TenantContext.run` also starts any returned Prisma query inside the context. Prisma queries are lazy, so a query returned without `await` would otherwise run outside the context and be refused.

## Authentication and live access checks

- **Access token:** a JWT valid for 15 minutes. Claims:
  - `sub`: user id
  - `tid`: active business
  - `role`
  - `pa`: platform admin
  - `sup`: support session
- **Refresh token:** opaque, valid for 30 days, sent in an httpOnly cookie `p3_rt` (path `/api/auth`). It is stored as an HMAC and rotated on every use. Presenting a rotated token again revokes the whole token family (stolen-token detection).
- **Live checks** (`AccessStatusService`): on every authenticated request and socket connection, the guard rechecks the current state against the database, cached in Redis for 20 seconds:
  - the user still exists and isn't disabled
  - the business still exists and isn't suspended
  - the user is still a member, with their **current** role
  - the platform-admin flag is still set

  Every change invalidates the cache. Suspending a business, disabling a user, removing a member or changing a role therefore takes effect within seconds, without waiting for the token to expire.

### Roles and permissions

| Permission | Owner | Manager | Staff |
|---|:-:|:-:|:-:|
| manageIntegrations (WhatsApp, templates) | ✓ | | |
| deleteTenant | ✓ | | |
| manageCatalog | ✓ | ✓ | |
| inviteUsers | ✓ | ✓ (staff only) | |
| manageBookings | ✓ | ✓ | ✓ |
| useInbox | ✓ | ✓ | ✓ |
| useQueueBoard | ✓ | ✓ | ✓ |
| viewReports | ✓ | ✓ | |

**Platform admins** (P3 Hub staff) sit outside this matrix. They use `/api/platform/*` and can enter any business; see [Platform admin](05-platform-admin.md).

## Background queues (§10.3)

| Queue | Work | Retries |
|---|---|---|
| `whatsapp-inbound` | process webhook events: messages, statuses, echoes, template updates | 5, exponential from 2 s |
| `whatsapp-outbound` | retry sends that failed with a temporary error | 5, exponential from 2 s |
| `stt` | transcribe voice notes, then continue the conversation | 3, exponential from 3 s |
| `reminders` | every minute: send due notifications, auto-release handoffs | 3, exponential from 5 s |
| `queue-alerts` | "almost your turn" recalculation, no-show expiry for called tickets | 3, exponential from 2 s |
| `maintenance` | daily retention cleanup, hourly usage-cap check, hourly template sync, hourly billing check | 1 |

Failed jobs are kept (the last 5,000) and are visible in Bull Board and through `/api/platform/ops/queues`. Webhook job ids are derived from Meta's ids, so a webhook that Meta retries is processed only once. BullMQ job ids can't contain `:`.

### Recurring jobs

| Job | When (Lagos time) | Does |
|---|---|---|
| `reminders-every-minute` | every 60 s | sends due notifications, releases stale handoffs |
| `maintenance-daily` | 03:00 | drops voice-note media references after 30 days, messages after 12 months, processed events after 30 days, expired refresh tokens, old notifications after 90 days, stale invites |
| `usage-check-hourly` | :05 each hour | plan-cap alerts at 80% and 100% |
| `template-sync-hourly` | :20 each hour | settles templates still waiting on Meta, retries failed submissions |
| `billing-check-hourly` | :35 each hour | attaches or re-verifies P3 Hub's Meta billing on businesses not yet `attached` |

## Realtime (Socket.IO, namespace `/rt`)

Events are published through Redis, so the worker can push to browsers connected to the API.

| Who connects | Auth (`socket.handshake.auth`) | Rooms joined |
|---|---|---|
| Staff | `{ token: <access JWT> }` | `tenant:<id>:inbox`, `tenant:<id>:queue`, `tenant:<id>:bookings` |
| P3 Hub admin | `{ token }` with no business selected | `platform` |
| Customer on a ticket page | `{ ticketId, ticketToken }` | `ticket:<id>` |

| Event | Payload |
|---|---|
| `message.created` | a new message in a conversation |
| `conversation.updated` | mode, status or assignment changed |
| `booking.updated` | a booking was created or changed |
| `queue.updated` | the queue board changed or a ticket moved |
| `platform.alert` | a business reached 80% or 100% of a plan limit |

## Request conventions

- All routes are under `/api`, except the Meta webhook at `/webhooks/whatsapp`, where the spec puts it.
- Bodies and queries are validated with the zod schemas in `packages/shared/src/api-schemas.ts`. The web app uses the same schemas in its forms.
- Every error has the shape `{ "error": { "code": "SLOT_TAKEN", "message": "...", "details"?: ... } }`.
- Lists use cursor pagination: `?limit=&cursor=` returns `{ items, nextCursor }`.
- Money is always an integer number of **kobo** (₦1 = 100 kobo).
- Times are ISO 8601 with an offset. Dates are `YYYY-MM-DD` in the business's timezone (default `Africa/Lagos`).
