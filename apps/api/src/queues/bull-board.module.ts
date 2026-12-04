import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { BullBoardModule } from '@bull-board/nestjs';
import { Module } from '@nestjs/common';
import basicAuth from 'express-basic-auth';
import { ALL_QUEUES } from '@p3/shared';

/**
 * Bull Board at /api/ops/queues (§10.3 names /admin/queues; moved out of the tenant /api/admin namespace). Protected with HTTP basic auth using
 * BULL_BOARD_USER / BULL_BOARD_PASSWORD; restrict further to P3 Hub IPs in Nginx if desired.
 * With no password set (local dev only — production refuses to boot) it is left open.
 */
const password = process.env.BULL_BOARD_PASSWORD;
const user = process.env.BULL_BOARD_USER || 'admin';

@Module({
  imports: [
    BullBoardModule.forRoot({
      route: '/ops/queues', // served at /api/ops/queues (global prefix)
      adapter: ExpressAdapter,
      middleware: password ? basicAuth({ users: { [user]: password }, challenge: true }) : undefined,
    }),
    ...ALL_QUEUES.map((name) => BullBoardModule.forFeature({ name, adapter: BullMQAdapter })),
  ],
})
export class QueuesBoardModule {}
