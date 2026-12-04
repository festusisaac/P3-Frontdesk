# 5. P3 Hub platform admin

The spec (§5) calls for "a platform super-admin role (P3 Hub staff) that sits outside tenants, for onboarding support and suspending accounts. Every super-admin action is written to `audit_logs`." §16 adds plans with message limits, a usage page, an SMS switch near the limit, and alerts to P3 Hub. All of that is built as an API under `/api/platform`. The screens are not built yet.

Code: [apps/api/src/platform/](../../apps/api/src/platform/).

## Who is a platform admin

- A platform admin is a normal user account with `isPlatformAdmin = true`. It needn't belong to any business.
- **First admin** (only admins can create admins, so the first one is made on the server):
  ```bash
  # existing account: grants access
  pnpm --filter @p3/api platform:admin -- you@p3hub.ng "Your Name"
  # new account: the password comes from an env var, so it never appears in shell history
  PLATFORM_ADMIN_PASSWORD='a-long-password' pnpm --filter @p3/api platform:admin -- you@p3hub.ng "Your Name"
  # production (inside the api image)
  docker compose run --rm -e PLATFORM_ADMIN_PASSWORD=... api node dist/cli/platform-admin.js you@p3hub.ng "Your Name"
  ```
- **Further admins:** `POST /api/platform/admins`. Removing an admin ends their sessions immediately. You can't remove yourself, and you can't remove or disable the last active admin.
- **Dev seed:** `admin@p3hub.test` / `DemoPassword123!`.

## Security model

- Platform routes require the platform-admin flag, which is **rechecked on every request**. Revoking it takes effect within seconds, not when the token expires.
- **Every change is audited:** actor, action (`platform.*`), target, before and after values, and reason where one is required.
- Platform admins can enter any business through **switch-tenant** (audited as `platform.tenant.enter`) or a **support session** (below).

## Businesses

| Action | Route | What happens |
|---|---|---|
| List and search | `GET /tenants?q=&status=&vertical=&plan=` | Searches name, link, owner email and WhatsApp number |
| Detail | `GET /tenants/:id` | Profile, settings, plan, usage against limits, seats, WhatsApp status (never the token), members, invites, counts, last activity, recent audit entries, and an **onboarding checklist** |
| Create for someone | `POST /tenants` | Creates the business (status `onboarding`) and returns an **owner invite link** to send them, e.g. on WhatsApp |
| Edit | `PATCH /tenants/:id` | Name, timezone, plan, status (`onboarding` or `active`), internal notes (never shown to the business) |
| Suspend | `POST /tenants/:id/suspend {reason}` | See below |
| Reactivate | `POST /tenants/:id/reactivate` | Back to `active`, or to `onboarding` if WhatsApp isn't connected |
| Delete | `DELETE /tenants/:id {confirmSlug}` | Permanent: all the business's data is removed. The audit record of the deletion is kept |
| Connect WhatsApp for them | `PUT /tenants/:id/integrations/whatsapp` | Same as the owner's own setup, including template submission |
| Disconnect WhatsApp | `DELETE /tenants/:id/integrations/whatsapp` | Clears the credentials and template records |
| Templates | `GET` / `POST …/sync` / `POST …/submit` | See and fix the business's template approvals |
| Re-verify billing | `POST /tenants/:id/integrations/whatsapp/billing` | Attach P3 Hub's credit line if it isn't yet, and check the WABA is funded |
| Team | `POST /tenants/:id/invites`, `DELETE …/invites/:id`, `DELETE …/members/:id` | P3 Hub can invite any role, e.g. a replacement owner; plan seat limits don't apply to P3 Hub |

**Onboarding checklist** (in the detail view): WhatsApp connected · **billing attached** · templates enabled · catalog ready · knowledge base has articles · owner has joined · owner alert phone set. The detail view's WhatsApp section also shows how it was connected (`embedded`, `coexistence` or `manual`), the billing status and error, and the coexistence sync progress.

### WhatsApp billing (P3 Hub pays Meta)

`GET /billing` lists every connected business with its billing status, so unpaid accounts are found before customers miss reminders.
- `attached`: Meta bills P3 Hub's credit line.
- `pending`: not funded yet (e.g. the partner hasn't shared its credit line).
- `failed`: an error, or Meta refused a paid message (131042). P3 Hub gets a `platform.alert`.

The hourly job retries anything not attached. Use `POST /tenants/:id/integrations/whatsapp/billing` to retry one business now. How billing works: [Business rules §4.8a](04-business-rules.md#48a-connecting-whatsapp-and-who-pays-meta-16).

### Suspension

Suspending a business:
- signs all its staff out immediately: refresh tokens are revoked, and current access tokens stop working within about 20 seconds;
- hides its public page (404);
- makes the worker ignore its incoming WhatsApp messages;
- cancels due reminders instead of sending them;
- leaves P3 Hub able to open the business through a support session.

Reactivating restores everything; staff sign in again.

### Support sessions

`POST /tenants/:id/support-session {reason}` returns a **60-minute owner-level access token** for that one business.
- It has no refresh token, so it simply expires.
- The reason is recorded, and every action taken with the token is tagged `viaSupportSession: true` in the audit log.
- The token **can't** call platform routes, so a token handed out for one business can't reach the rest of the platform.

## Plans and limits (§16)

A plan is a flat monthly price with three limits. Leaving a limit empty means unlimited.

| Limit | Counts | At the limit |
|---|---|---|
| `waMessageCap` | Every outbound WhatsApp message in the calendar month (AI replies, staff replies, templates) | **From 90%:** reminders use SMS instead of paid templates. Chat replies continue |
| `aiReplyCap` | AI replies in the month | New messages go to **staff** instead of the AI |
| `staffSeatCap` | Members plus pending invites | New invites are refused (`403 SEAT_LIMIT`) |

Months follow **Lagos time**.

**Seeded plans: starting values only. Set real prices before launch.**

| Code | Price/month | WhatsApp | AI replies | Seats |
|---|---|---|---|---|
| `pilot` (default for new businesses) | ₦0 | 1,000 | 500 | 3 |
| `starter` | ₦15,000 | 1,500 | 1,000 | 3 |
| `growth` | ₦35,000 | 5,000 | 3,000 | 10 |
| `pro` | ₦75,000 | unlimited | unlimited | unlimited |

Rules:
- Plans can be created, edited or deleted from `/api/platform/plans`. Changes apply within a minute; the limit check is cached for 60 seconds.
- A plan that businesses are on is **deactivated** instead of deleted. It can't be assigned to new businesses, but existing ones keep it.
- Billing and payments are not part of v1; the plan only drives the price shown and the limits.

### Alerts

- **When:** at **80%** and **100%** of a WhatsApp or AI limit. The hourly job checks, and reaching the AI limit also alerts at once.
- **Who:** P3 Hub and the business owner, **once per month** per limit and level:
  - an audit entry `platform.usage_alert`;
  - a realtime `platform.alert` event to admins connected to the socket;
  - an SMS to `PLATFORM_ALERT_PHONE`, if it's set;
  - an SMS to the owner's alert phone, telling them to contact P3 Hub to upgrade.

## Usage

| Route | Shows |
|---|---|
| `GET /usage?month=YYYY-MM` | Per business: WhatsApp messages (templates vs service replies), SMS sent, AI replies, LLM tokens, bookings, % of each limit. Plus totals |
| `GET /tenants/:id/usage?months=6` | Current usage against limits, seats, and monthly history |
| `GET /overview` | Businesses by status, type and plan; new and active in the last 30 days; **MRR** (active businesses × plan price); bookings in the last 30 days; this month's totals; businesses at 80% or more of a limit; failed jobs and notifications |

## People

| Route | Does |
|---|---|
| `GET /users?q=&platformAdmin=` | Search all users with their businesses |
| `GET /users/:id` | Memberships, last login, active sessions |
| `POST /users/:id/disable {reason}` | Blocks sign-in everywhere and ends sessions at once (`403 ACCOUNT_DISABLED`) |
| `POST /users/:id/enable` | Allows sign-in again |
| `POST /users/:id/revoke-sessions` | Signs the user out everywhere, e.g. after a lost phone |

## Operations

| Route | Does |
|---|---|
| `GET /ops/queues` | Waiting, active, delayed, failed and completed counts for all six queues |
| `GET /ops/queues/:name/failed` | The latest failed jobs with their errors |
| `POST /ops/queues/:name/retry-failed` | Retry all failed jobs in a queue |
| `GET /ops/notifications/failed` | Messages that couldn't be delivered on any channel |
| `POST /ops/notifications/:id/retry` | Put one back in the queue with a fresh attempt count |
| `GET /audit-logs?…` | Filter by business, person, action prefix and date |

Bull Board (`/api/ops/queues`, basic auth) gives a lower-level view of the same queues.
