# 10. Decisions, deviations and what's left

## Where the build differs from the spec

| Spec says | Built | Why |
|---|---|---|
| Bull Board at `/admin/queues` | `/api/ops/queues`, basic auth | Keeps it out of the business `/api/admin/*` namespace. Production refuses to start without a password |
| `postgres:16` | `pgvector/pgvector:pg16` | Same Postgres 16, with pgvector available for optional KB embeddings |
| `room_nights` CHECK `units_booked <= total_units` | Trigger | A CHECK constraint can't read another table |
| Webhook `jobId` = first message or status id | `msg_<id>`, `status_<id>_<status>`, `tpl_<id>_<event>_<time>` | Statuses reuse the message id; a template can be approved twice; BullMQ forbids `:` |
| Ticket numbers "reset daily" by a job | Unique on (business, date, number) | They reset naturally, so no job is needed |
| KB search with embeddings (optional) | Keyword ranking | Enough for small KBs, with no extra API cost; pgvector is ready if needed |
| Booking FKs (implied RESTRICT) | `ON DELETE NO ACTION` | RESTRICT blocked deleting a whole business; single deletes are still blocked |
| Templates created by hand in Meta | Submitted automatically on connect | Otherwise every new business needs manual setup |
| Access revoked when the 15-minute token expires | Live checks on every request (20-second cache) | Suspension, disabling and removal must take effect immediately |
| Embedded Signup "later" (§16); businesses' own Meta billing implied | Embedded Signup built now; **P3 Hub pays Meta** through a Solution Partner credit line | Asking small businesses to add a card in Meta would put them off. Each business still uses its own number |
| OpenAI (`gpt-4o-mini`, Whisper) | Chat on **Groq** (`openai/gpt-oss-120b`) with **Gemini** (`gemini-3.1-flash-lite`) as fallback; voice notes on Gemini; OpenAI still selectable | P3 Hub's choice: Groq for speed; Gemini for reliability and for Yoruba, Igbo and Hausa voice notes |
| Graph API v21.0 | v27.0 | Current version; Embedded Signup v2 and v3 are deprecated |

## Assumptions to confirm

| Assumption | Where to change it |
|---|---|
| **Plan prices and limits** (pilot ₦0, starter ₦15k, growth ₦35k, pro ₦75k): the spec gives none | `PATCH /api/platform/plans/:code` |
| **Template wording** for the five reminders | `TEMPLATE_DEFS` in `apps/api/src/notifications/templates.ts`, before businesses connect |
| Template language `en` | Per business: `templateLang` on the WhatsApp connection |
| Usage months follow Lagos time | `BILLING_TZ` in `usage.service.ts` |
| Near the WhatsApp limit means **90%** (reminders switch to SMS); alerts at **80%** and **100%** | `WA_SOFT_CAP`, `ALERT_LEVELS` in `usage.service.ts` |
| P3 Hub isn't bound by a plan's seat limit | `PlatformService.invite` |
| Support sessions last **60 minutes** at owner level | `AuthService.supportSession` |
| Defaults: lead time 60 min, no-show after 30 min, handoff auto-release 12 h, queue grace 5 min, quiet hours 21:00–07:00 | Per business in settings (quiet hours in `notifications.service.ts`) |
| Cancellation policy is shown, not enforced (no fees) | v1 has no payments (§16 Q9) |
| One location per business (§16 Q7) | Data model |
| Clinics store no clinical notes (§16 Q8) | Only a free-text reason |

## Changes made while building

- **Bookings list** defaults to today through 30 days ahead when no dates are given.
- **Booking foreign keys** changed to NO ACTION, so deleting a business works.
- **Platform-admin entry** into a business through switch-tenant is now audited.
- **Disabled users** can't sign in, refresh or use a live token.
- **Platform routes** refuse support-session tokens.
- **Template webhooks:** a repeat approval is no longer dropped as a duplicate.
- **README commands** work in PowerShell.

## What's left

### Needs P3 Hub's accounts (no code needed)
- Meta app, business verification, webhook subscription ([Operations](08-operations.md#external-accounts-to-set-up)).
- Tech Provider approval and the Embedded Signup configuration.
- **A way to pay Meta for businesses:** become a Solution Partner with a credit line, or agree a Multi-Partner Solution with a BSP.
- Confirm the credit-line **currency** (USD by default; Meta offers no NGN) and budget for Meta's Utility template rates in Nigeria.
- Gemini API key, on a **paid** Google Cloud project (free-tier prompts may be used by Google).
- Groq API key, on the **Developer plan** for real traffic: the free tier allows about 8,000 tokens a minute, which is roughly one AI reply a minute (the rest go to Gemini).
- Termii key and approved sender id.
- Uptime monitor and Sentry projects.
- Off-site backup bucket.

### Frontend (the API is ready)
- **Connect WhatsApp button:**
  - load Meta's JS SDK and `FB.init` with `appId` and `graphVersion` from `GET /api/admin/integrations/whatsapp/signup-config`;
  - call `FB.login` with `login.cloud` or `login.coexistence`;
  - listen for the `WA_EMBEDDED_SIGNUP` message, and post the code with `waba_id` and `phone_number_id` to `…/embedded-signup`;
  - handle `WHATSAPP_PICK_NUMBER`.
- **Staff dashboard screens:** onboarding, catalog, calendar, inbox, queue board and display, customers, knowledge base, settings, staff. Today these pages are scaffolds.
- **Public portal screens:** business page, services, booking with OTP, manage booking, queue join and live ticket.
- **P3 Hub admin screens:** overview, businesses (list, detail, onboarding), plans, usage, people, audit log, ops.

### Backend items for later versions
- **Coexistence history import:** the sync is requested and its progress tracked, but the past chats in the `history` webhooks aren't saved into the inbox yet. `smb_message_echoes` (messages the owner sends from the phone app) aren't shown in the inbox yet either.
- **Meta spend reporting:** P3 Hub's cost per business. Meta's pricing analytics aren't pulled; usage counts give an estimate.
- **Billing and online payments or deposits** (§16 Q6 and Q9): plans currently set limits and the price shown, but don't charge.
- **Email** (invites and alerts currently use shareable links and SMS).
- **KB embeddings** with pgvector, if keyword search proves too weak.
- **AI scripted-conversation evaluation** against a real model (§7.5): the mock e2e covers the wiring, not answer quality.
- **Multiple branches** per business.
