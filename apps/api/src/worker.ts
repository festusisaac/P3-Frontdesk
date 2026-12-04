import './instrument';
import { Inject, Injectable, Module, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import Redis from 'ioredis';
import { Logger } from 'nestjs-pino';
import { CoreModule } from './common/core.module';
import { REDIS } from './common/redis/redis.module';
import { WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_TTL_S } from './health/health.controller';
import { RealtimePublisherModule } from './realtime/realtime';
import { PROCESSORS } from './workers/processors';
import { DomainModule } from './domain.module';

/** Writes a heartbeat key so /api/health can tell the workers are alive (§13). */
@Injectable()
class WorkerHeartbeat implements OnModuleInit, OnApplicationShutdown {
  private timer?: NodeJS.Timeout;
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  onModuleInit() {
    const beat = () => this.redis.set(WORKER_HEARTBEAT_KEY, Date.now(), 'EX', WORKER_HEARTBEAT_TTL_S).catch(() => {});
    void beat();
    this.timer = setInterval(beat, 10_000);
  }

  onApplicationShutdown() {
    clearInterval(this.timer);
  }
}

@Module({
  imports: [CoreModule, RealtimePublisherModule, DomainModule],
  providers: [...PROCESSORS, WorkerHeartbeat],
})
class WorkerModule {}

/** Background worker process: no HTTP server, only BullMQ consumers (§14). */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();
  app.get(Logger).log('Worker started');
}

void bootstrap();
