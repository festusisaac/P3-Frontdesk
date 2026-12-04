import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import Redis from 'ioredis';
import { CoreModule } from './common/core.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { REDIS } from './common/redis/redis.module';
import { TenantContextMiddleware } from './common/tenant/tenant-context.middleware';
import { HealthModule } from './health/health.controller';
import { QueuesBoardModule } from './queues/bull-board.module';
import { RealtimeModule } from './realtime/realtime';
import { WhatsAppWebhookModule } from './whatsapp/whatsapp-webhook.controller';
import { API_CONTROLLERS, DomainModule } from './domain.module';

/** HTTP API process: every route from §12. Background work runs in the worker (worker.ts). */
@Module({
  imports: [
    CoreModule,
    ThrottlerModule.forRootAsync({
      inject: [REDIS],
      useFactory: (redis: Redis) => ({
        // Global default; tighter per-route limits (§13) use @Throttle() on login, OTP and public booking.
        throttlers: [{ name: 'default', ttl: 60_000, limit: 120 }],
        storage: new ThrottlerStorageRedisService(redis),
      }),
    }),
    HealthModule,
    WhatsAppWebhookModule,
    RealtimeModule,
    DomainModule,
    QueuesBoardModule,
  ],
  controllers: API_CONTROLLERS,
  providers: [
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
    { provide: APP_GUARD, useClass: ThrottlerGuard },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(TenantContextMiddleware).forRoutes('*');
  }
}
