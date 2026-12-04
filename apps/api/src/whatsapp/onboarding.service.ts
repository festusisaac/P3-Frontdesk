import { randomInt } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { embeddedSignupSchema, RtEvent, rtRoom } from '@p3/shared';
import { AuditService } from '../common/audit.service';
import { EncryptionService } from '../common/crypto/encryption.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { AppConfig } from '../config/app-config';
import { RealtimePublisher } from '../realtime/realtime';
import { TenantsService } from '../tenants/tenants.service';
import { TemplatesService } from './templates.service';
import { WhatsAppApiError, WhatsAppClient } from './whatsapp.client';

type CoexSync = Record<string, { requestId?: string | null; requestedAt?: string; error?: string; lastEventAt?: string; events?: number; progress?: number }>;

/**
 * Embedded Signup (§16 recommended decision): the business taps "Connect WhatsApp", logs in with
 * Facebook, picks or verifies its own number, and we finish the set-up server-to-server:
 *   1. exchange the code for a business token          (GET  /oauth/access_token)
 *   2. subscribe our app to the business's WABA          (POST /<WABA>/subscribed_apps)
 *   3. register the number for Cloud API with a PIN      (POST /<PHONE>/register)  — skipped for coexistence
 *   4. coexistence: request contacts + chat history sync (POST /<PHONE>/smb_app_data) — once each, within 24 h
 *   5. store the connection, attach P3 Hub's credit line, submit the reminder templates
 * Nobody pastes tokens, and businesses never add a card: P3 Hub pays (WhatsAppBillingService).
 */
@Injectable()
export class WhatsAppOnboardingService {
  private readonly logger = new Logger(WhatsAppOnboardingService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wa: WhatsAppClient,
    private readonly tenants: TenantsService,
    private readonly templates: TemplatesService,
    private readonly crypto: EncryptionService,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
    private readonly cfg: AppConfig,
  ) {}

  /** What the web app needs to open Embedded Signup (FB.init + FB.login). Contains no secrets. */
  signupConfig() {
    const appId = this.cfg.get('META_APP_ID');
    const configId = this.cfg.get('META_ES_CONFIG_ID');
    const solutionId = this.cfg.get('META_SOLUTION_ID');
    const setup = solutionId ? { solutionID: solutionId } : {};
    return {
      enabled: !!(appId && configId && this.cfg.get('META_APP_SECRET')),
      appId: appId || null,
      configId: configId || null,
      graphVersion: this.cfg.get('META_GRAPH_VERSION'),
      billingMode: this.cfg.get('META_BILLING_MODE'),
      /** FB.login(cb, { config_id, response_type: 'code', override_default_response_type: true, extras }) */
      login: {
        cloud: { config_id: configId, response_type: 'code', override_default_response_type: true, extras: { setup, sessionInfoVersion: '3' } },
        // Keep using the WhatsApp Business app on the same number (coexistence)
        coexistence: {
          config_id: configId,
          response_type: 'code',
          override_default_response_type: true,
          extras: { setup, featureType: 'whatsapp_business_app_onboarding', sessionInfoVersion: '3' },
        },
      },
      /** The popup posts { type: 'WA_EMBEDDED_SIGNUP', event, data } to window; send code + data here */
      completeEndpoint: '/api/admin/integrations/whatsapp/embedded-signup',
    };
  }

  /** POST /admin/integrations/whatsapp/embedded-signup — called by the web app right after the popup. */
  async complete(input: z.infer<typeof embeddedSignupSchema>) {
    if (!this.signupConfig().enabled) throw new AppError(400, 'WHATSAPP_SIGNUP_DISABLED', 'Embedded Signup is not configured (META_APP_ID, META_ES_CONFIG_ID, META_APP_SECRET)');
    const tenantId = TenantContext.requireTenantId();
    const coexistence = input.mode === 'coexistence';

    // 1. Code → business token (the code lives only 5 minutes)
    let token: string;
    try {
      token = (await this.wa.exchangeCode(input.code)).access_token;
    } catch (err) {
      throw new AppError(400, 'WHATSAPP_SIGNUP_FAILED', `Meta could not complete the sign-up: ${(err as Error).message}. Please try connecting again.`);
    }

    try {
      // Coexistence returns only the WABA id: find its number
      let phoneNumberId = input.phoneNumberId;
      let displayPhone: string | undefined;
      const numbers = await this.wa.listPhoneNumbers(token, input.wabaId);
      if (!phoneNumberId) {
        if (numbers.length !== 1) {
          throw new AppError(400, 'WHATSAPP_PICK_NUMBER', 'This WhatsApp account has several numbers: choose one', { numbers: numbers.map((n) => ({ id: n.id, displayPhone: n.display_phone_number, name: n.verified_name })) });
        }
        phoneNumberId = numbers[0]!.id;
      }
      displayPhone = numbers.find((n) => n.id === phoneNumberId)?.display_phone_number;

      // 2. Webhooks for this WABA come to us
      await this.wa.subscribeApp(token, input.wabaId);

      // 3. Cloud API registration with a PIN we keep (coexistence numbers are already registered)
      let pinEnc: string | undefined;
      if (!coexistence) {
        const pin = String(randomInt(0, 1_000_000)).padStart(6, '0');
        await this.wa.registerNumber(token, phoneNumberId, pin);
        pinEnc = this.crypto.encrypt(pin);
      }
      if (!displayPhone) displayPhone = (await this.wa.getPhoneNumber(phoneNumberId, token)).display_phone_number;
      // 5. Store, attach P3 Hub billing, submit templates
      const result = await this.tenants.connectWhatsApp({
        phoneNumberId,
        wabaId: input.wabaId,
        accessToken: token,
        displayPhone,
        mode: coexistence ? 'coexistence' : 'embedded',
        businessId: input.businessId ?? null,
        ...(pinEnc ? { pinEnc } : {}),
      });

      // 4. Coexistence: pull contacts and chat history from the phone app (must be within 24 hours)
      let coexistenceSync: CoexSync | undefined;
      if (coexistence) coexistenceSync = await this.requestCoexSync(tenantId, token, phoneNumberId);

      await this.audit.log('integration.whatsapp.embedded_signup', 'tenant_integrations', tenantId, { wabaId: input.wabaId, phoneNumberId, mode: input.mode });
      return { ...result, coexistenceSync: coexistenceSync ?? result.coexistenceSync };
    } catch (err) {
      if (err instanceof AppError) throw err;
      const msg = err instanceof WhatsAppApiError ? `${err.message}${err.code ? ` (code ${err.code})` : ''}` : (err as Error).message;
      this.logger.warn(`embedded signup for ${tenantId} failed: ${msg}`);
      throw new AppError(400, 'WHATSAPP_SIGNUP_FAILED', `WhatsApp was connected in Meta but set-up failed: ${msg}`);
    }
  }

  private async requestCoexSync(tenantId: string, token: string, phoneNumberId: string): Promise<CoexSync> {
    const sync: CoexSync = {};
    for (const [key, type] of [['contacts', 'smb_app_state_sync'], ['history', 'history']] as const) {
      try {
        const r = await this.wa.smbSync(token, phoneNumberId, type);
        sync[key] = { requestId: r.request_id ?? null, requestedAt: new Date().toISOString() };
      } catch (err) {
        sync[key] = { requestedAt: new Date().toISOString(), error: (err as Error).message };
      }
    }
    await this.prisma.system.tenantIntegrations.update({ where: { tenantId }, data: { waCoexSync: sync as Prisma.InputJsonValue } });
    return sync;
  }

  private integrationForWaba(wabaId: string) {
    return this.prisma.system.tenantIntegrations.findFirst({ where: { waWabaId: wabaId }, include: { tenant: { select: { id: true, name: true, slug: true } } } });
  }

  /**
   * Webhook field account_update: PARTNER_ADDED (onboarded, incl. Multi-Partner Solutions),
   * PARTNER_REMOVED (the business disconnected us in Meta / the phone app), bans and restrictions.
   */
  async handleAccountUpdate(entryId: string, value: { event?: string; waba_info?: { waba_id?: string }; ban_info?: unknown; violation_info?: unknown }) {
    const wabaId = value.waba_info?.waba_id ?? entryId;
    const integration = await this.integrationForWaba(wabaId);
    if (!integration) {
      this.logger.log(`account_update ${value.event ?? '?'} for WABA ${wabaId} (no business connected yet)`);
      return;
    }
    const tenantId = integration.tenantId;
    if (value.event === 'PARTNER_REMOVED') {
      await this.prisma.system.tenantIntegrations.update({
        where: { tenantId },
        data: { waPhoneNumberId: null, waAccessTokenEnc: null, waPinEnc: null, waTemplatesEnabled: false, waBillingStatus: 'none', waCreditAllocationId: null, waFundingId: null },
      });
      await TenantContext.run({ tenantId }, () => this.templates.reset());
    }
    const important = ['PARTNER_REMOVED', 'ACCOUNT_VIOLATION', 'DISABLED_UPDATE', 'ACCOUNT_RESTRICTION', 'ACCOUNT_DELETED'].includes(value.event ?? '');
    await this.audit.log('whatsapp.account_update', 'tenant_integrations', tenantId, { event: value.event, wabaId, ban: value.ban_info, violation: value.violation_info }, tenantId);
    if (important) {
      this.realtime.emit(rtRoom.platform(), RtEvent.platformAlert, {
        tenantId,
        tenantName: integration.tenant.name,
        slug: integration.tenant.slug,
        metric: 'whatsapp_account',
        text: `${integration.tenant.name}: WhatsApp account event ${value.event}${value.event === 'PARTNER_REMOVED' ? ' — WhatsApp is disconnected' : ''}`,
      });
    }
  }

  /** Webhook fields history / smb_app_state_sync (coexistence): record progress for support. */
  async handleCoexSync(entryId: string, field: 'history' | 'smb_app_state_sync', value: Record<string, unknown>) {
    const phoneNumberId = (value.metadata as { phone_number_id?: string } | undefined)?.phone_number_id;
    const integration = phoneNumberId
      ? await this.prisma.system.tenantIntegrations.findUnique({ where: { waPhoneNumberId: phoneNumberId } })
      : await this.integrationForWaba(entryId);
    if (!integration) return;
    const key = field === 'history' ? 'history' : 'contacts';
    const sync = ((integration.waCoexSync ?? {}) as CoexSync);
    const history = (value.history as { metadata?: { progress?: number }; errors?: { code?: number; message?: string }[] }[] | undefined)?.[0];
    const error = history?.errors?.[0] ?? (value.errors as { code?: number; message?: string }[] | undefined)?.[0];
    sync[key] = {
      ...sync[key],
      lastEventAt: new Date().toISOString(),
      events: (sync[key]?.events ?? 0) + 1,
      ...(history?.metadata?.progress !== undefined ? { progress: history.metadata.progress } : {}),
      // 2593109: the business chose not to share its chat history
      ...(error ? { error: `${error.code ?? ''} ${error.message ?? ''}`.trim() } : {}),
    };
    await this.prisma.system.tenantIntegrations.update({ where: { tenantId: integration.tenantId }, data: { waCoexSync: sync as Prisma.InputJsonValue } });
  }
}
