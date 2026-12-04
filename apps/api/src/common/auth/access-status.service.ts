import { Inject, Injectable } from '@nestjs/common';
import type { Role } from '@prisma/client';
import Redis from 'ioredis';
import { AppError } from '../filters/all-exceptions.filter';
import { PrismaService } from '../prisma/prisma.service';
import { REDIS } from '../redis/redis.module';
import type { AccessClaims } from './auth.guards';

const TTL_S = 20;
const NONE = '-';

/**
 * Live account state behind every access token (§5, §13). JWTs last 15 minutes; without this a
 * suspended business, a disabled user, a removed member or a revoked platform admin would keep
 * access until the token expired. State is cached in Redis for a few seconds and invalidated on
 * every change, so the check costs one Redis round trip per request.
 */
@Injectable()
export class AccessStatusService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  private async cached(key: string, load: () => Promise<string>): Promise<string> {
    const hit = await this.redis.get(key).catch(() => null);
    if (hit !== null) return hit;
    const value = await load();
    await this.redis.set(key, value, 'EX', TTL_S).catch(() => {});
    return value;
  }

  /** "disabled|platformAdmin" flags, or "-" when the user no longer exists */
  private user(id: string) {
    return this.cached(`acc:u:${id}`, async () => {
      const u = await this.prisma.system.user.findUnique({ where: { id }, select: { disabledAt: true, isPlatformAdmin: true } });
      return u ? `${u.disabledAt ? 1 : 0}|${u.isPlatformAdmin ? 1 : 0}` : NONE;
    });
  }

  private tenant(id: string) {
    return this.cached(`acc:t:${id}`, async () => {
      const t = await this.prisma.system.tenant.findUnique({ where: { id }, select: { status: true } });
      return t?.status ?? NONE;
    });
  }

  private member(tenantId: string, userId: string) {
    return this.cached(`acc:m:${tenantId}:${userId}`, async () => {
      const m = await this.prisma.system.membership.findUnique({ where: { tenantId_userId: { tenantId, userId } }, select: { role: true } });
      return m?.role ?? NONE;
    });
  }

  /**
   * Returns the claims as they are *now*: role from the current membership, platform-admin flag
   * from the user row. Throws when the token should no longer work.
   */
  async resolve(claims: AccessClaims): Promise<AccessClaims> {
    const u = await this.user(claims.sub);
    if (u === NONE) throw new AppError(401, 'UNAUTHORIZED', 'Account not found');
    const [disabled, admin] = u.split('|');
    if (disabled === '1') throw new AppError(403, 'ACCOUNT_DISABLED', 'This account has been disabled. Contact P3 Hub.');
    const pa = !!claims.pa && admin === '1';
    if (claims.sup && !pa) throw new AppError(401, 'UNAUTHORIZED', 'Support session ended');

    if (!claims.tid) return { ...claims, pa: pa || undefined };

    const status = await this.tenant(claims.tid);
    if (status === NONE) throw new AppError(401, 'UNAUTHORIZED', 'Business not found');
    if (status === 'suspended' && !pa) throw new AppError(403, 'TENANT_SUSPENDED', 'This business account is suspended. Contact P3 Hub.');

    const role = await this.member(claims.tid, claims.sub);
    if (role === NONE) {
      // Platform admins may enter any business (audited at switch / support-session time)
      if (!pa) throw new AppError(401, 'UNAUTHORIZED', 'You are no longer a member of this business');
      return { ...claims, pa, role: 'owner' };
    }
    return { ...claims, pa: pa || undefined, role: role as Role };
  }

  async invalidateUser(userId: string) {
    await this.redis.del(`acc:u:${userId}`).catch(() => {});
  }

  async invalidateTenant(tenantId: string) {
    await this.redis.del(`acc:t:${tenantId}`).catch(() => {});
  }

  async invalidateMember(tenantId: string, userId: string) {
    await this.redis.del(`acc:m:${tenantId}:${userId}`).catch(() => {});
  }
}
