# P3 FrontDesk & LineSkip — Technical Documentation



## 1. Overview

P3 FrontDesk & LineSkip is one multi-tenant SaaS that gives hotels, shortlets, salons, spas, clinics and service SMEs a 24/7 AI front desk on their existing WhatsApp Business number, plus a public web link for booking and walk-in queues. It is built for P3 Consulting Ltd (P3 Hub). There is no hardware to install and little staff retraining.

**What a business gets**

- An AI receptionist on WhatsApp that answers FAQs, quotes real prices, checks real availability, and takes bookings. It understands text and voice notes.
- A public portal at `/b/[tenantSlug]` for booking and joining the walk-in queue from a phone.
- An admin dashboard for setup, a live inbox with human takeover, a booking calendar and a live queue board.
- Automatic reminders and queue alerts by WhatsApp template or SMS.

**Verticals.** One backend serves every business type. Each tenant's `vertical` setting changes which resources exist, which AI tools are switched on and which screens show:

| Vertical | What is booked | Unit of time | Queue |
| --- | --- | --- | --- |
| `hotel` (incl. shortlets) | Room categories with a unit count | Nights (check-in to check-out) | No |
| `salon` (incl. spas) | Services done by staff or chairs | Minutes (duration + buffer) | Optional walk-in queue |
| `clinic` | Consultation slots | Minutes | Optional |
| `general_sme` | Appointments or callbacks; FAQ and lead capture | Minutes | Optional |

**v1 scope.** WhatsApp and web channels, the four verticals above, Termii SMS, English replies that understand Pidgin and Hausa questions, and a single-VPS deployment.

**Out of v1.** Native mobile apps, Instagram and Facebook Messenger, POS or PMS integrations (e.g. hotel channel managers), online payments and deposits (to be added in a later version), and multi-currency.

**About this document.** The source spec was cut off partway through Section C (the AI receptionist). Everything after that point here — tool definitions, booking and queue rules, data model, API and roadmap — is a proposed design built to fit the parts that were given. Section 16 lists the decisions to confirm.

## 2. System architecture

The system is one NestJS API, one background worker and one Next.js app, sharing PostgreSQL and Redis on a single server. The API answers webhooks in milliseconds; anything slow (AI, transcription, messages) runs in the worker.

&#91;embedded content: system architecture · one VPS, 6 containers, 3 external services\]

The worker also sends every WhatsApp reply back out through the Meta Cloud API.

**How one WhatsApp message is handled**

1. Customer sends a text or voice note → Meta posts it to `/webhooks/whatsapp`.
2. API checks the signature, puts the event on the `whatsapp-inbound` queue, and returns `200`.
3. Worker finds the tenant, removes duplicates, saves the message, and transcribes audio if needed.
4. If the chat is in AI mode, the worker runs the AI agent, which calls tools that read and write Postgres.
5. Worker sends the reply through the Meta Cloud API and pushes the new messages to the dashboard over Socket.IO.

## 3. Tech stack and repository

Use a single TypeScript monorepo (pnpm workspaces + Turborepo) so the API, the web app and the shared types live and deploy together.

| Layer | Choice | Notes |
| --- | --- | --- |
| API | NestJS 10+, TypeScript | Modular: one Nest module per domain |
| ORM | Prisma | Chosen over TypeORM for typed queries and simple migrations; raw SQL allowed for locking |
| Database | PostgreSQL 16 | Row-level `tenant_id` isolation |
| Cache and queues | Redis 7 + BullMQ | Idempotency keys, rate limits, background jobs |
| Web | Next.js 15 (App Router), Tailwind, shadcn/ui | Dashboard and public portal in one app |
| Realtime | Socket.IO via a Nest gateway | Live inbox and queue board |
| AI | OpenAI-compatible Chat Completions + Whisper | Provider set by env vars |
| SMS | Termii | Queue alerts and reminders |
| Hosting | Docker Compose on one Ubuntu VPS, Nginx | Let's Encrypt TLS |

**Folder layout**

```
p3-frontdesk/
├─ apps/
│  ├─ api/                 # NestJS
│  │  ├─ src/
│  │  │  ├─ auth/          # login, JWT, guards, roles
│  │  │  ├─ tenants/       # tenant settings, onboarding
│  │  │  ├─ catalog/       # services, room categories, staff, hours
│  │  │  ├─ knowledge/     # FAQ / knowledge base
│  │  │  ├─ customers/
│  │  │  ├─ conversations/ # threads, messages, handoff
│  │  │  ├─ whatsapp/      # webhook, sender, media
│  │  │  ├─ ai/            # agent loop, prompts, tools, STT
│  │  │  ├─ bookings/      # availability + booking engine
│  │  │  ├─ queue/         # LineSkip walk-in queue
│  │  │  ├─ notifications/ # Termii, templates, reminders
│  │  │  ├─ realtime/      # Socket.IO gateway
│  │  │  └─ common/        # tenant context, filters, logging
│  │  └─ prisma/schema.prisma
│  └─ web/                 # Next.js
│     └─ app/
│        ├─ (auth)/login
│        ├─ dashboard/...
│        └─ b/[tenantSlug]/...
├─ packages/
│  ├─ shared/              # zod schemas, enums, DTO types
│  └─ config/              # eslint, tsconfig
├─ infra/
│  ├─ docker-compose.yml
│  ├─ nginx/
│  └─ scripts/backup.sh
└─ .env.example
```

**Environment variables**

| Variable | Used for |
| --- | --- |
| `DATABASE_URL` | Postgres connection |
| `REDIS_URL` | Redis connection |
| `JWT_SECRET`, `JWT_REFRESH_SECRET` | Admin login tokens |
| `ENCRYPTION_KEY` | 32-byte key for encrypting tenant secrets (AES-256-GCM) |
| `META_APP_SECRET` | Verifying `X-Hub-Signature-256` |
| `META_VERIFY_TOKEN` | Webhook verification handshake |
| `META_GRAPH_VERSION` | e.g. `v21.0` |
| `OPENAI_BASE_URL`, `OPENAI_API_KEY`, `LLM_MODEL`, `STT_MODEL` | AI and transcription |
| `TERMII_API_KEY`, `TERMII_SENDER_ID` | SMS |
| `APP_URL`, `API_URL` | Building links in messages |

Each tenant's own WhatsApp access token is stored encrypted in the database, not in env vars.

## 4. Data model

Every tenant-owned table has a non-null `tenant_id` and its indexes start with `tenant_id`. All IDs are UUIDs, all times are stored in UTC as `timestamptz`, and prices are stored as integer kobo (₦10,000 = `1000000`).

**Tenants and staff**

| Table | Key columns | Indexes and rules |
| --- | --- | --- |
| `tenants` | id, name, slug, vertical, timezone (default `Africa/Lagos`), currency (`NGN`), status, plan | `slug` unique |
| `tenant_settings` | tenant\_id, business\_hours (JSON), address, handoff\_keywords, ai\_tone, queue\_enabled, booking\_lead\_time\_min, cancellation\_policy\_text | one row per tenant |
| `tenant_integrations` | tenant\_id, wa\_phone\_number\_id, wa\_waba\_id, wa\_access\_token\_enc, wa\_display\_phone, termii\_sender\_id | `wa_phone_number_id` unique — this is how webhooks find the tenant |
| `users` | id, email, password\_hash, name, phone | `email` unique |
| `memberships` | user\_id, tenant\_id, role (`owner`, `manager`, `staff`) | unique `[tenant_id, user_id]` |

**Catalog**

| Table | Key columns | Indexes and rules |
| --- | --- | --- |
| `resources` | tenant\_id, type (`room_category`, `staff`, `chair`, `consult_slot`), name, description, total\_units (rooms only), capacity, is\_active, photos (JSON) | `[tenant_id, type]` |
| `services` | tenant\_id, name, description, price\_kobo, duration\_minutes, buffer\_minutes, is\_active, category | `[tenant_id, is_active]` |
| `resource_services` | tenant\_id, resource\_id, service\_id | which stylist does which service |
| `rate_plans` | tenant\_id, resource\_id, name, nightly\_price\_kobo, valid\_from, valid\_to, weekdays | hotel prices, incl. weekend or seasonal rates |
| `availability_rules` | tenant\_id, resource\_id, weekday, start\_time, end\_time | working hours per staff |
| `blackouts` | tenant\_id, resource\_id (nullable), starts\_at, ends\_at, reason | holidays, staff leave, rooms out of service |
| `kb_articles` | tenant\_id, title, body, tags, is\_active, embedding (optional, pgvector) | FAQ for the AI |

**Customers and conversations**

| Table | Key columns | Indexes and rules |
| --- | --- | --- |
| `customers` | tenant\_id, phone\_e164, name, email, notes, opt\_in\_sms, opt\_in\_marketing | unique `[tenant_id, phone_e164]` |
| `conversations` | tenant\_id, customer\_id, channel (`whatsapp`, `web`), mode (`AI`, `HUMAN`), assigned\_user\_id, last\_customer\_message\_at, last\_message\_at, status (`open`, `closed`) | `[tenant_id, last_message_at]`, `[tenant_id, mode]` |
| `messages` | tenant\_id, conversation\_id, direction (`in`, `out`), sender (`customer`, `ai`, `staff`, `system`), type (`text`, `audio`, `interactive`, `template`), body, transcript, wa\_message\_id, status (`sent`, `delivered`, `read`, `failed`), tool\_calls (JSON) | unique `wa_message_id`; `[tenant_id, conversation_id, created_at]` |
| `processed_events` | source (`whatsapp`), event\_key, processed\_at | unique `[source, event_key]` — the DB side of idempotency |

**Bookings and queue**

| Table | Key columns | Indexes and rules |
| --- | --- | --- |
| `bookings` | tenant\_id, ref\_code (e.g. `P3-7K2Q`), customer\_id, resource\_id, service\_id, starts\_at, ends\_at, check\_in\_date, check\_out\_date, units, guests, status, total\_kobo (quoted price), source (`whatsapp`, `web`, `staff`), notes | `[tenant_id, resource_id, starts_at]`; unique `[tenant_id, ref_code]` |
| `room_nights` | tenant\_id, resource\_id, date, units\_booked | unique `[tenant_id, resource_id, date]`; check `units_booked <= total_units` |
| `queue_tickets` | tenant\_id, service\_id, customer\_id, ticket\_no, status, position\_hint, joined\_at, called\_at, served\_at, channel, sms\_alert\_sent | `[tenant_id, status, joined_at]`; unique `[tenant_id, queue_date, ticket_no]` |
| `notifications` | tenant\_id, customer\_id, channel (`whatsapp_template`, `whatsapp_text`, `sms`), template\_name, payload, status, scheduled\_for, sent\_at, error | `[status, scheduled_for]` |
| `audit_logs` | tenant\_id, actor\_user\_id, action, entity, entity\_id, diff (JSON) | `[tenant_id, created_at]` |

**Booking statuses:** `CONFIRMED` → `CHECKED_IN` / `COMPLETED`, with exits to `CANCELLED` and `NO_SHOW`. A booking is confirmed as soon as it is created.

**Salon double-booking guard.** Use a Postgres exclusion constraint so two active bookings can never overlap on the same staff member or chair:

```sql
CREATE EXTENSION IF NOT EXISTS btree_gist;
ALTER TABLE bookings ADD CONSTRAINT no_overlap
  EXCLUDE USING gist (
    tenant_id WITH =, resource_id WITH =,
    tstzrange(starts_at, ends_at) WITH &&
  ) WHERE (status IN ('CONFIRMED','CHECKED_IN') AND check_in_date IS NULL);
```

`ends_at` includes the buffer time, so cleanup time is protected too.

## 5. Multi-tenancy, auth and roles

The tenant is always resolved by the server from a trusted source, never from a value the client sends in the body. Every query then runs inside that tenant.

**How the tenant is found on each route type**

| Route type | Example | Tenant comes from |
| --- | --- | --- |
| Admin API | `/api/admin/*` | JWT claim `tid`, checked against `memberships` |
| Public portal API | `/api/public/:tenantSlug/*` | `tenantSlug` → `tenants.slug` |
| WhatsApp webhook | `/webhooks/whatsapp` | `entry[].changes[].value.metadata.phone_number_id` → `tenant_integrations` |
| Background jobs | BullMQ workers | `tenantId` stored in the job data |

**Enforcement, in three layers**

1. A `TenantContext` (Node `AsyncLocalStorage`) is set by a guard or at the start of each job.
2. A Prisma client extension adds `where: { tenantId }` to every query on tenant-owned models and sets it on every create. Code cannot forget it.
3. Optional but recommended later: Postgres Row-Level Security with `SET app.tenant_id` per transaction as a safety net.

Add an automated test that creates two tenants and checks that every admin endpoint returns nothing from the other tenant.

**Auth.** Email + password (argon2id hashes). Access token: JWT, 15 minutes. Refresh token: 30 days, httpOnly secure cookie, rotated on each use and stored hashed so it can be revoked. A user with several businesses picks one after login, which issues a token for that tenant.

**Roles**

| Permission | Owner | Manager | Staff |
| --- | --- | --- | --- |
| Integrations, delete tenant | Yes | No | No |
| Services, rooms, prices, knowledge base | Yes | Yes | No |
| Invite users | Yes | Yes (staff only) | No |
| Bookings: create, edit, cancel | Yes | Yes | Yes |
| Inbox: reply, take over, hand back | Yes | Yes | Yes |
| Queue board: call, serve, skip | Yes | Yes | Yes |
| Reports and exports | Yes | Yes | No |

A platform super-admin role (P3 Hub staff) sits outside tenants, for onboarding support and suspending accounts. Every super-admin action is written to `audit_logs`.

## 6. WhatsApp pipeline

The webhook does only three things — verify, enqueue, return `200` — and all real work happens in a BullMQ worker. This keeps the response fast so Meta does not retry.

**6.1 Verification (`GET /webhooks/whatsapp`)**

If `hub.mode === 'subscribe'` and `hub.verify_token === META_VERIFY_TOKEN`, return `hub.challenge` as plain text with `200`. Otherwise return `403`.

**6.2 Receiving (`POST /webhooks/whatsapp`)**

1. Read the **raw** body. In NestJS create the app with `rawBody: true` so `req.rawBody` is available; a JSON-parsed body will not match the signature.
2. Compute `sha256=` + HMAC-SHA256(rawBody, `META_APP_SECRET`) and compare to `X-Hub-Signature-256` with `crypto.timingSafeEqual`. Mismatch → `401`, log it, stop.
3. Add the whole payload to the `whatsapp-inbound` queue with `jobId` = the first message or status ID (BullMQ ignores a second job with the same ID).
4. Return `200 OK` straight away.

```ts
@Post()
@HttpCode(200)
async receive(@Req() req: RawBodyRequest<Request>, @Headers('x-hub-signature-256') sig: string) {
  const expected = 'sha256=' + createHmac('sha256', this.cfg.metaAppSecret).update(req.rawBody!).digest('hex');
  const ok = sig && sig.length === expected.length && timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
  if (!ok) throw new UnauthorizedException();
  await this.inbound.add('event', req.body, { jobId: firstEventId(req.body), removeOnComplete: 1000, attempts: 5, backoff: { type: 'exponential', delay: 2000 } });
  return 'OK';
}
```

**6.3 Worker steps (per message)**

1. **Find the tenant** from `metadata.phone_number_id`. Unknown number → log and drop.
2. **Idempotency.** `SET wa:msg:{message.id} 1 NX EX 86400` in Redis. If it returns `null`, the message was already handled → stop. Also insert into `processed_events`; a unique-key clash also means stop. Redis is the fast check, the database is the permanent one.
3. **Status updates** (`statuses[]`: sent, delivered, read, failed) → update `messages.status` and stop.
4. **Upsert the customer** by phone number and the open conversation. Set `last_customer_message_at = now()`.
5. **Normalise the message** into text:
   - `text` → `text.body`
   - `interactive` → the button or list reply ID and title (e.g. `slot:2026-12-05T10:00`)
   - `audio` → voice-note flow below
   - images, stickers, location → save and reply that only text and voice are understood for now
6. **Save** the inbound message and push it to the dashboard over Socket.IO.
7. **Check mode.** If `conversation.mode === 'HUMAN'`, stop here; staff will reply from the inbox.
8. **Check handoff triggers** (6.6). If one matches, switch to `HUMAN` and stop.
9. **Lock the conversation** (`SET lock:conv:{id} NX PX 30000`) so two fast messages from one customer are answered in order, then run the AI agent (Section 7).
10. **Send** the reply through the outbound sender and save it.

**6.4 Voice notes**

1. Take `audio.id` from the message.
2. `GET https://graph.facebook.com/{version}/{media-id}` with the tenant's bearer token → returns a short-lived `url`.
3. `GET` that `url` with the same bearer token → OGG/Opus bytes.
4. Send the file to the Whisper endpoint (`/audio/transcriptions`, `file` as `voice.ogg`). Whisper accepts OGG directly, so no ffmpeg conversion is needed.
5. Save the transcript on the message, show it in the inbox under a play button, and pass it to the agent.
6. Empty or failed transcript → reply: "Sorry, I couldn't hear that voice note clearly. Please type your message or send it again." Limit voice notes to about 3 minutes.

Do not keep audio files longer than needed; delete them after 30 days.

**6.5 Outbound sending and the 24-hour window**

All outbound messages go through one `WhatsAppSender` service with this rule:

| Situation | What is sent |
| --- | --- |
| Within 24 h of `last_customer_message_at` | Free-form text, reply buttons (max 3) or list messages (max 10 rows) |
| Outside 24 h, approved template exists | The pre-approved template with variables |
| Outside 24 h, no template or template fails | Termii SMS, if the customer has not opted out |

Templates needed per tenant (category `UTILITY`): `booking_confirmed`, `booking_reminder`, `queue_almost_your_turn`, `queue_called`, `booking_cancelled`. They must be submitted and approved in Meta Business Manager before going live, which can take from minutes to a few days.

The sender also handles Meta rate limits and errors by retrying through a `whatsapp-outbound` queue with exponential back-off.

**6.6 Human handoff**

A conversation switches to `mode = 'HUMAN'` when any of these happen:

- The customer asks for a person ("manager", "human", "speak to someone", "oga", or the tenant's own keywords).
- The AI calls the `escalate_to_human` tool (complaint, angry tone, refund, medical emergency, or a question it cannot answer from tenant data).
- A staff member clicks **Take Over Chat**.

On switch: send the customer "I'm connecting you with a member of our team. They'll reply shortly." Then alert staff by dashboard sound and badge, and send a WhatsApp or SMS alert to the owner's phone. The chat returns to `AI` when staff click **Hand back to AI**, or automatically after 12 hours with no staff reply (configurable).

## 7. AI receptionist

The model never states a price, time slot or room count from its own knowledge; it must call a tool that reads the tenant's database, and the server checks every booking again before saving it. This is how "zero hallucinated prices or availability" is enforced in code, not just in the prompt.

**7.1 System prompt (template)**

Built fresh for each turn from tenant data:

```
You are the front desk assistant for {{business_name}}, a {{vertical}} in {{city}}.
Today is {{weekday}}, {{date}}, {{time}} (Africa/Lagos).
Opening hours: {{hours_summary}}.

Rules:
- Reply in short, friendly, natural Nigerian English. Max 3 short sentences unless listing options.
- You understand Nigerian Pidgin and Hausa. Reply in English, or in simple Pidgin if the customer writes only in Pidgin.
- NEVER state a price, availability, room count, policy or address unless it came from a tool result in this conversation.
- To check prices or services: call list_services / list_room_types.
- To check free times or rooms: call check_availability. Never guess.
- Before creating a booking, repeat back the service/room, date, time, and price, and get a clear "yes".
- If you do not know, say so and offer to connect them to the team (escalate_to_human).
- Escalate at once for complaints, refunds, angry customers, emergencies, or if asked for a human.
- Do not discuss anything unrelated to {{business_name}}.

Customer: {{customer_name or "unknown"}}, phone {{masked_phone}}. Upcoming bookings: {{summary}}.
```

**7.2 Tools**

Only the tools for the tenant's vertical are sent to the model. Arguments are validated with zod before running; a bad argument returns an error message to the model instead of crashing.

| Tool | Verticals | Arguments | Returns |
| --- | --- | --- | --- |
| `get_business_info` | all | `topic` (hours, address, parking, policies) | Text from tenant settings |
| `search_knowledge_base` | all | `query` | Top 3 matching FAQ articles |
| `list_services` | salon, clinic, sme | `category?` | Name, price, duration |
| `list_room_types` | hotel | — | Name, description, nightly price, max guests |
| `check_availability` | all | salon: `service_id`, `date`, `staff_id?` · hotel: `room_type_id`, `check_in`, `check_out`, `guests` | Up to 6 free slots, or rooms left + total price |
| `create_booking` | all | slot or dates, `customer_name`, `notes?` | Booking ref, status `CONFIRMED`, price |
| `get_my_bookings` | all | — | This customer's upcoming bookings |
| `cancel_booking` | all | `booking_ref`, `reason?` | Result + policy note |
| `reschedule_booking` | all | `booking_ref`, new slot or dates | New booking details |
| `join_queue` | where queue is on | `service_id?`, `name` | Ticket number, people ahead, estimated wait |
| `get_queue_status` | where queue is on | — | Position and estimated wait |
| `capture_lead` | clinic, sme | `name`, `need`, `preferred_time?` | Lead saved, staff notified |
| `escalate_to_human` | all | `reason` | Mode set to `HUMAN` |

Tools that change data (`create_booking`, `cancel_booking`, `reschedule_booking`, `join_queue`) only ever act for the customer in the current conversation. The customer ID comes from the server, never from the model's arguments.

**7.3 Agent loop**

1. Load the last 20 messages of the conversation (older history summarised into one line).
2. Call Chat Completions with the system prompt, history, tool list and `tool_choice: 'auto'`, `temperature: 0.3`.
3. If the reply has `tool_calls`, run each one, add results as `tool` messages, and call again.
4. Stop after 5 tool rounds; if still not done, apologise and escalate.
5. Run the output check (7.4) and send.
6. Turn slot lists into WhatsApp reply buttons or a list message, so customers can tap instead of typing.

Timeout: 25 seconds for the whole turn. On LLM failure, retry once, then send a fallback: "Sorry, I'm having a little trouble right now. A team member will get back to you shortly." and alert staff.

**7.4 Guardrails**

- **Price check.** Scan the final reply for money amounts (₦, NGN, naira, "k"). Each amount must appear in a tool result from this turn or earlier in the conversation. If not, regenerate once with a correction note; if it fails again, send a safe reply and escalate.
- **Booking check.** `create_booking` re-checks availability and price inside a database transaction. The model's numbers are never trusted.
- **Prompt injection.** Customer text is always a `user` message, never mixed into the system prompt. Tools cannot reach another customer or tenant.
- **Privacy.** Phone numbers are masked in the prompt; no other customer's details are ever in context.
- **Logging.** Store every tool call and result on the message (`tool_calls` JSON) so staff can see why the AI said something.

**7.5 Testing the AI**

Keep a set of 50+ scripted test chats per vertical (English, Pidgin, mixed, voice transcripts) with expected tool calls. Run them on every prompt or model change and fail the build if any reply mentions a price not returned by a tool.

## 8. Booking engine

One `BookingsService` serves WhatsApp, the web portal and staff, so the rules are identical on every channel. A booking is **confirmed** as soon as it is created; no payment is taken in this version.

**8.1 Hotels and shortlets (nightly inventory)**

A stay from check-in to check-out uses one unit on each night in between (check-out day is not counted). A 3-night stay from 5 to 8 December uses the nights of 5, 6 and 7 December.

Availability for room type R, dates \[in, out):

```
rooms_left = total_units(R) − max over each night d of units_booked(R, d)
```

Creating a booking, inside one transaction:

1. For each night, `INSERT ... ON CONFLICT (tenant_id, resource_id, date) DO UPDATE SET units_booked = room_nights.units_booked + :units`.
2. The check constraint `units_booked <= total_units` makes the insert fail if a room ran out in the meantime → roll back and tell the customer it was just taken.
3. Insert the booking with status `CONFIRMED`.
4. Price = sum of each night's rate from `rate_plans` (weekend and seasonal rates apply per night) × units.

Cancelling a booking runs the same step in reverse (subtract units). Default rules: check-in 14:00, check-out 12:00, both set per tenant.

**8.2 Salons, spas and clinics (time slots)**

For a service S on date D:

1. Find staff or chairs who can do S (`resource_services`).
2. For each, take working hours from `availability_rules`, minus `blackouts`, minus existing active bookings.
3. Walk the free time in 15-minute steps; a slot fits if `duration + buffer` fits before the next busy block.
4. Drop slots earlier than `now + booking_lead_time_min` (default 60 minutes).
5. Return up to 6 slots, spread across the day. If the customer named no stylist, pick the least-busy one.

Creating the booking is a plain insert. The exclusion constraint from Section 4 rejects it if someone else took the slot a second earlier.

**8.3 Changes, cancellations and no-shows**

- Reschedule = create the new booking first, then cancel the old one, in one transaction.
- Cancellation policy text comes from tenant settings and is shown before confirming.
- Staff can mark `NO_SHOW` from the calendar 30 minutes after the start time (configurable).

**8.4 Time zones and dates**

Store UTC, show tenant local time (`Africa/Lagos` by default). Use `date-fns-tz` for every conversion. Hotel nights are stored as plain `date` values, never timestamps, to avoid midnight shifting bugs.

## 9. LineSkip walk-in queue

Customers join a digital line from WhatsApp, the web link or a QR code at the door, then wait anywhere and get a message when it is nearly their turn. Staff run the line from one screen.

**9.1 Ticket states**

| From | Action | To | Who |
| --- | --- | --- | --- |
| — | Join | `WAITING` | Customer or staff |
| `WAITING` | Call next | `CALLED` | Staff |
| `CALLED` | Start service | `SERVING` | Staff |
| `SERVING` | Finish | `DONE` | Staff |
| `CALLED` | No answer after grace period (default 5 min) | `NO_SHOW` | System or staff |
| `WAITING` | Leave the line | `CANCELLED` | Customer or staff |
| `NO_SHOW` | Re-queue (once) | `WAITING` at the back | Staff |

Ticket numbers reset each day per tenant (`A001`, `A002` …). Positions are worked out live from `joined_at` among `WAITING` tickets, so nobody has to renumber the line.

**9.2 Estimated wait**

```
wait_minutes = ceil( people_ahead × avg_service_minutes / active_servers )
```

`avg_service_minutes` is the rolling average of the last 20 finished tickets for that service (falls back to the service's `duration_minutes`). `active_servers` = staff marked as on duty. Always show the estimate as a range (e.g. "about 20–30 minutes"), never as a promise.

**9.3 Alerts**

- On join: ticket number, people ahead, estimated wait, and a link to `/b/{slug}/q/{ticketId}` for live status.
- When 3 people are ahead (configurable): "Almost your turn at {{business}}! Please start heading back."
- When called: "It's your turn! Please come to the front desk now."
- Each alert goes on WhatsApp if the 24-hour window is open, else the approved template, else Termii SMS. `sms_alert_sent` stops duplicates.

**9.4 Controls and limits**

- Opening and closing times for the queue, separate from booking hours; joining is blocked when closed.
- Daily cap on tickets (e.g. 60) and "pause queue" for busy times.
- One active ticket per phone number per tenant.
- Booked appointments take priority: the board shows upcoming bookings in the next 30 minutes so staff can fit walk-ins around them.
- Every change is pushed to the dashboard and the customer's status page over Socket.IO (room `tenant:{id}:queue`).

## 10. Notifications and background jobs

Customers get confirmations, reminders and queue alerts by WhatsApp or SMS, and all slow work runs in background queues so the API stays fast.

**10.1 Termii SMS**

Send with `POST {TERMII_BASE_URL}/api/sms/send` and body `{ api_key, to, from, sms, type: 'plain', channel }`. Use the `dnd` channel for transactional messages so they reach numbers on Do-Not-Disturb. Register a sender ID (e.g. `P3Hub` or the business's own name) in Termii before going live; approval takes a few days. Keep SMS under 160 characters to stay at one unit.

**10.2 Message types**

| Event | Default timing | Channel order |
| --- | --- | --- |
| Booking confirmed | Immediately | WhatsApp text → template → SMS |
| Reminder | 24 h and 2 h before (hotel: day before check-in) | Template → SMS |
| Queue: almost your turn / called | Live | Text → template → SMS |
| Staff alert (handoff, new booking) | Immediately | Dashboard + WhatsApp or SMS to owner |

No reminders between 21:00 and 07:00 tenant time; they are moved to 07:00.

**10.3 Background queues (BullMQ)**

| Queue | Job | Retries |
| --- | --- | --- |
| `whatsapp-inbound` | Process a webhook event | 5, exponential |
| `whatsapp-outbound` | Send a message | 5, exponential |
| `stt` | Download and transcribe a voice note | 3 |
| `reminders` | Send scheduled reminders (repeatable, every minute) | 3 |
| `queue-alerts` | Queue notifications | 3 |
| `maintenance` | Daily: reset ticket numbers, delete old audio | 1 |

Failed jobs stay in a failed list visible on a Bull Board admin page (`/admin/queues`, super-admin only).

## 11. Frontend

One Next.js app holds both the staff dashboard and the public portal. The dashboard is built for a laptop or tablet at the front desk; the portal is built mobile-first, because most customers arrive from a WhatsApp link on their phone.

**11.1 Admin dashboard (`/dashboard`)**

| Page | Route | What it does |
| --- | --- | --- |
| Onboarding wizard | `/dashboard/onboarding` | 5 steps: business details and vertical → hours → services or rooms → FAQ → connect WhatsApp. Shows a progress bar and a "Test your assistant" chat at the end |
| Home | `/dashboard` | Today's bookings, queue length, chats waiting for staff |
| Inbox | `/dashboard/inbox` | Chat list (AI / needs human / closed), message thread with voice-note transcripts, **Take Over Chat** / **Hand back to AI**, quick replies, customer panel with past bookings |
| Calendar | `/dashboard/calendar` | Day and week view by staff or room type; drag to reschedule; create a booking by hand; hotel view as a room-type × night grid |
| Queue board | `/dashboard/queue` | Waiting / Called / Serving columns, big **Call next** button, add walk-in, pause queue. A full-screen TV view at `/dashboard/queue/display` |
| Services or rooms | `/dashboard/catalog` | Add or edit services, prices, durations, room types, units, rates |
| Staff and hours | `/dashboard/staff` | Team members, working hours, days off, which services each person does |
| Knowledge base | `/dashboard/knowledge` | FAQ articles; a "Try a question" box shows what the AI would answer |
| Customers | `/dashboard/customers` | Search, history, notes, opt-out flags, CSV export |
| Settings | `/dashboard/settings` | Business profile, cancellation policy, AI tone, handoff keywords, integrations, team and roles |

**11.2 Public portal (`/b/[tenantSlug]`)**

| Page | Route | What it does |
| --- | --- | --- |
| Business home | `/b/{slug}` | Logo, address, hours, "Book now", "Join the queue", "Chat on WhatsApp" (wa.me link) |
| Catalog | `/b/{slug}/services` | Services or room types with real prices and photos |
| Book | `/b/{slug}/book` | Pick service → date → time (or room → dates → guests) → name and phone → confirm |
| Booking status | `/b/{slug}/booking/{ref}?t={token}` | Details, add to calendar, cancel or reschedule |
| Join queue | `/b/{slug}/queue` | Name, phone, service → ticket |
| Queue status | `/b/{slug}/q/{ticketId}?t={token}` | Big ticket number, people ahead, estimated wait, live updates, leave queue |

Booking and ticket pages are opened with a signed random token so nobody can guess another customer's link. The phone number on web bookings is confirmed with a one-time code sent by WhatsApp or SMS before a booking is created, to stop fake bookings.

**11.3 UI notes**

- Use Server Components for read-only pages and TanStack Query for live dashboard data.
- Use `react-hook-form` + the shared zod schemas so the browser and API validate the same way.
- Show all prices with ₦ and thousands separators (₦25,000).
- Keep portal pages light (under about 200 KB of JavaScript) for slow mobile networks.
- Each tenant can set a logo and brand colour that the portal uses.

## 12. API reference

All routes sit under `/api`, return JSON, and use cursor pagination (`?cursor=&limit=`). Errors use one shape: `{ "error": { "code": "SLOT_TAKEN", "message": "..." } }`. Generate OpenAPI docs with `@nestjs/swagger` at `/api/docs`.

**Webhooks (no auth; signature checked)**

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/webhooks/whatsapp` | Meta verification |
| POST | `/webhooks/whatsapp` | Inbound messages and statuses |

**Auth**

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/register` | Create user + first tenant |
| POST | `/api/auth/login` | Email + password → tokens |
| POST | `/api/auth/refresh` | Rotate refresh token |
| POST | `/api/auth/logout` | Revoke refresh token |
| POST | `/api/auth/switch-tenant` | Token for another business |
| POST | `/api/auth/invite/accept` | Join a tenant from an invite |

**Admin (JWT, tenant from token)**

| Method | Path | Purpose |
| --- | --- | --- |
| GET, PATCH | `/api/admin/tenant` | Business profile and settings |
| PUT | `/api/admin/integrations/whatsapp` | Save phone number ID, WABA ID, token; test send |
| GET, POST, PATCH, DELETE | `/api/admin/services[/:id]` | Services |
| GET, POST, PATCH, DELETE | `/api/admin/resources[/:id]` | Staff, chairs, room types |
| GET, PUT | `/api/admin/resources/:id/hours` | Working hours |
| GET, POST, DELETE | `/api/admin/blackouts[/:id]` | Closures and leave |
| GET, POST, PATCH, DELETE | `/api/admin/rate-plans[/:id]` | Hotel rates |
| GET, POST, PATCH, DELETE | `/api/admin/kb[/:id]` | Knowledge base |
| POST | `/api/admin/kb/test` | Preview AI answer |
| GET | `/api/admin/conversations` | Inbox list (`?mode=HUMAN`) |
| GET | `/api/admin/conversations/:id/messages` | Thread |
| POST | `/api/admin/conversations/:id/messages` | Staff reply |
| POST | `/api/admin/conversations/:id/takeover` | Switch to `HUMAN` |
| POST | `/api/admin/conversations/:id/release` | Switch to `AI` |
| GET | `/api/admin/availability` | Same engine the AI uses |
| GET, POST | `/api/admin/bookings` | List by date range; create |
| PATCH | `/api/admin/bookings/:id` | Reschedule, status change, notes |
| GET | `/api/admin/queue` | Today's tickets |
| POST | `/api/admin/queue` | Add walk-in |
| POST | `/api/admin/queue/:id/{call,serve,done,no-show,cancel}` | Move a ticket |
| PATCH | `/api/admin/queue/settings` | Open, close, pause, caps |
| GET | `/api/admin/customers[/:id]` | Customers |
| GET, POST, DELETE | `/api/admin/team[/:id]` | Members and invites |
| GET | `/api/admin/reports/summary` | Bookings, AI vs human chats, queue times |

**Public (`/api/public/:slug`, rate-limited per IP and phone)**

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/` | Business profile |
| GET | `/services` or `/rooms` | Catalog |
| GET | `/availability` | Free slots or rooms |
| POST | `/otp/send`, `/otp/verify` | Phone check |
| POST | `/bookings` | Create booking |
| GET, POST | `/bookings/:ref?t=` and `/bookings/:ref/cancel` | View and cancel |
| POST | `/queue` | Join queue |
| GET, DELETE | `/queue/:ticketId?t=` | Status; leave |

**Realtime (Socket.IO, namespace `/rt`)**

Rooms: `tenant:{id}:inbox`, `tenant:{id}:queue`, `tenant:{id}:bookings`, `ticket:{id}`. Events: `message.created`, `conversation.updated`, `booking.updated`, `queue.updated`. Staff sockets authenticate with the JWT; customer ticket sockets with the ticket token.

## 13. Security, privacy and monitoring

The platform holds customer phone numbers, chats and booking records for many businesses, so a leak between tenants is the worst failure to prevent. The rules below are the minimum for launch.

**Security checklist**

- [ ] Tenant scoping enforced by the Prisma extension, with the cross-tenant test suite in CI.
- [ ] WhatsApp webhook signatures checked on raw bodies (HMAC SHA-256).
- [ ] Tenant secrets (WhatsApp tokens) encrypted with AES-256-GCM; never returned by the API after saving.
- [ ] Rate limits with `@nestjs/throttler` + Redis: login 5/min per IP, OTP 3 per 10 min per phone, public booking 10/min per IP.
- [ ] Helmet headers, strict CORS (dashboard and portal origins only), httpOnly + Secure + SameSite cookies.
- [ ] Input validated with zod or class-validator on every route; Prisma parameterises all queries.
- [ ] Only Nginx ports 80 and 443 open; Postgres and Redis on the internal Docker network only; SSH by key, no root login, `ufw` + `fail2ban`.
- [ ] Dependencies scanned (`pnpm audit`, Dependabot or Renovate).

**Privacy (Nigeria Data Protection Act 2023)**

- Each business is the data controller for its customers; P3 Hub is the processor. Put this in the terms of service and a data processing agreement.
- Publish a privacy notice and link it in the first WhatsApp reply and on the portal.
- Collect only what is needed: name, phone, booking details.
- Honour opt-outs: "STOP" on WhatsApp or SMS sets `opt_in_sms = false` and stops reminders.
- Retention defaults: voice files 30 days, chat history 12 months, bookings 6 years. Owners can export or delete a customer's data on request.
- Customer messages are sent to the LLM and STT provider. Choose a provider with a no-training data policy and name it in the privacy notice.

**Monitoring**

| What | Tool |
| --- | --- |
| Logs (JSON, with `tenantId` and `requestId`) | `pino` → Docker logs; optional Grafana Loki |
| Errors | Sentry (API and web) |
| Uptime | UptimeRobot or Better Stack on `/api/health` |
| Queue health | Bull Board; alert if failed jobs > 20 in 10 min |
| AI cost and quality | Log tokens per tenant per day; weekly review of escalations and corrected answers |

`/api/health` checks Postgres, Redis and queue workers and returns `200` only when all three are up.

## 14. Deployment

Everything runs on one Ubuntu 24.04 VPS with Docker Compose. Start with 4 vCPU, 8 GB RAM and 80 GB SSD, which is comfortable for the first 50–100 businesses because the heavy AI and speech work happens at the providers.

**Services**

| Service | Image | Exposed |
| --- | --- | --- |
| `nginx` | `nginx:stable` + certbot | 80, 443 (public) |
| `api` | built from `apps/api` | 3001 (internal) |
| `worker` | same image as `api`, started with `node dist/worker.js` | none |
| `web` | built from `apps/web` (Next.js standalone output) | 3000 (internal) |
| `postgres` | `postgres:16` | internal only, volume `pgdata` |
| `redis` | `redis:7` with `appendonly yes` | internal only, volume `redisdata` |

Running the queue workers in a separate `worker` container means a burst of WhatsApp traffic or slow AI calls never slows down the API or the webhooks.

**docker-compose.yml (outline)**

```yaml
services:
  postgres:
    image: postgres:16
    env_file: .env
    volumes: [pgdata:/var/lib/postgresql/data]
    healthcheck: { test: ["CMD", "pg_isready"], interval: 10s }
  redis:
    image: redis:7
    command: ["redis-server", "--appendonly", "yes"]
    volumes: [redisdata:/data]
  api:
    build: { context: ., dockerfile: apps/api/Dockerfile }
    env_file: .env
    depends_on: { postgres: { condition: service_healthy }, redis: { condition: service_started } }
  worker:
    build: { context: ., dockerfile: apps/api/Dockerfile }
    command: ["node", "dist/worker.js"]
    env_file: .env
    depends_on: [api]
  web:
    build: { context: ., dockerfile: apps/web/Dockerfile }
    env_file: .env
  nginx:
    image: nginx:stable
    ports: ["80:80", "443:443"]
    volumes: [./infra/nginx:/etc/nginx/conf.d, certs:/etc/letsencrypt]
    depends_on: [api, web]
volumes: { pgdata: {}, redisdata: {}, certs: {} }
```

**Nginx routing.** `app.p3hub.ng` → `web`; `api.p3hub.ng/api`, `/webhooks` and `/socket.io` → `api` (with WebSocket upgrade headers). Set `client_max_body_size 10m`. Domain names here are examples.

**Release steps**

1. Push to `main`; GitHub Actions runs lint, tests and the cross-tenant suite.
2. Build images and push them to GitHub Container Registry.
3. On the VPS: `docker compose pull && docker compose run --rm api npx prisma migrate deploy && docker compose up -d`.
4. Check `/api/health`; roll back by redeploying the previous image tag.

**Backups**

- Nightly `pg_dump` (compressed, encrypted) uploaded to off-site storage such as Backblaze B2 or Cloudflare R2; keep 14 daily and 8 weekly copies.
- Test a restore into a fresh database once a month.
- Back up `.env` and Nginx configs separately in a password manager or secrets vault.

**When to grow.** Move Postgres to a managed database or a second server, then run more `worker` containers, when CPU stays above 70% or the inbound queue waits more than 5 seconds.

## 15. Build roadmap

Build in six phases over about 14 weeks for one full-time developer, and finish each phase with something you can demo. The booking engine comes before the AI on purpose: the AI only calls tools, so the tools must work first. Week counts are estimates.

&#91;embedded content: build roadmap · 6 phases, 14 weeks\]

Phase 2 is highlighted because it carries the most risk: Meta app setup, real-phone testing and AI quality tuning. Each phase below ends with a gate to pass before moving on.

**Phase 0 — Foundations (weeks 1–2)**

- [ ] Create the monorepo (pnpm, Turborepo, `apps/api`, `apps/web`, `packages/shared`).
- [ ] Docker Compose for Postgres and Redis on your laptop.
- [ ] Prisma schema for tenants, users, memberships; first migration.
- [ ] Auth: register, login, refresh, roles guard.
- [ ] Tenant context + Prisma tenant extension + cross-tenant test.
- [ ] Next.js login page and an empty dashboard layout.
- [ ] GitHub Actions: lint, type-check, tests.

*Gate: two test businesses can log in and never see each other's data.*

**Phase 1 — Catalog and booking engine (weeks 3–5)**

- [ ] Services, resources, hours, blackouts, rate plans: API + dashboard pages.
- [ ] Salon availability algorithm + exclusion constraint.
- [ ] Hotel `room_nights` inventory + nightly pricing.
- [ ] Bookings API with `double-booking checks`.
- [ ] Dashboard calendar (day/week, room grid).
- [ ] Unit tests for overlapping bookings and last-room races.

*Gate: 20 parallel requests for the last room produce exactly one booking.*

**Phase 2 — WhatsApp and AI receptionist (weeks 6–8)**

- [ ] Meta developer app, test number, webhook verify + signature check.
- [ ] `whatsapp-inbound` worker, idempotency, conversations and messages.
- [ ] Outbound sender with the 24-hour rule.
- [ ] Voice notes: media download + Whisper.
- [ ] Agent loop, system prompt, all tools, price guardrail.
- [ ] Inbox page with live updates, Take Over / Hand back.
- [ ] 50 scripted test chats per vertical.

*Gate: a real phone can book a salon slot and a hotel room by text and by voice note, with no invented prices in the test set.*

**Phase 3 — Notifications (weeks 9–10)**

- [ ] Termii SMS sender and sender ID registration.
- [ ] WhatsApp templates submitted for approval.
- [ ] Reminder scheduler with quiet hours.
- [ ] Owner alerts for handoffs and new bookings.

*Gate: a reminder arrives by template outside the 24-hour window, and by SMS when the template fails.*

**Phase 4 — Queue and public portal (weeks 11–12)**

- [ ] Queue tickets, wait estimate, alerts, queue board + TV view.
- [ ] Public portal: home, catalog, booking flow with OTP, booking status, queue join and status.
- [ ] Onboarding wizard and knowledge base page.

*Gate: a customer can join the queue from a QR code and receive the "almost your turn" alert.*

**Phase 5 — Pilot and hardening (weeks 13–14)**

- [ ] VPS setup, Nginx, TLS, backups, monitoring, Sentry.
- [ ] Security checklist (Section 13) and privacy notice.
- [ ] Onboard 3 pilot businesses (e.g. one hotel or shortlet, one salon, one clinic).
- [ ] Two weeks of watching escalations, fixing prompts, and tuning reminders.

*Gate: pilots run for a week with no lost or double bookings and owners agree to continue.*

## 16. Open questions

These decisions change the build and should be settled before or during Phase 1. Each has a suggested default so work is not blocked.

| # | Question | Suggested default | Affects |
| --- | --- | --- | --- |
| 1 | What did the rest of the original spec (after Section C) say? | Use this document's Sections 7–15 | Everything after the AI section |
| 2 | How do businesses connect WhatsApp: P3 Hub as a Meta Tech Provider using Embedded Signup, or each business creates its own app and pastes tokens? | Manual tokens for pilots; Embedded Signup before wider launch | Onboarding, Meta verification |
| 3 | Can a business keep using its number in the WhatsApp Business app at the same time? | Yes, through coexistence (see below) | Sales pitch, onboarding |
| 4 | Which LLM and STT provider (OpenAI, Azure OpenAI, another compatible API)? | OpenAI `gpt-4o-mini`-class model for chat, Whisper for speech; switchable by env var | Cost, privacy notice |
| 5 | Should the AI reply in Pidgin or Hausa, or only understand them? | Understand all; reply in English or simple Pidgin | Prompt, tests |
| 6 | Pricing plans and limits per tenant (messages, staff seats, locations)? | Flat monthly plans with an AI-message cap | Billing module (not in v1 scope above) |
| 7 | Multiple branches per business? | One location per tenant in v1 | Data model |
| 8 | Should clinics store any health information? | No clinical notes; reason for visit as free text only, with a warning | Privacy, clinic vertical |
| 9 | When to add online payments and deposits? | Later version, after pilots | Bookings, portal, onboarding |

### Recommended decisions

**WhatsApp → P3 Hub becomes a Meta Tech Provider and uses Embedded Signup with coexistence.**

- Verify P3 Consulting Ltd in Meta Business Manager and complete Tech Provider onboarding in the Meta App Dashboard. Start this in week 1; verification can take days to weeks.
- Add a **Connect WhatsApp** button to the onboarding wizard that opens Embedded Signup. The business logs in with Facebook, picks its number, and P3 Hub receives a code to exchange for a business-scoped token. No pasting of IDs or tokens.
- Turn on coexistence so businesses already on the WhatsApp Business app keep using it on their phone while the AI answers through Cloud API. For Nigerian SMEs this is the main selling point: no new number, no lost chat history.
- Businesses never pay Meta or add a card. P3 Hub pays all WhatsApp charges and includes them in the subscription (see below).
- Design effect: when the owner replies from the phone app, Meta sends that message to the webhook. Treat it as a staff reply and switch that chat to `HUMAN` so the AI does not talk over the owner.
- Coexistence numbers have lower sending throughput than API-only numbers, which is fine for SMEs. Offer API-only numbers to large hotels.
- Until Tech Provider approval: develop with Meta's test number, and connect pilot businesses manually with a system-user token.

**WhatsApp costs → P3 Hub pays, through a Solution Partner's credit line.**

- Only Meta Solution Partners can pay for clients' messages through a shared credit line; Tech Providers cannot. So P3 Hub joins a Multi-Partner Solution with a Solution Partner (a WhatsApp BSP). The BSP shares its credit line with each business during Embedded Signup and bills P3 Hub monthly.
- Shortlist BSPs that support Multi-Partner Solutions and bill in a way P3 Hub can pay from Nigeria; compare their markup on Meta's rates.
- Since 1 October 2026, Meta charges for replies inside the 24-hour window too, but each number gets a free monthly allowance of service messages (reported as 1,000). Most small businesses will stay inside it, so the main cost is reminder templates.
- Count every outbound message per tenant in `messages` and show it on a P3 super-admin usage page.
- Give each plan a monthly WhatsApp message cap. Near the cap, switch reminders to Termii SMS and alert P3 Hub.
- Send reminders while the customer's window is still open where possible (e.g. ask "Reply YES to confirm" in the booking confirmation), and keep templates to utility only, never marketing.
- Coexistence still helps: messages the owner sends from the phone app are free.

**Missing spec → do not wait for it.** Treat this document as the source of truth. If the original turns up, compare it section by section and record any changes in this table.
