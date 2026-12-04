// P3 Hub platform-admin end-to-end test (§5 super-admin, §16 plans and usage).
// Needs the API + worker running (pnpm dev) and the dev seed (pnpm db:seed → admin@p3hub.test).
// Run: pnpm --filter @p3/api test:e2e:platform
// Creates a throwaway business, plan and admin, and removes them at the end.
// E2E_BASE_URL lets tests run against a separate API (e.g. :3002) instead of the live one
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3001';
const API = `${BASE}/api`;
const run = Date.now().toString(36);
let fails = 0;
const ok = (c, label, extra) => { console.log(`${c ? 'PASS' : 'FAIL'}  ${label}`, c ? '' : JSON.stringify(extra)?.slice(0, 500)); if (!c) fails++; };

async function call(method, path, { token, body } = {}) {
  const r = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const t = await r.text(); let json; try { json = JSON.parse(t); } catch { json = t; }
  return { status: r.status, json };
}
const login = (email, password) => call('POST', '/auth/login', { body: { email, password } });

// ── Sign in as P3 Hub ──
let r = await login('admin@p3hub.test', 'DemoPassword123!');
ok(r.status === 200 && r.json.user?.isPlatformAdmin, 'platform admin signs in', r);
const A = r.json.accessToken;

r = await call('GET', '/platform/overview', { token: A });
ok(r.status === 200 && typeof r.json.tenants?.total === 'number' && 'mrrKobo' in r.json, 'overview', r);

// ── Plans ──
const planCode = `smoke-${run}`.slice(0, 31);
r = await call('POST', '/platform/plans', { token: A, body: { code: planCode, name: 'Smoke plan', priceKobo: 1000000, staffSeatCap: 2, waMessageCap: 100, aiReplyCap: 50 } });
ok(r.status === 201 && r.json.code === planCode, 'create plan', r);
r = await call('POST', '/platform/plans', { token: A, body: { code: planCode, name: 'Dup', priceKobo: 0 } });
ok(r.status === 409, 'duplicate plan code rejected', r);
r = await call('GET', '/platform/plans', { token: A });
ok(r.status === 200 && r.json.some((p) => p.code === 'pilot') && r.json.some((p) => p.code === planCode), 'list plans (default + new)', r);

// ── Onboard a business on someone's behalf ──
const slug = `hub-smoke-${run}`;
const ownerEmail = `hub-owner-${run}@example.com`;
r = await call('POST', '/platform/tenants', { token: A, body: { business: { name: 'Hub Smoke Salon', slug, vertical: 'salon' }, plan: planCode, owner: { email: ownerEmail, name: 'Ngozi' }, internalNotes: 'Signed up at the Lagos expo' } });
ok(r.status === 201 && r.json.ownerInvite?.inviteUrl && r.json.tenant?.status === 'onboarding', 'create business + owner invite', r);
const tenantId = r.json.tenant?.id;
const inviteToken = new URL(r.json.ownerInvite.inviteUrl).searchParams.get('token');
ok(r.json.tenant?.checklist && r.json.tenant.checklist.ownerJoined === false && r.json.tenant.checklist.whatsappConnected === false, 'onboarding checklist', r.json.tenant?.checklist);

r = await call('POST', '/auth/invite/accept', { body: { token: inviteToken, name: 'Ngozi Owner', password: 'owner-password-123' } });
ok(r.status === 200 && r.json.tenant?.id === tenantId && r.json.tenant.role === 'owner', 'owner accepts invite', r);
const O = r.json.accessToken;

r = await call('GET', '/platform/overview', { token: O });
ok(r.status === 403, 'business owner cannot use platform routes', r);

r = await call('GET', `/platform/tenants?q=${encodeURIComponent('hub smoke')}`, { token: A });
ok(r.status === 200 && r.json.items.some((t) => t.id === tenantId), 'search businesses by name', r);
r = await call('GET', `/platform/tenants?q=${encodeURIComponent(ownerEmail)}`, { token: A });
ok(r.status === 200 && r.json.items.some((t) => t.id === tenantId), 'search businesses by owner email', r);
r = await call('GET', `/platform/tenants/${tenantId}`, { token: A });
ok(r.status === 200 && r.json.checklist.ownerJoined && r.json.plan.code === planCode && r.json.internalNotes && !JSON.stringify(r.json).includes('AccessTokenEnc'), 'business detail (no secrets)', r);

// ── Plan seat limit applies to the business ──
r = await call('POST', '/admin/team', { token: O, body: { email: `hub-staff1-${run}@example.com`, role: 'staff' } });
ok(r.status === 201, 'owner invites 1 staff (2 seats)', r);
r = await call('POST', '/admin/team', { token: O, body: { email: `hub-staff2-${run}@example.com`, role: 'staff' } });
ok(r.status === 403 && r.json.error?.code === 'SEAT_LIMIT', 'seat limit enforced', r);
r = await call('PATCH', `/platform/tenants/${tenantId}`, { token: A, body: { plan: 'growth' } });
ok(r.status === 200 && r.json.plan.code === 'growth', 'upgrade plan', r);
r = await call('POST', '/admin/team', { token: O, body: { email: `hub-staff2-${run}@example.com`, role: 'staff' } });
ok(r.status === 201, 'invite works after upgrade', r);
r = await call('PATCH', `/platform/tenants/${tenantId}`, { token: A, body: { plan: 'no-such-plan' } });
ok(r.status === 400, 'unknown plan rejected', r);

// ── Support session ──
r = await call('POST', `/platform/tenants/${tenantId}/support-session`, { token: A, body: { reason: 'Help setting up services' } });
ok(r.status === 201 && r.json.accessToken && r.json.tenant.id === tenantId, 'start support session', r);
const S = r.json.accessToken;
r = await call('POST', '/admin/services', { token: S, body: { name: 'Braids', priceKobo: 1500000, durationMinutes: 120 } });
ok(r.status === 201, 'support session can act in the business', r);
r = await call('GET', '/platform/overview', { token: S });
ok(r.status === 403, 'support token cannot reach platform routes', r);
r = await call('GET', `/platform/audit-logs?tenantId=${tenantId}&action=catalog.`, { token: A });
ok(r.status === 200 && r.json.items[0]?.diff?.viaSupportSession === true, 'support-session actions are tagged in the audit log', r.json.items?.[0]);

// ── Suspension takes effect immediately ──
r = await call('POST', `/platform/tenants/${tenantId}/suspend`, { token: A, body: { reason: 'Unpaid invoice' } });
ok(r.status === 200 && r.json.status === 'suspended' && r.json.suspendedReason === 'Unpaid invoice', 'suspend business', r);
r = await call('GET', '/admin/tenant', { token: O });
ok(r.status === 403 && r.json.error?.code === 'TENANT_SUSPENDED', 'owner’s live token blocked at once', r);
r = await call('GET', `/public/${slug}`);
ok(r.status === 404, 'public page hidden while suspended', r);
r = await call('POST', `/platform/tenants/${tenantId}/suspend`, { token: A, body: { reason: 'again' } });
ok(r.status === 409, 'double suspend rejected', r);
r = await call('POST', `/platform/tenants/${tenantId}/reactivate`, { token: A });
ok(r.status === 200 && r.json.status === 'onboarding' && !r.json.suspendedAt, 'reactivate (back to onboarding: no WhatsApp yet)', r);
r = await call('GET', '/admin/tenant', { token: O });
ok(r.status === 200, 'owner token works again', r);

// ── Users: disable / enable ──
r = await call('GET', `/platform/users?q=${encodeURIComponent(ownerEmail)}`, { token: A });
const ownerUser = r.json.items?.[0];
ok(r.status === 200 && ownerUser?.email === ownerEmail && ownerUser.memberships?.[0]?.tenant?.id === tenantId, 'find user', r);
r = await call('POST', `/platform/users/${ownerUser.id}/disable`, { token: A, body: { reason: 'Reported for spam' } });
ok(r.status === 200 && r.json.disabledAt, 'disable user', r);
r = await call('GET', '/admin/tenant', { token: O });
ok(r.status === 403 && r.json.error?.code === 'ACCOUNT_DISABLED', 'disabled user’s live token blocked', r);
r = await login(ownerEmail, 'owner-password-123');
ok(r.status === 403 && r.json.error?.code === 'ACCOUNT_DISABLED', 'disabled user cannot sign in', r);
r = await call('POST', `/platform/users/${ownerUser.id}/enable`, { token: A });
ok(r.status === 200 && !r.json.disabledAt, 'enable user', r);
r = await login(ownerEmail, 'owner-password-123');
ok(r.status === 200, 'user signs in again', r);
r = await call('POST', `/platform/users/${ownerUser.id}/revoke-sessions`, { token: A });
ok(r.status === 200 && r.json.revoked >= 1, 'revoke sessions', r);

// ── Platform admins ──
const adminEmail = `hub-admin-${run}@example.com`;
r = await call('POST', '/platform/admins', { token: A, body: { email: adminEmail, name: 'Second Admin', password: 'second-admin-pass-1' } });
ok(r.status === 201, 'add platform admin', r);
const newAdminId = r.json.id;
r = await login(adminEmail, 'second-admin-pass-1');
const B = r.json.accessToken;
r = await call('GET', '/platform/tenants', { token: B });
ok(r.status === 200, 'new admin can use the platform', r);
r = await call('DELETE', `/platform/admins/${newAdminId}`, { token: A });
ok(r.status === 204, 'remove platform admin', r);
r = await call('GET', '/platform/tenants', { token: B });
ok(r.status === 403, 'removed admin’s live token loses platform access', r);
const me = (await call('GET', '/auth/me', { token: A })).json.user;
r = await call('DELETE', `/platform/admins/${me.id}`, { token: A });
ok(r.status === 400, 'cannot remove yourself', r);

// ── Usage, ops, audit ──
r = await call('GET', '/platform/usage', { token: A });
ok(r.status === 200 && r.json.tenants.some((t) => t.tenant.id === tenantId) && 'totals' in r.json, 'usage page (all businesses)', r);
r = await call('GET', '/platform/usage?month=2026-13', { token: A });
ok(r.status === 400, 'bad month rejected', r);
r = await call('GET', `/platform/tenants/${tenantId}/usage?months=3`, { token: A });
ok(r.status === 200 && r.json.history.length === 3 && r.json.seats.cap === 10, 'business usage history', r);
r = await call('GET', '/platform/ops/queues', { token: A });
ok(r.status === 200 && r.json.length === 6, 'queue health (6 queues)', r);
r = await call('GET', '/platform/ops/queues/nope/failed', { token: A });
ok(r.status === 404, 'unknown queue 404', r);
r = await call('GET', '/platform/ops/notifications/failed', { token: A });
ok(r.status === 200 && Array.isArray(r.json.items), 'failed notifications list', r);
r = await call('GET', `/platform/audit-logs?tenantId=${tenantId}&action=platform.`, { token: A });
const actions = (r.json.items ?? []).map((l) => l.action);
ok(['platform.tenant.create', 'platform.tenant.update', 'platform.support_session', 'platform.tenant.suspend', 'platform.tenant.reactivate'].every((a) => actions.includes(a)), 'every platform action audited', actions);

// ── Cleanup ──
r = await call('DELETE', `/platform/plans/${planCode}`, { token: A });
ok(r.status === 200 && r.json.deleted === true, 'delete unused plan', r);
r = await call('DELETE', '/platform/plans/growth', { token: A });
ok(r.status === 200 && r.json.deactivated === true, 'plan in use is deactivated, not deleted', r);
await call('PATCH', '/platform/plans/growth', { token: A, body: { isActive: true } });
r = await call('DELETE', `/platform/tenants/${tenantId}`, { token: A, body: { confirmSlug: 'wrong' } });
ok(r.status === 400, 'delete needs the exact slug', r);
r = await call('DELETE', `/platform/tenants/${tenantId}`, { token: A, body: { confirmSlug: slug } });
ok(r.status === 204, 'delete business', r);
r = await call('GET', `/platform/audit-logs?action=platform.tenant.delete`, { token: A });
ok(r.json.items?.some((l) => l.entityId === tenantId), 'deletion stays in the audit log', r.json.items?.[0]);

console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
