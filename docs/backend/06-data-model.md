# 6. Data model

Postgres 16, using the `pgvector/pgvector:pg16` image. The source of truth is [`apps/api/prisma/schema.prisma`](../../apps/api/prisma/schema.prisma). Every table that belongs to a business has `tenant_id` and is automatically scoped by the Prisma extension ([Architecture](02-architecture.md#tenant-isolation-5)).

## Tables (26)

### Platform
| Table | Holds |
|---|---|
| `plans` | Plan code, name, monthly price (kobo), WhatsApp, AI and seat limits, active flag |
| `users` | Login accounts: email, argon2id password hash, platform-admin flag, `disabled_at`, `last_login_at` |
| `refresh_tokens` | HMAC of each refresh token, its family (for reuse detection), business, expiry and revocation, user agent and IP |
| `audit_logs` | Who did what, to which record, with a before/after diff. Business and platform actions |
| `processed_events` | Webhook event ids already handled (permanent idempotency) |

### Business
| Table | Holds |
|---|---|
| `tenants` | The business: name, slug (public link), type, timezone, currency, status, plan, suspension fields, internal notes |
| `tenant_settings` | Business hours, address, branding, owner alert phone, handoff keywords and auto-release, AI tone, lead time, no-show rule, cancellation policy, hotel check-in/out times, queue settings |
| `tenant_integrations` | WhatsApp phone number id, WABA id, **encrypted** access token and registration PIN, display number, how it was connected (`embedded` / `coexistence` / `manual`), Meta business id, connected time, **billing** (status, credit allocation id, funding id, error, last check), coexistence sync progress, templates switch and language, Termii sender id |
| `memberships` | User ↔ business with role (owner, manager, staff) and on-duty flag |
| `invites` | Hashed invite token, email, role, expiry, accepted-at |
| `wa_templates` | Each business's WhatsApp templates: name, language, category, Meta status and id, body, rejection reason |

### Catalog
| Table | Holds |
|---|---|
| `services` | Name, category, price, duration, buffer, active |
| `resources` | Staff, chairs, consult slots, room types: type, name, `total_units` (rooms), capacity, photos, linked user |
| `resource_services` | Which resource can do which service |
| `availability_rules` | Working windows per resource per weekday |
| `blackouts` | Closed periods: per resource, or business-wide when `resource_id` is null |
| `rate_plans` | Hotel nightly prices with date range, weekdays and priority |
| `kb_articles` | Knowledge base for the AI |

### Customers and conversations
| Table | Holds |
|---|---|
| `customers` | Phone (E.164), name, email, notes, SMS and marketing opt-in. Unique per business by phone |
| `conversations` | One per customer per channel while open: mode (AI/HUMAN), status, last message and inbound times (the 24-hour window), handoff info, summary |
| `messages` | Every message in and out: sender (customer, ai, staff, system), type, body, transcript, WhatsApp id and delivery status, AI tool log, token counts |
| `leads` | Enquiries captured by the AI for staff to follow up |

### Bookings and queue
| Table | Holds |
|---|---|
| `bookings` | Ref code, customer, service, resource, `starts_at`/`ends_at` (slots) **or** `check_in_date`/`check_out_date` and units (hotels), status, source, total, notes, manage-token hash |
| `room_nights` | Rooms booked per room type per night (the hotel capacity counter) |
| `queue_tickets` | Daily ticket number, status, service, channel, joined/called/served/done times, ticket-token hash |
| `notifications` | Scheduled and sent messages: channel, template, dedupe key, payload, status, attempts, schedule, sent time, error |

## Guarantees enforced by the database

These are hand-written SQL in the migrations. They hold even if application code has a bug.

| Guarantee | How |
|---|---|
| No overlapping active bookings on the same staff member or chair | `EXCLUDE USING gist` on (resource, time range) for active statuses (`bookings_no_overlap`) |
| Never more rooms sold than exist | Trigger `room_nights_capacity`: `units_booked ≤ resources.total_units`, raising `check_violation`. A `CHECK` can't read another table |
| A booking is either a slot or a stay, never both | `bookings_shape_check` |
| Units ≥ 1, totals ≥ 0, prices ≥ 0, duration > 0, weekday 1–7, `units_booked` ≥ 0 | `CHECK` constraints |
| One active queue ticket per customer per business | Partial unique index `queue_tickets_one_active_per_customer` |
| One open conversation per customer per channel | Partial unique index `conversations_one_open_per_channel` |
| One record per phone per business, unique refs, unique ticket numbers per day, unique notification dedupe keys, unique WhatsApp message ids | Unique indexes |
| Each WhatsApp number connected to only one business | Unique `tenant_integrations.wa_phone_number_id` |
| A business's plan must exist | Foreign key `tenants.plan → plans.code` (`ON UPDATE CASCADE`) |
| A customer or resource with bookings can't be deleted on its own, but deleting a business removes everything | Booking foreign keys are `ON DELETE NO ACTION` (checked at the end of the statement); tenant foreign keys cascade |

## Migrations

| Migration | Adds |
|---|---|
| `20261204120950_init` | The whole §4 model, plus refresh tokens, invites and leads, and every guarantee above |
| `20261204130614_backend_features` | Notification `processing` state, template settings, `refresh_tokens.tenant_id`, `conversations.last_staff_reply_at` |
| `20261204132844_booking_fk_no_action` | Booking foreign keys `RESTRICT` → `NO ACTION`, so deleting a business works |
| `20261204135221_platform_admin` | `plans` (with pilot, starter, growth and pro seeded), tenant suspension and notes, user `disabled_at` and `last_login_at`, plan foreign key |
| `20261204142148_wa_templates` | `wa_templates` |
| `20261204145333_whatsapp_embedded_signup_billing` | Embedded Signup and P3 Hub billing columns on `tenant_integrations`, plus an index on the WABA id |

**Workflow:**
1. Edit `schema.prisma`, then run `pnpm db:migrate` (it asks for a name).
2. For SQL Prisma can't express, use `prisma migrate dev --create-only`, edit the SQL, then migrate.
3. Production runs `prisma migrate deploy` inside `deploy.sh`.
4. CI fails if migrations and the schema drift apart.

## Money, time and ids

- Money is an integer in **kobo**. Display helpers are in `packages/shared/src/money.ts`.
- Instants are `timestamptz(3)`. Hotel dates are `date`. Business-local times (hours, check-in) are `HH:mm` strings, read in `tenants.timezone`.
- Ids are UUIDs. Booking references are `P3-XXXX` (no ambiguous characters).
