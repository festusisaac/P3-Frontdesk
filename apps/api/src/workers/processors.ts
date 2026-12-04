import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { subDays } from 'date-fns';
import { Job, Queue } from 'bullmq';
import { QueueName } from '@p3/shared';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { HandoffService } from '../conversations/handoff.service';
import { DeliveryRequest, DeliveryService, UndeliverableError } from '../notifications/delivery.service';
import { NotificationsService } from '../notifications/notifications.service';
import { QueueService } from '../queue/queue.service';
import { InboundService } from '../whatsapp/inbound.service';
import { UsageService } from '../platform/usage.service';
import { TemplatesService } from '../whatsapp/templates.service';
import { WhatsAppBillingService } from '../whatsapp/billing.service';

/**
 * One processor per BullMQ queue (§10.3). Tenant-scoped work runs inside
 * TenantContext.run({ tenantId }) — the id comes from the job data, or for inbound
 * WhatsApp from metadata.phone_number_id.
 */

@Processor(QueueName.whatsappInbound, { concurrency: 10 })
export class WhatsAppInboundProcessor extends WorkerHost {
  constructor(private readonly inbound: InboundService) {
    super();
  }
  async process(job: Job) {
    await this.inbound.handleEvent(job.data);
  }
}

@Processor(QueueName.whatsappOutbound, { concurrency: 10, limiter: { max: 50, duration: 1000 } })
export class WhatsAppOutboundProcessor extends WorkerHost {
  private readonly logger = new Logger(WhatsAppOutboundProcessor.name);
  constructor(private readonly delivery: DeliveryService) {
    super();
  }
  async process(job: Job<{ tenantId: string; req: DeliveryRequest }>) {
    await TenantContext.run({ tenantId: job.data.tenantId }, async () => {
      try {
        await this.delivery.deliver(job.data.req);
      } catch (err) {
        // Permanent: nothing can deliver it — complete the job rather than retrying forever
        if (err instanceof UndeliverableError) {
          this.logger.warn(`undeliverable: ${err.message}`);
          return;
        }
        throw err; // transient → BullMQ retries with exponential back-off
      }
    });
  }
}

@Processor(QueueName.stt, { concurrency: 4 })
export class SttProcessor extends WorkerHost {
  constructor(private readonly inbound: InboundService) {
    super();
  }
  async process(job: Job<{ tenantId: string; messageId: string }>) {
    await TenantContext.run({ tenantId: job.data.tenantId }, () => this.inbound.transcribe(job.data.messageId));
  }
}

/** Every minute: due reminders (with quiet hours) and stale HUMAN chats back to AI. */
@Processor(QueueName.reminders)
export class RemindersProcessor extends WorkerHost {
  constructor(
    private readonly notifications: NotificationsService,
    private readonly handoff: HandoffService,
  ) {
    super();
  }
  async process() {
    const sent = await this.notifications.processDue();
    const released = await this.handoff.autoRelease();
    return { ...sent, released };
  }
}

@Processor(QueueName.queueAlerts, { concurrency: 5 })
export class QueueAlertsProcessor extends WorkerHost {
  constructor(private readonly queue: QueueService) {
    super();
  }
  async process(job: Job<{ tenantId: string; ticketId?: string }>) {
    await TenantContext.run({ tenantId: job.data.tenantId }, async () => {
      if (job.name === 'no-show-check' && job.data.ticketId) await this.queue.expireCalled(job.data.ticketId);
      else await this.queue.recomputeAlerts();
    });
  }
}

/** Daily housekeeping and retention (§10.3, §13), plus the hourly plan-usage check (§16). */
@Processor(QueueName.maintenance)
export class MaintenanceProcessor extends WorkerHost {
  private readonly logger = new Logger(MaintenanceProcessor.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly usage: UsageService,
    private readonly templates: TemplatesService,
    private readonly billing: WhatsAppBillingService,
  ) {
    super();
  }
  async process(job: Job) {
    if (job.name === 'usage-check') return this.usage.checkThresholds();
    if (job.name === 'template-sync') return this.templates.syncAllOpen();
    if (job.name === 'billing-check') return this.billing.checkOpen();
    const now = new Date();
    const db = this.prisma.system;
    const [voice, chats, events, tokens, notes, invites] = await Promise.all([
      // Voice notes: we keep only Meta's media id + the transcript; drop the reference after 30 days
      db.message.updateMany({ where: { type: 'audio', mediaRef: { not: null }, createdAt: { lt: subDays(now, 30) } }, data: { mediaRef: null } }),
      // Chat history: 12 months
      db.message.deleteMany({ where: { createdAt: { lt: subDays(now, 365) } } }),
      db.processedEvent.deleteMany({ where: { processedAt: { lt: subDays(now, 30) } } }),
      db.refreshToken.deleteMany({ where: { OR: [{ expiresAt: { lt: now } }, { revokedAt: { lt: subDays(now, 7) } }] } }),
      db.notification.deleteMany({ where: { status: { in: ['sent', 'cancelled', 'failed'] }, createdAt: { lt: subDays(now, 90) } } }),
      db.invite.deleteMany({ where: { acceptedAt: null, expiresAt: { lt: subDays(now, 30) } } }),
    ]);
    // Ticket numbers need no reset: they are unique per [tenant, queue_date].
    const summary = { voiceRefsCleared: voice.count, oldMessages: chats.count, events: events.count, tokens: tokens.count, notifications: notes.count, invites: invites.count };
    this.logger.log(summary, 'maintenance done');
    return summary;
  }
}

/** Registers repeatable jobs once at worker start-up (idempotent). */
@Injectable()
export class JobSchedulers implements OnApplicationBootstrap {
  constructor(
    @InjectQueue(QueueName.reminders) private readonly reminders: Queue,
    @InjectQueue(QueueName.maintenance) private readonly maintenance: Queue,
  ) {}

  async onApplicationBootstrap() {
    await this.reminders.upsertJobScheduler('reminders-every-minute', { every: 60_000 }, { name: 'tick' });
    await this.maintenance.upsertJobScheduler('maintenance-daily', { pattern: '0 3 * * *', tz: 'Africa/Lagos' }, { name: 'daily' });
    await this.maintenance.upsertJobScheduler('template-sync-hourly', { pattern: '20 * * * *', tz: 'Africa/Lagos' }, { name: 'template-sync' });
    await this.maintenance.upsertJobScheduler('billing-check-hourly', { pattern: '35 * * * *', tz: 'Africa/Lagos' }, { name: 'billing-check' });
    await this.maintenance.upsertJobScheduler('usage-check-hourly', { pattern: '5 * * * *', tz: 'Africa/Lagos' }, { name: 'usage-check' });
  }
}

export const PROCESSORS = [
  WhatsAppInboundProcessor,
  WhatsAppOutboundProcessor,
  SttProcessor,
  RemindersProcessor,
  QueueAlertsProcessor,
  MaintenanceProcessor,
  JobSchedulers,
];
