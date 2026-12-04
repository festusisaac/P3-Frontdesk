import { Injectable, Logger } from '@nestjs/common';
import type { WaTemplate } from '@prisma/client';
import { AuditService } from '../common/audit.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { TEMPLATE_DEFS, TemplateDef } from '../notifications/templates';
import { WaCredentials, WhatsAppApiError, WhatsAppClient } from './whatsapp.client';

/** Our own states, before Meta has a template */
const NOT_SUBMITTED = 'NOT_SUBMITTED';
const SUBMIT_FAILED = 'SUBMIT_FAILED';
/** Still waiting on Meta (or on us to submit): checked by the hourly sync */
const OPEN_STATES = [NOT_SUBMITTED, SUBMIT_FAILED, 'PENDING', 'IN_APPEAL', 'PENDING_DELETION'];
/** Meta can fix these by itself or after an edit; editing resubmits for review */
const EDITABLE_STATES = ['REJECTED', 'PAUSED'];

export interface TemplateStatusEvent {
  event?: string;
  message_template_id?: number | string;
  message_template_name?: string;
  message_template_language?: string;
  reason?: string | null;
  /** template_category_update */
  new_category?: string;
  previous_category?: string;
}

/**
 * Automatic WhatsApp template setup (§6.5). When a business connects WhatsApp, the five utility
 * templates in TEMPLATE_DEFS are submitted to its WhatsApp Business Account. Meta's verdict comes
 * back by webhook (message_template_status_update), with an hourly sync as a safety net.
 * Delivery uses a template only once it is APPROVED and still UTILITY; until then reminders fall
 * back to SMS. Runs inside the tenant's context (prisma.db), except the webhook entry point.
 */
@Injectable()
export class TemplatesService {
  private readonly logger = new Logger(TemplatesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wa: WhatsAppClient,
    private readonly audit: AuditService,
  ) {}

  private async cred(): Promise<WaCredentials & { wabaId: string }> {
    const cred = await this.wa.credentials(TenantContext.requireTenantId());
    if (!cred) throw new AppError(400, 'WHATSAPP_NOT_CONNECTED', 'Connect WhatsApp first');
    if (!cred.wabaId) throw new AppError(400, 'WHATSAPP_NOT_CONNECTED', 'The WhatsApp Business Account id is missing');
    return cred as WaCredentials & { wabaId: string };
  }

  /** One row per required template in the tenant's template language. */
  private async ensureRows(language: string) {
    for (const def of TEMPLATE_DEFS) {
      await this.prisma.db.waTemplate.upsert({
        where: { tenantId_name_language: { tenantId: TenantContext.requireTenantId(), name: def.name, language } },
        update: {},
        create: { name: def.name, language, category: def.category, body: def.body } as never,
      });
    }
  }

  async list() {
    const rows = await this.prisma.db.waTemplate.findMany({ orderBy: [{ language: 'asc' }, { name: 'asc' }] });
    const integration = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId: TenantContext.requireTenantId() } });
    const lang = integration?.waTemplateLang ?? 'en';
    const current = rows.filter((r) => r.language === lang);
    const approved = current.filter(usable).length;
    return {
      language: lang,
      required: TEMPLATE_DEFS.length,
      approved,
      ready: approved === TEMPLATE_DEFS.length,
      /** No rows yet: templates were set up by hand and the manual switch decides */
      manual: rows.length === 0,
      templatesEnabled: integration?.waTemplatesEnabled ?? false,
      templates: rows.map((r) => ({
        name: r.name,
        language: r.language,
        category: r.category,
        status: r.status,
        usable: usable(r),
        rejectedReason: r.rejectedReason,
        metaTemplateId: r.metaTemplateId,
        submittedAt: r.submittedAt,
        lastSyncedAt: r.lastSyncedAt,
      })),
    };
  }

  /**
   * Submit every required template that Meta doesn't have yet; with `resubmit`, also edit and
   * resubmit rejected or paused ones. Safe to call repeatedly: existing templates are synced, not
   * duplicated.
   */
  async provision(opts: { resubmit?: boolean } = {}) {
    const cred = await this.cred();
    await this.ensureRows(cred.templateLang);
    // Pick up templates the business may already have (same name + language) before creating any
    await this.sync().catch((err: Error) => this.logger.warn(`template pre-sync failed: ${err.message}`));

    const rows = await this.prisma.db.waTemplate.findMany({ where: { language: cred.templateLang } });
    const submitted: string[] = [];
    const failed: { name: string; error: string }[] = [];
    for (const row of rows) {
      const def = TEMPLATE_DEFS.find((d) => d.name === row.name);
      if (!def) continue;
      const create = row.status === NOT_SUBMITTED || row.status === SUBMIT_FAILED;
      const edit = !!opts.resubmit && EDITABLE_STATES.includes(row.status) && !!row.metaTemplateId;
      if (!create && !edit) continue;
      try {
        if (create) {
          const r = await this.wa.createTemplate(cred.accessToken, cred.wabaId, { ...def, language: row.language });
          await this.prisma.db.waTemplate.update({
            where: { id: row.id },
            data: { metaTemplateId: String(r.id), status: r.status ?? 'PENDING', category: r.category ?? def.category, body: def.body, rejectedReason: null, submittedAt: new Date() },
          });
        } else {
          await this.wa.editTemplate(cred.accessToken, row.metaTemplateId!, def);
          await this.prisma.db.waTemplate.update({ where: { id: row.id }, data: { status: 'PENDING', body: def.body, rejectedReason: null, submittedAt: new Date() } });
        }
        submitted.push(row.name);
      } catch (err) {
        const message = err instanceof WhatsAppApiError ? err.message : (err as Error).message;
        failed.push({ name: row.name, error: message });
        await this.prisma.db.waTemplate.update({ where: { id: row.id }, data: { status: create ? SUBMIT_FAILED : row.status, rejectedReason: message.slice(0, 500) } });
      }
    }
    // A create can fail because the template already exists: the sync settles it
    if (failed.length) await this.sync().catch(() => {});
    if (submitted.length || failed.length) {
      await this.audit.log('whatsapp.templates.submit', 'wa_templates', null, { submitted, failed });
    }
    return { submitted, failed, ...(await this.list()) };
  }

  /** Pull the current status of our templates from Meta. */
  async sync() {
    const cred = await this.cred();
    const remote = await this.wa.listTemplates(cred.accessToken, cred.wabaId);
    const rows = await this.prisma.db.waTemplate.findMany();
    const now = new Date();
    for (const row of rows) {
      const match = remote.find((t) => t.name === row.name && t.language === row.language);
      if (!match) {
        // Meta deleted it (or it was never created): it must be submitted again
        if (row.metaTemplateId) {
          await this.prisma.db.waTemplate.update({ where: { id: row.id }, data: { status: NOT_SUBMITTED, metaTemplateId: null, lastSyncedAt: now } });
        } else {
          await this.prisma.db.waTemplate.update({ where: { id: row.id }, data: { lastSyncedAt: now } });
        }
        continue;
      }
      await this.prisma.db.waTemplate.update({
        where: { id: row.id },
        data: {
          metaTemplateId: match.id,
          status: match.status,
          category: match.category ?? row.category,
          rejectedReason: match.status === 'REJECTED' ? (match.rejected_reason ?? row.rejectedReason) : null,
          lastSyncedAt: now,
        },
      });
    }
    await this.refreshEnabledFlag();
    return this.list();
  }

  /** waTemplatesEnabled follows the approvals once templates are managed automatically. */
  private async refreshEnabledFlag() {
    const tenantId = TenantContext.requireTenantId();
    const i = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId } });
    const rows = await this.prisma.db.waTemplate.findMany({ where: { language: i?.waTemplateLang ?? 'en' } });
    if (!rows.length) return;
    const enabled = rows.some(usable);
    if (i && i.waTemplatesEnabled !== enabled) {
      await this.prisma.db.tenantIntegrations.update({ where: { tenantId }, data: { waTemplatesEnabled: enabled } });
    }
  }

  /** Delivery gate: may this template be sent right now? */
  async isUsable(name: string, language: string): Promise<boolean> {
    const tenantId = TenantContext.requireTenantId();
    const row = await this.prisma.db.waTemplate.findUnique({ where: { tenantId_name_language: { tenantId, name, language } } });
    if (row) return usable(row);
    // Not managed by us (set up by hand in Meta): fall back to the manual switch
    const managed = await this.prisma.db.waTemplate.count();
    if (managed) return false;
    const i = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId } });
    return !!i?.waTemplatesEnabled;
  }

  /** Meta told us at send time that a template is unusable (paused, disabled, missing). */
  async markUnusable(name: string, language: string, reason: string) {
    const tenantId = TenantContext.requireTenantId();
    await this.prisma.db.waTemplate.updateMany({ where: { tenantId, name, language }, data: { status: 'PAUSED', rejectedReason: reason.slice(0, 500) } });
  }

  /** Webhook: message_template_status_update / template_category_update for a WABA (entry.id). */
  async applyWebhook(wabaId: string, field: string, value: TemplateStatusEvent) {
    const integration = await this.prisma.system.tenantIntegrations.findFirst({ where: { waWabaId: wabaId } });
    if (!integration) {
      this.logger.warn(`Template update for unknown WABA ${wabaId} — dropped`);
      return;
    }
    await TenantContext.run({ tenantId: integration.tenantId }, async () => {
      const metaId = value.message_template_id !== undefined ? String(value.message_template_id) : undefined;
      const row =
        (metaId ? await this.prisma.db.waTemplate.findFirst({ where: { metaTemplateId: metaId } }) : null) ??
        (value.message_template_name && value.message_template_language
          ? await this.prisma.db.waTemplate.findFirst({ where: { name: value.message_template_name, language: value.message_template_language } })
          : null);
      if (!row) return; // a template the business made for something else
      if (field === 'template_category_update') {
        if (value.new_category) await this.prisma.db.waTemplate.update({ where: { id: row.id }, data: { category: value.new_category, metaTemplateId: metaId ?? row.metaTemplateId } });
      } else if (value.event) {
        const reason = value.reason && value.reason !== 'NONE' ? value.reason : null;
        await this.prisma.db.waTemplate.update({
          where: { id: row.id },
          data: { status: value.event, metaTemplateId: metaId ?? row.metaTemplateId, rejectedReason: reason, lastSyncedAt: new Date() },
        });
      }
      await this.refreshEnabledFlag();
      await this.audit.log('whatsapp.template.status', 'wa_templates', row.id, { name: row.name, field, event: value.event, category: value.new_category, reason: value.reason });
    });
  }

  /** WhatsApp connected to a different account: old template rows describe the wrong WABA. */
  async reset() {
    await this.prisma.db.waTemplate.deleteMany({});
  }

  /** Hourly (worker): settle templates still waiting on Meta, retry failed submissions. */
  async syncAllOpen() {
    const open = await this.prisma.system.waTemplate.groupBy({ by: ['tenantId'], where: { status: { in: OPEN_STATES }, tenant: { status: { not: 'suspended' } } } });
    let synced = 0;
    for (const { tenantId } of open) {
      await TenantContext.run({ tenantId }, async () => {
        try {
          await this.provision();
          synced++;
        } catch (err) {
          this.logger.warn(`template sync for ${tenantId} failed: ${(err as Error).message}`);
        }
      });
    }
    return { tenants: open.length, synced };
  }
}

/** Approved and still utility: Meta can reclassify a template as marketing, which costs more (§16). */
function usable(r: Pick<WaTemplate, 'status' | 'category'>) {
  return r.status === 'APPROVED' && r.category === 'UTILITY';
}

export type { TemplateDef };
