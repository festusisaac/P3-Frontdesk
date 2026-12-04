import { Body, Controller, Get, Injectable, Param, ParseUUIDPipe, Patch, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { startOfMonth } from 'date-fns';
import { z } from 'zod';
import { platformTenantUpdateSchema, reportQuery } from '@p3/shared';
import { AuditService } from '../common/audit.service';
import { JwtAuthGuard, PermissionsGuard, RequirePermissions, RequirePlatformAdmin } from '../common/auth/auth.guards';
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

/**
 * P3 Hub super-admin (§5): sits outside tenants. Onboarding support, suspending accounts and
 * the WhatsApp usage page from §16. Every action is written to audit_logs.
 */
@ApiTags('platform')
@ApiBearerAuth()
@Controller('platform')
@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePlatformAdmin()
export class PlatformController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  @Get('tenants')
  async tenants() {
    const since = startOfMonth(new Date());
    const [tenants, usage] = await Promise.all([
      this.prisma.system.tenant.findMany({
        orderBy: { createdAt: 'desc' },
        include: { _count: { select: { memberships: true, bookings: true, customers: true } }, integrations: { select: { waDisplayPhone: true, waTemplatesEnabled: true } } },
      }),
      this.prisma.system.message.groupBy({ by: ['tenantId', 'type'], where: { direction: 'out', createdAt: { gte: since }, waMessageId: { not: null } }, _count: true }),
    ]);
    return tenants.map((t) => {
      const mine = usage.filter((u) => u.tenantId === t.id);
      return {
        id: t.id,
        name: t.name,
        slug: t.slug,
        vertical: t.vertical,
        status: t.status,
        plan: t.plan,
        createdAt: t.createdAt,
        counts: t._count,
        whatsapp: t.integrations,
        // Count every outbound WhatsApp message per tenant this month (§16 costs)
        whatsappThisMonth: {
          total: mine.reduce((s, u) => s + u._count, 0),
          templates: mine.filter((u) => u.type === 'template').reduce((s, u) => s + u._count, 0),
        },
      };
    });
  }

  @Patch('tenants/:id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(platformTenantUpdateSchema)) body: z.infer<typeof platformTenantUpdateSchema>) {
    const t = await this.prisma.system.tenant.update({ where: { id }, data: { status: body.status } });
    await this.audit.log('platform.tenant.status', 'tenant', id, body, id);
    return t;
  }

  @Get('audit-logs')
  auditLogs(@Query('tenantId') tenantId?: string, @Query('limit') limit = '100') {
    return this.prisma.system.auditLog.findMany({
      where: tenantId ? { tenantId } : {},
      orderBy: { createdAt: 'desc' },
      take: Math.min(500, Number(limit) || 100),
    });
  }
}
