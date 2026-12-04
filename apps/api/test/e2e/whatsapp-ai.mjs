// WhatsApp → AI end-to-end test with mock Groq + Gemini + Meta Graph servers on :4599.
// Start the API + worker with: GROQ_BASE_URL=http://localhost:4599/groq/v1 GROQ_API_KEY=test-groq GEMINI_BASE_URL=http://localhost:4599/v1beta GEMINI_API_KEY=test-key META_GRAPH_BASE_URL=http://localhost:4599
// then run: pnpm --filter @p3/api test:e2e:whatsapp
// Mock OpenAI + Meta Graph on :4599, then drive a signed WhatsApp webhook through the real API + worker.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';

const envFile = process.argv[2] ?? new URL('../../../../.env', import.meta.url);
const env = Object.fromEntries(fs.readFileSync(envFile, 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
// E2E_BASE_URL lets tests run against a separate API (e.g. :3002) instead of the live one
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3001';
const API = `${BASE}/api`;
const run = Date.now().toString(36);
const PHONE_ID = '1' + Date.now().toString().slice(-12);
const WABA_ID = '9' + Date.now().toString().slice(-11);
/** Templates the mock Meta account holds: name → { id, status, category } */
const metaTemplates = new Map(); const templateEdits = [];
const sent = []; const llmCalls = []; let groqLimited = false;
let fails = 0;
const ok = (c, label, extra) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${label}`, c ? '' : JSON.stringify(extra)?.slice(0, 600)); if (!c) fails++; };

const mock = http.createServer(async (req, res) => {
  let body = ''; for await (const ch of req) body += ch;
  const json = body ? JSON.parse(body) : {};
  const reply = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url.endsWith('/chat/completions')) {
    llmCalls.push({ ...json, url: req.url, auth: req.headers.authorization });
    // Groq's first call is rate-limited (free tier): the API must fall back to Gemini
    if (req.url.startsWith('/groq/') && !groqLimited) { groqLimited = true; res.writeHead(429, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'Rate limit reached for tokens per minute', type: 'tokens' } })); }
    const last = json.messages.at(-1);
    if (last.role === 'user') {
      return reply({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'list_services', arguments: '{}' }, extra_content: { google: { thought_signature: 'sig-123' } } }] } }] });
    }
    // after the tool result: answer with the real price (₦5,000 = 500000 kobo) — passes the price guardrail
    return reply({ choices: [{ message: { role: 'assistant', content: 'A haircut costs ₦5,000 and takes 30 minutes. Would you like to book?' } }] });
  }
  if (req.method === 'GET' && req.url.includes(PHONE_ID)) return reply({ display_phone_number: '234 801 999 0000', verified_name: 'Smoke' });
  if (req.url.includes(`/${WABA_ID}/message_templates`)) {
    if (req.method === 'POST') {
      if (metaTemplates.has(json.name)) { res.writeHead(400); return res.end(JSON.stringify({ error: { message: 'Content in this language already exists', code: 100 } })); }
      const t = { id: String(7000 + metaTemplates.size), name: json.name, language: json.language, status: 'PENDING', category: json.category, body: json.components?.[0]?.text, example: json.components?.[0]?.example };
      metaTemplates.set(json.name, t);
      return reply({ id: t.id, status: t.status, category: t.category });
    }
    return reply({ data: [...metaTemplates.values()].map(({ id, name, language, status, category }) => ({ id, name, language, status, category })) });
  }
  if (req.method === 'POST' && /\/v[\d.]+\/7\d{3}$/.test(req.url)) { templateEdits.push(req.url); return reply({ success: true }); }
  if (req.method === 'POST' && req.url.endsWith('/messages')) { sent.push(json); return reply({ messages: [{ id: 'wamid.out' + sent.length }] }); }
  res.writeHead(404); res.end('{}');
});
await new Promise((r) => mock.listen(4599, r));

async function call(method, path, { token, body, headers } = {}) {
  const raw = body ? JSON.stringify(body) : undefined;
  const r = await fetch(API + path, { method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: raw });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = t; } return { status: r.status, json: j };
}
const waitFor = async (fn, ms = 20000) => { const end = Date.now() + ms; while (Date.now() < end) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 300)); } return null; };

const slug = `wa-smoke-${run}`;
let r = await call('POST', '/auth/register', { body: { name: 'Owner', email: `wa-${run}@example.com`, password: 'correct-horse-battery', business: { name: 'WA Smoke', slug, vertical: 'salon' } } });
const T = r.json.accessToken;
r = await call('POST', '/admin/services', { token: T, body: { name: 'Haircut', priceKobo: 500000, durationMinutes: 30 } });
const serviceId = r.json.id;
r = await call('POST', '/admin/resources', { token: T, body: { type: 'staff', name: 'Ada', serviceIds: [serviceId] } });
await call('PUT', `/admin/resources/${r.json.id}/hours`, { token: T, body: { rules: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({ weekday, startTime: '09:00', endTime: '17:00' })) } });
r = await call('PUT', '/admin/integrations/whatsapp', { token: T, body: { phoneNumberId: PHONE_ID, wabaId: WABA_ID, accessToken: 'EAAG-test-token-xxxxxxxxxxxxxxxx' } });
ok(r.status === 200 && r.json.whatsappConnected && r.json.waDisplayPhone === '+2348019990000', 'connect WhatsApp (verified against mock Graph)', r);

// ── §6.5 reminder templates are submitted to Meta automatically on connect ──
ok(r.json.templates?.submitted?.length === 5 && metaTemplates.size === 5, 'five templates submitted on connect', r.json.templates);
const sample = metaTemplates.get('booking_reminder');
ok(sample?.category === 'UTILITY' && sample.body.includes('{{5}}') && sample.example?.body_text?.[0]?.length === 5, 'template has body, category and examples', sample);
r = await call('GET', '/admin/integrations/whatsapp/templates', { token: T });
ok(r.status === 200 && r.json.templates.every((t) => t.status === 'PENDING') && r.json.ready === false, 'templates pending review', r.json);
r = await call('POST', '/admin/integrations/whatsapp/templates/submit', { token: T, body: {} });
ok(r.status === 200 && r.json.submitted.length === 0 && metaTemplates.size === 5, 'submitting again creates no duplicates', r.json);

async function signedPost(payload) {
  const raw = JSON.stringify(payload);
  const sig = 'sha256=' + crypto.createHmac('sha256', env.META_APP_SECRET).update(raw).digest('hex');
  return fetch(`${BASE}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body: raw });
}
const templateEvent = (t, event, reason = 'NONE') => signedPost({ object: 'whatsapp_business_account', entry: [{ id: WABA_ID, time: Date.now(), changes: [{ field: 'message_template_status_update', value: {
  event, message_template_id: Number(t.id), message_template_name: t.name, message_template_language: t.language, reason } }] }] });
const templatesNow = async () => (await call('GET', '/admin/integrations/whatsapp/templates', { token: T })).json;

for (const t of metaTemplates.values()) { t.status = 'APPROVED'; await templateEvent(t, 'APPROVED'); }
const approved = await waitFor(async () => { const j = await templatesNow(); return j.ready ? j : null; });
ok(!!approved && approved.approved === 5 && approved.templatesEnabled === true, 'Meta approval webhooks → templates ready', await templatesNow());

const cancelled = metaTemplates.get('booking_cancelled');
cancelled.status = 'REJECTED';
await templateEvent(cancelled, 'REJECTED', 'INVALID_FORMAT');
const rejected = await waitFor(async () => { const j = await templatesNow(); const row = j.templates.find((x) => x.name === 'booking_cancelled'); return row?.status === 'REJECTED' ? row : null; });
ok(!!rejected && rejected.usable === false && rejected.rejectedReason === 'INVALID_FORMAT', 'rejection recorded with reason', rejected);
r = await call('POST', '/admin/integrations/whatsapp/templates/submit', { token: T, body: { resubmit: true } });
ok(r.status === 200 && templateEdits.some((u) => u.endsWith('/' + cancelled.id)) && r.json.templates.find((x) => x.name === 'booking_cancelled')?.status === 'PENDING', 'rejected template edited and resubmitted', { edits: templateEdits, r: r.json });
cancelled.status = 'APPROVED';
await templateEvent(cancelled, 'APPROVED');

// Meta reclassifies a template as marketing → stop using it (costs more, §16)
const queueCalled = metaTemplates.get('queue_called');
await signedPost({ object: 'whatsapp_business_account', entry: [{ id: WABA_ID, time: Date.now(), changes: [{ field: 'template_category_update', value: {
  message_template_id: Number(queueCalled.id), message_template_name: 'queue_called', message_template_language: 'en', previous_category: 'UTILITY', new_category: 'MARKETING' } }] }] });
const marketing = await waitFor(async () => { const j = await templatesNow(); const row = j.templates.find((x) => x.name === 'queue_called'); return row?.category === 'MARKETING' ? row : null; });
ok(!!marketing && marketing.usable === false, 'template reclassified as marketing is not used', marketing);

// The sync endpoint reads Meta's current state
queueCalled.category = 'UTILITY';
r = await call('POST', '/admin/integrations/whatsapp/templates/sync', { token: T });
ok(r.status === 200 && r.json.templates.find((x) => x.name === 'queue_called')?.usable === true, 'manual sync picks up Meta state', r.json);

// A customer who never messaged (window closed) gets the booking confirmation as an approved template
const fresh = '2348035550000';
const tomorrow = new Date(Date.now() + 86400e3).toISOString().slice(0, 10);
const slots = (await call('GET', `/admin/availability?serviceId=${serviceId}&date=${tomorrow}`, { token: T })).json;
const slotList = slots.slots ?? slots;
r = await call('POST', '/admin/bookings', { token: T, body: { customer: { phone: '+' + fresh, name: 'Femi' }, target: { kind: 'slot', serviceId, startsAt: slotList.at(-1).startsAt ?? slotList.at(-1).start } } });
ok(r.status === 201, 'booking for a customer with no open chat', r);
const viaTemplate = await waitFor(() => sent.find((m) => m.type === 'template' && m.to === fresh), 90000);
ok(viaTemplate?.template?.name === 'booking_confirmed' && viaTemplate.template.components?.[0]?.parameters?.length === 5, 'confirmation sent as the approved template', { sent: sent.filter((m) => m.to === fresh) });

const customer = '2348031234567';
let seq = 0;
async function inbound(text) {
  const payload = { object: 'whatsapp_business_account', entry: [{ id: WABA_ID, changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp', metadata: { display_phone_number: '2348019990000', phone_number_id: PHONE_ID },
    contacts: [{ profile: { name: 'Kemi' }, wa_id: customer }],
    messages: [{ from: customer, id: `wamid.in.${run}.${++seq}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }],
  } }] }] };
  const raw = JSON.stringify(payload);
  const sig = 'sha256=' + crypto.createHmac('sha256', env.META_APP_SECRET).update(raw).digest('hex');
  const res = await fetch(`${BASE}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body: raw });
  return { res, raw, sig };
}

// Bad signature is rejected
r = await fetch(`${BASE}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=deadbeef' }, body: '{}' });
ok(r.status === 401 || r.status === 403, 'unsigned webhook rejected', r.status);

const first = await inbound('How much is a haircut?');
ok(first.res.status === 200, 'signed webhook accepted', first.res.status);
const textReply = await waitFor(() => sent.find((m) => m.type === 'text' && m.to?.includes(customer)));
ok(!!textReply && textReply.text.body.includes('₦5,000'), 'AI reply delivered over WhatsApp', { sent, llmCalls: llmCalls.length });
ok(llmCalls.length >= 2 && llmCalls[0].tools?.some((t) => t.function.name === 'list_services'), 'agent used tools (2 LLM rounds)', llmCalls.length);
ok(llmCalls[0]?.messages?.[0]?.content?.includes('WA Smoke'), 'system prompt names the business');
ok(llmCalls[0]?.url === '/groq/v1/chat/completions' && llmCalls[0].auth === 'Bearer test-groq' && llmCalls[0].model === 'openai/gpt-oss-120b', 'Groq tried first', { url: llmCalls[0]?.url, model: llmCalls[0]?.model });
ok(llmCalls[1]?.url === '/v1beta/openai/chat/completions' && llmCalls[1].auth === 'Bearer test-key' && llmCalls[1].model?.startsWith('gemini') && llmCalls[1].reasoning_effort, 'Groq rate limit → Gemini fallback answered', { url: llmCalls[1]?.url, model: llmCalls[1]?.model });
const back = llmCalls[2]?.messages?.find((m) => m.tool_calls);
ok(llmCalls[2]?.url === '/groq/v1/chat/completions' && back && back.tool_calls[0].extra_content === undefined, 'next round back on Groq, without Gemini-only fields', { url: llmCalls[2]?.url, back });

// Duplicate delivery of the same event is ignored (idempotency)
const before = sent.length;
await fetch(`${BASE}/webhooks/whatsapp`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': first.sig }, body: first.raw });
await new Promise((r) => setTimeout(r, 3000));
ok(sent.length === before, 'duplicate webhook ignored', { before, after: sent.length });

// Conversation appears in the staff inbox
r = await call('GET', '/admin/conversations', { token: T });
const convs = r.json.items ?? r.json.data ?? r.json;
const conv = Array.isArray(convs) ? convs[0] : null;
ok(r.status === 200 && conv, 'conversation in inbox', r.json);

// Handoff keyword → HUMAN mode, AI stops replying
const llmBefore = llmCalls.length;
await inbound('I want to talk to a human please');
const handoff = await waitFor(() => sent.slice(before).find((m) => m.type === 'text'));
ok(!!handoff, 'handoff acknowledgement sent', sent.slice(before));
r = await call('GET', '/admin/conversations', { token: T });
const c2 = (r.json.items ?? r.json.data ?? r.json)[0];
ok(c2?.mode === 'HUMAN', 'conversation switched to HUMAN', c2);
ok(llmCalls.length === llmBefore, 'LLM not called for handoff', { llmBefore, now: llmCalls.length });

// Staff reply goes out over WhatsApp
const n = sent.length;
r = await call('POST', `/admin/conversations/${c2.id}/messages`, { token: T, body: { text: 'Hi Kemi, Ada here. How can I help?' } });
ok(r.status === 201 || r.status === 200, 'staff reply accepted', r);
ok(!!(await waitFor(() => sent.length > n)), 'staff reply delivered', sent.slice(n));

// §16 plan cap: once the monthly AI reply cap is used up, chats go to staff (needs the seeded admin@p3hub.test)
const admin = await call('POST', '/auth/login', { body: { email: 'admin@p3hub.test', password: 'DemoPassword123!' } });
if (admin.status === 200) {
  const A = admin.json.accessToken;
  const planCode = `nocap-${run}`.slice(0, 31);
  await call('POST', '/platform/plans', { token: A, body: { code: planCode, name: 'Zero AI', priceKobo: 0, aiReplyCap: 1 } });
  const me = await call('GET', '/auth/me', { token: T });
  await call('PATCH', `/platform/tenants/${me.json.tenant.id}`, { token: A, body: { plan: planCode } });
  r = await call('POST', `/admin/conversations/${c2.id}/release`, { token: T });
  ok(r.status === 200, 'hand chat back to AI', r);
  const llmBefore2 = llmCalls.length;
  await inbound('Do you open on Sunday?');
  const c3 = await waitFor(async () => {
    const list = await call('GET', '/admin/conversations', { token: T });
    const c = (list.json.items ?? [])[0];
    return c?.mode === 'HUMAN' ? c : null;
  });
  ok(!!c3, 'AI reply cap reached → chat goes to staff', c3);
  ok(llmCalls.length === llmBefore2, 'LLM not called past the cap', { llmBefore2, now: llmCalls.length });
  await call('PATCH', `/platform/tenants/${me.json.tenant.id}`, { token: A, body: { plan: 'pilot' } });
  await call('DELETE', `/platform/plans/${planCode}`, { token: A });
} else {
  console.log('SKIP  AI cap check (run pnpm db:seed for admin@p3hub.test)');
}

await call('DELETE', '/admin/tenant', { token: T, body: { confirmSlug: slug } });
mock.close();
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
