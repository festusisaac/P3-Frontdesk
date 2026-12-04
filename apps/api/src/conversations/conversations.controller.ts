import { Body, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { conversationsQuery, paginationQuery, staffReplySchema } from '@p3/shared';
import { RequirePermissions, type AccessClaims } from '../common/auth/auth.guards';
import { AppError } from '../common/filters/all-exceptions.filter';
import { AdminController, CurrentUser, cursorArgs, paginate, ZodPipe } from '../common/http';
import { PrismaService } from '../common/prisma/prisma.service';
import { DeliveryService, UndeliverableError } from '../notifications/delivery.service';
import { HandoffService } from './handoff.service';

/** Live inbox (§11.1): AI / needs human / closed, threads, staff replies, take over / hand back. */
@AdminController('conversations')
@RequirePermissions('useInbox')
export class ConversationsController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly handoff: HandoffService,
    private readonly delivery: DeliveryService,
  ) {}

  @Get()
  async list(@Query(new ZodPipe(conversationsQuery)) q: z.infer<typeof conversationsQuery>) {
    const rows = await this.prisma.db.conversation.findMany({
      where: { ...(q.mode ? { mode: q.mode } : {}), ...(q.status ? { status: q.status } : {}) },
      orderBy: [{ lastMessageAt: 'desc' }, { id: 'desc' }],
      ...cursorArgs(q.cursor, q.limit),
      include: {
        customer: { select: { id: true, name: true, phoneE164: true } },
        messages: { orderBy: { createdAt: 'desc' }, take: 1, select: { body: true, transcript: true, direction: true, sender: true, createdAt: true, type: true } },
      },
    });
    const page = paginate(rows, q.limit);
    const counts = await this.prisma.db.conversation.groupBy({ by: ['mode'], where: { status: 'open' }, _count: true });
    return { ...page, counts: Object.fromEntries(counts.map((c) => [c.mode, c._count])) };
  }

  @Get(':id/messages')
  async messages(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(paginationQuery)) q: z.infer<typeof paginationQuery>) {
    const conv = await this.prisma.db.conversation.findUnique({
      where: { id },
      include: { customer: true, assignedUser: { select: { id: true, name: true } } },
    });
    if (!conv) throw new AppError(404, 'NOT_FOUND', 'Conversation not found');
    // Newest first for infinite scroll upwards
    const rows = await this.prisma.db.message.findMany({
      where: { conversationId: id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      ...cursorArgs(q.cursor, q.limit),
    });
    const bookings = await this.prisma.db.booking.findMany({
      where: { customerId: conv.customerId },
      orderBy: { createdAt: 'desc' },
      take: 10,
      include: { service: { select: { name: true } }, resource: { select: { name: true } } },
    });
    return { conversation: conv, ...paginate(rows, q.limit), customerBookings: bookings };
  }

  /** Staff reply. Inside the 24-hour window → WhatsApp; otherwise SMS if allowed. */
  @Post(':id/messages')
  async reply(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(staffReplySchema)) body: { text: string }, @CurrentUser() user: AccessClaims) {
    const conv = await this.prisma.db.conversation.findUnique({ where: { id } });
    if (!conv) throw new AppError(404, 'NOT_FOUND', 'Conversation not found');
    // Replying implies a human is handling it — stop the AI talking over staff
    if (conv.mode === 'AI') await this.handoff.toHuman(id, 'staff replied', { byUserId: user.sub, notifyCustomer: false });
    else await this.prisma.db.conversation.update({ where: { id }, data: { lastStaffReplyAt: new Date(), assignedUserId: user.sub } });
    try {
      const r = await this.delivery.deliverOrQueue({
        customerId: conv.customerId,
        text: body.text,
        channels: ['wa_text', 'sms'],
        sender: 'staff',
        senderUserId: user.sub,
      });
      return r;
    } catch (err) {
      if (err instanceof UndeliverableError) {
        throw new AppError(409, 'WINDOW_CLOSED', 'The 24-hour WhatsApp window is closed and SMS is not available for this customer.');
      }
      throw err;
    }
  }

  @Post(':id/takeover')
  @HttpCode(200)
  takeover(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AccessClaims) {
    return this.handoff.toHuman(id, 'staff took over', { byUserId: user.sub, notifyCustomer: false });
  }

  @Post(':id/release')
  @HttpCode(200)
  release(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() user: AccessClaims) {
    return this.handoff.toAi(id, user.sub);
  }

  @Post(':id/close')
  @HttpCode(200)
  close(@Param('id', ParseUUIDPipe) id: string) {
    return this.prisma.db.conversation.update({ where: { id }, data: { status: 'closed' } });
  }
}
