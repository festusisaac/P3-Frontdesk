import { Injectable, Logger } from '@nestjs/common';
import { Conversation } from '@prisma/client';
import { AuditService } from '../common/audit.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { DeliveryService } from '../notifications/delivery.service';
import { NotificationsService } from '../notifications/notifications.service';
import { ConversationStore } from './conversation.store';

/** Built-in phrases that mean "let me talk to a person" (§6.6), plus each tenant's own keywords. */
const DEFAULT_HANDOFF = [
  'manager',
  'human',
  'real person',
  'speak to someone',
  'talk to someone',
  'speak with someone',
  'customer care',
  'customer service',
  'agent',
  'oga',
];

export const HANDOFF_MESSAGE = "I'm connecting you with a member of our team. They'll reply shortly.";

export function matchesHandoff(text: string, tenantKeywords: string[] = []): boolean {
  const t = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ')} `;
  return [...DEFAULT_HANDOFF, ...tenantKeywords.map((k) => k.toLowerCase())].some((k) => k && t.includes(` ${k} `));
}

/** AI ⇄ human switching (§6.6). */
@Injectable()
export class HandoffService {
  private readonly logger = new Logger(HandoffService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly store: ConversationStore,
    private readonly delivery: DeliveryService,
    private readonly notifications: NotificationsService,
    private readonly audit: AuditService,
  ) {}

  /**
   * Switch to HUMAN: tell the customer (unless staff took over silently), alert staff on the
   * dashboard (sound + badge) and the owner by WhatsApp/SMS.
   */
  async toHuman(conversationId: string, reason: string, opts: { byUserId?: string; notifyCustomer?: boolean } = {}): Promise<Conversation> {
    const before = await this.prisma.db.conversation.findUniqueOrThrow({ where: { id: conversationId }, include: { customer: true } });
    if (before.mode === 'HUMAN') return before;
    const conv = await this.prisma.db.conversation.update({
      where: { id: conversationId },
      data: { mode: 'HUMAN', handoffReason: reason, handoffAt: new Date(), assignedUserId: opts.byUserId ?? null },
    });
    this.store.emitConversation(conv, { alert: !opts.byUserId, reason });
    await this.audit.log('conversation.handoff', 'conversation', conversationId, { reason, by: opts.byUserId ?? 'ai' });

    if (opts.notifyCustomer !== false) {
      await this.delivery
        .deliverOrQueue({ customerId: before.customerId, text: HANDOFF_MESSAGE, channels: ['wa_text'], sender: 'system' })
        .catch((e) => this.logger.warn(`handoff notice failed: ${(e as Error).message}`));
    }
    if (!opts.byUserId) {
      const who = before.customer.name ?? before.customer.phoneE164;
      await this.notifications.alertOwner(`P3 FrontDesk: ${who} needs a person (${reason}). Open the inbox to reply.`);
    }
    return conv;
  }

  async toAi(conversationId: string, byUserId?: string): Promise<Conversation> {
    const conv = await this.prisma.db.conversation.update({
      where: { id: conversationId },
      data: { mode: 'AI', handoffReason: null, handoffAt: null, assignedUserId: null },
    });
    this.store.emitConversation(conv);
    await this.audit.log('conversation.release', 'conversation', conversationId, { by: byUserId ?? 'auto' });
    return conv;
  }

  /**
   * §6.6: chats go back to AI after N hours (tenant setting, default 12) with no staff reply.
   * Runs every minute across all tenants.
   */
  async autoRelease() {
    const stale = await this.prisma.system.conversation.findMany({
      where: { mode: 'HUMAN', handoffAt: { not: null } },
      include: { tenant: { include: { settings: true } } },
      take: 500,
    });
    let released = 0;
    for (const c of stale) {
      const hours = c.tenant.settings?.handoffAutoReleaseHours ?? 12;
      const since = Math.max(c.handoffAt!.getTime(), c.lastStaffReplyAt?.getTime() ?? 0);
      if (Date.now() - since < hours * 3_600_000) continue;
      await TenantContext.run({ tenantId: c.tenantId }, () => this.toAi(c.id));
      released++;
    }
    return released;
  }
}
