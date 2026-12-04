# P3 FrontDesk & LineSkip: Backend Documentation

This documents the backend as built: the API, background worker, database, infrastructure, and the P3 Hub platform admin. The product spec is [P3 FrontDesk & LineSkip — Technical Documentation](../P3%20FrontDesk%20&%20LineSkip%20—%20Technical%20Documentation.md). Section numbers such as §7 refer to that spec.

## Contents

| # | Document | Read it when you need to… |
|---|---|---|
| 1 | [Getting started](01-getting-started.md) | run everything locally, log in, run the tests |
| 2 | [Architecture](02-architecture.md) | understand how the pieces fit: processes, modules, tenant isolation, jobs, realtime |
| 3 | [API reference](03-api-reference.md) | call an endpoint: every route, who can call it, errors, limits |
| 4 | [Business rules](04-business-rules.md) | know how bookings, the queue, WhatsApp, the AI, reminders and templates behave |
| 5 | [P3 Hub platform admin](05-platform-admin.md) | run the platform: businesses, plans and limits, usage, support, suspension |
| 6 | [Data model](06-data-model.md) | work with the database: tables, guarantees, migrations |
| 7 | [Configuration](07-configuration.md) | set environment variables |
| 8 | [Operations and go-live](08-operations.md) | deploy, back up, monitor, and connect Meta, OpenAI and Termii |
| 9 | [Testing](09-testing.md) | run or extend the test suites |
| 10 | [Decisions, deviations and what's left](10-decisions-and-open-items.md) | see where the build differs from the spec, what was assumed, and what remains |

## Status at a glance

| Area | Status |
|---|---|
| Infrastructure: Docker, Nginx, TLS, VPS setup, deploy and rollback, backups, CI | Done |
| Data model (§4) and database-level guarantees | Done |
| Auth, roles, team invites, multi-business accounts (§5) | Done |
| Catalog: services, staff, chairs, room types, hours, closures, rate plans | Done |
| Availability and bookings: slot-based and hotel nights (§8) | Done |
| WhatsApp pipeline: webhook, idempotency, voice notes, STOP/START, coexistence (§6) | Done |
| AI agent: tools, price guardrail, handoff (§7) | Done |
| Notifications and reminders, with WhatsApp → template → SMS fallback (§9) | Done |
| WhatsApp templates submitted to Meta automatically (§6.5) | Done |
| LineSkip walk-in queue (§10) | Done |
| Public portal API: OTP, booking, manage link, queue tickets (§11) | Done |
| Reports (§12) | Done |
| Security and NDPA: rate limits, encryption, audit, export and erase (§13) | Done |
| P3 Hub platform admin API: plans, caps, usage, support, suspension (§5, §16) | Done |
| WhatsApp Embedded Signup (own number, coexistence) with **P3 Hub paying Meta** (§16) | Done: needs P3 Hub's Meta Solution Partner set-up |
| Dashboard, portal and P3 Hub **screens** | Not built: the pages are scaffolds; the API they need is ready |
| Real external accounts: Meta app, OpenAI, Termii | Pending: they need P3 Hub's accounts |

## Numbers

- **124 HTTP routes:**
  - 7 auth
  - 62 business admin
  - 39 platform admin
  - 15 public portal
  - 1 health check
- **2 webhook routes** (verify and receive).
- **6 background queues** and **5 recurring jobs**.
- **26 database tables** over 6 migrations.
- **Tests:**
  - 27 unit tests
  - 4 database tests
  - 4 end-to-end suites (about 140 checks against a running API)
