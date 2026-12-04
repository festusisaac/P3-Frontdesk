import { Injectable, Logger } from '@nestjs/common';
import { Booking, BookingSource, BookingStatus, Prisma } from '@prisma/client';
import { BookingTarget, formatNaira, RtEvent, rtRoom } from '@p3/shared';
import { AuditService, newRefCode, pgErrorMatches } from '../common/audit.service';
import { randomToken, safeEqual, sha256 } from '../common/crypto/encryption.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { addIsoDays, dateOnly, localDate, stayNights, toIsoDate, zonedToUtc } from '../common/time';
import { describeBooking, NotificationsService } from '../notifications/notifications.service';
import { RealtimePublisher } from '../realtime/realtime';
import { AvailabilityService } from './availability.service';

/** Any client with model delegates — the scoped client or an interactive transaction on it. */
type Tx = Prisma.TransactionClient;

const ACTIVE: BookingStatus[] = ['CONFIRMED', 'CHECKED_IN'];
const INCLUDE = { service: true, resource: true, customer: true } as const;
export type BookingWithRelations = Prisma.BookingGetPayload<{ include: typeof INCLUDE }>;

export interface CreateBookingInput {
  customerId: string;
  target: BookingTarget;
  source: BookingSource;
  notes?: string;
  /** Skip the lead-time / past check (staff can book walk-ins "now") */
  bypassLeadTime?: boolean;
}

const slotTaken = () => new AppError(409, 'SLOT_TAKEN', 'Sorry, that time was just taken. Please pick another slot.');
const noRooms = () => new AppError(409, 'NO_ROOMS_LEFT', 'Sorry, that room type was just booked out for those dates.');

/**
 * One booking engine for every channel (§8). The server re-checks availability and price
 * inside the transaction — numbers from the AI or the browser are never trusted (§7.4).
 */
@Injectable()
export class BookingsService {
  private readonly logger = new Logger(BookingsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: AvailabilityService,
    private readonly notifications: NotificationsService,
    private readonly rt: RealtimePublisher,
    private readonly audit: AuditService,
  ) {}

  // ─────────────── Create ───────────────

  async create(input: CreateBookingInput): Promise<{ booking: BookingWithRelations; accessToken: string; manageUrl?: string }> {
    const accessToken = randomToken(24);
    const booking = await this.prisma.db.$transaction(
      (tx) => this.insert(tx as unknown as Tx, input, sha256(accessToken)),
      { isolationLevel: 'ReadCommitted', timeout: 15_000 },
    );
    const full = await this.get(booking.id);
    await this.afterCreate(full, accessToken);
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: full.tenantId } });
    return { booking: full, accessToken, manageUrl: this.notifications.manageUrl(tenant.slug, full.refCode, accessToken) };
  }

  /** Inserts inside `tx`, retrying on a ref-code clash. */
  private async insert(tx: Tx, input: CreateBookingInput, accessTokenHash: string): Promise<Booking> {
    for (let attempt = 0; attempt < 5; attempt++) {
      const refCode = newRefCode();
      try {
        return input.target.kind === 'slot'
          ? await this.insertSlot(tx, input, input.target, refCode, accessTokenHash)
          : await this.insertStay(tx, input, input.target, refCode, accessTokenHash);
      } catch (err) {
        if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && pgErrorMatches(err, 'ref_code')) continue;
        throw err;
      }
    }
    throw new AppError(500, 'INTERNAL', 'Could not allocate a booking reference');
  }

  private async insertSlot(tx: Tx, input: CreateBookingInput, t: Extract<BookingTarget, { kind: 'slot' }>, refCode: string, accessTokenHash: string) {
    const startsAt = new Date(t.startsAt);
    let service;
    let resourceId = t.resourceId;
    if (input.bypassLeadTime) {
      service = await tx.service.findUnique({ where: { id: t.serviceId } });
      if (!service?.isActive) throw new AppError(404, 'NOT_FOUND', 'Service not found');
      if (!resourceId) throw new AppError(400, 'VALIDATION_FAILED', 'Pick a staff member for a manual booking');
      const can = await tx.resourceService.count({ where: { resourceId, serviceId: service.id } });
      if (!can) throw new AppError(400, 'VALIDATION_FAILED', 'That staff member does not do this service');
    } else {
      const free = await this.availability.freeResourcesAt(t.serviceId, startsAt, t.resourceId);
      service = free.service;
      if (!free.resources.length) throw slotTaken();
      resourceId = free.resources[0];
    }
    const endsAt = new Date(startsAt.getTime() + (service.durationMinutes + service.bufferMinutes) * 60_000);
    try {
      // The exclusion constraint (§4) rejects this if someone took the slot a moment ago.
      return await tx.booking.create({
        data: {
          refCode,
          customerId: input.customerId,
          resourceId: resourceId!,
          serviceId: service.id,
          startsAt,
          endsAt,
          units: 1,
          status: 'CONFIRMED',
          totalKobo: service.priceKobo,
          source: input.source,
          notes: input.notes,
          accessTokenHash,
        } as Prisma.BookingUncheckedCreateInput,
      });
    } catch (err) {
      if (pgErrorMatches(err, /bookings_no_overlap|23P01|exclusion/i)) throw slotTaken();
      throw err;
    }
  }

  private async insertStay(tx: Tx, input: CreateBookingInput, t: Extract<BookingTarget, { kind: 'stay' }>, refCode: string, accessTokenHash: string) {
    const [option] = await this.availability.rooms({ roomTypeId: t.roomTypeId, checkIn: t.checkIn, checkOut: t.checkOut, guests: t.guests, units: t.units });
    if (!option) throw new AppError(404, 'NOT_FOUND', 'Room type not found');
    if (option.totalKobo === null) throw new AppError(409, 'NO_PRICE', 'No price is set for some of these nights');
    if (!option.available) throw option.roomsLeft < t.units ? noRooms() : new AppError(409, 'NOT_AVAILABLE', option.reason ?? 'Not available');

    const tenantId = TenantContext.requireTenantId();
    try {
      // §8.1: one unit per night in [check-in, check-out); the capacity trigger rejects overbooking.
      for (const night of stayNights(t.checkIn, t.checkOut)) {
        await tx.$executeRaw`
          INSERT INTO room_nights (id, tenant_id, resource_id, date, units_booked)
          VALUES (gen_random_uuid(), ${tenantId}::uuid, ${t.roomTypeId}::uuid, ${night}::date, ${t.units})
          ON CONFLICT (tenant_id, resource_id, date)
          DO UPDATE SET units_booked = room_nights.units_booked + ${t.units}`;
      }
    } catch (err) {
      if (pgErrorMatches(err, /room_nights_capacity|check_violation|23514/)) throw noRooms();
      throw err;
    }
    return tx.booking.create({
      data: {
        refCode,
        customerId: input.customerId,
        resourceId: t.roomTypeId,
        checkInDate: dateOnly(t.checkIn),
        checkOutDate: dateOnly(t.checkOut),
        units: t.units,
        guests: t.guests,
        status: 'CONFIRMED',
        totalKobo: option.totalKobo,
        source: input.source,
        notes: input.notes,
        accessTokenHash,
      } as Prisma.BookingUncheckedCreateInput,
    });
  }

  private async releaseStay(tx: Tx, b: Booking) {
    if (!b.checkInDate || !b.checkOutDate) return;
    for (const night of stayNights(toIsoDate(b.checkInDate), toIsoDate(b.checkOutDate))) {
      await tx.roomNight.updateMany({
        where: { resourceId: b.resourceId, date: dateOnly(night) },
        data: { unitsBooked: { decrement: b.units } },
      });
    }
  }

  private async afterCreate(b: BookingWithRelations, accessToken: string) {
    this.emit(b);
    try {
      await this.notifications.onBookingConfirmed(b, accessToken);
    } catch (err) {
      this.logger.warn(`post-booking notifications failed for ${b.refCode}: ${(err as Error).message}`);
    }
    if (b.source !== 'staff') {
      const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: b.tenantId } });
      const { what, when } = describeBooking(b, tenant.timezone);
      await this.notifications.alertOwner(`New booking ${b.refCode}: ${b.customer.name ?? b.customer.phoneE164} — ${what}, ${when}. ${formatNaira(b.totalKobo)}`);
    }
  }

  private emit(b: Booking) {
    this.rt.emit(rtRoom.bookings(b.tenantId), RtEvent.bookingUpdated, { booking: b });
  }

  // ─────────────── Read ───────────────

  async get(id: string): Promise<BookingWithRelations> {
    const b = await this.prisma.db.booking.findUnique({ where: { id }, include: INCLUDE });
    if (!b) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
    return b;
  }

  async getByRef(refCode: string): Promise<BookingWithRelations> {
    const b = await this.prisma.db.booking.findFirst({ where: { refCode: refCode.toUpperCase() }, include: INCLUDE });
    if (!b) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
    return b;
  }

  /** Portal links carry a random token; only its hash is stored (§11.2). */
  async getByRefWithToken(refCode: string, token: string | undefined) {
    const b = await this.getByRef(refCode);
    if (!token || !b.accessTokenHash || !safeEqual(b.accessTokenHash, sha256(token))) throw new AppError(404, 'NOT_FOUND', 'Booking not found');
    return b;
  }

  /** Calendar (§11.1): slot bookings starting in range + stays overlapping it. */
  async list(query: { from?: string; to?: string; resourceId?: string; status?: BookingStatus }) {
    const { tenant } = await this.availability.context();
    const from = query.from ?? localDate(new Date(), tenant.timezone);
    const q = { ...query, from, to: query.to ?? addIsoDays(from, 30) };
    if (q.to < q.from) throw new AppError(400, 'VALIDATION_FAILED', '"to" must not be before "from"');
    const fromUtc = zonedToUtc(q.from, '00:00', tenant.timezone);
    const toUtc = zonedToUtc(q.to, '23:59', tenant.timezone);
    return this.prisma.db.booking.findMany({
      where: {
        ...(q.resourceId ? { resourceId: q.resourceId } : {}),
        ...(q.status ? { status: q.status } : {}),
        OR: [
          { startsAt: { gte: fromUtc, lte: toUtc } },
          { checkInDate: { lte: dateOnly(q.to) }, checkOutDate: { gt: dateOnly(q.from) } },
        ],
      },
      include: INCLUDE,
      orderBy: [{ startsAt: 'asc' }, { checkInDate: 'asc' }],
      take: 2000,
    });
  }

  /** This customer's upcoming active bookings (AI get_my_bookings). */
  async upcomingForCustomer(customerId: string) {
    const { tenant } = await this.availability.context();
    const today = localDate(new Date(), tenant.timezone);
    return this.prisma.db.booking.findMany({
      where: {
        customerId,
        status: { in: ACTIVE },
        OR: [{ startsAt: { gte: new Date() } }, { checkOutDate: { gt: dateOnly(today) } }],
      },
      include: INCLUDE,
      orderBy: [{ startsAt: 'asc' }, { checkInDate: 'asc' }],
      take: 10,
    });
  }

  // ─────────────── Change ───────────────

  async cancel(id: string, reason?: string, opts: { notify?: boolean } = {}) {
    const b = await this.get(id);
    if (!ACTIVE.includes(b.status)) throw new AppError(409, 'CONFLICT', `Booking is already ${b.status.toLowerCase()}`);
    await this.prisma.db.$transaction(async (tx) => {
      await this.cancelInTx(tx as unknown as Tx, b, reason);
    });
    const updated = await this.get(id);
    this.emit(updated);
    await this.audit.log('booking.cancel', 'booking', id, { reason });
    if (opts.notify !== false) await this.notifications.onBookingCancelled(updated);
    else await this.notifications.cancelBookingReminders(id);
    const settings = await this.prisma.db.tenantSettings.findUnique({ where: { tenantId: b.tenantId } });
    return { booking: updated, policy: settings?.cancellationPolicyText ?? null };
  }

  private async cancelInTx(tx: Tx, b: Booking, reason?: string) {
    // Guard against double cancellation racing with another request
    const r = await tx.booking.updateMany({
      where: { id: b.id, status: { in: ACTIVE } },
      data: { status: 'CANCELLED', cancelledAt: new Date(), cancelReason: reason },
    });
    if (!r.count) throw new AppError(409, 'CONFLICT', 'Booking is no longer active');
    await this.releaseStay(tx, b);
  }

  /**
   * §8.3: replace the booking atomically. The old one is released first *inside* the same
   * transaction so a move to an overlapping time or night does not collide with itself; if the
   * new booking fails, the whole transaction rolls back and the original stays untouched.
   */
  async reschedule(id: string, target: BookingTarget, source?: BookingSource) {
    const old = await this.get(id);
    if (!ACTIVE.includes(old.status)) throw new AppError(409, 'CONFLICT', 'Only active bookings can be rescheduled');
    if ((target.kind === 'stay') !== !!old.checkInDate) throw new AppError(400, 'VALIDATION_FAILED', 'Cannot change between a stay and a time slot');
    const accessToken = randomToken(24);
    const created = await this.prisma.db.$transaction(
      async (tx) => {
        const t = tx as unknown as Tx;
        // Release the old stay first so the same room can be re-used for overlapping nights
        await this.cancelInTx(t, old, 'rescheduled');
        const n = await this.insert(t, { customerId: old.customerId, target, source: source ?? old.source, notes: old.notes ?? undefined }, sha256(accessToken));
        await t.booking.update({ where: { id: n.id }, data: { rescheduledFromId: old.id } });
        return n;
      },
      { timeout: 15_000 },
    );
    await this.notifications.cancelBookingReminders(old.id);
    this.emit(await this.get(old.id));
    const full = await this.get(created.id);
    await this.audit.log('booking.reschedule', 'booking', old.id, { newBookingId: created.id });
    await this.afterCreate(full, accessToken);
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: full.tenantId } });
    return { booking: full, previous: old.refCode, accessToken, manageUrl: this.notifications.manageUrl(tenant.slug, full.refCode, accessToken) };
  }

  /** Status moves from the calendar (§4, §8.3). */
  async setStatus(id: string, status: BookingStatus, reason?: string) {
    if (status === 'CANCELLED') return (await this.cancel(id, reason)).booking;
    const b = await this.get(id);
    const allowed: Record<string, BookingStatus[]> = {
      CHECKED_IN: ['CONFIRMED'],
      COMPLETED: ['CONFIRMED', 'CHECKED_IN'],
      NO_SHOW: ['CONFIRMED'],
    };
    if (!allowed[status]?.includes(b.status)) throw new AppError(409, 'CONFLICT', `Cannot move a ${b.status} booking to ${status}`);
    if (status === 'NO_SHOW') {
      const settings = await this.prisma.db.tenantSettings.findUnique({ where: { tenantId: b.tenantId } });
      const { tenant } = await this.availability.context();
      const start = b.startsAt ?? zonedToUtc(toIsoDate(b.checkInDate!), settings?.checkInTime ?? '14:00', tenant.timezone);
      const earliest = start.getTime() + (settings?.noShowAfterMin ?? 30) * 60_000;
      if (Date.now() < earliest) throw new AppError(409, 'TOO_EARLY', `No-show can be marked ${settings?.noShowAfterMin ?? 30} minutes after the start time`);
    }
    const updated = await this.prisma.db.$transaction(async (tx) => {
      const u = await tx.booking.update({ where: { id }, data: { status }, include: INCLUDE });
      // A hotel no-show frees the remaining nights
      if (status === 'NO_SHOW') await this.releaseStay(tx as unknown as Tx, b);
      return u;
    });
    if (status === 'NO_SHOW') await this.notifications.cancelBookingReminders(id);
    this.emit(updated);
    await this.audit.log('booking.status', 'booking', id, { from: b.status, to: status });
    return updated;
  }

  async updateNotes(id: string, notes: string | null) {
    await this.get(id);
    const u = await this.prisma.db.booking.update({ where: { id }, data: { notes }, include: INCLUDE });
    this.emit(u);
    return u;
  }

  /** Compact form for AI tool results and the portal. */
  toSummary(b: BookingWithRelations, tz: string) {
    const { what, when } = describeBooking(b, tz);
    return {
      booking_ref: b.refCode,
      status: b.status,
      what,
      when,
      starts_at: b.startsAt?.toISOString() ?? null,
      check_in: b.checkInDate ? toIsoDate(b.checkInDate) : null,
      check_out: b.checkOutDate ? toIsoDate(b.checkOutDate) : null,
      units: b.units,
      guests: b.guests,
      price_kobo: b.totalKobo,
      price: formatNaira(b.totalKobo),
    };
  }
}
