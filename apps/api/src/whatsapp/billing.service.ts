import { Injectable, Logger } from '@nestjs/common';
import { RtEvent, rtRoom } from '@p3/shared';
import { AuditService } from '../common/audit.service';
import { EncryptionService } from '../common/crypto/encryption.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { AppConfig } from '../config/app-config';
import { RealtimePublisher } from '../realtime/realtime';
import { WhatsAppApiError, WhatsAppClient } from './whatsapp.client';

/** Meta: "Business eligibility payment issue" — the WABA has no valid way to pay */
export const PAYMENT_ISSUE_CODE = 131042;

export type BillingStatus = 'none' | 'not_configured' | 'pending' | 'attached' | 'failed';

/**
 * P3 Hub pays for every business's WhatsApp messages (§16): businesses never add a card.
 *
 * Only a Solution Partner's credit line can pay for other businesses' WABAs. Two set-ups:
 *  - solution_partner: P3 Hub is the Solution Partner. After a business connects, we share and attach
 *    P3's credit line to their WABA (whatsapp_credit_sharing_and_attach), then verify that the WABA's
 *    primary_funding_id is that credit line.
 *  - partner_solution: P3 Hub (Tech Provider) is in a Multi-Partner Solution; the BSP shares its credit
 *    line with businesses onboarded through the solution. We only verify the WABA is funded.
 * A credit line can't be changed once attached, so attaching is done once per WABA.
 */
@Injectable()
export class WhatsAppBillingService {
  private readonly logger = new Logger(WhatsAppBillingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wa: WhatsAppClient,
    private readonly crypto: EncryptionService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
    private readonly cfg: AppConfig,
  ) {}

  get mode() {
    return this.cfg.get('META_BILLING_MODE');
  }

  /** Attach (if needed) and verify P3 Hub's billing on this business's WABA. Never throws. */
  async ensure(tenantId: string): Promise<{ status: BillingStatus; error?: string }> {
    const i = await this.prisma.system.tenantIntegrations.findUnique({ where: { tenantId } });
    if (!i?.waWabaId || !i.waAccessTokenEnc) return { status: 'none' };
    if (this.mode === 'none') return this.save(tenantId, { waBillingStatus: 'not_configured', waBillingError: null });

    const businessToken = this.crypto.decrypt(i.waAccessTokenEnc);
    const systemToken = this.cfg.get('META_SYSTEM_USER_TOKEN');
    try {
      let allocationId = i.waCreditAllocationId;
      if (this.mode === 'solution_partner') {
        const creditLine = this.cfg.get('META_CREDIT_LINE_ID');
        if (!systemToken || !creditLine) {
          return this.fail(tenantId, 'META_SYSTEM_USER_TOKEN and META_CREDIT_LINE_ID must be set to pay for businesses');
        }
        if (!allocationId) {
          const r = await this.wa.shareCreditLine(systemToken, creditLine, i.waWabaId, this.cfg.get('META_CREDIT_CURRENCY'));
          allocationId = r.allocation_config_id ?? null;
          await this.prisma.system.tenantIntegrations.update({ where: { tenantId }, data: { waCreditAllocationId: allocationId } });
          await this.audit.log('whatsapp.billing.attach', 'tenant_integrations', tenantId, { wabaId: i.waWabaId, allocationId, creditLine }, tenantId);
        }
      }

      // Verify: the WABA must actually be funded, and (Solution Partner) by our credit line
      const funding = await this.wa.fundingId(businessToken, i.waWabaId);
      let attached = !!funding;
      if (attached && this.mode === 'solution_partner' && allocationId && systemToken) {
        const credential = await this.wa.allocationCredential(systemToken, allocationId);
        attached = !!credential && credential === funding;
      }
      return this.save(tenantId, {
        waBillingStatus: attached ? 'attached' : 'pending',
        waFundingId: funding,
        waBillingError: attached ? null : this.mode === 'partner_solution' ? 'Waiting for the Solution Partner to share its credit line' : 'Credit line not active on this account yet',
      });
    } catch (err) {
      const msg = err instanceof WhatsAppApiError ? `${err.message}${err.code ? ` (code ${err.code})` : ''}` : (err as Error).message;
      return this.fail(tenantId, msg);
    }
  }

  /** Meta refused a paid message for lack of funding: flag it, alert P3 Hub, recheck later. */
  async paymentProblem(tenantId: string, message: string) {
    const i = await this.prisma.system.tenantIntegrations.findUnique({ where: { tenantId } });
    if (i?.waBillingStatus === 'failed') return;
    await this.fail(tenantId, `Meta refused a paid message: ${message}`);
  }

  /** Hourly (worker): settle anything not yet attached. */
  async checkOpen() {
    if (this.mode === 'none') return { checked: 0 };
    const open = await this.prisma.system.tenantIntegrations.findMany({
      where: { waWabaId: { not: null }, waAccessTokenEnc: { not: null }, waBillingStatus: { in: ['none', 'pending', 'failed', 'not_configured'] }, tenant: { status: { not: 'suspended' } } },
      select: { tenantId: true },
      take: 200,
    });
    let attached = 0;
    for (const { tenantId } of open) if ((await this.ensure(tenantId)).status === 'attached') attached++;
    return { checked: open.length, attached };
  }

  /** Billing overview for P3 Hub */
  async overview() {
    const rows = await this.prisma.system.tenantIntegrations.findMany({
      where: { waWabaId: { not: null } },
      select: {
        tenantId: true,
        waWabaId: true,
        waDisplayPhone: true,
        waOnboardingMode: true,
        waBillingStatus: true,
        waFundingId: true,
        waBillingError: true,
        waBillingCheckedAt: true,
        tenant: { select: { name: true, slug: true, status: true } },
      },
      orderBy: { waBillingStatus: 'asc' },
    });
    const counts = rows.reduce<Record<string, number>>((acc, r) => ({ ...acc, [r.waBillingStatus]: (acc[r.waBillingStatus] ?? 0) + 1 }), {});
    return {
      mode: this.mode,
      currency: this.cfg.get('META_CREDIT_CURRENCY'),
      creditLineConfigured: this.mode !== 'solution_partner' || !!(this.cfg.get('META_SYSTEM_USER_TOKEN') && this.cfg.get('META_CREDIT_LINE_ID')),
      counts,
      businesses: rows,
    };
  }

  private async save(tenantId: string, data: { waBillingStatus: BillingStatus; waFundingId?: string | null; waBillingError: string | null }) {
    await this.prisma.system.tenantIntegrations.update({ where: { tenantId }, data: { ...data, waBillingCheckedAt: new Date() } });
    return { status: data.waBillingStatus, ...(data.waBillingError ? { error: data.waBillingError } : {}) };
  }

  private async fail(tenantId: string, error: string) {
    const before = await this.prisma.system.tenantIntegrations.findUnique({ where: { tenantId }, select: { waBillingStatus: true } });
    const r = await this.save(tenantId, { waBillingStatus: 'failed', waBillingError: error.slice(0, 500) });
    if (before?.waBillingStatus !== 'failed') {
      const tenant = await this.prisma.system.tenant.findUnique({ where: { id: tenantId }, select: { name: true, slug: true } });
      const text = `${tenant?.name ?? tenantId}: WhatsApp billing problem — ${error}. Reminders go by SMS until it's fixed.`;
      await this.audit.log('whatsapp.billing.failed', 'tenant_integrations', tenantId, { error }, tenantId);
      this.realtime.emit(rtRoom.platform(), RtEvent.platformAlert, { tenantId, tenantName: tenant?.name, slug: tenant?.slug, metric: 'billing', text });
      this.logger.warn(text);
    }
    return r;
  }
}
