import { Injectable } from '@nestjs/common';
import { Prisma, Role } from '@prisma/client';
import { addDays } from 'date-fns';
import { z } from 'zod';
import { inviteSchema, updateMemberSchema, updateTenantSchema, whatsappIntegrationSchema } from '@p3/shared';
import { AuditService } from '../common/audit.service';
import { EncryptionService, randomToken, sha256 } from '../common/crypto/encryption.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { AppConfig } from '../config/app-config';
import { WhatsAppApiError, WhatsAppClient } from '../whatsapp/whatsapp.client';
import { AccessStatusService } from '../common/auth/access-status.service';
import { TemplatesService } from '../whatsapp/templates.service';
import { WhatsAppBillingService } from '../whatsapp/billing.service';

/** Business profile, settings, integrations and team (§5, §12 Admin). */
@Injectable()
export class TenantsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: EncryptionService,
    private readonly wa: WhatsAppClient,
    private readonly audit: AuditService,
    private readonly cfg: AppConfig,
    private readonly access: AccessStatusService,
    private readonly templates: TemplatesService,
    private readonly billing: WhatsAppBillingService,
  ) {}

  async get() {
    const id = TenantContext.requireTenantId();
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id } });
    const settings = await this.prisma.db.tenantSettings.findUnique({ where: { tenantId: id } });
    const i = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId: id } });
    return {
      ...tenant,
      settings,
      // Never return the access token (§13)
      integrations: {
        whatsappConnected: !!(i?.waPhoneNumberId && i.waAccessTokenEnc),
        waPhoneNumberId: i?.waPhoneNumberId ?? null,
        waWabaId: i?.waWabaId ?? null,
        waDisplayPhone: i?.waDisplayPhone ?? null,
        waTemplatesEnabled: i?.waTemplatesEnabled ?? false,
        waTemplateLang: i?.waTemplateLang ?? 'en',
        termiiSenderId: i?.termiiSenderId ?? null,
        onboardingMode: i?.waOnboardingMode ?? null,
        connectedAt: i?.waConnectedAt ?? null,
        billing: { status: i?.waBillingStatus ?? 'none', error: i?.waBillingError ?? null, checkedAt: i?.waBillingCheckedAt ?? null },
        coexistenceSync: i?.waCoexSync ?? null,
      },
      publicUrl: `${this.cfg.get('APP_URL')}/b/${tenant.slug}`,
    };
  }

  async update(input: z.infer<typeof updateTenantSchema>) {
    const id = TenantContext.requireTenantId();
    if (input.name || input.timezone) {
      await this.prisma.system.tenant.update({ where: { id }, data: { name: input.name, timezone: input.timezone } });
    }
    if (input.settings) {
      await this.prisma.db.tenantSettings.upsert({
        where: { tenantId: id },
        update: input.settings as Prisma.TenantSettingsUpdateInput,
        create: input.settings as Prisma.TenantSettingsUncheckedCreateInput,
      });
    }
    await this.audit.log('tenant.update', 'tenant', id, input);
    return this.get();
  }

  async remove(confirmSlug: string) {
    const id = TenantContext.requireTenantId();
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id } });
    if (tenant.slug !== confirmSlug) throw new AppError(400, 'CONFIRMATION_MISMATCH', 'Type the business link exactly to confirm');
    await this.audit.log('tenant.delete', 'tenant', id, { slug: tenant.slug }, null);
    await this.prisma.system.tenant.delete({ where: { id } });
    await this.access.invalidateTenant(id);
  }

  /** PUT /admin/integrations/whatsapp — manual connection (pasted token, pilots): verify with Meta, then connect. */
  async saveWhatsApp(input: z.infer<typeof whatsappIntegrationSchema>) {
    const tenantId = TenantContext.requireTenantId();
    const existing = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId } });
    const token = input.accessToken ?? (existing?.waAccessTokenEnc ? this.crypto.decrypt(existing.waAccessTokenEnc) : null);
    if (!token) throw new AppError(400, 'VALIDATION_FAILED', 'accessToken is required');

    let display: string | undefined;
    try {
      const info = await this.wa.getPhoneNumber(input.phoneNumberId, token);
      display = info.display_phone_number;
    } catch (err) {
      const msg = err instanceof WhatsAppApiError ? err.message : 'Could not reach Meta';
      throw new AppError(400, 'WHATSAPP_VERIFY_FAILED', `Meta rejected these details: ${msg}`);
    }
    return this.connectWhatsApp({
      phoneNumberId: input.phoneNumberId,
      wabaId: input.wabaId,
      accessToken: token,
      displayPhone: display,
      mode: existing?.waOnboardingMode && input.accessToken === undefined ? existing.waOnboardingMode : 'manual',
      templatesEnabled: input.templatesEnabled,
      templateLang: input.templateLang,
      termiiSenderId: input.termiiSenderId,
      testTo: input.testTo,
    });
  }

  /**
   * Store a verified WhatsApp connection (manual or Embedded Signup): one number per business,
   * token encrypted, then submit the reminder templates (§6.5) and set up P3 Hub billing (§16).
   */
  async connectWhatsApp(c: {
    phoneNumberId: string;
    wabaId: string;
    accessToken: string;
    displayPhone?: string | null;
    mode: string;
    businessId?: string | null;
    pinEnc?: string | null;
    templatesEnabled?: boolean;
    templateLang?: string;
    termiiSenderId?: string | null;
    testTo?: string;
  }) {
    const tenantId = TenantContext.requireTenantId();
    const existing = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId } });
    const owner = await this.prisma.system.tenantIntegrations.findUnique({ where: { waPhoneNumberId: c.phoneNumberId } });
    if (owner && owner.tenantId !== tenantId) {
      throw new AppError(409, 'CONFLICT', 'This WhatsApp number is already connected to another business');
    }
    const newWaba = !!existing?.waWabaId && existing.waWabaId !== c.wabaId;

    const data = {
      waPhoneNumberId: c.phoneNumberId,
      waWabaId: c.wabaId,
      waAccessTokenEnc: this.crypto.encrypt(c.accessToken),
      waDisplayPhone: c.displayPhone ? `+${c.displayPhone.replace(/\D/g, '')}` : null,
      waOnboardingMode: c.mode,
      waConnectedAt: new Date(),
      ...(c.businessId !== undefined ? { waBusinessId: c.businessId } : {}),
      ...(c.pinEnc !== undefined ? { waPinEnc: c.pinEnc } : {}),
      // A new WABA has its own templates and needs its own credit-line attachment
      ...(newWaba ? { waCreditAllocationId: null, waFundingId: null, waBillingStatus: 'none', waBillingError: null, waCoexSync: Prisma.DbNull } : {}),
      ...(c.templatesEnabled !== undefined ? { waTemplatesEnabled: c.templatesEnabled } : {}),
      ...(c.templateLang ? { waTemplateLang: c.templateLang } : {}),
      ...(c.termiiSenderId !== undefined ? { termiiSenderId: c.termiiSenderId } : {}),
    };
    await this.prisma.db.tenantIntegrations.upsert({
      where: { tenantId },
      update: data,
      create: data as Prisma.TenantIntegrationsUncheckedCreateInput,
    });
    await this.prisma.system.tenant.updateMany({ where: { id: tenantId, status: 'onboarding' }, data: { status: 'active' } });
    if (newWaba) await this.templates.reset();
    await this.audit.log('integration.whatsapp.save', 'tenant_integrations', tenantId, { phoneNumberId: c.phoneNumberId, wabaId: c.wabaId, mode: c.mode });

    let testSend: { ok: boolean; error?: string } | undefined;
    if (c.testTo) {
      try {
        const cred = await this.wa.credentials(tenantId);
        await this.wa.sendText(cred!, c.testTo, '✅ Your P3 FrontDesk WhatsApp connection works.');
        testSend = { ok: true };
      } catch (err) {
        testSend = { ok: false, error: (err as Error).message };
      }
    }
    // §16: P3 Hub pays — attach our credit line before any paid template goes out
    const billing = await this.billing.ensure(tenantId);
    // §6.5: submit the five reminder templates to Meta right away (approval usually takes minutes)
    let templates: Awaited<ReturnType<TemplatesService['provision']>> | { error: string };
    try {
      templates = await this.templates.provision();
    } catch (err) {
      templates = { error: (err as Error).message };
    }
    return { ...(await this.get()).integrations, testSend, billing, templates };
  }

  // ── Team ──

  async team() {
    const [members, invites] = await Promise.all([
      this.prisma.db.membership.findMany({
        include: { user: { select: { id: true, name: true, email: true, phone: true } } },
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.db.invite.findMany({ where: { acceptedAt: null, expiresAt: { gt: new Date() } }, orderBy: { createdAt: 'desc' } }),
    ]);
    return {
      members: members.map((m) => ({ id: m.id, role: m.role, onDuty: m.onDuty, user: m.user, createdAt: m.createdAt })),
      invites: invites.map((i) => ({ id: i.id, email: i.email, role: i.role, expiresAt: i.expiresAt })),
    };
  }

  /** Owner can invite anyone; a manager can invite staff only (§5). */
  async invite(input: z.infer<typeof inviteSchema>) {
    const { role, userId } = TenantContext.get()!;
    if (role === 'manager' && input.role !== 'staff') throw new AppError(403, 'FORBIDDEN', 'Managers can only invite staff');
    await this.assertSeatAvailable();
    const token = randomToken(24);
    const invite = await this.prisma.db.invite.create({
      data: {
        email: input.email,
        role: input.role,
        tokenHash: sha256(token),
        invitedById: userId!,
        expiresAt: addDays(new Date(), 7),
      } as Prisma.InviteUncheckedCreateInput,
    });
    await this.audit.log('team.invite', 'invite', invite.id, { email: input.email, role: input.role });
    // No email service in v1: the owner shares this link (e.g. on WhatsApp)
    return { id: invite.id, email: invite.email, role: invite.role, expiresAt: invite.expiresAt, inviteUrl: `${this.cfg.get('APP_URL')}/invite?token=${token}` };
  }

  async revokeInvite(id: string) {
    const r = await this.prisma.db.invite.deleteMany({ where: { id, acceptedAt: null } });
    if (!r.count) throw new AppError(404, 'NOT_FOUND', 'Invite not found');
  }

  async updateMember(id: string, input: z.infer<typeof updateMemberSchema>) {
    const ctx = TenantContext.get()!;
    const member = await this.prisma.db.membership.findUnique({ where: { id } });
    if (!member) throw new AppError(404, 'NOT_FOUND', 'Member not found');
    const self = member.userId === ctx.userId;
    if (input.role !== undefined) {
      if (ctx.role !== 'owner') throw new AppError(403, 'FORBIDDEN', 'Only owners can change roles');
      if (member.role === 'owner' && input.role !== 'owner') await this.assertNotLastOwner();
    }
    // Staff may toggle their own on-duty flag; changing others needs manager+
    if (input.onDuty !== undefined && !self && ctx.role === 'staff') throw new AppError(403, 'FORBIDDEN', 'Only managers can change another person’s duty status');
    const updated = await this.prisma.db.membership.update({ where: { id }, data: input });
    await this.access.invalidateMember(member.tenantId, member.userId);
    await this.audit.log('team.update', 'membership', id, input);
    return updated;
  }

  async removeMember(id: string) {
    const ctx = TenantContext.get()!;
    const member = await this.prisma.db.membership.findUnique({ where: { id } });
    if (!member) throw new AppError(404, 'NOT_FOUND', 'Member not found');
    if (ctx.role === 'manager' && member.role !== 'staff') throw new AppError(403, 'FORBIDDEN', 'Managers can only remove staff');
    if (member.role === 'owner') await this.assertNotLastOwner();
    await this.prisma.db.membership.delete({ where: { id } });
    await this.access.invalidateMember(member.tenantId, member.userId);
    await this.prisma.system.refreshToken.updateMany({
      where: { userId: member.userId, tenantId: member.tenantId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    await this.audit.log('team.remove', 'membership', id, { userId: member.userId, role: member.role });
  }

  /** §16 plan limit: members + pending invites must stay within the plan's staff seats. */
  async assertSeatAvailable(tenantId = TenantContext.requireTenantId()) {
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: tenantId }, include: { planRef: true } });
    const cap = tenant.planRef.staffSeatCap;
    if (cap === null) return;
    const [members, invites] = await Promise.all([
      this.prisma.system.membership.count({ where: { tenantId } }),
      this.prisma.system.invite.count({ where: { tenantId, acceptedAt: null, expiresAt: { gt: new Date() } } }),
    ]);
    if (members + invites >= cap) {
      throw new AppError(403, 'SEAT_LIMIT', `Your ${tenant.planRef.name} plan includes ${cap} team seats. Remove someone or contact P3 Hub to upgrade.`);
    }
  }

  private async assertNotLastOwner() {
    const owners = await this.prisma.db.membership.count({ where: { role: Role.owner } });
    if (owners <= 1) throw new AppError(400, 'LAST_OWNER', 'A business needs at least one owner');
  }
}
