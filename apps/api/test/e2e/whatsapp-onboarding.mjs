// Embedded Signup + P3 Hub billing end-to-end test, with a mock Meta Graph server on :4599.
// Start the API + worker with:
//   META_GRAPH_BASE_URL=http://localhost:4599 META_APP_ID=1234567 META_ES_CONFIG_ID=7654321
//   META_BILLING_MODE=solution_partner META_SYSTEM_USER_TOKEN=sys-token-test META_CREDIT_LINE_ID=900100200
// then run: pnpm --filter @p3/api test:e2e:onboarding   (needs pnpm db:seed for the platform checks)
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';

const envFile = process.argv[2] ?? new URL('../../../../.env', import.meta.url);
const env = Object.fromEntries(fs.readFileSync(envFile, 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
// E2E_BASE_URL lets tests run against a separate API (e.g. :3002) instead of the live one
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3001';
const API = `${BASE}/api`;
const run = Date.now().toString(36);
const stamp = Date.now().toString();
const WABA_A = '8' + stamp.slice(-11), PHONE_A = '6' + stamp.slice(-11);
const WABA_B = '7' + stamp.slice(-11), PHONE_B = '5' + stamp.slice(-11);
const CREDIT_LINE = '900100200', CREDENTIAL = 'cred-900100200';
let fails = 0;
const ok = (c, label, extra) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${label}`, c ? '' : JSON.stringify(extra)?.slice(0, 600)); if (!c) fails++; };

// ── Mock Meta ──
const calls = []; const funding = new Map(); const templates = new Map(); const sent = [];
let failTemplatesWithPaymentIssue = false;
const mock = http.createServer(async (req, res) => {
  let body = ''; for await (const ch of req) body += ch;
  const json = body ? JSON.parse(body) : {};
  const url = new URL(req.url, 'http://x');
  const path = url.pathname.replace(/^\/v[\d.]+\//, '');
  calls.push({ method: req.method, path, query: Object.fromEntries(url.searchParams), body: json, auth: req.headers.authorization });
  const reply = (o, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };

  if (path === 'oauth/access_token') {
    if (url.searchParams.get('client_id') !== '1234567' || url.searchParams.get('code') === 'expired-code-123') return reply({ error: { message: 'Invalid verification code', code: 100 } }, 400);
    return reply({ access_token: `EAAG-business-${url.searchParams.get('code')}`, token_type: 'bearer' });
  }
  for (const [waba, phone, name] of [[WABA_A, PHONE_A, '234 801 111 0000'], [WABA_B, PHONE_B, '234 802 222 0000']]) {
    if (path === `${waba}/phone_numbers`) return reply({ data: [{ id: phone, display_phone_number: name, verified_name: 'Biz' }] });
    if (path === `${waba}/subscribed_apps`) return reply({ success: true });
    if (path === waba && url.searchParams.get('fields') === 'primary_funding_id') return reply({ id: waba, ...(funding.has(waba) ? { primary_funding_id: funding.get(waba) } : {}) });
    if (path === `${waba}/message_templates`) {
      if (req.method === 'POST') { const t = { id: String(8000 + templates.size), name: json.name, language: json.language, status: 'PENDING', category: json.category, waba }; templates.set(`${waba}:${json.name}`, t); return reply({ id: t.id, status: 'PENDING', category: t.category }); }
      return reply({ data: [...templates.values()].filter((t) => t.waba === waba).map(({ id, name, language, status, category }) => ({ id, name, language, status, category })) });
    }
    if (path === `${phone}/register`) return reply({ success: true });
    if (path === `${phone}/smb_app_data`) return reply({ messaging_product: 'whatsapp', request_id: `req-${json.sync_type}` });
    if (path === phone) return reply({ display_phone_number: name, verified_name: 'Biz' });
    if (path === `${phone}/messages`) {
      if (json.type === 'template' && failTemplatesWithPaymentIssue) return reply({ error: { message: 'Business eligibility payment issue', code: 131042 } }, 400);
      sent.push(json); return reply({ messages: [{ id: 'wamid.o' + sent.length }] });
    }
  }
  if (path === `${CREDIT_LINE}/whatsapp_credit_sharing_and_attach`) {
    funding.set(url.searchParams.get('waba_id'), CREDENTIAL);
    return reply({ allocation_config_id: `alloc-${url.searchParams.get('waba_id')}`, waba_id: url.searchParams.get('waba_id') });
  }
  if (path.startsWith('alloc-') && url.searchParams.get('fields') === 'receiving_credential') return reply({ id: path, receiving_credential: { id: CREDENTIAL } });
  reply({ error: { message: `mock: no route ${req.method} ${path}` } }, 404);
});
await new Promise((r) => mock.listen(4599, r));

async function call(method, p, { token, body } = {}) {
  const r = await fetch(API + p, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, json: j };
}
const waitFor = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 300)); } return null; };
async function webhook(payload) {
  const raw = JSON.stringify(payload);
  const sig = 'sha256=' + crypto.createHmac('sha256', env.META_APP_SECRET).update(raw).digest('hex');
  return fetch(`${BASE}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body: raw });
}
const register = async (tag, vertical = 'salon') => {
  const r = await call('POST', '/auth/register', { body: { name: 'Owner', email: `es-${tag}-${run}@example.com`, password: 'correct-horse-battery', business: { name: `ES ${tag}`, slug: `es-${tag}-${run}`, vertical } } });
  return { token: r.json.accessToken, slug: `es-${tag}-${run}`, id: r.json.tenant?.id };
};

// ── 1. Cloud API number through Embedded Signup ──
const A = await register('cloud');
let r = await call('GET', '/admin/integrations/whatsapp/signup-config', { token: A.token });
ok(r.status === 200 && r.json.enabled && r.json.appId === '1234567' && r.json.login.coexistence.extras.featureType === 'whatsapp_business_app_onboarding' && r.json.billingMode === 'solution_partner' && !JSON.stringify(r.json).includes('sys-token'), 'signup config for the web app (no secrets)', r.json);

r = await call('POST', '/admin/integrations/whatsapp/embedded-signup', { token: A.token, body: { code: 'expired-code-123', wabaId: WABA_A, phoneNumberId: PHONE_A } });
ok(r.status === 400 && r.json.error?.code === 'WHATSAPP_SIGNUP_FAILED', 'bad or expired code is rejected clearly', r);

r = await call('POST', '/admin/integrations/whatsapp/embedded-signup', { token: A.token, body: { code: 'good-code-aaaaaaaa', wabaId: WABA_A, phoneNumberId: PHONE_A, businessId: '11223344', mode: 'cloud' } });
ok(r.status === 200 && r.json.whatsappConnected && r.json.onboardingMode === 'embedded' && r.json.waDisplayPhone === '+2348011110000', 'Embedded Signup connects the business’s own number', r.json);
ok(calls.some((c) => c.path === `${WABA_A}/subscribed_apps` && c.method === 'POST' && c.auth === 'Bearer EAAG-business-good-code-aaaaaaaa'), 'app subscribed to the WABA with the business token');
const reg = calls.find((c) => c.path === `${PHONE_A}/register`);
ok(reg && /^\d{6}$/.test(reg.body.pin) && reg.body.messaging_product === 'whatsapp', 'number registered for Cloud API with a 6-digit PIN', reg);
const share = calls.find((c) => c.path === `${CREDIT_LINE}/whatsapp_credit_sharing_and_attach`);
ok(share && share.query.waba_id === WABA_A && share.query.waba_currency === 'USD' && share.auth === 'Bearer sys-token-test', 'P3 Hub credit line shared + attached with the system token', share);
ok(r.json.billing?.status === 'attached', 'billing verified: WABA funded by P3 Hub’s credit line', r.json.billing);
ok(r.json.templates?.submitted?.length === 5, 'reminder templates submitted to the new account', r.json.templates);

// Reconnect (same WABA) must not attach the credit line twice (it can't be changed once attached)
const sharesBefore = calls.filter((c) => c.path.endsWith('whatsapp_credit_sharing_and_attach')).length;
r = await call('POST', '/admin/integrations/whatsapp/embedded-signup', { token: A.token, body: { code: 'good-code-again-aaa', wabaId: WABA_A, phoneNumberId: PHONE_A } });
ok(r.status === 200 && calls.filter((c) => c.path.endsWith('whatsapp_credit_sharing_and_attach')).length === sharesBefore && r.json.billing?.status === 'attached', 'reconnecting does not attach the credit line twice', r.json.billing);

// Another business can't take the same number
const X = await register('thief');
r = await call('POST', '/admin/integrations/whatsapp/embedded-signup', { token: X.token, body: { code: 'thief-code-aaaaaaa', wabaId: WABA_A, phoneNumberId: PHONE_A } });
ok(r.status === 409, 'a number connected to one business cannot be connected to another', r);

// ── 2. Coexistence: keep using the WhatsApp Business app on the same number ──
const B = await register('coex');
const regsBefore = calls.filter((c) => c.path.endsWith('/register')).length;
r = await call('POST', '/admin/integrations/whatsapp/embedded-signup', { token: B.token, body: { code: 'coex-code-bbbbbbbb', wabaId: WABA_B, mode: 'coexistence' } });
ok(r.status === 200 && r.json.waPhoneNumberId === PHONE_B && r.json.onboardingMode === 'coexistence', 'coexistence: number found from the WABA', r.json);
ok(calls.filter((c) => c.path.endsWith('/register')).length === regsBefore, 'coexistence: number is not re-registered');
const syncs = calls.filter((c) => c.path === `${PHONE_B}/smb_app_data`).map((c) => c.body.sync_type);
ok(syncs.includes('smb_app_state_sync') && syncs.includes('history') && r.json.coexistenceSync?.history?.requestId === 'req-history', 'coexistence: contacts + chat history sync requested', { syncs, sync: r.json.coexistenceSync });
ok(r.json.billing?.status === 'attached', 'coexistence business is paid for by P3 Hub too', r.json.billing);

await webhook({ object: 'whatsapp_business_account', entry: [{ id: WABA_B, time: Date.now(), changes: [{ field: 'history', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: PHONE_B }, history: [{ metadata: { phase: 0, chunk_order: 1, progress: 40 }, threads: [] }] } }] }] });
const progress = await waitFor(async () => { const t = await call('GET', '/admin/tenant', { token: B.token }); return t.json.integrations?.coexistenceSync?.history?.progress === 40 ? t.json.integrations.coexistenceSync : null; });
ok(!!progress, 'history sync progress recorded from the webhook', progress);

// The owner disconnects us in Meta / the app → PARTNER_REMOVED
await webhook({ object: 'whatsapp_business_account', entry: [{ id: WABA_B, time: Date.now(), changes: [{ field: 'account_update', value: { event: 'PARTNER_REMOVED', waba_info: { waba_id: WABA_B } } }] }] });
const gone = await waitFor(async () => { const t = await call('GET', '/admin/tenant', { token: B.token }); return t.json.integrations?.whatsappConnected === false ? t.json.integrations : null; });
ok(!!gone, 'PARTNER_REMOVED disconnects WhatsApp for that business', gone);

// ── 3. Meta refuses a paid message for lack of funding → flagged, SMS fallback ──
for (const t of [...templates.values()].filter((x) => x.waba === WABA_A)) {
  await webhook({ object: 'whatsapp_business_account', entry: [{ id: WABA_A, time: Date.now(), changes: [{ field: 'message_template_status_update', value: { event: 'APPROVED', message_template_id: Number(t.id), message_template_name: t.name, message_template_language: t.language, reason: 'NONE' } }] }] });
}
await waitFor(async () => (await call('GET', '/admin/integrations/whatsapp/templates', { token: A.token })).json.ready);
failTemplatesWithPaymentIssue = true;
r = await call('POST', '/admin/services', { token: A.token, body: { name: 'Haircut', priceKobo: 500000, durationMinutes: 30 } });
const serviceId = r.json.id;
r = await call('POST', '/admin/resources', { token: A.token, body: { type: 'staff', name: 'Ada', serviceIds: [serviceId] } });
await call('PUT', `/admin/resources/${r.json.id}/hours`, { token: A.token, body: { rules: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, startTime: '09:00', endTime: '17:00' })) } });
const tomorrow = new Date(Date.now() + 86400e3).toISOString().slice(0, 10);
const slots = (await call('GET', `/admin/availability?serviceId=${serviceId}&date=${tomorrow}`, { token: A.token })).json;
const list = slots.slots ?? slots;
await call('POST', '/admin/bookings', { token: A.token, body: { customer: { phone: '+2348039990001', name: 'Tunde' }, target: { kind: 'slot', serviceId, startsAt: list.at(-1).startsAt ?? list.at(-1).start } } });
const failed = await waitFor(async () => { const t = await call('GET', '/admin/tenant', { token: A.token }); return t.json.integrations?.billing?.status === 'failed' ? t.json.integrations.billing : null; }, 90000);
ok(!!failed && failed.error.includes('payment'), 'payment refusal from Meta flags billing as failed', failed);
failTemplatesWithPaymentIssue = false;

// ── 4. P3 Hub sees and fixes billing ──
const admin = await call('POST', '/auth/login', { body: { email: 'admin@p3hub.test', password: 'DemoPassword123!' } });
if (admin.status === 200) {
  const P = admin.json.accessToken;
  r = await call('GET', '/platform/billing', { token: P });
  const row = r.json.businesses?.find((b) => b.tenantId === A.id);
  ok(r.status === 200 && r.json.mode === 'solution_partner' && row?.waBillingStatus === 'failed', 'platform billing overview shows the problem', { mode: r.json.mode, row });
  r = await call('POST', `/platform/tenants/${A.id}/integrations/whatsapp/billing`, { token: P });
  ok(r.status === 200 && r.json.status === 'attached', 'platform re-verifies billing → attached', r.json);
  r = await call('GET', `/platform/tenants/${A.id}`, { token: P });
  ok(r.json.checklist?.billingAttached === true && r.json.whatsapp?.onboardingMode === 'embedded', 'onboarding checklist shows billing attached', r.json.checklist);
} else {
  console.log('SKIP  platform checks (run pnpm db:seed)');
}

for (const t of [A, B, X]) await call('DELETE', '/admin/tenant', { token: t.token, body: { confirmSlug: t.slug } });
mock.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
