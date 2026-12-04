import { Injectable } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Role } from '@prisma/client';
import argon2 from 'argon2';
import { createHmac, randomUUID } from 'node:crypto';
import type { RegisterInput } from '@p3/shared';
import { AuditService, isUniqueViolation } from '../common/audit.service';
import type { AccessClaims } from '../common/auth/auth.guards';
import { randomToken, sha256 } from '../common/crypto/encryption.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { AppConfig } from '../config/app-config';

export interface SessionMeta {
  userAgent?: string;
  ip?: string;
}

export interface AuthResult {
  accessToken: string;
  refreshToken: string;
  refreshExpiresAt: Date;
  user: { id: string; email: string; name: string; isPlatformAdmin: boolean };
  tenant: { id: string; name: string; slug: string; vertical: string; role: Role } | null;
  memberships: { tenantId: string; name: string; slug: string; vertical: string; role: Role; status: string }[];
}

/**
 * Email + password auth (§5). Access token: JWT, 15 min. Refresh token: opaque, 30 days,
 * httpOnly cookie, stored as an HMAC so it can be revoked, rotated on every use. Re-using a
 * rotated token revokes the whole token family (stolen-token detection).
 *
 * Users and memberships are looked up before a tenant is chosen, so this service uses the
 * unscoped `system` client deliberately.
 */
@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly cfg: AppConfig,
    private readonly audit: AuditService,
  ) {}

  private hashRefresh(token: string) {
    return createHmac('sha256', this.cfg.get('JWT_REFRESH_SECRET')).update(token).digest('hex');
  }

  async register(input: RegisterInput, meta: SessionMeta): Promise<AuthResult> {
    const passwordHash = await argon2.hash(input.password, { type: argon2.argon2id });
    try {
      const { user, tenant } = await this.prisma.system.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: { email: input.email, name: input.name, phone: input.phone, passwordHash },
        });
        const tenant = await tx.tenant.create({
          data: {
            name: input.business.name,
            slug: input.business.slug,
            vertical: input.business.vertical,
            settings: { create: { ownerAlertPhone: input.phone ?? null, queueEnabled: false } },
            integrations: { create: {} },
          },
        });
        await tx.membership.create({ data: { tenantId: tenant.id, userId: user.id, role: 'owner' } });
        return { user, tenant };
      });
      await this.audit.log('tenant.register', 'tenant', tenant.id, { slug: tenant.slug }, tenant.id);
      return this.issue(user.id, tenant.id, randomUUID(), meta);
    } catch (err) {
      if (isUniqueViolation(err)) {
        const target = String((err as { meta?: { target?: unknown } }).meta?.target ?? '');
        if (target.includes('slug')) throw new AppError(409, 'SLUG_TAKEN', 'That business link is already taken');
        throw new AppError(409, 'EMAIL_TAKEN', 'An account with this email already exists');
      }
      throw err;
    }
  }

  async login(email: string, password: string, meta: SessionMeta): Promise<AuthResult> {
    const user = await this.prisma.system.user.findUnique({
      where: { email: email.toLowerCase() },
      include: { memberships: true },
    });
    // Same error and similar timing whether or not the user exists
    const ok = user ? await argon2.verify(user.passwordHash, password) : await argon2.hash(password).then(() => false);
    if (!user || !ok) throw new AppError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
    await this.prisma.system.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });

    // Auto-select the business when the user has exactly one
    const tenantId = user.memberships.length === 1 ? user.memberships[0]!.tenantId : null;
    return this.issue(user.id, tenantId, randomUUID(), meta);
  }

  async refresh(token: string | undefined, meta: SessionMeta): Promise<AuthResult> {
    if (!token) throw new AppError(401, 'UNAUTHORIZED', 'No session');
    const row = await this.prisma.system.refreshToken.findUnique({ where: { tokenHash: this.hashRefresh(token) } });
    if (!row) throw new AppError(401, 'UNAUTHORIZED', 'Session not found');
    if (row.revokedAt) {
      // A rotated token was presented again → assume theft, kill the whole family.
      await this.prisma.system.refreshToken.updateMany({
        where: { familyId: row.familyId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.audit.log('auth.refresh_reuse', 'user', row.userId, { familyId: row.familyId }, null);
      throw new AppError(401, 'UNAUTHORIZED', 'Session expired, please sign in again');
    }
    if (row.expiresAt < new Date()) throw new AppError(401, 'UNAUTHORIZED', 'Session expired');

    await this.prisma.system.refreshToken.update({ where: { id: row.id }, data: { revokedAt: new Date() } });
    return this.issue(row.userId, row.tenantId, row.familyId, meta);
  }

  async logout(token: string | undefined) {
    if (!token) return;
    await this.prisma.system.refreshToken.updateMany({
      where: { tokenHash: this.hashRefresh(token), revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async switchTenant(claims: AccessClaims, tenantId: string, currentRefresh: string | undefined, meta: SessionMeta) {
    const membership = await this.prisma.system.membership.findUnique({
      where: { tenantId_userId: { tenantId, userId: claims.sub } },
    });
    const user = await this.prisma.system.user.findUniqueOrThrow({ where: { id: claims.sub } });
    if (!membership && !user.isPlatformAdmin) throw new AppError(403, 'FORBIDDEN', 'You are not a member of that business');
    // §5: every super-admin action is audited, including entering a business they don't belong to
    if (!membership) await this.audit.log('platform.tenant.enter', 'tenant', tenantId, { via: 'switch-tenant' }, tenantId);
    await this.logout(currentRefresh);
    return this.issue(claims.sub, tenantId, randomUUID(), meta);
  }

  async acceptInvite(token: string, password: string, name: string | undefined, meta: SessionMeta) {
    const invite = await this.prisma.system.invite.findUnique({ where: { tokenHash: sha256(token) } });
    if (!invite || invite.acceptedAt || invite.expiresAt < new Date()) {
      throw new AppError(400, 'INVITE_INVALID', 'This invite link is invalid or has expired');
    }
    let user = await this.prisma.system.user.findUnique({ where: { email: invite.email } });
    if (user) {
      if (!(await argon2.verify(user.passwordHash, password))) {
        throw new AppError(401, 'INVALID_CREDENTIALS', 'Use the password of your existing account');
      }
    } else {
      if (!name) throw new AppError(400, 'VALIDATION_FAILED', 'Name is required for a new account');
      user = await this.prisma.system.user.create({
        data: { email: invite.email, name, passwordHash: await argon2.hash(password, { type: argon2.argon2id }) },
      });
    }
    await this.prisma.system.$transaction([
      this.prisma.system.membership.upsert({
        where: { tenantId_userId: { tenantId: invite.tenantId, userId: user.id } },
        update: { role: invite.role },
        create: { tenantId: invite.tenantId, userId: user.id, role: invite.role },
      }),
      this.prisma.system.invite.update({ where: { id: invite.id }, data: { acceptedAt: new Date() } }),
    ]);
    await this.audit.log('team.invite_accepted', 'membership', user.id, { role: invite.role }, invite.tenantId);
    return this.issue(user.id, invite.tenantId, randomUUID(), meta);
  }

  async me(userId: string, tenantId?: string) {
    const r = await this.describe(userId, tenantId ?? null);
    return { user: r.user, tenant: r.tenant, memberships: r.memberships };
  }

  private async describe(userId: string, tenantId: string | null) {
    const user = await this.prisma.system.user.findUniqueOrThrow({
      where: { id: userId },
      include: { memberships: { include: { tenant: true }, orderBy: { createdAt: 'asc' } } },
    });
    if (user.disabledAt) throw new AppError(403, 'ACCOUNT_DISABLED', 'This account has been disabled. Contact P3 Hub.');
    const memberships = user.memberships.map((m) => ({
      tenantId: m.tenantId,
      name: m.tenant.name,
      slug: m.tenant.slug,
      vertical: m.tenant.vertical,
      role: m.role,
      status: m.tenant.status,
    }));
    let tenant: AuthResult['tenant'] = null;
    if (tenantId) {
      const m = user.memberships.find((x) => x.tenantId === tenantId);
      const t = m?.tenant ?? (user.isPlatformAdmin ? await this.prisma.system.tenant.findUnique({ where: { id: tenantId } }) : null);
      if (t) {
        if (t.status === 'suspended' && !user.isPlatformAdmin) {
          throw new AppError(403, 'TENANT_SUSPENDED', 'This business account is suspended. Contact P3 Hub.');
        }
        tenant = { id: t.id, name: t.name, slug: t.slug, vertical: t.vertical, role: m?.role ?? 'owner' };
      }
    }
    return {
      user: { id: user.id, email: user.email, name: user.name, isPlatformAdmin: user.isPlatformAdmin },
      tenant,
      memberships,
    };
  }

  /**
   * P3 Hub support session (§5): a short-lived access token into one business, acting as owner.
   * No refresh token, so it simply expires. Started and audited by PlatformService.
   */
  async supportSession(adminUserId: string, tenantId: string, ttlMinutes = 60) {
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const claims: AccessClaims = { sub: adminUserId, tid: tenantId, role: 'owner', pa: true, sup: true };
    const accessToken = await this.jwt.signAsync(claims, { expiresIn: `${ttlMinutes}m` });
    return {
      accessToken,
      expiresAt: new Date(Date.now() + ttlMinutes * 60_000),
      tenant: { id: tenant.id, name: tenant.name, slug: tenant.slug, vertical: tenant.vertical, role: 'owner' as Role },
    };
  }

  private async issue(userId: string, tenantId: string | null, familyId: string, meta: SessionMeta): Promise<AuthResult> {
    const { user, tenant, memberships } = await this.describe(userId, tenantId);
    const claims: AccessClaims = { sub: user.id, tid: tenant?.id, role: tenant?.role, pa: user.isPlatformAdmin || undefined };
    const accessToken = await this.jwt.signAsync(claims);
    const refreshToken = randomToken(32);
    const refreshExpiresAt = new Date(Date.now() + this.cfg.get('JWT_REFRESH_TTL_DAYS') * 86_400_000);
    await this.prisma.system.refreshToken.create({
      data: {
        userId: user.id,
        tenantId: tenant?.id ?? null,
        tokenHash: this.hashRefresh(refreshToken),
        familyId,
        expiresAt: refreshExpiresAt,
        userAgent: meta.userAgent?.slice(0, 300),
        ip: meta.ip,
      },
    });
    return { accessToken, refreshToken, refreshExpiresAt, user, tenant, memberships };
  }
}
