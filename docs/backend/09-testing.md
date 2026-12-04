# 9. Testing

| Suite | Command | Needs | Covers |
|---|---|---|---|
| Unit (API) | `pnpm --filter @p3/api test` | nothing | 27 tests: availability engine (9), price guardrail (5), tenant-scope wiring (6), webhook signature and job ids (4), usage months (3) |
| Unit (shared) | `pnpm --filter @p3/shared test` | nothing | money helpers (vitest) |
| Database | `pnpm --filter @p3/api test:db` | `pnpm infra:up` | Tenant isolation through the Prisma extension; 20 parallel bookings for the last room give exactly one booking; overlapping salon bookings are rejected |
| E2E: business | `pnpm --filter @p3/api test:e2e` | `pnpm dev` | About 40 checks over HTTP (below) |
| E2E: platform | `pnpm --filter @p3/api test:e2e:platform` | `pnpm dev` + `pnpm db:seed` | About 50 checks (below) |
| E2E: WhatsApp + AI + templates | `pnpm --filter @p3/api test:e2e:whatsapp` | API and worker started with mock URLs (below) | About 25 checks (below) |
| E2E: Embedded Signup + billing | `pnpm --filter @p3/api test:e2e:onboarding` | API and worker started with mock URLs and billing variables (below) + `pnpm db:seed` | About 25 checks (below) |

`pnpm test` at the root runs the unit suites. CI also runs the database suite against a fresh Postgres.

## E2E: business flows (`test/e2e/api-smoke.mjs`)

**Salon:**
- register, then create a service, staff and hours;
- a salon can't add room types;
- check availability, then book; a double booking is rejected (`SLOT_TAKEN`), and the booked slot disappears from availability;
- public OTP flow, then a public booking; view it with the manage token (a bad token is refused), then cancel it;
- queue: enable, join, check status, call next, view the board;
- customers, inbox, KB, team, tenant and reports all respond; a staff invite returns a link; platform routes refuse a business owner.

**Hotel:**
- room type and rate plan, room availability, a stay booking;
- overbooking the last room is rejected (`NO_ROOMS_LEFT`).

**Isolation (§5):**
- each business gets 404 on the other's booking and service, even by id;
- the booking list is scoped to the business;
- a garbage JWT gets 401.

The test creates two throwaway businesses and deletes them at the end.

## E2E: platform admin (`test/e2e/platform-admin.mjs`)

- Platform admin signs in; overview loads.
- Plans: create; a duplicate code is rejected; list.
- Onboard a business for someone: the owner invite works, and the checklist updates.
- Search by name and by owner email; the detail view contains no secrets.
- **Seat limit** blocks a second invite; after an upgrade the invite works; an unknown plan is rejected.
- **Support session:**
  - it can act in the business;
  - it can't reach platform routes;
  - its actions are tagged in the audit log.
- **Suspension:**
  - the owner's live token is blocked at once and the public page is hidden;
  - suspending twice is rejected;
  - reactivation restores access.
- **Disable user:** the live token is blocked and sign-in is refused; after enable, sign-in works; revoke sessions works.
- **Admins:**
  - adding one works, and the new admin can use the platform;
  - after removal, their live token loses access;
  - you can't remove yourself.
- Usage (all businesses, one business's history); a bad month is rejected; queue health; failed notifications.
- Every platform action is audited.
- Cleanup:
  - an unused plan is deleted, and a plan in use is deactivated;
  - deleting a business needs the exact slug;
  - the deletion stays in the audit log.

## E2E: WhatsApp, AI and templates (`test/e2e/whatsapp-ai.mjs`)

The script starts a **mock Groq, Gemini and Meta Graph server on port 4599**. Start the API and worker pointed at it:

```bash
# Git Bash
export GROQ_BASE_URL=http://localhost:4599/groq/v1 GROQ_API_KEY=test-groq GEMINI_BASE_URL=http://localhost:4599/v1beta GEMINI_API_KEY=test-key META_GRAPH_BASE_URL=http://localhost:4599
pnpm --filter @p3/api build
cd apps/api
npx dotenv -e ../../.env -- node dist/main.js     # terminal 1
npx dotenv -e ../../.env -- node dist/worker.js   # terminal 2
pnpm test:e2e:whatsapp                            # terminal 3
```

```powershell
# PowerShell
$env:GROQ_BASE_URL='http://localhost:4599/groq/v1'; $env:GROQ_API_KEY='test-groq'; $env:GEMINI_BASE_URL='http://localhost:4599/v1beta'; $env:GEMINI_API_KEY='test-key'; $env:META_GRAPH_BASE_URL='http://localhost:4599'
```

Checks:
- **Connect WhatsApp:** verified against the mock Graph API.
- **Templates:**
  - all five are submitted on connect, with body, category and example values; a second submit makes no duplicates;
  - approval webhooks make them ready;
  - a rejection is recorded with its reason, then edited and resubmitted;
  - reclassification to Marketing stops the template being used;
  - manual sync reads Meta's state.
- **Template delivery:** a customer with no open chat receives the booking confirmation as the **approved template**, with 5 parameters.
- **Webhook security:** an unsigned webhook is rejected; a signed one is accepted.
- **AI:** Groq is tried first; its rate limit sends that step to Gemini; the next step goes back to Groq without Gemini-only fields; two LLM rounds with a tool call; the reply with the correct ₦ price is delivered; the system prompt names the business.
- **Deduplication:** a duplicate webhook is ignored.
- **Inbox and handoff:**
  - the conversation appears in the inbox;
  - a handoff keyword switches the chat to HUMAN without calling the LLM;
  - a staff reply is delivered.
- **AI limit:** at the plan's limit, the chat goes to staff and the LLM isn't called (needs the seeded platform admin).

## E2E: Embedded Signup and P3 Hub billing (`test/e2e/whatsapp-onboarding.mjs`)

Uses the same mock on port 4599, which here plays Meta's OAuth, WABA, phone-number and credit-line endpoints. Start the API and worker with these variables as well as `META_GRAPH_BASE_URL`:

```bash
export META_APP_ID=1234567 META_ES_CONFIG_ID=7654321 META_BILLING_MODE=solution_partner META_SYSTEM_USER_TOKEN=sys-token-test META_CREDIT_LINE_ID=900100200
```

Checks:
- **Signup config:** returned to the web app without secrets.
- **Errors:** an expired code is refused clearly.
- **Cloud number:**
  - connects with the business's own number;
  - the app is subscribed with the business token;
  - the number is registered with a 6-digit PIN.
- **Billing:**
  - P3 Hub's credit line is attached with the system token, and verified as `attached`;
  - a reconnect doesn't attach it twice.
- **Templates:** submitted to the new account.
- **Ownership:** a number connected to one business is refused for another.
- **Coexistence:**
  - the number is found from the WABA and not re-registered;
  - contacts and history sync are requested;
  - billing is attached too;
  - history progress is recorded from the webhook.
- **`PARTNER_REMOVED`:** disconnects the business.
- **Payment refusal:** Meta's 131042 on a template marks billing `failed`.
- **Platform:**
  - `GET /platform/billing` shows the failure;
  - a re-verify fixes it;
  - the checklist shows billing attached.

## Writing new tests

- **Pure logic** (engines, helpers): unit spec next to the file (`*.spec.ts`).
- **Anything that relies on Postgres** (constraints, isolation): `test/*.db-spec.ts`, run with `test:db`.
- **Flows across modules:** add to an e2e script. They are plain Node scripts (`fetch` and an `ok()` helper) with no test framework.
- **New tenant-owned table:** add it to `TENANT_MODELS`, or the tenant-scope unit test fails.
- **Login is rate-limited** to 5 per minute per IP. When running e2e suites back to back, wait a minute between those that log in.
