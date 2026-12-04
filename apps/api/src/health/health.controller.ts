import { Controller, Get, Inject, Module, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Response } from 'express';
import Redis from 'ioredis';
import { PrismaService } from '../common/prisma/prisma.service';
import { REDIS } from '../common/redis/redis.module';

/** Key the worker refreshes every few seconds; see worker.ts. */
export const WORKER_HEARTBEAT_KEY = 'p3:worker:heartbeat';
export const WORKER_HEARTBEAT_TTL_S = 30;

async function check(fn: () => Promise<unknown>): Promise<'up' | 'down'> {
  try {
    await fn();
    return 'up';
  } catch {
    return 'down';
  }
}

/** GET /api/health → 200 only when Postgres, Redis and the queue workers are all up (§13). */
@ApiTags('health')
@SkipThrottle()
@Controller('health')
export class HealthController {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  @Get()
  async health(@Res() res: Response) {
    const [postgres, redis, workers] = await Promise.all([
      check(() => this.prisma.system.$queryRaw`SELECT 1`),
      check(() => this.redis.ping()),
      check(async () => {
        if (!(await this.redis.exists(WORKER_HEARTBEAT_KEY))) throw new Error('no heartbeat');
      }),
    ]);
    const ok = postgres === 'up' && redis === 'up' && workers === 'up';
    res.status(ok ? 200 : 503).json({ status: ok ? 'ok' : 'degraded', postgres, redis, workers });
  }
}

@Module({ controllers: [HealthController] })
export class HealthModule {}
