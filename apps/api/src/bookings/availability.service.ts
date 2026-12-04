import { Injectable } from '@nestjs/common';
import { Resource, Service, Tenant, TenantSettings } from '@prisma/client';
import { formatNaira } from '@p3/shared';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { addIsoDays, dateOnly, friendlyTime, isoWeekday, localDate, stayNights, zonedToUtc } from '../common/time';
import { freeSlots, priceForNight, ResourceDay, roomsLeft, SlotCandidate, spread } from './availability.engine';

export interface SlotOption {
  startsAt: string;
  endsAt: string;
  resourceId: string;
  resourceName: string;
  label: string;
  priceKobo: number;
  price: string;
}

export interface RoomOption {
  roomTypeId: string;
  name: string;
  description: string | null;
  maxGuests: number | null;
  roomsLeft: number;
  nights: number;
  nightly: { date: string; priceKobo: number | null }[];
  totalKobo: number | null;
  total: string | null;
  available: boolean;
  reason?: string;
}

const MAX_NIGHTS = 30;
const MAX_DAYS_AHEAD = 365;

/** The one availability engine used by the AI, the portal and staff (§8, §12 GET /availability). */
@Injectable()
export class AvailabilityService {
  constructor(private readonly prisma: PrismaService) {}

  async context(): Promise<{ tenant: Tenant; settings: TenantSettings | null }> {
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: TenantContext.requireTenantId() } });
    const settings = await this.prisma.db.tenantSettings.findUnique({ where: { tenantId: tenant.id } });
    return { tenant, settings };
  }

  // ─────────────── Time slots (salon, clinic, general SME) ───────────────

  private async resourceDays(service: Service, date: string, tz: string, staffId?: string): Promise<ResourceDay[]> {
    const links = await this.prisma.db.resourceService.findMany({
      where: { serviceId: service.id, ...(staffId ? { resourceId: staffId } : {}) },
      include: { resource: true },
    });
    const resources = links.map((l) => l.resource).filter((r) => r.isActive && r.type !== 'room_category');
    if (!resources.length) return [];
    const ids = resources.map((r) => r.id);
    const dayStart = zonedToUtc(date, '00:00', tz);
    const dayEnd = zonedToUtc(addIsoDays(date, 1), '00:00', tz);

    const [rules, bookings, blackouts] = await Promise.all([
      this.prisma.db.availabilityRule.findMany({ where: { resourceId: { in: ids }, weekday: isoWeekday(date) } }),
      this.prisma.db.booking.findMany({
        where: {
          resourceId: { in: ids },
          status: { in: ['CONFIRMED', 'CHECKED_IN'] },
          startsAt: { lt: dayEnd },
          endsAt: { gt: dayStart },
        },
        select: { resourceId: true, startsAt: true, endsAt: true },
      }),
      this.prisma.db.blackout.findMany({
        where: { OR: [{ resourceId: { in: ids } }, { resourceId: null }], startsAt: { lt: dayEnd }, endsAt: { gt: dayStart } },
      }),
    ]);

    return resources.map((r) => {
      const mine = bookings.filter((b) => b.resourceId === r.id);
      return {
        id: r.id,
        name: r.name,
        windows: rules
          .filter((x) => x.resourceId === r.id)
          .map((x) => ({ start: zonedToUtc(date, x.startTime, tz).getTime(), end: zonedToUtc(date, x.endTime, tz).getTime() })),
        busy: [
          ...mine.map((b) => ({ start: b.startsAt!.getTime(), end: b.endsAt!.getTime() })),
          ...blackouts
            .filter((b) => b.resourceId === null || b.resourceId === r.id)
            .map((b) => ({ start: b.startsAt.getTime(), end: b.endsAt.getTime() })),
        ],
        load: mine.length,
      };
    });
  }

  private async allSlots(serviceId: string, date: string, staffId?: string) {
    const { tenant, settings } = await this.context();
    const service = await this.prisma.db.service.findUnique({ where: { id: serviceId } });
    if (!service || !service.isActive) throw new AppError(404, 'NOT_FOUND', 'Service not found');

    const today = localDate(new Date(), tenant.timezone);
    if (date < today) return { service, tenant, candidates: [] as SlotCandidate[] };
    if (date > addIsoDays(today, MAX_DAYS_AHEAD)) throw new AppError(400, 'VALIDATION_FAILED', 'Date is too far ahead');

    const days = await this.resourceDays(service, date, tenant.timezone, staffId);
    const earliest = Date.now() + (settings?.bookingLeadTimeMin ?? 60) * 60_000;
    const candidates = freeSlots({
      resources: days,
      durationMin: service.durationMinutes,
      bufferMin: service.bufferMinutes,
      earliest,
    });
    return { service, tenant, candidates };
  }

  private toOption(c: SlotCandidate, service: Service, tz: string): SlotOption {
    return {
      startsAt: new Date(c.start).toISOString(),
      // The booking blocks duration + buffer; the customer-facing end is start + duration.
      endsAt: new Date(c.start + service.durationMinutes * 60_000).toISOString(),
      resourceId: c.resourceId,
      resourceName: c.resourceName,
      label: friendlyTime(new Date(c.start), tz),
      priceKobo: service.priceKobo,
      price: formatNaira(service.priceKobo),
    };
  }

  /** Up to `max` free slots spread across the day (§8.2 step 5). */
  async slots(serviceId: string, date: string, staffId?: string, max = 6) {
    const { service, tenant, candidates } = await this.allSlots(serviceId, date, staffId);
    return {
      service: { id: service.id, name: service.name, durationMinutes: service.durationMinutes, priceKobo: service.priceKobo, price: formatNaira(service.priceKobo) },
      date,
      slots: spread(candidates, max).map((c) => this.toOption(c, service, tenant.timezone)),
    };
  }

  /**
   * Re-checks one exact start time on the server (§7.4 booking check). Returns the free resources
   * for it, least busy first — empty when the slot is gone.
   */
  async freeResourcesAt(serviceId: string, startsAt: Date, resourceId?: string) {
    const { tenant } = await this.context();
    const date = localDate(startsAt, tenant.timezone);
    const { service, candidates } = await this.allSlots(serviceId, date, resourceId);
    const t = startsAt.getTime();
    // allSlots returns one resource per start time; ask per resource to get every option
    if (!candidates.some((c) => c.start === t)) return { service, resources: [] as string[] };
    if (resourceId) return { service, resources: [resourceId] };
    const days = await this.resourceDays(service, date, tenant.timezone);
    const free = days
      .filter((d) => freeSlots({ resources: [d], durationMin: service.durationMinutes, bufferMin: service.bufferMinutes, earliest: 0 }).some((c) => c.start === t))
      .sort((a, b) => a.load - b.load)
      .map((d) => d.id);
    return { service, resources: free };
  }

  // ─────────────── Hotels: nightly inventory (§8.1) ───────────────

  async rooms(q: { roomTypeId?: string; checkIn: string; checkOut: string; guests: number; units: number }): Promise<RoomOption[]> {
    const { tenant } = await this.context();
    const nights = stayNights(q.checkIn, q.checkOut);
    if (nights.length < 1) throw new AppError(400, 'VALIDATION_FAILED', 'Check-out must be after check-in');
    if (nights.length > MAX_NIGHTS) throw new AppError(400, 'VALIDATION_FAILED', `Stays are limited to ${MAX_NIGHTS} nights`);
    const today = localDate(new Date(), tenant.timezone);
    if (q.checkIn < today) throw new AppError(400, 'VALIDATION_FAILED', 'Check-in date is in the past');

    const types = await this.prisma.db.resource.findMany({
      where: { type: 'room_category', isActive: true, ...(q.roomTypeId ? { id: q.roomTypeId } : {}) },
      include: { ratePlans: true },
      orderBy: { name: 'asc' },
    });
    if (q.roomTypeId && !types.length) throw new AppError(404, 'NOT_FOUND', 'Room type not found');
    if (!types.length) return [];

    const ids = types.map((t) => t.id);
    const first = dateOnly(nights[0]!);
    const last = dateOnly(nights[nights.length - 1]!);
    const [booked, blackouts] = await Promise.all([
      this.prisma.db.roomNight.findMany({ where: { resourceId: { in: ids }, date: { gte: first, lte: last } } }),
      this.prisma.db.blackout.findMany({
        where: {
          OR: [{ resourceId: { in: ids } }, { resourceId: null }],
          startsAt: { lt: zonedToUtc(q.checkOut, '00:00', tenant.timezone) },
          endsAt: { gt: zonedToUtc(q.checkIn, '00:00', tenant.timezone) },
        },
      }),
    ]);

    return types.map((t) => this.roomOption(t, nights, booked, blackouts, q, tenant.timezone));
  }

  private roomOption(
    t: Resource & { ratePlans: Parameters<typeof priceForNight>[0] },
    nights: string[],
    booked: { resourceId: string; date: Date; unitsBooked: number }[],
    blackouts: { resourceId: string | null; startsAt: Date; endsAt: Date }[],
    q: { guests: number; units: number },
    tz: string,
  ): RoomOption {
    const perNight = nights.map((d) => {
      const nightStart = zonedToUtc(d, '00:00', tz).getTime();
      const nightEnd = zonedToUtc(addIsoDays(d, 1), '00:00', tz).getTime();
      const closed = blackouts.some(
        (b) => (b.resourceId === null || b.resourceId === t.id) && b.startsAt.getTime() < nightEnd && b.endsAt.getTime() > nightStart,
      );
      const used = booked.find((b) => b.resourceId === t.id && b.date.toISOString().slice(0, 10) === d)?.unitsBooked ?? 0;
      return closed ? (t.totalUnits ?? 0) : used;
    });
    const left = roomsLeft(t.totalUnits ?? 0, perNight);
    const nightly = nights.map((date) => ({ date, priceKobo: priceForNight(t.ratePlans, date) }));
    const priced = nightly.every((n) => n.priceKobo !== null);
    const totalKobo = priced ? nightly.reduce((s, n) => s + n.priceKobo!, 0) * q.units : null;

    let reason: string | undefined;
    if (t.capacity && q.guests > t.capacity * q.units) reason = `Sleeps up to ${t.capacity} guests per room`;
    else if (!priced) reason = 'No price set for some of these nights';
    else if (left < q.units) reason = left === 0 ? 'Fully booked for these dates' : `Only ${left} left`;

    return {
      roomTypeId: t.id,
      name: t.name,
      description: t.description,
      maxGuests: t.capacity,
      roomsLeft: left,
      nights: nights.length,
      nightly,
      totalKobo,
      total: totalKobo === null ? null : formatNaira(totalKobo),
      available: !reason,
      ...(reason ? { reason } : {}),
    };
  }
}
