import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma, QueueTicket, TicketChannel, TicketStatus } from '@prisma/client';
import { Queue } from 'bullmq';
import { z } from 'zod';
import { QueueName, queueSettingsSchema, RtEvent, rtRoom } from '@p3/shared';
import { AuditService, isUniqueViolation } from '../common/audit.service';
import { randomToken, safeEqual, sha256 } from '../common/crypto/encryption.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { dateOnly, isWithinWeeklyHours, localDate } from '../common/time';
import { AppConfig } from '../config/app-config';
import { DeliveryService } from '../notifications/delivery.service';
import { queueAlmostTurn, queueCalled, RenderedMessage } from '../notifications/templates';
import { RealtimePublisher } from '../realtime/realtime';

const ACTIVE: TicketStatus[] = ['WAITING', 'CALLED', 'SERVING'];

/** §9.2: ceil(people_ahead × avg_service_minutes / active_servers), shown as a range. */
export function estimateWait(peopleAhead: number, avgServiceMin: number, activeServers: number) {
  const minutes = Math.ceil((peopleAhead * avgServiceMin) / Math.max(1, activeServers));
  if (minutes <= 0) return { minutes: 0, low: 0, high: 5, text: 'You are next' };
  const round5 = (n: number) => Math.max(5, Math.round(n / 5) * 5);
  const low = round5(minutes);
  const high = round5(minutes + Math.max(5, minutes * 0.3));
  return { minutes, low, high, text: `about ${low}–${high} minutes` };
}

/** "A001" … per tenant per day (§9.1) */
export function ticketLabel(n: number) {
  return `A${String(n).padStart(3, '0')}`;
}

const TRANSITIONS: Record<string, { from: TicketStatus[]; to: TicketStatus; stamp?: 'calledAt' | 'servedAt' | 'doneAt' }> = {
  call: { from: ['WAITING'], to: 'CALLED', stamp: 'calledAt' },
  serve: { from: ['CALLED', 'WAITING'], to: 'SERVING', stamp: 'servedAt' },
  done: { from: ['SERVING', 'CALLED'], to: 'DONE', stamp: 'doneAt' },
  'no-show': { from: ['CALLED'], to: 'NO_SHOW' },
  cancel: { from: ['WAITING', 'CALLED'], to: 'CANCELLED' },
};
export type TicketAction = keyof typeof TRANSITIONS | 'requeue';

@Injectable()
export class QueueService {
  private readonly logger = new Logger(QueueService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly delivery: DeliveryService,
    private readonly rt: RealtimePublisher,
    private readonly audit: AuditService,
    private readonly cfg: AppConfig,
    @InjectQueue(QueueName.queueAlerts) private readonly alerts: Queue,
  ) {}

  private async ctx() {
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: TenantContext.requireTenantId() } });
    const settings = await this.prisma.db.tenantSettings.findUniqueOrThrow({ where: { tenantId: tenant.id } });
    return { tenant, settings, today: localDate(new Date(), tenant.timezone) };
  }

  statusUrl(slug: string, ticketId: string, token: string) {
    return `${this.cfg.get('APP_URL')}/b/${slug}/q/${ticketId}?t=${token}`;
  }

  /** Is joining allowed right now? (§9.4) */
  async openState() {
    const { tenant, settings, today } = await this.ctx();
    const hours = (Object.keys((settings.queueHours as object) ?? {}).length ? settings.queueHours : settings.businessHours) as Parameters<typeof isWithinWeeklyHours>[0];
    const count = await this.prisma.db.queueTicket.count({ where: { queueDate: dateOnly(today) } });
    let reason: string | null = null;
    if (!settings.queueEnabled) reason = 'The walk-in queue is not available here.';
    else if (settings.queuePaused) reason = 'The queue is paused for a few minutes. Please try again shortly.';
    else if (!isWithinWeeklyHours(hours, new Date(), tenant.timezone)) reason = 'The queue is closed right now.';
    else if (count >= settings.queueDailyCap) reason = "Today's queue is full.";
    return { open: !reason, reason, ticketsToday: count, cap: settings.queueDailyCap };
  }

  // ─────────────── Join ───────────────

  async join(opts: { customerId: string; serviceId?: string; channel: TicketChannel; bypassHours?: boolean }) {
    const { tenant, today } = await this.ctx();
    const existing = await this.prisma.db.queueTicket.findFirst({ where: { customerId: opts.customerId, status: { in: ACTIVE } } });
    if (existing) {
      throw new AppError(409, 'ALREADY_IN_QUEUE', `You already have ticket ${existing.ticketNo} in the line.`, { ticketId: existing.id });
    }
    const state = await this.openState();
    if (!state.open && !(opts.bypassHours && state.reason !== "Today's queue is full.")) {
      throw new AppError(409, state.reason === "Today's queue is full." ? 'QUEUE_FULL' : 'QUEUE_CLOSED', state.reason!);
    }
    if (opts.serviceId) {
      const s = await this.prisma.db.service.findUnique({ where: { id: opts.serviceId } });
      if (!s?.isActive) throw new AppError(404, 'NOT_FOUND', 'Service not found');
    }

    const token = randomToken(24);
    let ticket: QueueTicket | null = null;
    for (let attempt = 0; attempt < 5 && !ticket; attempt++) {
      try {
        const count = await this.prisma.db.queueTicket.count({ where: { queueDate: dateOnly(today) } });
        ticket = await this.prisma.db.queueTicket.create({
          data: {
            customerId: opts.customerId,
            serviceId: opts.serviceId ?? null,
            queueDate: dateOnly(today),
            ticketNo: ticketLabel(count + 1 + attempt),
            channel: opts.channel,
            accessTokenHash: sha256(token),
          } as Prisma.QueueTicketUncheckedCreateInput,
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        // Either a ticket-number race (retry) or the one-active-ticket index (stop)
        const active = await this.prisma.db.queueTicket.findFirst({ where: { customerId: opts.customerId, status: { in: ACTIVE } } });
        if (active) throw new AppError(409, 'ALREADY_IN_QUEUE', `You already have ticket ${active.ticketNo} in the line.`, { ticketId: active.id });
      }
    }
    if (!ticket) throw new AppError(503, 'INTERNAL', 'Could not issue a ticket, please try again');

    const status = await this.status(ticket.id);
    const link = this.statusUrl(tenant.slug, ticket.id, token);
    // §9.3 on join: ticket number, people ahead, estimated wait, live status link
    const text =
      `🎟️ You're in the line at ${tenant.name}! Ticket ${ticket.ticketNo}.\n` +
      `${status.peopleAhead} ${status.peopleAhead === 1 ? 'person' : 'people'} ahead — ${status.wait.text}.\n` +
      `We'll message you when it's nearly your turn. Live status: ${link}`;
    if (opts.channel !== 'whatsapp') {
      await this.delivery
        .deliverOrQueue({ customerId: opts.customerId, text, sms: `${tenant.name}: ticket ${ticket.ticketNo}, ${status.peopleAhead} ahead. ${link}`, channels: ['wa_text', 'sms'], sender: 'system' })
        .catch((e) => this.logger.warn(`join notice failed: ${(e as Error).message}`));
    }
    this.changed(ticket.tenantId, ticket.id);
    return { ticket, status, accessToken: token, statusUrl: link, message: text };
  }

  // ─────────────── Read ───────────────

  private async avgServiceMinutes(serviceId: string | null) {
    const done = await this.prisma.db.queueTicket.findMany({
      where: { status: 'DONE', servedAt: { not: null }, doneAt: { not: null }, ...(serviceId ? { serviceId } : {}) },
      orderBy: { doneAt: 'desc' },
      take: 20,
      select: { servedAt: true, doneAt: true },
    });
    if (done.length >= 3) {
      const mins = done.map((t) => (t.doneAt!.getTime() - t.servedAt!.getTime()) / 60_000).filter((m) => m > 0 && m < 600);
      if (mins.length) return mins.reduce((a, b) => a + b, 0) / mins.length;
    }
    if (serviceId) {
      const s = await this.prisma.db.service.findUnique({ where: { id: serviceId } });
      if (s) return s.durationMinutes;
    }
    return 15;
  }

  private async activeServers() {
    return Math.max(1, await this.prisma.db.membership.count({ where: { onDuty: true } }));
  }

  /** Position is worked out live from joined_at among WAITING tickets (§9.1). */
  async status(ticketId: string) {
    const t = await this.prisma.db.queueTicket.findUnique({ where: { id: ticketId }, include: { service: true } });
    if (!t) throw new AppError(404, 'NOT_FOUND', 'Ticket not found');
    const peopleAhead =
      t.status === 'WAITING'
        ? await this.prisma.db.queueTicket.count({ where: { queueDate: t.queueDate, status: 'WAITING', joinedAt: { lt: t.joinedAt } } })
        : 0;
    const wait = t.status === 'WAITING' ? estimateWait(peopleAhead, await this.avgServiceMinutes(t.serviceId), await this.activeServers()) : estimateWait(0, 0, 1);
    return {
      ticketId: t.id,
      ticketNo: t.ticketNo,
      status: t.status,
      service: t.service ? { id: t.service.id, name: t.service.name } : null,
      peopleAhead,
      wait,
      joinedAt: t.joinedAt,
      calledAt: t.calledAt,
    };
  }

  async statusWithToken(ticketId: string, token: string | undefined) {
    const t = await this.prisma.db.queueTicket.findUnique({ where: { id: ticketId } });
    if (!t || !token || !t.accessTokenHash || !safeEqual(t.accessTokenHash, sha256(token))) throw new AppError(404, 'NOT_FOUND', 'Ticket not found');
    return this.status(ticketId);
  }

  async activeForCustomer(customerId: string) {
    const t = await this.prisma.db.queueTicket.findFirst({ where: { customerId, status: { in: ACTIVE } } });
    return t ? this.status(t.id) : null;
  }

  /** Queue board (§9.4, §11.1): today's tickets + bookings starting in the next 30 minutes. */
  async board() {
    const { tenant, today, settings } = await this.ctx();
    const tickets = await this.prisma.db.queueTicket.findMany({
      where: { queueDate: dateOnly(today) },
      orderBy: { joinedAt: 'asc' },
      include: { customer: { select: { id: true, name: true, phoneE164: true } }, service: { select: { id: true, name: true } } },
    });
    const soon = await this.prisma.db.booking.findMany({
      where: { status: 'CONFIRMED', startsAt: { gte: new Date(), lte: new Date(Date.now() + 30 * 60_000) } },
      include: { customer: { select: { name: true } }, service: { select: { name: true } }, resource: { select: { name: true } } },
      orderBy: { startsAt: 'asc' },
    });
    const waiting = tickets.filter((t) => t.status === 'WAITING');
    const avg = await this.avgServiceMinutes(null);
    const servers = await this.activeServers();
    return {
      date: today,
      timezone: tenant.timezone,
      settings: {
        queueEnabled: settings.queueEnabled,
        queuePaused: settings.queuePaused,
        queueDailyCap: settings.queueDailyCap,
        queueAlmostTurnAhead: settings.queueAlmostTurnAhead,
        queueNoShowGraceMin: settings.queueNoShowGraceMin,
        queueHours: settings.queueHours,
      },
      open: await this.openState(),
      columns: {
        waiting: waiting.map((t, i) => ({ ...t, accessTokenHash: undefined, position: i + 1, wait: estimateWait(i, avg, servers) })),
        called: tickets.filter((t) => t.status === 'CALLED').map((t) => ({ ...t, accessTokenHash: undefined })),
        serving: tickets.filter((t) => t.status === 'SERVING').map((t) => ({ ...t, accessTokenHash: undefined })),
      },
      finished: tickets.filter((t) => ['DONE', 'NO_SHOW', 'CANCELLED'].includes(t.status)).map((t) => ({ ...t, accessTokenHash: undefined })),
      upcomingBookings: soon,
      activeServers: servers,
    };
  }

  // ─────────────── Staff actions ───────────────

  async callNext(serviceId?: string) {
    const { today } = await this.ctx();
    const next = await this.prisma.db.queueTicket.findFirst({
      where: { queueDate: dateOnly(today), status: 'WAITING', ...(serviceId ? { serviceId } : {}) },
      orderBy: { joinedAt: 'asc' },
    });
    if (!next) throw new AppError(404, 'QUEUE_EMPTY', 'Nobody is waiting');
    return this.act(next.id, 'call');
  }

  async act(ticketId: string, action: TicketAction) {
    const { settings, tenant } = await this.ctx();
    const t = await this.prisma.db.queueTicket.findUnique({ where: { id: ticketId } });
    if (!t) throw new AppError(404, 'NOT_FOUND', 'Ticket not found');

    let data: Prisma.QueueTicketUpdateManyMutationInput;
    let from: TicketStatus[];
    if (action === 'requeue') {
      // NO_SHOW → back of the line, once (§9.1)
      if (t.requeued) throw new AppError(409, 'CONFLICT', 'This ticket was already re-queued once');
      from = ['NO_SHOW'];
      data = { status: 'WAITING', requeued: true, joinedAt: new Date(), calledAt: null, almostTurnAlertSent: false };
    } else {
      const tr = TRANSITIONS[action]!;
      from = tr.from;
      data = { status: tr.to, ...(tr.stamp ? { [tr.stamp]: new Date() } : {}) };
    }
    // Conditional update so two staff clicking at once cannot double-move a ticket
    const r = await this.prisma.db.queueTicket.updateMany({ where: { id: ticketId, status: { in: from } }, data });
    if (!r.count) throw new AppError(409, 'CONFLICT', `Ticket is ${t.status.toLowerCase()}; cannot ${action}`);

    if (action === 'call') {
      await this.sendAlert(t.customerId, queueCalled({ business: tenant.name, ticketNo: t.ticketNo }));
      // No answer within the grace period → NO_SHOW (§9.1)
      await this.alerts.add('no-show-check', { tenantId: t.tenantId, ticketId }, { delay: settings.queueNoShowGraceMin * 60_000, jobId: `noshow_${ticketId}_${Date.now()}` });
    }
    await this.audit.log(`queue.${action}`, 'queue_ticket', ticketId);
    this.changed(t.tenantId, ticketId);
    return this.status(ticketId);
  }

  /** Worker: still CALLED after the grace period → NO_SHOW. */
  async expireCalled(ticketId: string) {
    const r = await this.prisma.db.queueTicket.updateMany({ where: { id: ticketId, status: 'CALLED' }, data: { status: 'NO_SHOW' } });
    if (r.count) {
      const t = await this.prisma.db.queueTicket.findUniqueOrThrow({ where: { id: ticketId } });
      this.changed(t.tenantId, ticketId);
    }
  }

  async leave(ticketId: string) {
    return this.act(ticketId, 'cancel');
  }

  async updateSettings(input: z.infer<typeof queueSettingsSchema>) {
    const tenantId = TenantContext.requireTenantId();
    await this.prisma.db.tenantSettings.update({ where: { tenantId }, data: input as Prisma.TenantSettingsUpdateInput });
    await this.audit.log('queue.settings', 'tenant_settings', tenantId, input);
    this.changed(tenantId);
    return this.board();
  }

  // ─────────────── Alerts (§9.3) ───────────────

  private async sendAlert(customerId: string, m: RenderedMessage) {
    // Text inside the window → approved template → Termii SMS
    await this.delivery
      .deliverOrQueue({ customerId, text: m.text, template: m.template, sms: m.sms, sender: 'system' })
      .catch((e) => this.logger.warn(`queue alert failed: ${(e as Error).message}`));
  }

  /** After any change: tell the board and ticket pages, and re-check "almost your turn". */
  private changed(tenantId: string, ticketId?: string) {
    this.rt.emit(rtRoom.queue(tenantId), RtEvent.queueUpdated, { ticketId });
    if (ticketId) this.rt.emit(rtRoom.ticket(ticketId), RtEvent.queueUpdated, { ticketId });
    void this.alerts.add('recompute', { tenantId }, { jobId: `recompute_${tenantId}_${Math.floor(Date.now() / 2000)}` }).catch(() => {});
  }

  /** Sends the "almost your turn" alert once to everyone now within N places of the front. */
  async recomputeAlerts() {
    const { tenant, settings, today } = await this.ctx();
    const waiting = await this.prisma.db.queueTicket.findMany({
      where: { queueDate: dateOnly(today), status: 'WAITING' },
      orderBy: { joinedAt: 'asc' },
    });
    for (const [ahead, t] of waiting.entries()) {
      if (ahead > settings.queueAlmostTurnAhead) break;
      if (t.almostTurnAlertSent) continue;
      // Skip people who only just joined near the front — they already got the join message
      if (Date.now() - t.joinedAt.getTime() < 60_000) continue;
      const claimed = await this.prisma.db.queueTicket.updateMany({ where: { id: t.id, almostTurnAlertSent: false }, data: { almostTurnAlertSent: true } });
      if (!claimed.count) continue;
      const r = await this.delivery
        .deliver({ customerId: t.customerId, ...this.pack(queueAlmostTurn({ business: tenant.name, ticketNo: t.ticketNo })), sender: 'system' })
        .catch((e) => {
          this.logger.warn(`almost-turn alert failed: ${(e as Error).message}`);
          return null;
        });
      if (r?.channel === 'sms') await this.prisma.db.queueTicket.update({ where: { id: t.id }, data: { smsAlertSent: true } });
    }
  }

  private pack(m: RenderedMessage) {
    return { text: m.text, template: m.template, sms: m.sms };
  }
}
