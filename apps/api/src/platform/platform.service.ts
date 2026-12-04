import { getQueueToken } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import argon2 from 'argon2';
import type { Queue } from 'bullmq';
import { addDays, subDays } from 'date-fns';
import { z } from 'zod';
import {
  ALL_QUEUES,
  planSchema,
  platformAdminCreateSchema,
  platformAuditQuery,
  platformCreateTenantSchema,
  platformFailedNotificationsQuery,
  platformInviteSchema,
  platformTenantsQuery,
  platformTenantUpdateSchema,
  platformUsersQuery,
  QueueName,
  updatePlanSchema,
  whatsappIntegrationSchema,
} from '@p3/shared';
import { AuditService, isUniqueViolation } from '../common/audit.service';
import { AccessStatusService } from '../common/auth/access-status.service';
import { randomToken, sha256 } from '../common/crypto/encryption.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { paginate } from '../common/http';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { AppConfig } from '../config/app-config';
import { AuthService } from '../auth/auth.service';
import { TenantsService } from '../tenants/tenants.service';
import { TemplatesService } from '../whatsapp/templates.service';
import { WhatsAppBillingService } from '../whatsapp/billing.service';
import { currentMonth, UsageService } from './usage.service';

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
const cursor = (id: string | undefined, limit: number) => ({ take: limit + 1, ...(id ? { cursor: { id }, skip: 1 } : {}) });

/**
 * P3 Hub platform admin (§5 super-admin, §16 plans and usage): onboarding support, suspension,
 * plans, usage, platform admins, users, audit and operations. Works across tenants, so it uses the
 * unscoped `system` client on purpose; anything that reuses tenant logic runs inside
 * TenantContext.run for that tenant. Every change is written to audit_logs.
 */
@Injectable()
export class PlatformService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly access: AccessStatusService,
    private readonly usage: UsageService,
    private readonly auth: AuthService,
    private readonly tenants: TenantsService,
    private readonly templates: TemplatesService,
    private readonly billing: WhatsAppBillingService,
    private readonly cfg: AppConfig,
    private readonly moduleRef: ModuleRef,
  ) {}

  private actor() {
    return TenantContext.get()!.userId!;
  }

  /** Run tenant-scoped domain logic for one business, as the current platform admin. */
  private asTenant<T>(tenantId: string, fn: () => Promise<T>): Promise<T> {
    return TenantContext.run({ tenantId, userId: this.actor(), role: 'owner', isPlatformAdmin: true }, fn);
  }

  private async tenantOr404(id: string) {
    const t = await this.prisma.system.tenant.findUnique({ where: { id }, include: { planRef: true } });
    if (!t) throw notFound('Business');
    return t;
  }

  // ── Overview ──

  async overview() {
    const p = this.prisma.system;
    const since30 = subDays(new Date(), 30);
    const [byStatus, byVertical, byPlan, newTenants, activeIds, bookings30, failedNotes, plans, usage] = await Promise.all([
      p.tenant.groupBy({ by: ['status'], _count: true }),
      p.tenant.groupBy({ by: ['vertical'], _count: true }),
      p.tenant.groupBy({ by: ['plan', 'status'], _count: true }),
      p.tenant.count({ where: { createdAt: { gte: since30 } } }),
      p.message.groupBy({ by: ['tenantId'], where: { createdAt: { gte: since30 } } }),
      p.booking.count({ where: { createdAt: { gte: since30 } } }),
      p.notification.count({ where: { status: 'failed', createdAt: { gte: subDays(new Date(), 7) } } }),
      p.plan.findMany(),
      this.usage.forAll(currentMonth()),
    ]);
    const price = new Map(plans.map((pl) => [pl.code, pl.priceKobo]));
    const mrrKobo = byPlan.filter((r) => r.status === 'active').reduce((s, r) => s + (price.get(r.plan) ?? 0) * r._count, 0);
    const queues = await this.queueCounts();
    return {
      tenants: {
        total: byStatus.reduce((s, r) => s + r._count, 0),
        byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count])),
        byVertical: Object.fromEntries(byVertical.map((r) => [r.vertical, r._count])),
        byPlan: byPlan.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.plan]: (acc[r.plan] ?? 0) + r._count }), {}),
        newLast30Days: newTenants,
        activeLast30Days: activeIds.length,
      },
      mrrKobo,
      bookingsLast30Days: bookings30,
      thisMonth: usage.totals,
      nearCaps: usage.tenants
        .filter((r) => (r.percent.whatsapp ?? 0) >= 80 || (r.percent.ai ?? 0) >= 80)
        .map((r) => ({ tenant: r.tenant, plan: r.plan, percent: r.percent })),
      failedNotificationsLast7Days: failedNotes,
      queues: { failed: queues.reduce((s, q) => s + q.failed, 0), waiting: queues.reduce((s, q) => s + q.waiting, 0) },
    };
  }

  // ── Tenants ──

  async listTenants(q: z.infer<typeof platformTenantsQuery>) {
    const where: Prisma.TenantWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.vertical ? { vertical: q.vertical } : {}),
      ...(q.plan ? { plan: q.plan } : {}),
      ...(q.q
        ? {
            OR: [
              { name: { contains: q.q, mode: 'insensitive' } },
              { slug: { contains: q.q.toLowerCase() } },
              { memberships: { some: { user: { email: { contains: q.q.toLowerCase() } } } } },
              { integrations: { waDisplayPhone: { contains: q.q.replace(/\s/g, '') } } },
            ],
          }
        : {}),
    };
    const [rows, total] = await Promise.all([
      this.prisma.system.tenant.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        ...cursor(q.cursor, q.limit),
        include: {
          planRef: { select: { code: true, name: true } },
          integrations: { select: { waPhoneNumberId: true, waAccessTokenEnc: true, waDisplayPhone: true, waTemplatesEnabled: true } },
          _count: { select: { memberships: true, bookings: true, customers: true } },
        },
      }),
      this.prisma.system.tenant.count({ where }),
    ]);
    const page = paginate(rows, q.limit);
    return {
      total,
      nextCursor: page.nextCursor,
      items: page.items.map((t) => ({
        id: t.id,
        name: t.name,
        slug: t.slug,
        vertical: t.vertical,
        status: t.status,
        plan: t.planRef,
        createdAt: t.createdAt,
        suspendedAt: t.suspendedAt,
        whatsapp: {
          connected: !!(t.integrations?.waPhoneNumberId && t.integrations.waAccessTokenEnc),
          displayPhone: t.integrations?.waDisplayPhone ?? null,
          templatesEnabled: t.integrations?.waTemplatesEnabled ?? false,
        },
        counts: t._count,
      })),
    };
  }

  async getTenant(id: string) {
    const t = await this.prisma.system.tenant.findUnique({
      where: { id },
      include: {
        planRef: true,
        settings: true,
        integrations: true,
        memberships: { include: { user: { select: { id: true, name: true, email: true, phone: true, lastLoginAt: true, disabledAt: true } } }, orderBy: { createdAt: 'asc' } },
        invites: { where: { acceptedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } },
        _count: { select: { bookings: true, customers: true, conversations: true, services: true, resources: true, kbArticles: true } },
      },
    });
    if (!t) throw notFound('Business');
    const [limits, recentAudit, lastMessage] = await Promise.all([
      this.usage.limits(id),
      this.prisma.system.auditLog.findMany({ where: { tenantId: id }, orderBy: { createdAt: 'desc' }, take: 20, include: { actorUser: { select: { id: true, name: true, email: true } } } }),
      this.prisma.system.message.findFirst({ where: { tenantId: id }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } }),
    ]);
    const i = t.integrations;
    // Onboarding checklist: what still blocks this business from going live
    const checklist = {
      whatsappConnected: !!(i?.waPhoneNumberId && i.waAccessTokenEnc),
      templatesEnabled: !!i?.waTemplatesEnabled,
      billingAttached: i?.waBillingStatus === 'attached',
      catalogReady: t.vertical === 'hotel' ? t._count.resources > 0 : t._count.services > 0 && t._count.resources > 0,
      knowledgeBase: t._count.kbArticles > 0,
      ownerJoined: t.memberships.some((m) => m.role === 'owner'),
      ownerAlertPhone: !!t.settings?.ownerAlertPhone,
    };
    return {
      id: t.id,
      name: t.name,
      slug: t.slug,
      vertical: t.vertical,
      timezone: t.timezone,
      currency: t.currency,
      status: t.status,
      suspendedAt: t.suspendedAt,
      suspendedReason: t.suspendedReason,
      internalNotes: t.internalNotes,
      createdAt: t.createdAt,
      publicUrl: `${this.cfg.get('APP_URL')}/b/${t.slug}`,
      plan: limits.plan,
      usage: limits.usage,
      percent: limits.percent,
      seats: limits.seats,
      settings: t.settings,
      // Never return the access token (§13)
      whatsapp: {
        connected: checklist.whatsappConnected,
        phoneNumberId: i?.waPhoneNumberId ?? null,
        wabaId: i?.waWabaId ?? null,
        displayPhone: i?.waDisplayPhone ?? null,
        templatesEnabled: i?.waTemplatesEnabled ?? false,
        templateLang: i?.waTemplateLang ?? 'en',
        termiiSenderId: i?.termiiSenderId ?? null,
        onboardingMode: i?.waOnboardingMode ?? null,
        connectedAt: i?.waConnectedAt ?? null,
        billing: { status: i?.waBillingStatus ?? 'none', error: i?.waBillingError ?? null, checkedAt: i?.waBillingCheckedAt ?? null },
        coexistenceSync: i?.waCoexSync ?? null,
      },
      members: t.memberships.map((m) => ({ id: m.id, role: m.role, onDuty: m.onDuty, createdAt: m.createdAt, user: m.user })),
      invites: t.invites.map((v) => ({ id: v.id, email: v.email, role: v.role, expiresAt: v.expiresAt, createdAt: v.createdAt })),
      counts: t._count,
      lastActivityAt: lastMessage?.createdAt ?? null,
      checklist,
      recentAudit,
    };
  }

  /** Onboarding support: create a business for someone and hand them an owner invite link. */
  async createTenant(input: z.infer<typeof platformCreateTenantSchema>) {
    if (input.plan) await this.assignablePlan(input.plan);
    try {
      const tenant = await this.prisma.system.tenant.create({
        data: {
          name: input.business.name,
          slug: input.business.slug,
          vertical: input.business.vertical,
          ...(input.business.timezone ? { timezone: input.business.timezone } : {}),
          ...(input.plan ? { plan: input.plan } : {}),
          internalNotes: input.internalNotes,
          settings: { create: { queueEnabled: false } },
          integrations: { create: {} },
        },
      });
      const invite = await this.createInvite(tenant.id, input.owner.email, 'owner');
      await this.audit.log('platform.tenant.create', 'tenant', tenant.id, { slug: tenant.slug, plan: tenant.plan, owner: input.owner.email }, tenant.id);
      return { tenant: await this.getTenant(tenant.id), ownerInvite: invite };
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(409, 'SLUG_TAKEN', 'That business link is already taken');
      throw err;
    }
  }

  async updateTenant(id: string, input: z.infer<typeof platformTenantUpdateSchema>) {
    const before = await this.tenantOr404(id);
    if (input.plan && input.plan !== before.plan) await this.assignablePlan(input.plan);
    if (input.status && before.status === 'suspended') {
      throw new AppError(400, 'VALIDATION_FAILED', 'Use reactivate to lift a suspension');
    }
    await this.prisma.system.tenant.update({ where: { id }, data: input });
    if (input.plan && input.plan !== before.plan) await this.usage.invalidate(id);
    await this.audit.log('platform.tenant.update', 'tenant', id, { before: pick(before, Object.keys(input)), after: input }, id);
    return this.getTenant(id);
  }

  /** §5: suspend an account. Staff are signed out at once; the AI, portal and reminders stop. */
  async suspend(id: string, reason: string) {
    const t = await this.tenantOr404(id);
    if (t.status === 'suspended') throw new AppError(409, 'CONFLICT', 'This business is already suspended');
    await this.prisma.system.$transaction([
      this.prisma.system.tenant.update({ where: { id }, data: { status: 'suspended', suspendedAt: new Date(), suspendedReason: reason } }),
      this.prisma.system.refreshToken.updateMany({ where: { tenantId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await this.access.invalidateTenant(id);
    await this.audit.log('platform.tenant.suspend', 'tenant', id, { reason, previousStatus: t.status }, id);
    return this.getTenant(id);
  }

  async reactivate(id: string) {
    const t = await this.tenantOr404(id);
    if (t.status !== 'suspended') throw new AppError(409, 'CONFLICT', 'This business is not suspended');
    const i = await this.prisma.system.tenantIntegrations.findUnique({ where: { tenantId: id } });
    const status = i?.waPhoneNumberId && i.waAccessTokenEnc ? 'active' : 'onboarding';
    await this.prisma.system.tenant.update({ where: { id }, data: { status, suspendedAt: null, suspendedReason: null } });
    await this.access.invalidateTenant(id);
    await this.audit.log('platform.tenant.reactivate', 'tenant', id, { status, wasSuspendedFor: t.suspendedReason }, id);
    return this.getTenant(id);
  }

  /** Permanent: removes the business and all of its data (NDPA erasure on offboarding). */
  async deleteTenant(id: string, confirmSlug: string) {
    const t = await this.tenantOr404(id);
    if (t.slug !== confirmSlug) throw new AppError(400, 'CONFIRMATION_MISMATCH', 'Type the business link exactly to confirm');
    // Logged without tenantId so the record survives the cascade
    await this.audit.log('platform.tenant.delete', 'tenant', id, { slug: t.slug, name: t.name }, null);
    await this.prisma.system.tenant.delete({ where: { id } });
    await this.access.invalidateTenant(id);
  }

  // ── Team support ──

  private async createInvite(tenantId: string, email: string, role: 'owner' | 'manager' | 'staff') {
    const token = randomToken(24);
    const invite = await this.prisma.system.invite.create({
      data: { tenantId, email, role, tokenHash: sha256(token), invitedById: this.actor(), expiresAt: addDays(new Date(), 7) },
    });
    return { id: invite.id, email: invite.email, role: invite.role, expiresAt: invite.expiresAt, inviteUrl: `${this.cfg.get('APP_URL')}/invite?token=${token}` };
  }

  /** P3 Hub may invite any role (e.g. a replacement owner); plan seat limits don't bind P3 staff. */
  async invite(tenantId: string, input: z.infer<typeof platformInviteSchema>) {
    await this.tenantOr404(tenantId);
    const invite = await this.createInvite(tenantId, input.email, input.role);
    await this.audit.log('platform.team.invite', 'invite', invite.id, { email: input.email, role: input.role }, tenantId);
    return invite;
  }

  async revokeInvite(tenantId: string, inviteId: string) {
    const r = await this.prisma.system.invite.deleteMany({ where: { id: inviteId, tenantId, acceptedAt: null } });
    if (!r.count) throw notFound('Invite');
    await this.audit.log('platform.team.invite_revoke', 'invite', inviteId, undefined, tenantId);
  }

  async removeMember(tenantId: string, membershipId: string) {
    const m = await this.prisma.system.membership.findFirst({ where: { id: membershipId, tenantId } });
    if (!m) throw notFound('Member');
    await this.prisma.system.$transaction([
      this.prisma.system.membership.delete({ where: { id: m.id } }),
      this.prisma.system.refreshToken.updateMany({ where: { userId: m.userId, tenantId, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await this.access.invalidateMember(tenantId, m.userId);
    await this.audit.log('platform.team.remove', 'membership', m.id, { userId: m.userId, role: m.role }, tenantId);
  }

  // ── WhatsApp onboarding support (§16: manual tokens for pilots) ──

  async connectWhatsApp(tenantId: string, input: z.infer<typeof whatsappIntegrationSchema>) {
    await this.tenantOr404(tenantId);
    const r = await this.asTenant(tenantId, () => this.tenants.saveWhatsApp(input));
    await this.audit.log('platform.whatsapp.connect', 'tenant_integrations', tenantId, { phoneNumberId: input.phoneNumberId, wabaId: input.wabaId }, tenantId);
    return r;
  }

  async disconnectWhatsApp(tenantId: string) {
    await this.tenantOr404(tenantId);
    await this.prisma.system.tenantIntegrations.updateMany({
      where: { tenantId },
      data: { waPhoneNumberId: null, waWabaId: null, waAccessTokenEnc: null, waDisplayPhone: null, waTemplatesEnabled: false, waPinEnc: null, waBillingStatus: 'none', waCreditAllocationId: null, waFundingId: null, waBillingError: null, waOnboardingMode: null },
    });
    await this.prisma.system.waTemplate.deleteMany({ where: { tenantId } });
    await this.audit.log('platform.whatsapp.disconnect', 'tenant_integrations', tenantId, undefined, tenantId);
    return this.getTenant(tenantId);
  }

  /** A business's reminder templates and Meta's verdict on each (§6.5). */
  async whatsappTemplates(tenantId: string, action: 'list' | 'sync' | 'submit', resubmit = false) {
    await this.tenantOr404(tenantId);
    if (action === 'list') return this.asTenant(tenantId, () => this.templates.list());
    const r = await this.asTenant(tenantId, () => (action === 'sync' ? this.templates.sync() : this.templates.provision({ resubmit })));
    await this.audit.log(`platform.whatsapp.templates_${action}`, 'wa_templates', null, { resubmit }, tenantId);
    return r;
  }

  /** §16: P3 Hub pays Meta. Overview of every business's billing status. */
  billingOverview() {
    return this.billing.overview();
  }

  /** Attach / re-verify P3 Hub's credit line on one business's WhatsApp account. */
  async retryBilling(tenantId: string) {
    await this.tenantOr404(tenantId);
    const r = await this.billing.ensure(tenantId);
    await this.audit.log('platform.whatsapp.billing_retry', 'tenant_integrations', tenantId, r, tenantId);
    return r;
  }

  // ── Support sessions ──

  /** A 60-minute owner-level token into one business, with the reason on record (§5). */
  async supportSession(tenantId: string, reason: string) {
    const t = await this.tenantOr404(tenantId);
    const session = await this.auth.supportSession(this.actor(), t.id);
    await this.audit.log('platform.support_session', 'tenant', t.id, { reason, expiresAt: session.expiresAt }, t.id);
    return session;
  }

  // ── Usage ──

  usageAll(month?: string) {
    return this.usage.forAll(month ?? currentMonth());
  }

  async usageTenant(tenantId: string, months: number) {
    await this.tenantOr404(tenantId);
    const [limits, history] = await Promise.all([this.usage.limits(tenantId), this.usage.history(tenantId, months)]);
    return { ...limits, history };
  }

  // ── Plans ──

  async listPlans() {
    const [plans, counts] = await Promise.all([
      this.prisma.system.plan.findMany({ orderBy: [{ priceKobo: 'asc' }, { code: 'asc' }] }),
      this.prisma.system.tenant.groupBy({ by: ['plan'], _count: true }),
    ]);
    return plans.map((p) => ({ ...p, tenantCount: counts.find((c) => c.plan === p.code)?._count ?? 0 }));
  }

  private async planOr404(code: string) {
    const p = await this.prisma.system.plan.findUnique({ where: { code } });
    if (!p) throw new AppError(400, 'VALIDATION_FAILED', `Unknown plan "${code}"`);
    return p;
  }

  private async assignablePlan(code: string) {
    const p = await this.planOr404(code);
    if (!p.isActive) throw new AppError(400, 'VALIDATION_FAILED', `Plan "${code}" is no longer offered`);
    return p;
  }

  async createPlan(input: z.infer<typeof planSchema>) {
    try {
      const p = await this.prisma.system.plan.create({ data: input });
      await this.audit.log('platform.plan.create', 'plan', p.id, input, null);
      return p;
    } catch (err) {
      if (isUniqueViolation(err)) throw new AppError(409, 'CONFLICT', 'A plan with this code already exists');
      throw err;
    }
  }

  async updatePlan(code: string, input: z.infer<typeof updatePlanSchema>) {
    const before = await this.planOr404(code);
    const p = await this.prisma.system.plan.update({ where: { code }, data: input });
    // Caps changed → every tenant on this plan sees it right away
    const tenants = await this.prisma.system.tenant.findMany({ where: { plan: code }, select: { id: true } });
    await Promise.all(tenants.map((t) => this.usage.invalidate(t.id)));
    await this.audit.log('platform.plan.update', 'plan', p.id, { before: pick(before, Object.keys(input)), after: input }, null);
    return p;
  }

  /** Delete an unused plan; a plan in use is deactivated instead (no new tenants on it). */
  async deletePlan(code: string) {
    const p = await this.planOr404(code);
    const used = await this.prisma.system.tenant.count({ where: { plan: code } });
    if (used) await this.prisma.system.plan.update({ where: { code }, data: { isActive: false } });
    else await this.prisma.system.plan.delete({ where: { code } });
    await this.audit.log('platform.plan.delete', 'plan', p.id, { code, deactivated: !!used }, null);
    return { deleted: !used, deactivated: !!used, tenantsOnPlan: used };
  }

  // ── Platform admins ──

  async listAdmins() {
    const admins = await this.prisma.system.user.findMany({
      where: { isPlatformAdmin: true },
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, email: true, phone: true, lastLoginAt: true, disabledAt: true, createdAt: true },
    });
    return admins;
  }

  async addAdmin(input: z.infer<typeof platformAdminCreateSchema>) {
    let user = await this.prisma.system.user.findUnique({ where: { email: input.email } });
    if (user?.isPlatformAdmin) throw new AppError(409, 'CONFLICT', 'This person is already a platform admin');
    if (user) {
      user = await this.prisma.system.user.update({ where: { id: user.id }, data: { isPlatformAdmin: true } });
    } else {
      if (!input.password || !input.name) {
        throw new AppError(400, 'VALIDATION_FAILED', 'No account with this email yet: give a name and a password (12+ characters)');
      }
      user = await this.prisma.system.user.create({
        data: { email: input.email, name: input.name, isPlatformAdmin: true, passwordHash: await argon2.hash(input.password, { type: argon2.argon2id }) },
      });
    }
    await this.access.invalidateUser(user.id);
    await this.audit.log('platform.admin.grant', 'user', user.id, { email: user.email }, null);
    return { id: user.id, name: user.name, email: user.email };
  }

  async removeAdmin(userId: string) {
    if (userId === this.actor()) throw new AppError(400, 'VALIDATION_FAILED', 'You cannot remove your own platform access');
    const user = await this.prisma.system.user.findUnique({ where: { id: userId } });
    if (!user?.isPlatformAdmin) throw notFound('Platform admin');
    const remaining = await this.prisma.system.user.count({ where: { isPlatformAdmin: true, disabledAt: null, id: { not: userId } } });
    if (!remaining) throw new AppError(400, 'LAST_ADMIN', 'P3 Hub needs at least one active platform admin');
    await this.prisma.system.user.update({ where: { id: userId }, data: { isPlatformAdmin: false } });
    // Their sessions carry the platform flag: end them
    await this.prisma.system.refreshToken.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.access.invalidateUser(userId);
    await this.audit.log('platform.admin.revoke', 'user', userId, { email: user.email }, null);
  }

  // ── Users ──

  async listUsers(q: z.infer<typeof platformUsersQuery>) {
    const where: Prisma.UserWhereInput = {
      ...(q.platformAdmin ? { isPlatformAdmin: q.platformAdmin === 'true' } : {}),
      ...(q.q
        ? { OR: [{ email: { contains: q.q.toLowerCase() } }, { name: { contains: q.q, mode: 'insensitive' } }, { phone: { contains: q.q.replace(/\s/g, '') } }] }
        : {}),
    };
    const rows = await this.prisma.system.user.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...cursor(q.cursor, q.limit),
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        isPlatformAdmin: true,
        disabledAt: true,
        lastLoginAt: true,
        createdAt: true,
        memberships: { select: { role: true, tenant: { select: { id: true, name: true, slug: true, status: true } } } },
      },
    });
    return paginate(rows, q.limit);
  }

  async getUser(id: string) {
    const u = await this.prisma.system.user.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        email: true,
        phone: true,
        isPlatformAdmin: true,
        disabledAt: true,
        lastLoginAt: true,
        createdAt: true,
        memberships: { select: { id: true, role: true, createdAt: true, tenant: { select: { id: true, name: true, slug: true, status: true } } } },
      },
    });
    if (!u) throw notFound('User');
    const sessions = await this.prisma.system.refreshToken.count({ where: { userId: id, revokedAt: null, expiresAt: { gt: new Date() } } });
    return { ...u, activeSessions: sessions };
  }

  async disableUser(id: string, reason: string) {
    if (id === this.actor()) throw new AppError(400, 'VALIDATION_FAILED', 'You cannot disable your own account');
    const u = await this.prisma.system.user.findUnique({ where: { id } });
    if (!u) throw notFound('User');
    if (u.isPlatformAdmin) {
      const others = await this.prisma.system.user.count({ where: { isPlatformAdmin: true, disabledAt: null, id: { not: id } } });
      if (!others) throw new AppError(400, 'LAST_ADMIN', 'P3 Hub needs at least one active platform admin');
    }
    await this.prisma.system.$transaction([
      this.prisma.system.user.update({ where: { id }, data: { disabledAt: new Date() } }),
      this.prisma.system.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } }),
    ]);
    await this.access.invalidateUser(id);
    await this.audit.log('platform.user.disable', 'user', id, { email: u.email, reason }, null);
    return this.getUser(id);
  }

  async enableUser(id: string) {
    const u = await this.prisma.system.user.findUnique({ where: { id } });
    if (!u) throw notFound('User');
    await this.prisma.system.user.update({ where: { id }, data: { disabledAt: null } });
    await this.access.invalidateUser(id);
    await this.audit.log('platform.user.enable', 'user', id, { email: u.email }, null);
    return this.getUser(id);
  }

  /** Sign a user out everywhere (e.g. a lost phone). Access tokens lapse within 15 minutes. */
  async revokeSessions(id: string) {
    const u = await this.prisma.system.user.findUnique({ where: { id } });
    if (!u) throw notFound('User');
    const r = await this.prisma.system.refreshToken.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
    await this.audit.log('platform.user.revoke_sessions', 'user', id, { email: u.email, sessions: r.count }, null);
    return { revoked: r.count };
  }

  // ── Audit ──

  async auditLogs(q: z.infer<typeof platformAuditQuery>) {
    const rows = await this.prisma.system.auditLog.findMany({
      where: {
        ...(q.tenantId ? { tenantId: q.tenantId } : {}),
        ...(q.actorUserId ? { actorUserId: q.actorUserId } : {}),
        ...(q.action ? { action: { startsWith: q.action } } : {}),
        ...(q.from || q.to ? { createdAt: { ...(q.from ? { gte: new Date(q.from) } : {}), ...(q.to ? { lte: new Date(q.to) } : {}) } } : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...cursor(q.cursor, q.limit),
      include: { actorUser: { select: { id: true, name: true, email: true } }, tenant: { select: { id: true, name: true, slug: true } } },
    });
    return paginate(rows, q.limit);
  }

  // ── Operations ──

  private queue(name: QueueName): Queue {
    return this.moduleRef.get<Queue>(getQueueToken(name), { strict: false });
  }

  async queueCounts() {
    return Promise.all(
      ALL_QUEUES.map(async (name) => {
        const c = await this.queue(name).getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed', 'paused');
        return { name, waiting: c.waiting ?? 0, active: c.active ?? 0, delayed: c.delayed ?? 0, failed: c.failed ?? 0, completed: c.completed ?? 0, paused: c.paused ?? 0 };
      }),
    );
  }

  async failedJobs(name: string, limit = 50) {
    const q = this.queueByName(name);
    const jobs = await q.getFailed(0, Math.min(limit, 200) - 1);
    return jobs.map((j) => ({ id: j.id, name: j.name, attemptsMade: j.attemptsMade, failedReason: j.failedReason, timestamp: j.timestamp, finishedOn: j.finishedOn }));
  }

  async retryFailedJobs(name: string) {
    const q = this.queueByName(name);
    const jobs = await q.getFailed(0, 999);
    let retried = 0;
    for (const j of jobs) {
      try {
        await j.retry('failed');
        retried++;
      } catch {
        // Already retried or removed meanwhile
      }
    }
    await this.audit.log('platform.ops.retry_failed_jobs', 'queue', name, { retried }, null);
    return { queue: name, retried };
  }

  private queueByName(name: string): Queue {
    if (!(ALL_QUEUES as string[]).includes(name)) throw notFound('Queue');
    return this.queue(name as QueueName);
  }

  async failedNotifications(q: z.infer<typeof platformFailedNotificationsQuery>) {
    const rows = await this.prisma.system.notification.findMany({
      where: { status: 'failed', ...(q.tenantId ? { tenantId: q.tenantId } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...cursor(q.cursor, q.limit),
      select: {
        id: true,
        channel: true,
        templateName: true,
        dedupeKey: true,
        error: true,
        scheduledFor: true,
        createdAt: true,
        tenant: { select: { id: true, name: true, slug: true } },
        customer: { select: { id: true, name: true } },
      },
    });
    return paginate(rows, q.limit);
  }

  /** Put a failed notification back in the queue with a fresh attempt count. */
  async retryNotification(id: string) {
    const n = await this.prisma.system.notification.findUnique({ where: { id } });
    if (!n || n.status !== 'failed') throw notFound('Failed notification');
    const payload = (n.payload ?? {}) as Record<string, unknown>;
    await this.prisma.system.notification.update({
      where: { id },
      data: { status: 'pending', scheduledFor: new Date(), error: null, payload: { ...payload, attempts: 0 } as Prisma.InputJsonValue },
    });
    await this.audit.log('platform.ops.retry_notification', 'notification', id, undefined, n.tenantId);
    return { id, status: 'pending' };
  }
}

function pick(obj: object, keys: string[]) {
  return Object.fromEntries(keys.map((k) => [k, (obj as Record<string, unknown>)[k]]));
}
