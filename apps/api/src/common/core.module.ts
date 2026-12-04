import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { LoggerModule } from 'nestjs-pino';
import { AppConfig, AppConfigModule } from '../config/app-config';
import { QueuesModule } from '../queues/queues.module';
import { CryptoModule } from './crypto/encryption.service';
import { PrismaModule } from './prisma/prisma.service';
import { RedisModule } from './redis/redis.module';
import { TenantContext } from './tenant/tenant-context';
import { AccessStatusService } from './auth/access-status.service';

/** Infrastructure shared by the API and the worker processes. */
@Global()
@Module({
  imports: [
    AppConfigModule,
    LoggerModule.forRootAsync({
      inject: [AppConfig],
      useFactory: (cfg: AppConfig) => ({
        pinoHttp: {
          level: cfg.get('LOG_LEVEL'),
          // JSON logs in production; pretty in dev (§13)
          transport: cfg.isProd ? undefined : { target: 'pino-pretty', options: { singleLine: true } },
          genReqId: (req) => (req.headers['x-request-id'] as string) ?? crypto.randomUUID(),
          customProps: () => {
            const s = TenantContext.get();
            return { tenantId: s?.tenantId, userId: s?.userId };
          },
          redact: ['req.headers.authorization', 'req.headers.cookie', 'req.headers["x-hub-signature-256"]'],
          autoLogging: { ignore: (req) => req.url === '/api/health' },
        },
      }),
    }),
    PrismaModule,
    RedisModule,
    CryptoModule,
    QueuesModule,
    JwtModule.registerAsync({
      global: true,
      inject: [AppConfig],
      useFactory: (cfg: AppConfig) => ({
        secret: cfg.get('JWT_SECRET'),
        signOptions: { expiresIn: cfg.get('JWT_ACCESS_TTL') as `${number}m` },
      }),
    }),
  ],
  providers: [AccessStatusService],
  exports: [JwtModule, AccessStatusService],
})
export class CoreModule {}
