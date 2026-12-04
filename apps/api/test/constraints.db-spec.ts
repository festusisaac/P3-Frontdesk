import { PrismaClient } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { TenantContext } from '../src/common/tenant/tenant-context';
import { tenantScopeExtension, TenantScopeError } from '../src/common/prisma/tenant-scope';

/**
 * Proves the database-level guarantees the booking engine relies on (§4, §8, Phase 0/1 gates).
 * Each run creates its own tenants, so it is safe to re-run on a dev database.
 */
const system = new PrismaClient();
const db = system.$extends(tenantScopeExtension);
const as = <T>(tenantId: string, fn: () => Promise<T>) => TenantContext.run({ tenantId }, fn);

async function makeTenant(vertical: 'hotel' | 'salon') {
  const suffix = randomUUID().slice(0, 8);
  return system.tenant.create({ data: { name: `Test ${suffix}`, slug: `test-${suffix}`, vertical } });
}

afterAll(async () => {
  await system.tenant.deleteMany({ where: { slug: { startsWith: 'test-' } } });
  await system.$disconnect();
});

describe('tenant isolation (Prisma extension)', () => {
  it('never returns another tenant’s rows, even by id', async () => {
    const a = await makeTenant('salon');
    const b = await makeTenant('salon');
    const svcA = await as(a.id, () =>
      db.service.create({ data: { name: 'Cut A', priceKobo: 500000, durationMinutes: 30 } as any }),
    );
    await as(b.id, () => db.service.create({ data: { name: 'Cut B', priceKobo: 500000, durationMinutes: 30 } as any }));

    const seenByB = await as(b.id, () => db.service.findMany());
    expect(seenByB.map((s) => s.name)).toEqual(['Cut B']);
    expect(await as(b.id, () => db.service.findUnique({ where: { id: svcA.id } }))).toBeNull();
    const upd = await as(b.id, () => db.service.updateMany({ where: { id: svcA.id }, data: { name: 'hacked' } }));
    expect(upd.count).toBe(0);
  });

  it('refuses tenant-owned queries with no tenant in context', async () => {
    await expect(db.service.findMany()).rejects.toBeInstanceOf(TenantScopeError);
  });
});

describe('hotel room_nights capacity', () => {
  it('20 parallel requests for the last room produce exactly one booking', async () => {
    const t = await makeTenant('hotel');
    const room = await system.resource.create({
      data: { tenantId: t.id, type: 'room_category', name: 'Deluxe', totalUnits: 1 },
    });
    const night = new Date('2027-01-05');

    const attempts = Array.from({ length: 20 }, () =>
      system.$executeRaw`
        INSERT INTO room_nights (id, tenant_id, resource_id, date, units_booked)
        VALUES (gen_random_uuid(), ${t.id}::uuid, ${room.id}::uuid, ${night}::date, 1)
        ON CONFLICT (tenant_id, resource_id, date)
        DO UPDATE SET units_booked = room_nights.units_booked + 1`,
    );
    const results = await Promise.allSettled(attempts);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const row = await system.roomNight.findFirstOrThrow({ where: { resourceId: room.id } });
    expect(row.unitsBooked).toBe(1);
  });
});

describe('salon exclusion constraint', () => {
  it('rejects an overlapping active booking on the same staff member', async () => {
    const t = await makeTenant('salon');
    const stylist = await system.resource.create({ data: { tenantId: t.id, type: 'staff', name: 'Ada' } });
    const customer = await system.customer.create({ data: { tenantId: t.id, phoneE164: '+2348000000001' } });
    const base = {
      tenantId: t.id,
      customerId: customer.id,
      resourceId: stylist.id,
      totalKobo: 500000,
      source: 'staff' as const,
    };
    await system.booking.create({
      data: { ...base, refCode: 'P3-AAAA', startsAt: new Date('2027-01-05T09:00Z'), endsAt: new Date('2027-01-05T10:00Z') },
    });
    await expect(
      system.booking.create({
        data: { ...base, refCode: 'P3-BBBB', startsAt: new Date('2027-01-05T09:30Z'), endsAt: new Date('2027-01-05T10:30Z') },
      }),
    ).rejects.toThrow();
    // Back-to-back is fine, and a cancelled booking frees its slot.
    await system.booking.create({
      data: { ...base, refCode: 'P3-CCCC', startsAt: new Date('2027-01-05T10:00Z'), endsAt: new Date('2027-01-05T11:00Z') },
    });
    await system.booking.updateMany({ where: { refCode: 'P3-AAAA', tenantId: t.id }, data: { status: 'CANCELLED' } });
    await system.booking.create({
      data: { ...base, refCode: 'P3-DDDD', startsAt: new Date('2027-01-05T09:00Z'), endsAt: new Date('2027-01-05T10:00Z') },
    });
  });
});
