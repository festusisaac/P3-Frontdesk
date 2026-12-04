import { Injectable } from '@nestjs/common';
import { Channel, Conversation, Message, Prisma } from '@prisma/client';
import { RtEvent, rtRoom } from '@p3/shared';
import { isUniqueViolation } from '../common/audit.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { RealtimePublisher } from '../realtime/realtime';

export const WINDOW_MS = 24 * 60 * 60 * 1000;

/** True when free-form WhatsApp messages are allowed (§6.5). */
export function isWindowOpen(conv: Pick<Conversation, 'lastCustomerMessageAt'> | null | undefined, now = new Date()) {
  return !!conv?.lastCustomerMessageAt && now.getTime() - conv.lastCustomerMessageAt.getTime() < WINDOW_MS;
}

/** Conversation + message persistence shared by the inbound pipeline, delivery and the inbox. */
@Injectable()
export class ConversationStore {
  constructor(
    private readonly prisma: PrismaService,
    private readonly rt: RealtimePublisher,
  ) {}

  /** The customer's open conversation on a channel, created if needed (one open per channel). */
  async getOrCreateOpen(customerId: string, channel: Channel): Promise<Conversation> {
    const existing = await this.prisma.db.conversation.findFirst({ where: { customerId, channel, status: 'open' } });
    if (existing) return existing;
    try {
      return await this.prisma.db.conversation.create({ data: { customerId, channel } as Prisma.ConversationUncheckedCreateInput });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return this.prisma.db.conversation.findFirstOrThrow({ where: { customerId, channel, status: 'open' } });
    }
  }

  async addMessage(data: Omit<Prisma.MessageUncheckedCreateInput, 'tenantId'>): Promise<Message> {
    const msg = await this.prisma.db.message.create({ data: data as Prisma.MessageUncheckedCreateInput });
    const patch: Prisma.ConversationUpdateInput = { lastMessageAt: msg.createdAt };
    if (data.direction === 'in') patch.lastCustomerMessageAt = msg.createdAt;
    if (data.sender === 'staff') patch.lastStaffReplyAt = msg.createdAt;
    const conv = await this.prisma.db.conversation.update({ where: { id: data.conversationId }, data: patch });
    const tenantId = TenantContext.requireTenantId();
    this.rt.emit(rtRoom.inbox(tenantId), RtEvent.messageCreated, { conversationId: conv.id, message: msg });
    this.rt.emit(rtRoom.inbox(tenantId), RtEvent.conversationUpdated, { conversation: conv });
    return msg;
  }

  emitConversation(conv: Conversation, extra: Record<string, unknown> = {}) {
    this.rt.emit(rtRoom.inbox(conv.tenantId), RtEvent.conversationUpdated, { conversation: conv, ...extra });
  }
}
