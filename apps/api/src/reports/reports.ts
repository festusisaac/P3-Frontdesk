import { Get, Injectable, Query } from '@nestjs/common';
import { z } from 'zod';
import { reportQuery } from '@p3/shared';
import { RequirePermissions } from '../common/auth/auth.guards';
import { AdminController, ZodPipe } from '../common/http';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { addIsoDays, zonedToUtc } from '../common/time';

/** GET /admin/reports/summary — bookings, AI vs human chats, queue times, usage (§12). */
@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async summary(from: string, to: string) {
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: TenantContext.requireTenantId() } });
    const gte = zonedToUtc(from, '00:00', tenant.timezone);
    const lt = zonedToUtc(addIsoDays(to, 1), '00:00', tenant.timezone);
    const range = { gte, lt };

    const [byStatus, bySource, revenue, convs, handed, outbound, tokens, tickets] = await Promise.all([
      this.prisma.db.booking.groupBy({ by: ['status'], where: { createdAt: range }, _count: true }),
      this.prisma.db.booking.groupBy({ by: ['source'], where: { createdAt: range }, _count: true }),
      this.prisma.db.booking.aggregate({ where: { createdAt: range, status: { in: ['CONFIRMED', 'CHECKED_IN', 'COMPLETED'] } }, _sum: { totalKobo: true } }),
      this.prisma.db.conversation.count({ where: { createdAt: range } }),
      this.prisma.db.conversation.count({ where: { createdAt: range, handoffAt: { not: null } } }),
      this.prisma.db.message.groupBy({ by: ['sender'], where: { createdAt: range, direction: 'out' }, _count: true }),
      this.prisma.db.message.aggregate({ where: { createdAt: range }, _sum: { tokensIn: true, tokensOut: true } }),
      this.prisma.db.queueTicket.findMany({ where: { joinedAt: range }, select: { status: true, joinedAt: true, calledAt: true, servedAt: true, doneAt: true } }),
    ]);

    const waits = tickets.filter((t) => t.calledAt).map((t) => (t.calledAt!.getTime() - t.joinedAt.getTime()) / 60_000);
    const services = tickets.filter((t) => t.servedAt && t.doneAt).map((t) => (t.doneAt!.getTime() - t.servedAt!.getTime()) / 60_000);
    const avg = (xs: number[]) => (xs.length ? Math.round((xs.reduce((a, b) => a + b, 0) / xs.length) * 10) / 10 : null);

    return {
      from,
      to,
      bookings: {
        total: byStatus.reduce((s, r) => s + r._count, 0),
        byStatus: Object.fromEntries(byStatus.map((r) => [r.status, r._count])),
        bySource: Object.fromEntries(bySource.map((r) => [r.source, r._count])),
        quotedRevenueKobo: revenue._sum.totalKobo ?? 0,
      },
      conversations: { total: convs, handledByAiOnly: convs - handed, handedToHuman: handed },
      messagesOut: Object.fromEntries(outbound.map((r) => [r.sender, r._count])),
      ai: { tokensIn: tokens._sum.tokensIn ?? 0, tokensOut: tokens._sum.tokensOut ?? 0 },
      queue: {
        tickets: tickets.length,
        served: tickets.filter((t) => t.status === 'DONE').length,
        noShows: tickets.filter((t) => t.status === 'NO_SHOW').length,
        avgWaitMinutes: avg(waits),
        avgServiceMinutes: avg(services),
      },
    };
  }
}

@AdminController('reports')
@RequirePermissions('viewReports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('summary')
  summary(@Query(new ZodPipe(reportQuery)) q: z.infer<typeof reportQuery>) {
    return this.reports.summary(q.from, q.to);
  }
}
