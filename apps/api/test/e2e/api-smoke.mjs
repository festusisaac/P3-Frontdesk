// End-to-end API smoke test: salon + hotel flows, public OTP booking, queue, and cross-tenant isolation (§5).
// Needs the API + worker running (pnpm dev). Run: pnpm --filter @p3/api test:e2e
// Creates two throwaway tenants and deletes them at the end.
// E2E_BASE_URL lets tests run against a separate API (e.g. :3002) instead of the live one
const BASE = process.env.E2E_BASE_URL ?? 'http://localhost:3001';
const API = `${BASE}/api`;
const run = Date.now().toString(36);
let fails = 0;
const ok = (cond, label, extra) => { console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}`, cond ? '' : JSON.stringify(extra)?.slice(0, 400)); if (!cond) fails++; };

async function call(method, path, { token, body } = {}) {
  const r = await fetch(API + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: r.status, json };
}

async function register(vertical, tag) {
  const r = await call('POST', '/auth/register', { body: {
    name: 'Owner ' + tag, email: `owner-${tag}-${run}@example.com`, password: 'correct-horse-battery',
    business: { name: `Smoke ${tag} ${run}`, slug: `smoke-${tag}-${run}`, vertical },
  } });
  ok(r.status === 201 && r.json.accessToken, `register ${vertical}`, r);
  return { token: r.json.accessToken, slug: `smoke-${tag}-${run}` };
}

const tomorrow = new Date(Date.now() + 86400e3).toISOString().slice(0, 10);
const plus = (d, n) => new Date(new Date(d).getTime() + n * 86400e3).toISOString().slice(0, 10);

// ── Salon ──
const salon = await register('salon', 'salon');
const T = salon.token;
let r = await call('GET', '/auth/me', { token: T }); ok(r.status === 200, 'auth/me', r);
r = await call('POST', '/admin/services', { token: T, body: { name: 'Haircut', priceKobo: 500000, durationMinutes: 30 } });
ok(r.status === 201, 'create service', r); const serviceId = r.json.id;
r = await call('POST', '/admin/resources', { token: T, body: { type: 'staff', name: 'Ada', serviceIds: [serviceId] } });
ok(r.status === 201, 'create staff', r); const staffId = r.json.id;
r = await call('PUT', `/admin/resources/${staffId}/hours`, { token: T, body: { rules: [1,2,3,4,5,6,7].map((weekday) => ({ weekday, startTime: '09:00', endTime: '17:00' })) } });
ok(r.status === 200 && r.json.length === 7, 'put hours', r);
r = await call('POST', '/admin/resources', { token: T, body: { type: 'room_category', name: 'Nope', totalUnits: 1 } });
ok(r.status === 400 && r.json.error?.code === 'WRONG_VERTICAL', 'salon cannot add room category', r);

r = await call('GET', `/admin/availability?serviceId=${serviceId}&date=${tomorrow}`, { token: T });
const slots = r.json.slots ?? r.json;
ok(r.status === 200 && Array.isArray(slots) && slots.length > 0, 'admin availability', r);
const slot = slots[0];
const startsAt = slot.startsAt ?? slot.start ?? slot;

r = await call('POST', '/admin/bookings', { token: T, body: { customer: { phone: '+2348010000001', name: 'Tolu' }, target: { kind: 'slot', serviceId, startsAt } } });
ok(r.status === 201, 'admin booking', r); const booking1 = r.json.booking ?? r.json;
r = await call('POST', '/admin/bookings', { token: T, body: { customer: { phone: '+2348010000002', name: 'Bayo' }, target: { kind: 'slot', serviceId, startsAt } } });
ok(r.status === 409 && r.json.error?.code === 'SLOT_TAKEN', 'double booking rejected', r);
r = await call('GET', '/admin/bookings', { token: T }); ok(r.status === 200, 'list bookings', r);

// Public booking via OTP
r = await call('GET', `/public/${salon.slug}`); ok(r.status === 200, 'public tenant page', r);
r = await call('GET', `/public/${salon.slug}/availability?serviceId=${serviceId}&date=${tomorrow}`); ok(r.status === 200, 'public availability', r);
const pubSlots = r.json.slots ?? r.json; const pubStart = (pubSlots[0].startsAt ?? pubSlots[0].start ?? pubSlots[0]);
ok(pubStart !== startsAt, 'booked slot no longer offered', { pubStart, startsAt });
r = await call('POST', `/public/${salon.slug}/otp/send`, { body: { phone: '+2348010000003' } });
ok(r.status === 200 && r.json.devCode, 'otp send (dev code)', r);
r = await call('POST', `/public/${salon.slug}/otp/verify`, { body: { phone: '+2348010000003', code: r.json.devCode } });
ok(r.status === 200 && r.json.otpToken, 'otp verify', r);
r = await call('POST', `/public/${salon.slug}/bookings`, { body: { otpToken: r.json.otpToken, name: 'Chi', target: { kind: 'slot', serviceId, startsAt: pubStart } } });
ok(r.status === 201 && r.json.ref, 'public booking', r);
const { ref, token: manageToken } = r.json;
r = await call('GET', `/public/${salon.slug}/bookings/${ref}?t=${manageToken}`); ok(r.status === 200, 'get booking by ref+token', r);
r = await call('GET', `/public/${salon.slug}/bookings/${ref}?t=wrong`); ok(r.status === 404 || r.status === 403, 'bad manage token rejected', r);
r = await call('POST', `/public/${salon.slug}/bookings/${ref}/cancel?t=${manageToken}`); ok(r.status === 200 && r.json.status === 'CANCELLED', 'public cancel', r);

// Queue
r = await call('PATCH', '/admin/queue/settings', { token: T, body: { queueEnabled: true } }); ok(r.status === 200, 'enable queue', r);
r = await call('GET', `/public/${salon.slug}/queue`); ok(r.status === 200, 'queue open state', r);
r = await call('POST', `/public/${salon.slug}/queue`, { body: { name: 'Q1', phone: '+2348010000004' } });
ok(r.status === 201 && r.json.ticketId, 'join queue', r); const ticket = r.json;
r = await call('GET', `/public/${salon.slug}/queue/${ticket.ticketId}?t=${ticket.token}`); ok(r.status === 200, 'ticket status', r);
r = await call('POST', '/admin/queue/call-next', { token: T }); ok(r.status === 200 || r.status === 201, 'call next', r);
r = await call('GET', '/admin/queue', { token: T }); ok(r.status === 200, 'queue board', r);

// Other admin areas
for (const p of ['/admin/customers', '/admin/conversations', '/admin/kb', '/admin/team', '/admin/tenant', `/admin/reports/summary?from=${plus(tomorrow, -7)}&to=${plus(tomorrow, 7)}`]) {
  r = await call('GET', p, { token: T }); ok(r.status === 200, 'GET ' + p, r);
}
r = await call('POST', '/admin/kb', { token: T, body: { title: 'Parking', body: 'Free parking is available behind the salon.' } }); ok(r.status === 201, 'create KB article', r);
r = await call('POST', '/admin/team/invites', { token: T, body: { email: `staff-${run}@example.com`, role: 'staff' } });
if (r.status === 404) r = await call('POST', '/admin/team', { token: T, body: { email: `staff-${run}@example.com`, role: 'staff' } });
ok(r.status === 201 && r.json.inviteUrl, 'invite staff', r);
r = await call('GET', '/platform/tenants', { token: T }); ok(r.status === 403, 'platform routes need platform admin', r);

// ── Hotel ──
const hotel = await register('hotel', 'hotel');
const H = hotel.token;
r = await call('POST', '/admin/resources', { token: H, body: { type: 'room_category', name: 'Deluxe', totalUnits: 1, capacity: 2 } });
ok(r.status === 201, 'create room type', r); const roomTypeId = r.json.id;
r = await call('POST', '/admin/rate-plans', { token: H, body: { resourceId: roomTypeId, name: 'Standard', nightlyPriceKobo: 4000000 } });
ok(r.status === 201, 'create rate plan', r);
const ci = plus(tomorrow, 10), co = plus(tomorrow, 12);
r = await call('GET', `/admin/availability?roomTypeId=${roomTypeId}&checkIn=${ci}&checkOut=${co}`, { token: H }); ok(r.status === 200, 'room availability', r);
const stay = { kind: 'stay', roomTypeId, checkIn: ci, checkOut: co, guests: 2, units: 1 };
r = await call('POST', '/admin/bookings', { token: H, body: { customer: { phone: '+2348020000001', name: 'Guest' }, target: stay } });
ok(r.status === 201, 'stay booking', r); const hotelBooking = r.json.booking ?? r.json;
r = await call('POST', '/admin/bookings', { token: H, body: { customer: { phone: '+2348020000002', name: 'Guest2' }, target: { ...stay, checkIn: plus(ci, 1), checkOut: plus(co, 1) } } });
ok(r.status === 409 && r.json.error?.code === 'NO_ROOMS_LEFT', 'overbooking rejected', r);

// ── Cross-tenant isolation (§5) ──
const b1 = booking1.id;
r = await call('GET', `/admin/bookings/${b1}`, { token: H }); ok(r.status === 404, 'hotel cannot read salon booking', r);
r = await call('PATCH', `/admin/bookings/${b1}`, { token: H, body: { status: 'CANCELLED' } }); ok(r.status === 404, 'hotel cannot cancel salon booking', r);
r = await call('GET', `/admin/services/${serviceId}`, { token: H }); ok(r.status === 404, 'hotel cannot read salon service', r);
r = await call('GET', '/admin/bookings', { token: H });
const ids = (r.json.items ?? r.json.data ?? r.json).map((b) => b.id);
ok(!ids.includes(b1) && ids.includes(hotelBooking.id), 'booking list is tenant-scoped', ids);
r = await call('GET', `/admin/bookings/${hotelBooking.id}`, { token: T }); ok(r.status === 404, 'salon cannot read hotel booking', r);
r = await call('GET', '/admin/bookings', { token: 'garbage' }); ok(r.status === 401, 'bad JWT rejected', r);

// Cleanup: delete both test tenants
for (const t of [salon, hotel]) {
  r = await call('DELETE', '/admin/tenant', { token: t.token, body: { confirmSlug: t.slug } });
  ok(r.status === 200 || r.status === 204, 'delete tenant ' + t.slug, r);
}
console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED');
process.exit(fails ? 1 : 0);
