# 3. API reference

The base URL is `API_URL` (local: `http://localhost:3001`). The live, typed reference is Swagger at `/api/docs` (outside production). Request schemas live in [`packages/shared/src/api-schemas.ts`](../../packages/shared/src/api-schemas.ts).

**Common rules**
- Auth: `Authorization: Bearer <accessToken>`. The refresh token is the httpOnly cookie `p3_rt`.
- Errors: `{ "error": { "code", "message", "details"? } }`.
- Lists: `?limit=&cursor=` returns `{ items, nextCursor }`.
- Money is in **kobo**. Dates are `YYYY-MM-DD`; date-times are ISO 8601 with an offset.

**Permission column:** `—` means any signed-in member of the business. Names refer to the [permission matrix](02-architecture.md#roles-and-permissions).

## Auth: `/api/auth`

| Method | Path | Limit | Notes |
|---|---|---|---|
| POST | `/register` | 5/min | Create a user and a business (owner). Body: `name, email, password (10+), phone?, business{name, slug, vertical}` |
| POST | `/login` | 5/min | Selects the business automatically when the user has only one. Disabled accounts get `403 ACCOUNT_DISABLED` |
| POST | `/refresh` | 30/min | Rotates the refresh cookie and returns a new access token |
| POST | `/logout` | — | Revokes the refresh token |
| POST | `/switch-tenant` | — | `{ tenantId }`. Platform admins may enter any business; this is audited |
| POST | `/invite/accept` | 10/min | `{ token, password, name? }`. New or existing account |
| GET | `/me` | — | User, active business and memberships |

Responses from register, login, refresh, switch-tenant and invite/accept all have the form `{ accessToken, user, tenant, memberships }` and set the refresh cookie.

## Business admin: `/api/admin` (JWT, a business selected)

### Business and integrations
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/tenant` | — | Profile, settings, integration status (never the token), `publicUrl` |
| PATCH | `/tenant` | manageCatalog | `name, timezone, settings{…}` |
| DELETE | `/tenant` | deleteTenant | `{ confirmSlug }`. Deletes the business and all its data |
| GET | `/integrations/whatsapp/signup-config` | — | What the web app needs to open Meta's Embedded Signup popup: `enabled, appId, configId, graphVersion, billingMode`, and ready-made `FB.login` options for `cloud` and `coexistence`. No secrets |
| POST | `/integrations/whatsapp/embedded-signup` | manageIntegrations | `{ code, wabaId, phoneNumberId?, businessId?, mode: 'cloud'\|'coexistence' }` from the popup. Exchanges the code, subscribes the app, registers the number (not for coexistence), **attaches P3 Hub billing**, submits the templates, and requests the coexistence sync. 10 per minute. Errors: `WHATSAPP_SIGNUP_FAILED`, `WHATSAPP_PICK_NUMBER` (with `numbers`), `WHATSAPP_SIGNUP_DISABLED`, 409 if the number belongs to another business |
| PUT | `/integrations/whatsapp` | manageIntegrations | Manual connection (pilots, support): `phoneNumberId, wabaId, accessToken?, templateLang?, templatesEnabled?, termiiSenderId?, testTo?`. Checks the details with Meta, encrypts the token, attaches billing, **submits the five templates**, and sends an optional test message |
| GET | `/integrations/whatsapp/templates` | manageIntegrations | Each template's status, `approved`, `ready` |
| POST | `/integrations/whatsapp/templates/sync` | manageIntegrations | Pull the current status from Meta |
| POST | `/integrations/whatsapp/templates/submit` | manageIntegrations | `{ resubmit?: boolean }`: submit missing templates; with `resubmit`, also edit and resubmit rejected or paused ones |

### Team
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/team` | — | Members and pending invites |
| POST | `/team` | inviteUsers | `{ email, role }`. Returns `inviteUrl` to share. A manager may invite staff only. Plan seat limit applies (`403 SEAT_LIMIT`) |
| PATCH | `/team/:id` | inviteUsers | `{ role?, onDuty? }`. Only an owner changes roles; staff may toggle their own `onDuty` |
| DELETE | `/team/:id` | inviteUsers | Removes the member and ends their sessions. The last owner can't be removed |
| DELETE | `/team/invites/:id` | inviteUsers | Revoke a pending invite |

### Catalog
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET/POST | `/services` | read: — / write: manageCatalog | `name, priceKobo, durationMinutes, bufferMinutes, category?, description?, isActive`. Hotels can't add services |
| GET/PATCH/DELETE | `/services/:id` | manageCatalog for writes | Delete becomes **deactivate** if the service has bookings |
| GET/POST | `/resources` | manageCatalog for writes | `type` ∈ staff, chair, consult_slot, room_category (each business type allows only some). `serviceIds[]`, `totalUnits` (rooms), `capacity` |
| GET/PATCH/DELETE | `/resources/:id` | manageCatalog for writes | Room capacity can't drop below what is already sold on future nights |
| GET/PUT | `/resources/:id/hours` | manageCatalog for PUT | `{ rules: [{ weekday 1–7, startTime, endTime }] }` replaces the whole set |
| GET/POST | `/blackouts` | manageCatalog for writes | `resourceId?` (empty means the whole business), `startsAt, endsAt, reason?` |
| DELETE | `/blackouts/:id` | manageCatalog | |
| GET/POST | `/rate-plans` | manageCatalog for writes | Hotels: `resourceId, name, nightlyPriceKobo, weekdays[] (1–7, empty = every day), validFrom?, validTo?, priority` (the highest-priority matching plan sets the night's price) |
| PATCH/DELETE | `/rate-plans/:id` | manageCatalog | |

### Knowledge base
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/kb`, `/kb/:id` | — | |
| POST/PATCH/DELETE | `/kb`, `/kb/:id` | manageCatalog | `title, body, tags?, isActive` |
| POST | `/kb/test` | — | `{ question }`: what the AI would answer (read-only preview) |

### Customers
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/customers?q=` | — | Search by name or phone |
| GET | `/customers/export.csv` | viewReports | Spreadsheet-formula injection is neutralised |
| GET/PATCH | `/customers/:id` | — | `name, email, notes, optInSms, optInMarketing` |
| GET | `/customers/:id/export` | viewReports | NDPA subject-access export (JSON) |
| DELETE | `/customers/:id` | viewReports | NDPA erase: anonymises the customer and their messages; booking history is kept for accounting |

### Inbox (permission: useInbox)
| Method | Path | Notes |
|---|---|---|
| GET | `/conversations?mode=&status=` | List with counts by mode |
| GET | `/conversations/:id/messages` | Paginated; includes the AI's tool log |
| POST | `/conversations/:id/messages` | `{ text }`: staff reply, which switches the chat to HUMAN. Sent over WhatsApp, or SMS outside the window |
| POST | `/conversations/:id/takeover` | AI → HUMAN |
| POST | `/conversations/:id/release` | HUMAN → AI |
| POST | `/conversations/:id/close` | |

### Availability and bookings
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/availability?serviceId&date[&staffId]` | — | Free slots |
| GET | `/availability?roomTypeId?&checkIn&checkOut[&guests&units]` | — | Rooms left and price per night |
| GET | `/bookings?from&to&resourceId&status` | manageBookings | Defaults to today through 30 days ahead |
| GET | `/bookings/:id` | manageBookings | |
| POST | `/bookings` | manageBookings | `{ customer{phone, name?}, target, notes? }`; `target` is `{kind:'slot', serviceId, startsAt, resourceId?}` or `{kind:'stay', roomTypeId, checkIn, checkOut, guests, units}` |
| PATCH | `/bookings/:id` | manageBookings | `{ status?, notes?, reschedule?: target, reason? }` |

### Queue (permission: useQueueBoard)
| Method | Path | Notes |
|---|---|---|
| GET | `/queue` | Board: waiting, called, serving, today's stats |
| POST | `/queue` | Walk-in added by staff: `{ name, phone, serviceId? }` |
| POST | `/queue/call-next` | Call the next waiting ticket |
| PATCH | `/queue/settings` | `queueEnabled, queuePaused, queueHours, queueDailyCap, queueAlmostTurnAhead, queueNoShowGraceMin` |
| POST | `/queue/:id/:action` | `call`, `serve`, `done`, `no-show`, `cancel`, `requeue` |

### Reports
| Method | Path | Permission | Notes |
|---|---|---|---|
| GET | `/reports/summary?from&to` | viewReports | Bookings by status and source, revenue, AI vs human chats, outbound messages, tokens, queue wait and service times |

## Public portal: `/api/public/:slug` (no login)

The business is resolved from `:slug`. A suspended business returns 404.

| Method | Path | Limit | Notes |
|---|---|---|---|
| GET | `/` | — | Name, business type, address, hours summary, policies |
| GET | `/services`, `/rooms`, `/staff` | — | Active catalog |
| GET | `/availability` | — | Same queries as the admin version |
| POST | `/otp/send` | 5/min | `{ phone }`. A 6-digit code, at most 3 per phone per 10 min, by WhatsApp if a chat is open, else SMS. Returns `devCode` outside production |
| POST | `/otp/verify` | 10/min | `{ phone, code }` returns `{ otpToken }` (5 tries, valid 10 min) |
| POST | `/bookings` | 10/min | `{ otpToken, name, target, notes? }` returns `{ booking, ref, token, manageUrl }` |
| GET | `/bookings/:ref?t=` | — | Booking details; the manage token is required |
| POST | `/bookings/:ref/cancel?t=` | 10/min | |
| POST | `/bookings/:ref/reschedule?t=` | 10/min | `{ target }` returns a new ref and token |
| GET | `/queue` | — | Open or closed, people waiting, estimated wait |
| POST | `/queue` | 10/min | `{ name, phone, serviceId? }` returns `{ ticketId, token, statusUrl, status }` |
| GET/DELETE | `/queue/:ticketId?t=` | — | Ticket status / leave the queue |

## Platform admin: `/api/platform` (platform admins only)

Support-session tokens are refused here. Every change is audited. See [Platform admin](05-platform-admin.md) for the behaviour behind each route.

| Method | Path | Notes |
|---|---|---|
| GET | `/overview` | Business counts by status, type and plan; monthly revenue (MRR); active businesses; businesses near limits; failed jobs |
| GET | `/usage?month=YYYY-MM` | Every business's usage for one month, with totals |
| GET | `/billing` | WhatsApp billing for every connected business: `mode, currency, creditLineConfigured, counts` by status, and each business's status, funding id and error |
| GET | `/audit-logs?tenantId&actorUserId&action&from&to` | `action` is a prefix match, e.g. `platform.` |
| GET/POST | `/tenants` | List: `q, status, vertical, plan`. Create: `business{name, slug, vertical, timezone?}, plan?, owner{email, name?}, internalNotes?` returns the owner invite |
| GET/PATCH/DELETE | `/tenants/:id` | Detail with an onboarding checklist. PATCH: `name, timezone, plan, status (onboarding/active), internalNotes`. DELETE: `{ confirmSlug }` |
| POST | `/tenants/:id/suspend` | `{ reason }`: signs out all staff immediately |
| POST | `/tenants/:id/reactivate` | |
| GET | `/tenants/:id/usage?months=6` | Usage against limits, plus monthly history |
| POST | `/tenants/:id/support-session` | `{ reason }` returns a 60-minute owner token |
| PUT/DELETE | `/tenants/:id/integrations/whatsapp` | Connect (same body as the admin route) or disconnect |
| GET | `/tenants/:id/integrations/whatsapp/templates` | |
| POST | `/tenants/:id/integrations/whatsapp/templates/sync` | |
| POST | `/tenants/:id/integrations/whatsapp/templates/submit` | `{ resubmit? }` |
| POST | `/tenants/:id/integrations/whatsapp/billing` | Attach (if not yet) and re-verify P3 Hub's credit line on the business's WABA; returns `{ status, error? }` |
| POST | `/tenants/:id/invites` | `{ email, role }`: any role; the seat limit doesn't apply to P3 Hub |
| DELETE | `/tenants/:id/invites/:inviteId` | |
| DELETE | `/tenants/:id/members/:membershipId` | |
| GET/POST | `/plans` | `code, name, description?, priceKobo, waMessageCap?, aiReplyCap?, staffSeatCap?, isActive` (`null` limit = unlimited) |
| PATCH/DELETE | `/plans/:code` | Delete becomes deactivate if businesses are on the plan |
| GET/POST | `/admins` | `{ email, name?, password? }` (password only for a new account) |
| DELETE | `/admins/:userId` | Not yourself, and not the last admin |
| GET | `/users?q&platformAdmin` | |
| GET | `/users/:id` | Memberships and active sessions |
| POST | `/users/:id/disable` | `{ reason }` |
| POST | `/users/:id/enable` | |
| POST | `/users/:id/revoke-sessions` | |
| GET | `/ops/queues` | Counts per queue |
| GET | `/ops/queues/:name/failed` | |
| POST | `/ops/queues/:name/retry-failed` | |
| GET | `/ops/notifications/failed?tenantId` | |
| POST | `/ops/notifications/:id/retry` | |

## Webhook and health

| Method | Path | Notes |
|---|---|---|
| GET | `/webhooks/whatsapp` | Meta verification: returns `hub.challenge` if `hub.verify_token` matches `META_VERIFY_TOKEN` |
| POST | `/webhooks/whatsapp` | `X-Hub-Signature-256` is checked against the raw body (401 on mismatch). The event is then queued and 200 returned straight away |
| GET | `/api/health` | `{ status, postgres, redis, workers }` |

## Error codes

| Code | HTTP | Meaning |
|---|---|---|
| `VALIDATION_FAILED` | 400 | Body or query failed validation (`details` lists the fields) |
| `UNAUTHORIZED` | 401 | No token, a bad or expired token, or no longer a member |
| `INVALID_CREDENTIALS` | 401 | Wrong email or password |
| `FORBIDDEN` | 403 | Role lacks the permission |
| `ACCOUNT_DISABLED` | 403 | P3 Hub disabled this user |
| `TENANT_SUSPENDED` | 403 | P3 Hub suspended this business |
| `SEAT_LIMIT` | 403 | The plan's team seats are full |
| `NOT_FOUND` | 404 | Also returned for another business's ids |
| `CONFLICT` | 409 | State conflict (e.g. already suspended) |
| `SLOT_TAKEN` | 409 | Someone booked that time first |
| `NO_ROOMS_LEFT` | 409 | The room type sold out for those nights |
| `TOO_EARLY` | 409 | No-show marked before the start time plus the grace period |
| `QUEUE_CLOSED` / `QUEUE_FULL` / `ALREADY_IN_QUEUE` | 409 | Queue rules |
| `SLUG_TAKEN` / `EMAIL_TAKEN` | 409 | Registration conflicts |
| `INVITE_INVALID` | 400 | Invite expired or already used |
| `LAST_OWNER` / `LAST_ADMIN` | 400 | Would leave no owner or no platform admin |
| `CONFIRMATION_MISMATCH` | 400 | The typed slug doesn't match |
| `WRONG_VERTICAL` | 400 | e.g. adding a room type to a salon |
| `WHATSAPP_VERIFY_FAILED` / `WHATSAPP_NOT_CONNECTED` | 400 | WhatsApp setup problems |
| `WHATSAPP_SIGNUP_FAILED` | 400 | Embedded Signup couldn't finish: the code expired (5 minutes), or a Meta call failed. Try connecting again |
| `WHATSAPP_PICK_NUMBER` | 400 | The WhatsApp account has several numbers; `details.numbers` lists them. Resend with `phoneNumberId` |
| `WHATSAPP_SIGNUP_DISABLED` | 400 | `META_APP_ID`, `META_ES_CONFIG_ID` or `META_APP_SECRET` isn't set |
| `RATE_LIMITED` | 429 | Too many requests |
| `INTERNAL` | 500 | Unexpected error (reported to Sentry) |

## Rate limits

- Default: 120 requests per minute per IP, stored in Redis so all API instances share it.
- Tighter limits on specific routes are listed in the tables above.
- Nginx adds its own limit on `/api/public`.
