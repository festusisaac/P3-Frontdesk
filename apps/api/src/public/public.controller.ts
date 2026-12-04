import { Body, CanActivate, Controller, Delete, ExecutionContext, Get, HttpCode, Injectable, Param, ParseUUIDPipe, Post, Query, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { z } from 'zod';
import {
  formatNaira,
  otpSendSchema,
  otpVerifySchema,
  publicCreateBookingSchema,
  publicJoinQueueSchema,
  publicRescheduleSchema,
  roomAvailabilityQuery,
  slotAvailabilityQuery,
} from '@p3/shared';
import { AppError } from '../common/filters/all-exceptions.filter';
import { ZodPipe } from '../common/http';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { hoursSummary } from '../common/time';
import { AvailabilityService } from '../bookings/availability.service';
import { BookingsService } from '../bookings/bookings.service';
import { CustomersService } from '../customers/customers.service';
import { QueueService } from '../queue/queue.service';
import { OtpService } from './otp.service';

/** Resolves :slug → tenant and opens its TenantContext (§5: public routes). */
@Injectable()
export class PublicTenantGuard implements CanActivate {
  constructor(private readonly prisma: PrismaService) {}
  async canActivate(ctx: ExecutionContext) {
    const req = ctx.switchToHttp().getRequest<Request>();
    const tenant = await this.prisma.system.tenant.findUnique({ where: { slug: String(req.params.slug ?? '').toLowerCase() } });
    if (!tenant || tenant.status === 'suspended') throw new AppError(404, 'NOT_FOUND', 'Business not found');
    TenantContext.set({ tenantId: tenant.id });
    return true;
  }
}

/** Public portal API, rate-limited per IP (§12 Public). Booking/ticket links need their token. */
@ApiTags('public')
@Controller('public/:slug')
@UseGuards(PublicTenantGuard)
export class PublicController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly availability: AvailabilityService,
    private readonly bookings: BookingsService,
    private readonly customers: CustomersService,
    private readonly queue: QueueService,
    private readonly otp: OtpService,
  ) {}

  private async tenant() {
    return this.prisma.system.tenant.findUniqueOrThrow({ where: { id: TenantContext.requireTenantId() } });
  }

  @Get()
  async profile() {
    const t = await this.tenant();
    const s = await this.prisma.db.tenantSettings.findUnique({ where: { tenantId: t.id } });
    const i = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId: t.id } });
    return {
      name: t.name,
      slug: t.slug,
      vertical: t.vertical,
      timezone: t.timezone,
      address: s?.address ?? null,
      city: s?.city ?? null,
      logoUrl: s?.logoUrl ?? null,
      brandColor: s?.brandColor ?? null,
      hours: s?.businessHours ?? {},
      hoursSummary: hoursSummary(s?.businessHours as never),
      waDisplayPhone: i?.waDisplayPhone ?? null,
      queueEnabled: t.vertical !== 'hotel' && !!s?.queueEnabled,
      cancellationPolicy: s?.cancellationPolicyText ?? null,
      checkInTime: t.vertical === 'hotel' ? s?.checkInTime : undefined,
      checkOutTime: t.vertical === 'hotel' ? s?.checkOutTime : undefined,
    };
  }

  @Get('services')
  async services() {
    const rows = await this.prisma.db.service.findMany({ where: { isActive: true }, orderBy: [{ category: 'asc' }, { name: 'asc' }] });
    return rows.map((s) => ({ id: s.id, name: s.name, description: s.description, category: s.category, priceKobo: s.priceKobo, price: formatNaira(s.priceKobo), durationMinutes: s.durationMinutes }));
  }

  @Get('rooms')
  async rooms() {
    const rows = await this.prisma.db.resource.findMany({ where: { type: 'room_category', isActive: true }, include: { ratePlans: true }, orderBy: { name: 'asc' } });
    return rows.map((r) => {
      const prices = r.ratePlans.map((p) => p.nightlyPriceKobo);
      const from = prices.length ? Math.min(...prices) : null;
      return { id: r.id, name: r.name, description: r.description, maxGuests: r.capacity, photos: r.photos, fromKobo: from, from: from === null ? null : formatNaira(from) };
    });
  }

  /** Staff list for the "pick a stylist" step */
  @Get('staff')
  async staff(@Query('serviceId') serviceId?: string) {
    const rows = await this.prisma.db.resource.findMany({
      where: { isActive: true, type: { not: 'room_category' }, ...(serviceId ? { resourceServices: { some: { serviceId } } } : {}) },
      select: { id: true, name: true, description: true, photos: true },
      orderBy: { name: 'asc' },
    });
    return rows;
  }

  @Get('availability')
  availabilityQuery(@Query() q: Record<string, string>) {
    if (q.checkIn) return this.availability.rooms(roomAvailabilityQuery.parse(q));
    const s = slotAvailabilityQuery.parse(q);
    return this.availability.slots(s.serviceId, s.date, s.staffId, 24);
  }

  @Post('otp/send')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async sendOtp(@Body(new ZodPipe(otpSendSchema)) body: { phone: string }) {
    return this.otp.send(body.phone, (await this.tenant()).name);
  }

  @Post('otp/verify')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  verifyOtp(@Body(new ZodPipe(otpVerifySchema)) body: { phone: string; code: string }) {
    return this.otp.verify(body.phone, body.code);
  }

  /** §13: public booking 10/min per IP; phone must be verified by OTP first */
  @Post('bookings')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async createBooking(@Body(new ZodPipe(publicCreateBookingSchema)) body: z.infer<typeof publicCreateBookingSchema>) {
    const phone = await this.otp.consume(body.otpToken);
    const customer = await this.customers.upsertByPhone(phone, body.name);
    const r = await this.bookings.create({ customerId: customer.id, target: body.target, source: 'web', notes: body.notes });
    const t = await this.tenant();
    return { booking: this.bookings.toSummary(r.booking, t.timezone), ref: r.booking.refCode, token: r.accessToken, manageUrl: r.manageUrl };
  }

  @Get('bookings/:ref')
  async getBooking(@Param('ref') ref: string, @Query('t') token: string) {
    const b = await this.bookings.getByRefWithToken(ref, token);
    const t = await this.tenant();
    const s = await this.prisma.db.tenantSettings.findUnique({ where: { tenantId: t.id } });
    return {
      ...this.bookings.toSummary(b, t.timezone),
      ends_at: b.endsAt?.toISOString() ?? null,
      service_id: b.serviceId,
      room_type_id: b.checkInDate ? b.resourceId : null,
      customer_name: b.customer.name,
      cancellation_policy: s?.cancellationPolicyText ?? null,
    };
  }

  @Post('bookings/:ref/cancel')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async cancelBooking(@Param('ref') ref: string, @Query('t') token: string) {
    const b = await this.bookings.getByRefWithToken(ref, token);
    const r = await this.bookings.cancel(b.id, 'cancelled by customer on the web');
    return { status: r.booking.status, policy: r.policy };
  }

  @Post('bookings/:ref/reschedule')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async reschedule(@Param('ref') ref: string, @Query('t') token: string, @Body(new ZodPipe(publicRescheduleSchema)) body: z.infer<typeof publicRescheduleSchema>) {
    const b = await this.bookings.getByRefWithToken(ref, token);
    const r = await this.bookings.reschedule(b.id, body.target, 'web');
    const t = await this.tenant();
    return { booking: this.bookings.toSummary(r.booking, t.timezone), ref: r.booking.refCode, token: r.accessToken, manageUrl: r.manageUrl };
  }

  @Get('queue')
  queueState() {
    return this.queue.openState();
  }

  @Post('queue')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async joinQueue(@Body(new ZodPipe(publicJoinQueueSchema)) body: z.infer<typeof publicJoinQueueSchema>) {
    const customer = await this.customers.upsertByPhone(body.phone, body.name);
    const r = await this.queue.join({ customerId: customer.id, serviceId: body.serviceId, channel: 'web' });
    return { ticketId: r.ticket.id, token: r.accessToken, statusUrl: r.statusUrl, status: r.status };
  }

  @Get('queue/:ticketId')
  ticket(@Param('ticketId', ParseUUIDPipe) id: string, @Query('t') token: string) {
    return this.queue.statusWithToken(id, token);
  }

  @Delete('queue/:ticketId')
  async leave(@Param('ticketId', ParseUUIDPipe) id: string, @Query('t') token: string) {
    await this.queue.statusWithToken(id, token);
    return this.queue.leave(id);
  }
}
