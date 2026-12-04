import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { Queue } from 'bullmq';
import { QueueName } from '@p3/shared';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { ConversationStore, isWindowOpen } from '../conversations/conversation.store';
import { RE_ENGAGEMENT_CODE, WaInteractive, WhatsAppApiError, WhatsAppClient } from '../whatsapp/whatsapp.client';
import { SmsError, TermiiClient } from './termii.client';
import type { TemplateName } from './templates';
import { UsageService } from '../platform/usage.service';
import { TemplatesService } from '../whatsapp/templates.service';
import { PAYMENT_ISSUE_CODE, WhatsAppBillingService } from '../whatsapp/billing.service';

/** Template errors that mean "don't try this template again for now" (missing, paused, disabled). */
const TEMPLATE_UNUSABLE_CODES = new Set([132001, 132015, 132016]);

export type DeliveryChannel = 'wa_text' | 'wa_template' | 'sms';

export interface DeliveryRequest {
  customerId: string;
  /** Free-form text for the WhatsApp window */
  text: string;
  interactive?: WaInteractive;
  template?: { name: TemplateName; params: string[] };
  sms?: string;
  /** Order to try; default text → template → SMS (§6.5, §10.2) */
  channels?: DeliveryChannel[];
  sender: 'ai' | 'staff' | 'system';
  senderUserId?: string;
  toolCalls?: unknown;
  tokensIn?: number;
  tokensOut?: number;
}

export interface DeliveryResult {
  channel: DeliveryChannel;
  messageId?: string;
  waMessageId?: string;
}

/** Thrown when a transient provider error occurred; the job should be retried. */
export class TransientDeliveryError extends Error {}
/** Every allowed channel was tried and none worked. */
export class UndeliverableError extends Error {}

/**
 * The single outbound path for customer messages. Applies the 24-hour rule (§6.5):
 * inside the window → free-form text / buttons / list; outside → approved template;
 * otherwise → Termii SMS if the customer has not opted out. Must run inside a TenantContext.
 */
@Injectable()
export class DeliveryService {
  private readonly logger = new Logger(DeliveryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly wa: WhatsAppClient,
    private readonly termii: TermiiClient,
    private readonly store: ConversationStore,
    @InjectQueue(QueueName.whatsappOutbound) private readonly outbound: Queue,
    private readonly usage: UsageService,
    private readonly templates: TemplatesService,
    private readonly billing: WhatsAppBillingService,
  ) {}

  /** Send now; on a transient failure hand the message to the outbound queue for retries. */
  async deliverOrQueue(req: DeliveryRequest): Promise<DeliveryResult | { queued: true }> {
    try {
      return await this.deliver(req);
    } catch (err) {
      if (!(err instanceof TransientDeliveryError)) throw err;
      await this.outbound.add('deliver', { tenantId: TenantContext.requireTenantId(), req });
      return { queued: true };
    }
  }

  /** Queue only (e.g. bulk alerts). */
  async enqueue(req: DeliveryRequest) {
    await this.outbound.add('deliver', { tenantId: TenantContext.requireTenantId(), req });
  }

  async deliver(req: DeliveryRequest): Promise<DeliveryResult> {
    const tenantId = TenantContext.requireTenantId();
    const customer = await this.prisma.db.customer.findUniqueOrThrow({ where: { id: req.customerId } });
    const integration = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId } });
    const cred = await this.wa.credentials(tenantId);
    const channels = req.channels ?? ['wa_text', 'wa_template', 'sms'];
    let transient: Error | null = null;

    for (const channel of channels) {
      try {
        if (channel === 'wa_text') {
          if (!cred) continue;
          const conv = await this.store.getOrCreateOpen(customer.id, 'whatsapp');
          if (!isWindowOpen(conv)) continue;
          const waMessageId = req.interactive
            ? await this.wa.sendInteractive(cred, customer.phoneE164, req.text, req.interactive)
            : await this.wa.sendText(cred, customer.phoneE164, req.text);
          const msg = await this.store.addMessage({
            conversationId: conv.id,
            direction: 'out',
            sender: req.sender,
            senderUserId: req.senderUserId,
            type: req.interactive ? 'interactive' : 'text',
            body: req.text,
            waMessageId,
            status: 'sent',
            toolCalls: (req.toolCalls ?? (req.interactive ? { interactive: req.interactive } : undefined)) as never,
            tokensIn: req.tokensIn,
            tokensOut: req.tokensOut,
          });
          return { channel, messageId: msg.id, waMessageId };
        }

        if (channel === 'wa_template') {
          if (!cred || !req.template || !(await this.templates.isUsable(req.template.name, cred.templateLang))) continue;
          // §16: near the plan's WhatsApp cap, paid templates give way to SMS
          if (channels.includes('sms') && (await this.usage.waNearCap(tenantId))) continue;
          const conv = await this.store.getOrCreateOpen(customer.id, 'whatsapp');
          let waMessageId: string;
          try {
            waMessageId = await this.wa.sendTemplate(cred, customer.phoneE164, req.template.name, req.template.params);
          } catch (err) {
            // Meta paused, disabled or lost the template: stop using it until the next sync
            if (err instanceof WhatsAppApiError && err.code !== undefined && TEMPLATE_UNUSABLE_CODES.has(err.code)) {
              await this.templates.markUnusable(req.template.name, cred.templateLang, err.message);
            }
            throw err;
          }
          const msg = await this.store.addMessage({
            conversationId: conv.id,
            direction: 'out',
            sender: req.sender,
            type: 'template',
            templateName: req.template.name,
            body: req.text,
            waMessageId,
            status: 'sent',
          });
          return { channel, messageId: msg.id, waMessageId };
        }

        if (channel === 'sms') {
          if (!customer.optInSms || !this.termii.configured) continue;
          await this.termii.send(customer.phoneE164, req.sms ?? req.text, integration?.termiiSenderId);
          return { channel };
        }
      } catch (err) {
        if ((err instanceof WhatsAppApiError || err instanceof SmsError) && err.transient) {
          transient = err;
          this.logger.warn(`${channel} transient failure: ${err.message}`);
          continue;
        }
        if (err instanceof WhatsAppApiError && err.code === RE_ENGAGEMENT_CODE) continue;
        // §16: Meta refused a paid message for lack of funding → flag for P3 Hub, fall through to SMS
        if (err instanceof WhatsAppApiError && err.code === PAYMENT_ISSUE_CODE) await this.billing.paymentProblem(tenantId, err.message);
        this.logger.warn(`${channel} failed: ${(err as Error).message}`);
      }
    }
    if (transient) throw new TransientDeliveryError(transient.message);
    throw new UndeliverableError(`No channel could deliver to customer ${customer.id}`);
  }

  /**
   * Staff / owner alert to a phone number (§6.6, §10.2): WhatsApp text if that phone has an
   * open window with this business, else SMS. Never throws.
   */
  async alertPhone(phone: string, text: string) {
    const tenantId = TenantContext.requireTenantId();
    try {
      const cred = await this.wa.credentials(tenantId);
      const asCustomer = await this.prisma.db.customer.findFirst({ where: { phoneE164: phone } });
      if (cred && asCustomer) {
        const conv = await this.prisma.db.conversation.findFirst({ where: { customerId: asCustomer.id, channel: 'whatsapp', status: 'open' } });
        if (isWindowOpen(conv)) {
          await this.wa.sendText(cred, phone, text);
          return;
        }
      }
      const integration = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId } });
      if (this.termii.configured) await this.termii.send(phone, text, integration?.termiiSenderId);
    } catch (err) {
      this.logger.warn(`owner alert failed: ${(err as Error).message}`);
    }
  }
}
