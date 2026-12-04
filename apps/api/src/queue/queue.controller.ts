import { Body, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { adminJoinQueueSchema, callNextSchema, queueSettingsSchema } from '@p3/shared';
import { RequirePermissions } from '../common/auth/auth.guards';
import { AdminController, ZodPipe } from '../common/http';
import { AppError } from '../common/filters/all-exceptions.filter';
import { CustomersService } from '../customers/customers.service';
import { QueueService, TicketAction } from './queue.service';

const ACTIONS: TicketAction[] = ['call', 'serve', 'done', 'no-show', 'cancel', 'requeue'];

@AdminController('queue')
@RequirePermissions('useQueueBoard')
export class AdminQueueController {
  constructor(
    private readonly queue: QueueService,
    private readonly customers: CustomersService,
  ) {}

  /** Today's tickets (board + TV view) */
  @Get()
  board() {
    return this.queue.board();
  }

  /** Add a walk-in from the front desk */
  @Post()
  async add(@Body(new ZodPipe(adminJoinQueueSchema)) body: z.infer<typeof adminJoinQueueSchema>) {
    const customer = await this.customers.upsertByPhone(body.phone, body.name);
    const r = await this.queue.join({ customerId: customer.id, serviceId: body.serviceId, channel: 'staff', bypassHours: true });
    return { ticket: { ...r.ticket, accessTokenHash: undefined }, status: r.status, statusUrl: r.statusUrl };
  }

  @Post('call-next')
  @HttpCode(200)
  callNext(@Body(new ZodPipe(callNextSchema)) body: z.infer<typeof callNextSchema>) {
    return this.queue.callNext(body.serviceId);
  }

  @Patch('settings')
  @RequirePermissions('useQueueBoard')
  settings(@Body(new ZodPipe(queueSettingsSchema)) body: z.infer<typeof queueSettingsSchema>) {
    return this.queue.updateSettings(body);
  }

  /** POST /admin/queue/:id/{call,serve,done,no-show,cancel,requeue} */
  @Post(':id/:action')
  @HttpCode(200)
  act(@Param('id', ParseUUIDPipe) id: string, @Param('action') action: string) {
    if (!ACTIONS.includes(action as TicketAction)) throw new AppError(404, 'NOT_FOUND', 'Unknown action');
    return this.queue.act(id, action as TicketAction);
  }
}
