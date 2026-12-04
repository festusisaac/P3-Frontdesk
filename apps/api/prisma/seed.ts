/**
 * Dev seed: one demo salon and one demo hotel, each with an owner login and a small catalog.
 * Idempotent — safe to re-run. Run with `pnpm db:seed`. Never run against production.
 *
 * Logins (password for all: DemoPassword123!):
 *   owner@glow-salon.test   → Glow Salon (salon)
 *   owner@palm-suites.test  → Palm Suites (hotel)
 *   admin@p3hub.test        → P3 Hub platform admin (/api/platform)
 */
import { PrismaClient, Vertical } from '@prisma/client';
import argon2 from 'argon2';

const prisma = new PrismaClient();
const PASSWORD = 'DemoPassword123!';

async function upsertTenantWithOwner(opts: { slug: string; name: string; vertical: Vertical; email: string }) {
  const tenant = await prisma.tenant.upsert({
    where: { slug: opts.slug },
    update: {},
    create: {
      slug: opts.slug,
      name: opts.name,
      vertical: opts.vertical,
      status: 'active',
      settings: {
        create: {
          city: 'Lagos',
          address: '12 Admiralty Way, Lekki Phase 1, Lagos',
          businessHours: {
            mon: [{ open: '09:00', close: '19:00' }],
            tue: [{ open: '09:00', close: '19:00' }],
            wed: [{ open: '09:00', close: '19:00' }],
            thu: [{ open: '09:00', close: '19:00' }],
            fri: [{ open: '09:00', close: '19:00' }],
            sat: [{ open: '10:00', close: '18:00' }],
            sun: [],
          },
          queueEnabled: opts.vertical === 'salon',
          cancellationPolicyText: 'Free cancellation up to 24 hours before.',
        },
      },
      integrations: { create: {} },
    },
  });
  const user = await prisma.user.upsert({
    where: { email: opts.email },
    update: {},
    create: { email: opts.email, name: `${opts.name} Owner`, passwordHash: await argon2.hash(PASSWORD) },
  });
  await prisma.membership.upsert({
    where: { tenantId_userId: { tenantId: tenant.id, userId: user.id } },
    update: {},
    create: { tenantId: tenant.id, userId: user.id, role: 'owner' },
  });
  return tenant;
}

async function seedSalon() {
  const t = await upsertTenantWithOwner({
    slug: 'glow-salon',
    name: 'Glow Salon',
    vertical: 'salon',
    email: 'owner@glow-salon.test',
  });
  if (await prisma.service.count({ where: { tenantId: t.id } })) return;

  const [braids, cut] = await Promise.all([
    prisma.service.create({
      data: { tenantId: t.id, name: 'Knotless braids', priceKobo: 2_500_000, durationMinutes: 240, bufferMinutes: 15, category: 'Hair' },
    }),
    prisma.service.create({
      data: { tenantId: t.id, name: 'Haircut & styling', priceKobo: 800_000, durationMinutes: 60, bufferMinutes: 10, category: 'Hair' },
    }),
  ]);
  for (const name of ['Amaka', 'Tunde']) {
    const staff = await prisma.resource.create({ data: { tenantId: t.id, type: 'staff', name } });
    await prisma.resourceService.createMany({
      data: [braids, cut].map((s) => ({ tenantId: t.id, resourceId: staff.id, serviceId: s.id })),
    });
    await prisma.availabilityRule.createMany({
      data: [1, 2, 3, 4, 5, 6].map((weekday) => ({
        tenantId: t.id,
        resourceId: staff.id,
        weekday,
        startTime: '09:00',
        endTime: '18:00',
      })),
    });
  }
  await prisma.kbArticle.create({
    data: { tenantId: t.id, title: 'Parking', body: 'Free parking is available in front of the salon.', tags: ['parking'] },
  });
}

async function seedHotel() {
  const t = await upsertTenantWithOwner({
    slug: 'palm-suites',
    name: 'Palm Suites',
    vertical: 'hotel',
    email: 'owner@palm-suites.test',
  });
  if (await prisma.resource.count({ where: { tenantId: t.id } })) return;

  const rooms = [
    { name: 'Standard Room', units: 8, guests: 2, weekday: 4_500_000, weekend: 5_500_000 },
    { name: 'Executive Suite', units: 3, guests: 3, weekday: 9_000_000, weekend: 11_000_000 },
  ];
  for (const r of rooms) {
    const room = await prisma.resource.create({
      data: { tenantId: t.id, type: 'room_category', name: r.name, totalUnits: r.units, capacity: r.guests },
    });
    await prisma.ratePlan.createMany({
      data: [
        { tenantId: t.id, resourceId: room.id, name: 'Weekday', nightlyPriceKobo: r.weekday, weekdays: [1, 2, 3, 4, 7] },
        { tenantId: t.id, resourceId: room.id, name: 'Weekend', nightlyPriceKobo: r.weekend, weekdays: [5, 6], priority: 1 },
      ],
    });
  }
}

async function main() {
  if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed a production database');
  await seedSalon();
  await seedHotel();
  await prisma.user.upsert({
    where: { email: 'admin@p3hub.test' },
    update: { isPlatformAdmin: true },
    create: { email: 'admin@p3hub.test', name: 'P3 Hub Admin', isPlatformAdmin: true, passwordHash: await argon2.hash(PASSWORD) },
  });
  console.log('Seeded demo tenants: glow-salon, palm-suites; platform admin: admin@p3hub.test');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
