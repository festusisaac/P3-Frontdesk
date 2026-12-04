import { Injectable, Logger } from '@nestjs/common';
import { Booking, NotificationChannel, Prisma, Resource, Service } from '@prisma/client';
import { subHours } from 'date-fns';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { addIsoDays, friendlyDate, friendlyDateOnly, friendlyTime, hhmmToMinutes, localDate, localTime, toIsoDate, zonedToUtc } from '../common/time';
import { AppConfig } from '../config/app-config';
import { DeliveryChannel, DeliveryRequest, DeliveryService, TransientDeliveryError, UndeliverableError } from './delivery.service';
import { bookingCancelled, bookingConfirmed, bookingReminder, RenderedMessage } from './templates';

type BookingFull = Booking & { service: Service | null; resource: Resource };

const QUIET_START = 21 * 60; // 21:00
const QUIET_END = 7 * 60; // 07:00
const MAX_ATTEMPTS = 5;

const CHANNEL_MAP: Record<DeliveryChannel, NotificationChannel> = {
  wa_text: 'whatsapp_text',
  wa_template: 'whatsapp_template',
  sms: 'sms',
};

/** If `at` falls in quiet hours (21:00–07:00 tenant time) move it to the next 07:00 (§10.2). */
export function outOfQuietHours(at: Date, tz: string): Date {
  const mins = hhmmToMinutes(localTime(at, tz));
  if (mins >= QUIET_END && mins < QUIET_START) return at;
  const day = localDate(at, tz);
  return zonedToUtc(mins >= QUIET_START ? addIsoDays(day, 1) : day, '07:00', tz);
}

/** What a booking is, in words: "Knotless braids with Amaka, Sat 5 Dec at 10:00 AM" */
export function describeBooking(b: BookingFull, tz: string) {
  if (b.checkInDate && b.checkOutDate) {
    const nights = Math.round((b.checkOutDate.getTime() - b.checkInDate.getTime()) / 86_400_000);
    return {
      what: `${b.units > 1 ? `${b.units} × ` : ''}${b.resource.name}, ${nights} night${nights === 1 ? '' : 's'}`,
      when: `check-in ${friendlyDateOnly(toIsoDate(b.checkInDate))}`,
    };
  }
  return {
    what: `${b.service?.name ?? 'Appointment'} with ${b.resource.name}`,
    when: `${friendlyDate(b.startsAt!, tz)} at ${friendlyTime(b.startsAt!, tz)}`,
  };
}

@Injectable()
export class NotificationsService {
  private readonly logger = new Logger(NotificationsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: DeliveryService,
    private readonly cfg: AppConfig,
  ) {}

  private async tenant() {
    return this.prisma.system.tenant.findUniqueOrThrow({ where: { id: TenantContext.requireTenantId() } });
  }

  manageUrl(slug: string, ref: string, token?: string) {
    return token ? `${this.cfg.get('APP_URL')}/b/${slug}/booking/${ref}?t=${token}` : undefined;
  }

  private toRequest(customerId: string, m: RenderedMessage, channels?: DeliveryChannel[]): DeliveryRequest {
    return { customerId, text: m.text, template: m.template, sms: m.sms, channels, sender: 'system' };
  }

  /** Store a scheduled message; processDue() sends it. dedupeKey makes this idempotent. */
  async schedule(opts: { customerId: string; dedupeKey: string; scheduledFor: Date; message: RenderedMessage; channels?: DeliveryChannel[] }) {
    try {
      await this.prisma.db.notification.create({
        data: {
          customerId: opts.customerId,
          channel: 'whatsapp_template',
          templateName: opts.message.template.name,
          dedupeKey: opts.dedupeKey,
          scheduledFor: opts.scheduledFor,
          payload: { request: this.toRequest(opts.customerId, opts.message, opts.channels), attempts: 0 } as unknown as Prisma.InputJsonValue,
        } as Prisma.NotificationUncheckedCreateInput,
      });
    } catch (err) {
      if (!(err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002')) throw err;
    }
  }

  /** Booking confirmed: message now (text → template → SMS) + reminders (§10.2). */
  async onBookingConfirmed(b: BookingFull, accessToken?: string) {
    const tenant = await this.tenant();
    const customer = await this.prisma.db.customer.findUniqueOrThrow({ where: { id: b.customerId } });
    const { what, when } = describeBooking(b, tenant.timezone);
    const msg = bookingConfirmed({ name: customer.name, business: tenant.name, what, when, ref: b.refCode, link: this.manageUrl(tenant.slug, b.refCode, accessToken) });
    try {
      await this.delivery.deliverOrQueue(this.toRequest(b.customerId, msg));
    } catch (err) {
      this.logger.warn(`confirmation for ${b.refCode} not delivered: ${(err as Error).message}`);
    }
    await this.scheduleReminders(b, tenant.timezone, tenant.name);
  }

  async scheduleReminders(b: BookingFull, tz: string, business: string) {
    const customer = await this.prisma.db.customer.findUniqueOrThrow({ where: { id: b.customerId } });
    const { what, when } = describeBooking(b, tz);
    const message = bookingReminder({ name: customer.name, business, what, when, ref: b.refCode });
    const now = Date.now();
    const points: { key: string; at: Date }[] = [];
    if (b.startsAt) {
      points.push({ key: 'r24h', at: subHours(b.startsAt, 24) }, { key: 'r2h', at: subHours(b.startsAt, 2) });
    } else if (b.checkInDate) {
      // Hotel: day before check-in, mid-morning
      points.push({ key: 'rday', at: zonedToUtc(addIsoDays(toIsoDate(b.checkInDate), -1), '10:00', tz) });
    }
    for (const p of points) {
      if (p.at.getTime() < now + 10 * 60_000) continue;
      await this.schedule({ customerId: b.customerId, dedupeKey: `booking:${b.id}:${p.key}`, scheduledFor: p.at, message });
    }
  }

  async cancelBookingReminders(bookingId: string) {
    await this.prisma.db.notification.updateMany({
      where: { dedupeKey: { startsWith: `booking:${bookingId}:` }, status: 'pending' },
      data: { status: 'cancelled' },
    });
  }

  async onBookingCancelled(b: BookingFull) {
    await this.cancelBookingReminders(b.id);
    const tenant = await this.tenant();
    const customer = await this.prisma.db.customer.findUniqueOrThrow({ where: { id: b.customerId } });
    try {
      await this.delivery.deliverOrQueue(this.toRequest(b.customerId, bookingCancelled({ name: customer.name, business: tenant.name, ref: b.refCode })));
    } catch (err) {
      this.logger.warn(`cancellation notice for ${b.refCode} not delivered: ${(err as Error).message}`);
    }
  }

  /** Staff alert (§10.2): to the owner's phone. Dashboard alerts go over Socket.IO separately. */
  async alertOwner(text: string) {
    const settings = await this.prisma.db.tenantSettings.findUnique({ where: { tenantId: TenantContext.requireTenantId() } });
    if (settings?.ownerAlertPhone) await this.delivery.alertPhone(settings.ownerAlertPhone, text);
  }

  /**
   * Runs every minute from the reminders queue: claims due notifications across all tenants,
   * applies quiet hours, and sends each inside its tenant's context.
   */
  async processDue(limit = 200) {
    const due = await this.prisma.system.notification.findMany({
      where: { status: 'pending', scheduledFor: { lte: new Date() } },
      orderBy: { scheduledFor: 'asc' },
      take: limit,
      include: { tenant: { select: { timezone: true, status: true } } },
    });
    let sent = 0;
    for (const n of due) {
      const claimed = await this.prisma.system.notification.updateMany({ where: { id: n.id, status: 'pending' }, data: { status: 'processing' } });
      if (!claimed.count) continue;
      await TenantContext.run({ tenantId: n.tenantId }, async () => {
        const payload = n.payload as unknown as { request: DeliveryRequest; attempts: number };
        if (n.tenant.status === 'suspended') {
          await this.finish(n.id, { status: 'cancelled', error: 'tenant suspended' });
          return;
        }
        const allowed = outOfQuietHours(new Date(), n.tenant.timezone);
        if (allowed.getTime() > Date.now()) {
          await this.finish(n.id, { status: 'pending', scheduledFor: allowed });
          return;
        }
        try {
          const r = await this.delivery.deliver(payload.request);
          await this.finish(n.id, { status: 'sent', sentAt: new Date(), channel: CHANNEL_MAP[r.channel], error: null });
          sent++;
        } catch (err) {
          const attempts = (payload.attempts ?? 0) + 1;
          if (err instanceof TransientDeliveryError && attempts < MAX_ATTEMPTS) {
            await this.finish(n.id, {
              status: 'pending',
              scheduledFor: new Date(Date.now() + attempts * 2 * 60_000),
              error: (err as Error).message,
              payload: { ...payload, attempts } as unknown as Prisma.InputJsonValue,
            });
          } else {
            await this.finish(n.id, { status: 'failed', error: (err as Error).message.slice(0, 500) });
            if (!(err instanceof UndeliverableError)) this.logger.error(`notification ${n.id} failed: ${(err as Error).message}`);
          }
        }
      });
    }
    return { due: due.length, sent };
  }

  private finish(id: string, data: Prisma.NotificationUpdateInput) {
    return this.prisma.system.notification.update({ where: { id }, data });
  }
}
