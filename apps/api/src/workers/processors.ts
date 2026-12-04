import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Job, Queue } from 'bullmq';
import { QueueName } from '@p3/shared';

/**
 * One processor per BullMQ queue (§10.3). These are the wiring only: each `process`
 * method is where the corresponding domain service gets called as the features land.
 * Tenant-scoped work must run inside TenantContext.run({ tenantId }, ...) — the tenant id
 * comes from the job data (or, for inbound WhatsApp, from metadata.phone_number_id).
 */

@Processor(QueueName.whatsappInbound, { concurrency: 10 })
export class WhatsAppInboundProcessor extends WorkerHost {
  private readonly logger = new Logger(WhatsAppInboundProcessor.name);
  async process(job: Job) {
    // §6.3: find tenant → idempotency → statuses → upsert customer/conversation →
    // normalise → save + push → mode check → handoff check → lock → AI agent → send
    this.logger.debug({ jobId: job.id }, 'whatsapp-inbound event received (pipeline not implemented yet)');
  }
}

@Processor(QueueName.whatsappOutbound, { concurrency: 10, limiter: { max: 50, duration: 1000 } })
export class WhatsAppOutboundProcessor extends WorkerHost {
  private readonly logger = new Logger(WhatsAppOutboundProcessor.name);
  async process(job: Job) {
    // §6.5: 24h window → free-form / template / Termii SMS fallback
    this.logger.debug({ jobId: job.id }, 'whatsapp-outbound (not implemented yet)');
  }
}

@Processor(QueueName.stt, { concurrency: 4 })
export class SttProcessor extends WorkerHost {
  private readonly logger = new Logger(SttProcessor.name);
  async process(job: Job) {
    // §6.4: media lookup → download OGG → Whisper → save transcript
    this.logger.debug({ jobId: job.id }, 'stt (not implemented yet)');
  }
}

@Processor(QueueName.reminders)
export class RemindersProcessor extends WorkerHost {
  async process(_job: Job) {
    // §10.2: pick due notifications (status=pending, scheduled_for <= now), honour quiet hours 21:00–07:00
  }
}

@Processor(QueueName.queueAlerts, { concurrency: 5 })
export class QueueAlertsProcessor extends WorkerHost {
  private readonly logger = new Logger(QueueAlertsProcessor.name);
  async process(job: Job) {
    // §9.3: almost-your-turn / called alerts; sms_alert_sent prevents duplicates
    this.logger.debug({ jobId: job.id }, 'queue-alerts (not implemented yet)');
  }
}

@Processor(QueueName.maintenance)
export class MaintenanceProcessor extends WorkerHost {
  private readonly logger = new Logger(MaintenanceProcessor.name);
  async process(job: Job) {
    // §10.3 daily: delete voice notes older than 30 days, auto-release stale HUMAN chats, etc.
    // (Ticket numbers reset naturally: they are unique per [tenant, queue_date].)
    this.logger.log({ job: job.name }, 'maintenance tick');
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
    // 03:00 Africa/Lagos daily
    await this.maintenance.upsertJobScheduler(
      'maintenance-daily',
      { pattern: '0 3 * * *', tz: 'Africa/Lagos' },
      { name: 'daily' },
    );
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
