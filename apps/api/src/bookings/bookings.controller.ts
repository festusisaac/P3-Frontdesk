import { Body, Get, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { adminCreateBookingSchema, adminUpdateBookingSchema, bookingsQuery, roomAvailabilityQuery, slotAvailabilityQuery } from '@p3/shared';
import { RequirePermissions } from '../common/auth/auth.guards';
import { AdminController, ZodPipe } from '../common/http';
import { CustomersService } from '../customers/customers.service';
import { AvailabilityService } from './availability.service';
import { BookingsService } from './bookings.service';

/** GET /api/admin/availability — the same engine the AI uses (§12). */
@AdminController('availability')
export class AdminAvailabilityController {
  constructor(private readonly availability: AvailabilityService) {}

  @Get()
  get(@Query() q: Record<string, string>) {
    if (q.checkIn) {
      const r = roomAvailabilityQuery.parse(q);
      return this.availability.rooms(r);
    }
    const s = slotAvailabilityQuery.parse(q);
    return this.availability.slots(s.serviceId, s.date, s.staffId, 50);
  }
}

@AdminController('bookings')
@RequirePermissions('manageBookings')
export class AdminBookingsController {
  constructor(
    private readonly bookings: BookingsService,
    private readonly customers: CustomersService,
  ) {}

  @Get()
  list(@Query(new ZodPipe(bookingsQuery)) q: z.infer<typeof bookingsQuery>) {
    return this.bookings.list(q);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.bookings.get(id);
  }

  /** Manual booking by staff (phone call, walk-in). */
  @Post()
  async create(@Body(new ZodPipe(adminCreateBookingSchema)) body: z.infer<typeof adminCreateBookingSchema>) {
    const customer = await this.customers.upsertByPhone(body.customer.phone, body.customer.name);
    const r = await this.bookings.create({
      customerId: customer.id,
      target: body.target,
      source: 'staff',
      notes: body.notes,
      bypassLeadTime: body.target.kind === 'slot' && !!body.target.resourceId,
    });
    return { booking: r.booking, manageUrl: r.manageUrl };
  }

  /** Reschedule (drag on the calendar), status change, or notes. */
  @Patch(':id')
  async update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(adminUpdateBookingSchema)) body: z.infer<typeof adminUpdateBookingSchema>) {
    if (body.reschedule) {
      const r = await this.bookings.reschedule(id, body.reschedule, 'staff');
      return { booking: r.booking, previous: r.previous, manageUrl: r.manageUrl };
    }
    let booking = body.notes !== undefined ? await this.bookings.updateNotes(id, body.notes) : undefined;
    if (body.status) booking = await this.bookings.setStatus(id, body.status, body.reason);
    return { booking: booking ?? (await this.bookings.get(id)) };
  }
}
