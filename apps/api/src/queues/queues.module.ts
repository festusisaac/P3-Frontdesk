import { BullModule, RegisterQueueOptions } from '@nestjs/bullmq';
import { Global, Module } from '@nestjs/common';
import { QueueName } from '@p3/shared';
import { AppConfig } from '../config/app-config';
import { redisConnectionFromUrl } from '../common/redis/redis.module';

/** Retry policy per queue (§10.3). Failed jobs are kept for Bull Board. */
export const QUEUE_DEFAULTS: Record<QueueName, RegisterQueueOptions['defaultJobOptions']> = {
  [QueueName.whatsappInbound]: { attempts: 5, backoff: { type: 'exponential', delay: 2000 } },
  [QueueName.whatsappOutbound]: { attempts: 5, backoff: { type: 'exponential', delay: 2000 } },
  [QueueName.stt]: { attempts: 3, backoff: { type: 'exponential', delay: 3000 } },
  [QueueName.reminders]: { attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
  [QueueName.queueAlerts]: { attempts: 3, backoff: { type: 'exponential', delay: 2000 } },
  [QueueName.maintenance]: { attempts: 1 },
};

const registered = BullModule.registerQueue(
  ...Object.entries(QUEUE_DEFAULTS).map(([name, defaultJobOptions]) => ({
    name,
    defaultJobOptions: {
      removeOnComplete: 1000,
      removeOnFail: 5000,
      ...defaultJobOptions,
    },
  })),
);

/** Registers every BullMQ queue. Imported by both the API (producers) and the worker (consumers). */
@Global()
@Module({
  imports: [
    BullModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (cfg: AppConfig) => ({
        connection: redisConnectionFromUrl(cfg.get('REDIS_URL')),
        prefix: 'p3',
      }),
    }),
    registered,
  ],
  exports: [registered],
})
export class QueuesModule {}
