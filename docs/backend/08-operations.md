# 8. Operations and go-live

## Production layout (§14)

- **Server:** one VPS (Ubuntu 24.04, 4 vCPU / 8 GB / 80 GB) running Docker Compose: [`infra/docker-compose.yml`](../../infra/docker-compose.yml).
- **Containers:**
  - `nginx`: TLS termination and routing
  - `web`
  - `api`
  - `worker`: the same image as `api`, started with `node dist/worker.js`
  - `postgres` and `redis`: on an **internal-only** network, with no ports exposed
  - `certbot`: renews certificates
- **Nginx:**
  - routes `APP_DOMAIN` → web;
  - routes `API_DOMAIN` paths `/api`, `/webhooks` and `/socket.io` → api, with WebSocket upgrade;
  - allows 10 MB bodies;
  - rate-limits `/api/public`.

## First deployment

1. **Prepare the VPS** (as root): `SSH_PUBKEY="ssh-ed25519 …" bash infra/scripts/provision-vps.sh`. This:
   - creates a deploy user and disables root and password login;
   - opens only ports 22, 80 and 443 in the firewall, and adds fail2ban;
   - installs Docker and the nightly backup cron job.
2. **DNS:** point `APP_DOMAIN` and `API_DOMAIN` at the server.
3. **Configure:** in `/opt/p3-frontdesk`, run `node infra/scripts/init-env.mjs`, then fill in the production values ([Configuration](07-configuration.md)). Set `NODE_ENV=production`.
4. **Certificates:** `bash infra/scripts/init-letsencrypt.sh` (add `--staging` for a dry run).
5. **Deploy:** `bash infra/scripts/deploy.sh <git-sha>`. This pulls the images, runs migrations, restarts, and checks `/api/health`.
6. **First platform admin:** `docker compose run --rm -e PLATFORM_ADMIN_PASSWORD=… api node dist/cli/platform-admin.js you@p3hub.ng "Your Name"`.
7. **Plans:** set real prices and limits (`PATCH /api/platform/plans/:code`).

## Releases and rollback

- **CI** ([`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)) runs on every push:
  - lint, typecheck, unit tests;
  - migrations on a fresh database;
  - the cross-tenant and booking-constraint DB suite;
  - the **schema-drift check**;
  - the web build and a dependency audit.
- **Images:** on `main`, CI builds `ghcr.io/<owner>/p3-api` and `p3-web`, tagged with the commit SHA and `latest`.
- **Release:** `bash infra/scripts/deploy.sh <sha>`.
- **Roll back:** `bash infra/scripts/deploy.sh <previous-sha>`. Migrations must stay backward-compatible for this to be safe: add columns first, remove them in a later release.

## Backups (§14)

- **Nightly:** [`backup.sh`](../../infra/scripts/backup.sh) runs `pg_dump` → gzip → GPG (AES-256) → S3-compatible storage. It keeps **14 daily and 8 weekly** copies.
- **Monthly restore drill:** `bash infra/scripts/restore.sh daily/<file>.sql.gz.gpg` restores into a scratch database (`p3_restore_test`). Restoring over the live database is deliberately not automated.
- **Keep these somewhere other than the server:** `BACKUP_ENCRYPTION_PASSPHRASE` and `ENCRYPTION_KEY`. Without the encryption key, a restored database's WhatsApp tokens can't be read.

## Monitoring

| What | Where |
|---|---|
| Health | `GET https://API_DOMAIN/api/health`: Postgres, Redis and worker heartbeat. Point UptimeRobot or Better Stack at it |
| Errors | Sentry (`SENTRY_DSN`, `NEXT_PUBLIC_SENTRY_DSN`) |
| Logs | JSON (pino) to stdout: `docker compose logs -f api worker`. Authorization headers, cookies and signatures are redacted |
| Queues | Bull Board at `/api/ops/queues` (basic auth), or `GET /api/platform/ops/queues` |
| Failed messages | `GET /api/platform/ops/notifications/failed` |
| Usage-limit alerts | Realtime `platform.alert`, the audit log, and SMS to `PLATFORM_ALERT_PHONE` |

## External accounts to set up

These are the only parts that need P3 Hub's own accounts. Everything else is ready.

### Meta (WhatsApp Cloud API)

1. Verify **P3 Consulting Ltd** in Meta Business Manager. Start this early: it can take days to weeks.
2. Create a Meta app with the WhatsApp product. Note the **App Secret**, which goes in `META_APP_SECRET`.
3. **Webhook:**
   - callback URL `https://API_DOMAIN/webhooks/whatsapp`;
   - verify token = your `META_VERIFY_TOKEN`;
   - subscribe to these fields:
     - `messages`
     - `message_template_status_update`
     - `template_category_update`
     - `account_update`
     - `history`
     - `smb_app_state_sync`
     - `smb_message_echoes`
4. **Become a Tech Provider:** App Review for `whatsapp_business_management` and `whatsapp_business_messaging` (Advanced Access), with business verification done.
5. **Embedded Signup configuration** (App Dashboard → Facebook Login for Business → Configurations):
   - choose WhatsApp Embedded Signup, version v4 or later (v2 and v3 are deprecated);
   - put the configuration id in `META_ES_CONFIG_ID` and the app id in `META_APP_ID`;
   - add `APP_DOMAIN` to the allowed domains.
6. **Paying for businesses**, so they never add a card. Choose one:
   - **Become a Solution Partner** (`META_BILLING_MODE=solution_partner`):
     - apply through the Meta Business Partner programme and get a credit line;
     - create a system user with Admin access on P3 Hub's business, generate its token with `business_management`, and set `META_SYSTEM_USER_TOKEN`;
     - find the credit line id (`GET /<P3_business_id>/extendedcredits`) and set `META_CREDIT_LINE_ID` and `META_CREDIT_CURRENCY`.
   - **Or join a Solution Partner's Multi-Partner Solution** (`META_BILLING_MODE=partner_solution`). This is quicker:
     - agree terms with a BSP: they share their credit line with businesses P3 Hub onboards, and invoice P3 Hub;
     - accept the solution in the App Dashboard and set `META_SOLUTION_ID`.
   - Watch `GET /api/platform/billing` after the first connections.
7. **Manual connection** (support, or before Embedded Signup is approved): a system-user token with `whatsapp_business_messaging` and `whatsapp_business_management`, through `PUT /api/admin/integrations/whatsapp` or `PUT /api/platform/tenants/:id/integrations/whatsapp`. Billing is attached the same way.
8. **Templates:** nothing to do by hand. They're submitted automatically on connect; watch their status at `GET …/integrations/whatsapp/templates`.

### Groq (AI chat)

- Create an API key at console.groq.com/keys and set `GROQ_API_KEY`.
- **Upgrade to the Developer plan** before real traffic. The free tier allows about 8,000 tokens a minute; one reply uses about 6,500 (the business details and two steps), so most replies would go to the Gemini fallback.
- In Data Controls, turn off retention of inputs and outputs if you want nothing kept (by default Groq keeps none, except up to 30 days for abuse checks).
- Groq retires models often; check its deprecations page. The default is `openai/gpt-oss-120b`.

### Google Gemini (AI fallback and voice notes)

- Create an API key in Google AI Studio (aistudio.google.com/apikey) under P3 Hub's Google account and set `GEMINI_API_KEY`.
- **Turn on billing** for the Google Cloud project behind the key. On the free tier Google may use prompts to improve its products, and that must not happen with customer chats (NDPA). The paid tier also has higher rate limits.
- Optionally change `LLM_MODEL` (e.g. `gemini-3.8-flash`). Google retires models regularly; check its deprecations page before a model's shutdown date.

### Termii (SMS)

- Create an account and set `TERMII_API_KEY`.
- Register a sender id (e.g. `P3Hub`) and set `TERMII_SENDER_ID`. Approval takes a few days.
- Transactional messages use the `dnd` channel, so they reach numbers on Do-Not-Disturb.

## Go-live checklist

- [ ] Production `.env` complete; `NODE_ENV=production`; `BULL_BOARD_PASSWORD` set
- [ ] `ENCRYPTION_KEY` and backup passphrase stored off the server
- [ ] TLS working for both domains
- [ ] `/api/health` shows all components up; uptime monitor configured
- [ ] Sentry receiving events
- [ ] First nightly backup present in the bucket; restore drill done once
- [ ] Meta webhook verified and subscribed to all seven fields
- [ ] Embedded Signup configured; `META_BILLING_MODE` set; first business shows `attached` in `GET /api/platform/billing`
- [ ] Termii sender id approved
- [ ] First platform admin created; seed accounts **not** present in production
- [ ] Plan prices and limits set to real values
- [ ] Each pilot business: WhatsApp connected, 5/5 templates approved, catalog and hours set, KB articles written, owner alert phone set (the platform onboarding checklist shows all of these)
- [ ] Pilot gate (§15): a week with no lost or double bookings
