# 4. Business rules

How the system behaves, area by area. The code that enforces each rule is linked so it can be checked or changed.

## 4.1 Business types and catalog

| Business type (`vertical`) | Sells | Resource types allowed |
|---|---|---|
| `salon` | services | `staff`, `chair` |
| `clinic` | services | `consult_slot`, `staff` |
| `general_sme` | services | `staff`, `consult_slot` |
| `hotel` | room types (no services) | `room_category`, which needs `totalUnits` = the number of rooms |

- A **service** has a price, a duration and an optional buffer (cleanup time after it). Staff and chairs are linked to the services they can do.
- **Working hours** are set per resource, per weekday (1 = Monday … 7 = Sunday). Several windows a day are allowed.
- **Blackouts** close a resource, or the whole business, for a time range (holidays, leave).
- **Deleting** a service or resource that has bookings deactivates it instead, so booking history stays intact.

Code: [catalog.service.ts](../../apps/api/src/catalog/catalog.service.ts).

## 4.2 Availability (§8)

**Slot businesses** (salon, clinic, general): [availability.engine.ts](../../apps/api/src/bookings/availability.engine.ts)
- The engine walks each resource's working windows in steps. A slot fits when the duration plus the buffer fits inside a window without touching an existing booking or a blackout.
- When several staff are free at a time, the least busy one is chosen, unless the customer picked someone.
- Slots earlier than **now + `bookingLeadTimeMin`** (default 60 minutes) are not offered.

**Hotels:**
- Rooms left for a stay = `totalUnits` − the most rooms booked on any single night of the stay.
- The price per night comes from the **rate plans**. A plan matches a night when the date falls within `validFrom`–`validTo` and the weekday is in `weekdays` (empty means every day). If several match, the highest `priority` wins; on a tie, the plan with the narrower date range wins.
- Check-in and check-out times come from the settings (defaults 14:00 and 12:00).

## 4.3 Bookings (§8)

Code: [bookings.service.ts](../../apps/api/src/bookings/bookings.service.ts).

- **Double-booking is impossible.** The database itself rejects it, so two customers clicking at the same instant can't both get the slot:
  - **Slots:** an exclusion constraint forbids overlapping active bookings on the same staff member or chair. The loser gets `409 SLOT_TAKEN`.
  - **Hotels:** each stay adds to a per-night counter (`room_nights`), and a trigger refuses to exceed `totalUnits`. The loser gets `409 NO_ROOMS_LEFT`. Tested: 20 parallel requests for the last room produce exactly one booking.
- Every booking gets a reference such as `P3-7K2Q` and a secret **manage token**. The link `/b/<slug>/booking/<ref>?t=<token>` lets the customer view, cancel or reschedule without an account.
- **Statuses:** `CONFIRMED` → `CHECKED_IN` → `COMPLETED`; or `CANCELLED`; or `NO_SHOW`.
  - **No-show** can only be marked `noShowAfterMin` minutes (default 30) after the start time, or after the check-in time for hotels; otherwise `409 TOO_EARLY`. A hotel no-show frees the remaining nights.
- **Cancel** frees the slot or nights, cancels pending reminders and sends a cancellation notice. The business's cancellation policy text is returned so it can be shown; fees are not charged in v1.
- **Reschedule** cancels the old booking and creates the new one in **one transaction**. If the new time is taken, the old booking stays as it was.
- Sources are recorded: `whatsapp` (the AI), `web` (the portal), `staff` (dashboard).

## 4.4 WhatsApp pipeline (§6)

Code: [inbound.service.ts](../../apps/api/src/whatsapp/inbound.service.ts).

1. Meta posts to `/webhooks/whatsapp`. The `X-Hub-Signature-256` signature is checked against the raw body using `META_APP_SECRET`; on a mismatch the request gets 401 and is logged. The event is queued and Meta gets 200 at once.
2. The worker finds the business from `phone_number_id`. Events for a suspended business are ignored.
3. **Idempotency:** every message id is checked first in Redis, then permanently in `processed_events`. A webhook that Meta delivers twice is handled once.
4. **Delivery statuses** (sent, delivered, read, failed) update the stored message. A status never moves backwards.
5. **Coexistence echoes:** a message the owner sends from the WhatsApp Business app on their phone arrives as an echo. It is stored as a staff reply and the chat switches to **HUMAN**, so the AI doesn't talk over the owner.
6. **Customer message:**
   - **STOP** (or UNSUBSCRIBE): the customer is opted out of SMS and reminders, and pending reminders are cancelled. **START** opts them back in.
   - **Voice notes** are transcribed by Gemini on the `stt` queue (the OGG audio is sent as is; Yoruba, Igbo, Hausa and Pidgin are kept in the original language), then handled like text.
   - **Button and list taps** (e.g. a time slot) are turned into text the AI understands.
   - If the chat is in **HUMAN** mode, nothing more happens: staff answer from the inbox.
   - **Handoff keywords** (defaults: manager, human, real person, speak to someone, customer care, agent, oga, …, plus the business's own list) send the chat to staff with a holding reply.
   - If the plan's **AI reply limit** is used up, the chat goes to staff ([Platform admin](05-platform-admin.md)).
   - Otherwise the **AI** answers. A per-conversation lock means turns run one at a time and in order; if newer messages arrived meanwhile, one turn answers them all.
7. **The 24-hour window:** free-form WhatsApp text is allowed only within 24 hours of the customer's last message. Outside it, the system needs an approved template, or uses SMS (§4.7).

## 4.5 AI agent (§7)

Code: [agent.service.ts](../../apps/api/src/ai/agent.service.ts), [tools.ts](../../apps/api/src/ai/tools.ts), [guardrails.ts](../../apps/api/src/ai/guardrails.ts).

- **Context:**
  - The system prompt includes the business's name, type, tone, hours and policies, the customer's name and phone, and their upcoming bookings.
  - The last 20 messages are included, with a note about older ones.
- **Loop:** up to 5 rounds of "model calls tools → tools run → model continues", with a time budget of `AI_TURN_TIMEOUT_MS` (default 25 s). Chat runs on **Groq** (`openai/gpt-oss-120b`) for speed. If Groq fails, is rate-limited or takes longer than 8 seconds, that step is retried on **Google Gemini** (`gemini-3.1-flash-lite`); the next step tries Groq again. Both use the OpenAI-compatible Chat Completions API with tool calling. Gemini's thought signatures are sent back to Gemini as Gemini 3+ requires, and stripped before Groq sees them. While the AI works, the customer sees **typing…** in WhatsApp. Providers and models are set in [Configuration](07-configuration.md#ai).
- **Tools:** every argument is validated with zod before it runs, and every tool works only within the current business.

| Tool | Does |
|---|---|
| `get_business_info` | Hours, address, policies |
| `search_knowledge_base` | Top matching KB articles (keyword ranking) |
| `list_services` / `list_room_types` | Catalog with prices |
| `check_availability` | Free slots, or rooms and prices for the dates |
| `create_booking` | Books for the customer in this chat |
| `get_my_bookings` | The customer's upcoming bookings |
| `cancel_booking` / `reschedule_booking` | Only the customer's own bookings |
| `join_queue` / `get_queue_status` | LineSkip |
| `capture_lead` | Saves an enquiry for staff (e.g. a group booking) |
| `escalate_to_human` | Hands the chat to staff with a reason |

- **Time slots** are offered as WhatsApp buttons (up to 3) or a list (up to 10).
- **Price guardrail:** every amount of money in the AI's reply must appear in the catalog or in a tool result from this chat. If an unknown amount appears, the reply is replaced with *"Let me get the exact price confirmed for you — I'm connecting you with a member of our team."* and the chat goes to staff. The AI can't invent prices.
- **Failures:** if the LLM errors or times out, the customer gets *"Sorry, I'm having a little trouble right now. A team member will get back to you shortly."* and the chat goes to staff.
- **Logging:** every tool call and its result, plus token counts, are stored on the message, so staff can see why the AI said something.
- **Preview:** `POST /api/admin/kb/test` runs the agent read-only against a question.

## 4.6 Handoff and the inbox (§6.4)

- A chat is in **AI** or **HUMAN** mode.
- **To HUMAN:** a handoff keyword, the AI escalating, a guardrail or failure, the AI limit, a staff reply, staff pressing takeover, or the owner replying from the phone (echo).
- **Back to AI:** staff press release, or **auto-release** after `handoffAutoReleaseHours` (default 12) with no staff reply.
- Staff replies go out by WhatsApp inside the 24-hour window, otherwise by SMS.

## 4.7 Notifications and reminders (§9)

Code: [notifications.service.ts](../../apps/api/src/notifications/notifications.service.ts), [delivery.service.ts](../../apps/api/src/notifications/delivery.service.ts), [templates.ts](../../apps/api/src/notifications/templates.ts).

| Message | When |
|---|---|
| Booking confirmation | Straight after booking, with the manage link |
| Reminder | 24 h and 2 h before (slot bookings); hotels: 10:00 the day before check-in |
| Cancellation | When a booking is cancelled |
| "Almost your turn" | When `queueAlmostTurnAhead` people (default 3) are left ahead |
| "It's your turn" | When the ticket is called |
| Owner alerts | Escalations, to `ownerAlertPhone` |

**Delivery chain:** each message tries these channels in order and stops at the first that works.
1. **WhatsApp text:** only inside the customer's 24-hour window.
2. **WhatsApp template:** only if that template is **approved and still Utility** (§4.8), and the business isn't near its WhatsApp limit.
3. **SMS (Termii):** only if the customer hasn't opted out. Each SMS is kept to one 160-character unit.

**Rules:**
- **Quiet hours** run 21:00–07:00 in the business's time. Anything due then waits until 07:00.
- **Retries:** temporary errors are retried up to 5 times. The notification is then marked `failed` and shows in the P3 Hub ops list, where it can be retried.
- **No duplicates:** each notification has a dedupe key (e.g. `booking:<id>:r24h`).
- Reminders due within 10 minutes of booking are skipped.
- Cancelling or rescheduling cancels the old booking's reminders.
- Opted-out customers (STOP) get no reminders.

## 4.8 WhatsApp templates: automatic (§6.5)

Code: [templates.service.ts](../../apps/api/src/whatsapp/templates.service.ts).

**Why templates exist:** outside the 24-hour window Meta allows only pre-approved templates. Reminders are usually sent days after the customer's last message, so they need templates.

**The five templates:** `booking_confirmed`, `booking_reminder`, `booking_cancelled`, `queue_almost_your_turn`, `queue_called`. All are in the Utility category. Their wording is in `TEMPLATE_DEFS` in [templates.ts](../../apps/api/src/notifications/templates.ts).

**Lifecycle:**
1. **Connect WhatsApp:** all five are submitted to that business's WhatsApp Business Account straight away. The system checks Meta first, so nothing is duplicated, and templates the business already has are reused.
2. **Meta reviews** them, usually within minutes. The result arrives by webhook (`message_template_status_update`). The hourly sync catches anything missed and retries failed submissions.
3. **Approved:** reminders outside the window go as WhatsApp templates.
4. **Rejected:** the reason is stored. After fixing the wording, resubmit with `POST …/templates/submit {"resubmit": true}`, which edits the template at Meta and sends it for review again.
5. **Paused or disabled** by Meta (quality problems), or rejected at send time: the template stops being used, and reminders go by SMS until it's fixed.
6. **Reclassified as Marketing** by Meta (`template_category_update`): the template stops being used, because marketing messages cost more.
7. **Switched to a different WhatsApp account:** the old template records are cleared and the templates are submitted to the new account.

**Statuses** are stored as Meta reports them: `PENDING`, `APPROVED`, `REJECTED`, `PAUSED`, `DISABLED`, `IN_APPEAL`, and so on. Two states are the system's own: `NOT_SUBMITTED` and `SUBMIT_FAILED`.

**Manual mode:** if a business has no template records (it set templates up by hand), the `templatesEnabled` switch decides instead.

## 4.8a Connecting WhatsApp, and who pays Meta (§16)

Code: [onboarding.service.ts](../../apps/api/src/whatsapp/onboarding.service.ts), [billing.service.ts](../../apps/api/src/whatsapp/billing.service.ts).

**Each business uses its own number.** Each business has its own WhatsApp Business Account (WABA) under its own Meta business. Customers see the business's name and number, not P3 Hub's.

**Businesses never add a card. P3 Hub pays** for every business's Meta messages, and also for AI (Gemini) and SMS (Termii), which run on P3 Hub's own API keys.

**Connecting (Embedded Signup):**
1. The owner taps **Connect WhatsApp** in the dashboard.
   - The web app gets `GET /admin/integrations/whatsapp/signup-config` and opens Meta's popup with `FB.login`.
   - The owner logs in with Facebook, creates or picks their business and WABA, and verifies their number.
2. The popup returns a `code` (valid for 5 minutes) and, through `postMessage`, the `waba_id` and `phone_number_id`. The web app posts them to `POST /admin/integrations/whatsapp/embedded-signup`.
3. The API, server to server:
   - exchanges the code for the business's token (stored encrypted);
   - subscribes P3 Hub's app to the WABA, so its webhooks come to us;
   - registers the number for the Cloud API with a random 6-digit PIN (stored encrypted);
   - **attaches P3 Hub's billing**;
   - submits the five templates (§4.8);
   - sends a test message if one was asked for.
4. If the WABA has several numbers and none was chosen, the API answers `WHATSAPP_PICK_NUMBER` with the list.
5. A number already connected to another business is refused (409).

**Coexistence (keep using the WhatsApp Business app):** the same flow, with `mode: "coexistence"`.
- The popup returns only the WABA, so the API finds the number itself.
- The number is already registered, so it isn't registered again.
- The API requests the **contacts sync** and the **chat history sync**. Meta allows each once, within 24 hours of connecting.
- Progress from the `history` and `smb_app_state_sync` webhooks is recorded in `coexistenceSync`, including error 2593109 when the owner declines to share history.
- The history itself isn't imported into the inbox yet: see [what's left](10-decisions-and-open-items.md).

**Billing modes** (`META_BILLING_MODE`):

| Mode | Who pays | What the API does |
|---|---|---|
| `solution_partner` | P3 Hub, as a Meta **Solution Partner** with its own credit line | Once per WABA: shares and attaches P3 Hub's credit line (`whatsapp_credit_sharing_and_attach`) with the system-user token. Then verifies that the WABA's `primary_funding_id` matches the allocation's credential |
| `partner_solution` | A Solution Partner (BSP) that P3 Hub works with through a **Multi-Partner Solution**; the BSP invoices P3 Hub | The BSP shares its credit line. The API checks that the WABA is funded |
| `none` | The business (its own card in Meta) | Records `not_configured`. Not recommended |

**Billing status** per business: `none` → `attached`, `pending` (not funded yet) or `failed`.
- A credit line can't be changed once attached, so a reconnect to the same WABA doesn't attach it again. Connecting a **different** WABA resets billing, and it is attached afresh.
- An **hourly job** retries businesses that aren't `attached`.
- If Meta refuses a paid message for lack of funding (error **131042**), billing is marked `failed` and P3 Hub is alerted (audit log and realtime `platform.alert`). Reminders fall back to SMS.
- Messages inside the 24-hour customer-service window are free from Meta. P3 Hub pays mainly for the Utility templates (confirmations and reminders).

**Account events** (`account_update` webhook):
- `PARTNER_REMOVED` (the business removed P3 Hub in Meta or the app) disconnects WhatsApp for that business and clears its templates and billing.
- Bans, restrictions and violations are audited and alerted to P3 Hub.

## 4.9 LineSkip walk-in queue (§10)

Code: [queue.service.ts](../../apps/api/src/queue/queue.service.ts).

- **Joining:** customers join from the public page, from WhatsApp (via the AI), or are added by staff.
  - The queue must be enabled, not paused, within `queueHours`, and under `queueDailyCap`.
  - Staff may add walk-ins outside the queue's hours.
  - A customer can hold only one active ticket per business.
- **Tickets** are `A001`, `A002`, … and restart each day.
- **Wait estimate:** people ahead × average service time ÷ staff on duty, shown as a range such as "about 15–20 minutes".
- **Ticket flow:**

| Action | From | To |
|---|---|---|
| call | WAITING | CALLED |
| serve | CALLED, WAITING | SERVING |
| done | SERVING, CALLED | DONE |
| no-show | CALLED | NO_SHOW |
| cancel | WAITING, CALLED | CANCELLED |
| requeue | — | back to WAITING at the end |

- **Called but absent:** a called ticket with no show-up after `queueNoShowGraceMin` (default 5 minutes) is expired automatically.
- **Live updates:** the board and each ticket's page update in real time.

## 4.10 Knowledge base

- Articles have a title, body and tags.
- The AI searches them with keyword ranking (title and tag matches weigh more, and partial word matches count). Inactive articles are ignored.

## 4.11 Customers and privacy (NDPA, §13)

- Customers are identified by phone number in E.164 format (e.g. `+2348031234567`), one record per business.
- **Export:** `GET /customers/:id/export` returns everything held about the person.
- **Erase:** `DELETE /customers/:id` anonymises the person.
  - Name, email, notes and phone are cleared, and message bodies become `[deleted]`.
  - Leads are deleted and pending messages cancelled.
  - Bookings remain, without notes, for the business's records.
- **Retention:** voice-note media references are dropped after 30 days and chat messages after 12 months.
- **CSV export** neutralises spreadsheet formula injection.
