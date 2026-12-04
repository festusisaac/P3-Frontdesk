import { Global, Injectable, Module, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import { tenantScopeExtension } from './tenant-scope';

function createScopedClient(base: PrismaClient) {
  return base.$extends(tenantScopeExtension);
}
export type ScopedPrismaClient = ReturnType<typeof createScopedClient>;

/**
 * Two handles on one connection pool:
 *  - `db`     — tenant-scoped. Use this everywhere by default.
 *  - `system` — unscoped. Only for code that must cross tenants on purpose:
 *               webhook tenant lookup, auth (users/memberships before a tenant is chosen),
 *               platform super-admin, health checks. Grep for `.system.` in review.
 */
@Injectable()
export class PrismaService implements OnModuleInit, OnModuleDestroy {
  readonly system: PrismaClient;
  readonly db: ScopedPrismaClient;

  constructor() {
    this.system = new PrismaClient({
      log: process.env.NODE_ENV === 'development' ? ['warn', 'error'] : ['error'],
    });
    this.db = createScopedClient(this.system);
  }

  async onModuleInit() {
    await this.system.$connect();
  }

  async onModuleDestroy() {
    await this.system.$disconnect();
  }
}

@Global()
@Module({ providers: [PrismaService], exports: [PrismaService] })
export class PrismaModule {}
