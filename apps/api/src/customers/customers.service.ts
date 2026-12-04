import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { z } from 'zod';
import { updateCustomerSchema } from '@p3/shared';
import { AuditService, isUniqueViolation } from '../common/audit.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { cursorArgs, paginate } from '../common/http';
import { PrismaService } from '../common/prisma/prisma.service';

const csvCell = (v: unknown) => {
  const s = v === null || v === undefined ? '' : String(v);
  // Quote, and neutralise spreadsheet formula injection
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return `"${safe.replace(/"/g, '""')}"`;
};

/** Customers (§11.1 Customers page, §13 privacy). */
@Injectable()
export class CustomersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /** Find or create by phone; fills the name when we learn it. */
  async upsertByPhone(phoneE164: string, name?: string | null) {
    const existing = await this.prisma.db.customer.findFirst({ where: { phoneE164 } });
    if (existing) {
      if (name && !existing.name) return this.prisma.db.customer.update({ where: { id: existing.id }, data: { name } });
      return existing;
    }
    try {
      return await this.prisma.db.customer.create({ data: { phoneE164, name: name ?? null } as Prisma.CustomerUncheckedCreateInput });
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return this.prisma.db.customer.findFirstOrThrow({ where: { phoneE164 } });
    }
  }

  async list(q: { q?: string; cursor?: string; limit: number }) {
    const where: Prisma.CustomerWhereInput = q.q
      ? {
          OR: [
            { name: { contains: q.q, mode: 'insensitive' } },
            { phoneE164: { contains: q.q.replace(/[^\d+]/g, '') || q.q } },
            { email: { contains: q.q, mode: 'insensitive' } },
          ],
        }
      : {};
    const rows = await this.prisma.db.customer.findMany({
      where,
      orderBy: { id: 'asc' },
      ...cursorArgs(q.cursor, q.limit),
      include: { _count: { select: { bookings: true } } },
    });
    return paginate(rows, q.limit);
  }

  async get(id: string) {
    const c = await this.prisma.db.customer.findUnique({ where: { id } });
    if (!c) throw new AppError(404, 'NOT_FOUND', 'Customer not found');
    const [bookings, tickets, conversations] = await Promise.all([
      this.prisma.db.booking.findMany({
        where: { customerId: id },
        orderBy: { createdAt: 'desc' },
        take: 50,
        include: { service: { select: { name: true } }, resource: { select: { name: true } } },
      }),
      this.prisma.db.queueTicket.findMany({ where: { customerId: id }, orderBy: { joinedAt: 'desc' }, take: 20 }),
      this.prisma.db.conversation.findMany({ where: { customerId: id }, orderBy: { lastMessageAt: 'desc' }, take: 10 }),
    ]);
    return { ...c, bookings, tickets, conversations };
  }

  async update(id: string, input: z.infer<typeof updateCustomerSchema>) {
    await this.get(id);
    const c = await this.prisma.db.customer.update({ where: { id }, data: input });
    await this.audit.log('customer.update', 'customer', id, input);
    return c;
  }

  async exportCsv(): Promise<string> {
    const rows = await this.prisma.db.customer.findMany({
      orderBy: { createdAt: 'asc' },
      include: { _count: { select: { bookings: true } } },
    });
    const header = ['name', 'phone', 'email', 'opt_in_sms', 'opt_in_marketing', 'bookings', 'notes', 'created_at'];
    const lines = rows.map((c) =>
      [c.name, c.phoneE164, c.email, c.optInSms, c.optInMarketing, c._count.bookings, c.notes, c.createdAt.toISOString()]
        .map(csvCell)
        .join(','),
    );
    await this.audit.log('customer.export_csv', 'customer', null, { count: rows.length });
    return [header.join(','), ...lines].join('\n');
  }

  /** Subject access request (NDPA): everything held about one customer. */
  async exportData(id: string) {
    const base = await this.get(id);
    const messages = await this.prisma.db.message.findMany({
      where: { conversation: { customerId: id } },
      orderBy: { createdAt: 'asc' },
      select: { createdAt: true, direction: true, sender: true, type: true, body: true, transcript: true },
    });
    await this.audit.log('customer.export_data', 'customer', id);
    return { ...base, messages };
  }

  /**
   * Erasure request (NDPA): removes personal data but keeps anonymous booking rows, which
   * the business must retain for its records (§13 retention: bookings 6 years).
   */
  async erase(id: string) {
    await this.get(id);
    await this.prisma.db.$transaction(async (tx) => {
      await tx.message.updateMany({ where: { conversation: { customerId: id } }, data: { body: '[deleted]', transcript: null, mediaRef: null, toolCalls: Prisma.DbNull } });
      await tx.lead.deleteMany({ where: { customerId: id } });
      await tx.notification.updateMany({ where: { customerId: id, status: 'pending' }, data: { status: 'cancelled' } });
      await tx.booking.updateMany({ where: { customerId: id }, data: { notes: null } });
      await tx.customer.update({
        where: { id },
        data: { name: null, email: null, notes: null, phoneE164: `deleted:${id}`, optInSms: false, optInMarketing: false },
      });
    });
    await this.audit.log('customer.erase', 'customer', id);
  }
}
