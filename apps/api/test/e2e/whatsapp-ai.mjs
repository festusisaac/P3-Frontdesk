// WhatsApp → AI end-to-end test with mock OpenAI + Meta Graph servers on :4599.
// Start the API + worker with: OPENAI_BASE_URL=http://localhost:4599/v1 META_GRAPH_BASE_URL=http://localhost:4599 OPENAI_API_KEY=sk-test
// then run: pnpm --filter @p3/api test:e2e:whatsapp
// Mock OpenAI + Meta Graph on :4599, then drive a signed WhatsApp webhook through the real API + worker.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';

const envFile = process.argv[2] ?? new URL('../../../../.env', import.meta.url);
const env = Object.fromEntries(fs.readFileSync(envFile, 'utf8').split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
const API = 'http://localhost:3001/api';
const run = Date.now().toString(36);
const PHONE_ID = '1' + Date.now().toString().slice(-12);
const sent = []; const llmCalls = [];
let fails = 0;
const ok = (c, label, extra) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${label}`, c ? '' : JSON.stringify(extra)?.slice(0, 600)); if (!c) fails++; };

const mock = http.createServer(async (req, res) => {
  let body = ''; for await (const ch of req) body += ch;
  const json = body ? JSON.parse(body) : {};
  const reply = (o) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  if (req.url.endsWith('/chat/completions')) {
    llmCalls.push(json);
    const last = json.messages.at(-1);
    if (last.role === 'user') {
      return reply({ choices: [{ message: { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'list_services', arguments: '{}' } }] } }] });
    }
    // after the tool result: answer with the real price (₦5,000 = 500000 kobo) — passes the price guardrail
    return reply({ choices: [{ message: { role: 'assistant', content: 'A haircut costs ₦5,000 and takes 30 minutes. Would you like to book?' } }] });
  }
  if (req.method === 'GET' && req.url.includes(PHONE_ID)) return reply({ display_phone_number: '234 801 999 0000', verified_name: 'Smoke' });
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
r = await call('PUT', '/admin/integrations/whatsapp', { token: T, body: { phoneNumberId: PHONE_ID, wabaId: '9988776655', accessToken: 'EAAG-test-token-xxxxxxxxxxxxxxxx' } });
ok(r.status === 200 && r.json.whatsappConnected && r.json.waDisplayPhone === '+2348019990000', 'connect WhatsApp (verified against mock Graph)', r);

const customer = '2348031234567';
let seq = 0;
async function inbound(text) {
  const payload = { object: 'whatsapp_business_account', entry: [{ id: '9988776655', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp', metadata: { display_phone_number: '2348019990000', phone_number_id: PHONE_ID },
    contacts: [{ profile: { name: 'Kemi' }, wa_id: customer }],
    messages: [{ from: customer, id: `wamid.in.${run}.${++seq}`, timestamp: String(Math.floor(Date.now() / 1000)), type: 'text', text: { body: text } }],
  } }] }] };
  const raw = JSON.stringify(payload);
  const sig = 'sha256=' + crypto.createHmac('sha256', env.META_APP_SECRET).update(raw).digest('hex');
  const res = await fetch('http://localhost:3001/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': sig }, body: raw });
  return { res, raw, sig };
}

// Bad signature is rejected
r = await fetch('http://localhost:3001/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=deadbeef' }, body: '{}' });
ok(r.status === 401 || r.status === 403, 'unsigned webhook rejected', r.status);

const first = await inbound('How much is a haircut?');
ok(first.res.status === 200, 'signed webhook accepted', first.res.status);
const textReply = await waitFor(() => sent.find((m) => m.type === 'text' && m.to?.includes(customer)));
ok(!!textReply && textReply.text.body.includes('₦5,000'), 'AI reply delivered over WhatsApp', { sent, llmCalls: llmCalls.length });
ok(llmCalls.length >= 2 && llmCalls[0].tools?.some((t) => t.function.name === 'list_services'), 'agent used tools (2 LLM rounds)', llmCalls.length);
ok(llmCalls[0]?.messages?.[0]?.content?.includes('WA Smoke'), 'system prompt names the business');

// Duplicate delivery of the same event is ignored (idempotency)
const before = sent.length;
await fetch('http://localhost:3001/webhooks/whatsapp', { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': first.sig }, body: first.raw });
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
