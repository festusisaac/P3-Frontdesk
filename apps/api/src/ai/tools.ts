import { Injectable } from '@nestjs/common';
import { Prisma, Tenant, TenantSettings, Vertical } from '@prisma/client';
import { z, ZodTypeAny } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import { formatNaira } from '@p3/shared';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { hoursSummary, localDate } from '../common/time';
import { AvailabilityService } from '../bookings/availability.service';
import { BookingsService } from '../bookings/bookings.service';
import { HandoffService } from '../conversations/handoff.service';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { NotificationsService } from '../notifications/notifications.service';
import { QueueService } from '../queue/queue.service';
import type { ToolSpec } from './llm.client';

export interface ToolContext {
  tenant: Tenant;
  settings: TenantSettings;
  /** Server-side identity — tools never take a customer id from the model (§7.2). */
  customerId: string | null;
  conversationId: string | null;
  /** Dashboard "Try a question": read-only */
  preview: boolean;
}

export interface ToolDef<S extends ZodTypeAny = ZodTypeAny> {
  name: string;
  description: string;
  schema: S;
  mutating?: boolean;
  run: (args: z.infer<S>, ctx: ToolContext) => Promise<unknown>;
}

export interface ToolOutcome {
  result: unknown;
  escalated?: boolean;
  slots?: { startsAt: string; resourceId: string; label: string; resourceName: string }[];
}

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('YYYY-MM-DD');
const SLOT_VERTICALS: Vertical[] = ['salon', 'clinic', 'general_sme'];

const err = (message: string) => ({ error: message });

/** Builds the per-vertical tool set (§7.2) and runs calls with zod-validated arguments. */
@Injectable()
export class AiTools {
  constructor(
    private readonly prisma: PrismaService,
    private readonly knowledge: KnowledgeService,
    private readonly availability: AvailabilityService,
    private readonly bookings: BookingsService,
    private readonly queue: QueueService,
    private readonly handoff: HandoffService,
    private readonly notifications: NotificationsService,
  ) {}

  forTenant(ctx: ToolContext): ToolDef[] {
    const v = ctx.tenant.vertical;
    const hotel = v === 'hotel';
    const tools: ToolDef[] = [this.getBusinessInfo(), this.searchKb()];
    if (hotel) tools.push(this.listRoomTypes(), this.checkRooms(), this.createStay(), this.rescheduleStay());
    else tools.push(this.listServices(), this.checkSlots(), this.createSlot(), this.rescheduleSlot());
    tools.push(this.myBookings(), this.cancelBooking());
    if (ctx.settings.queueEnabled && !hotel) tools.push(this.joinQueue(), this.queueStatus());
    if (v === 'clinic' || v === 'general_sme') tools.push(this.captureLead());
    tools.push(this.escalate());
    return tools;
  }

  specs(tools: ToolDef[]): ToolSpec[] {
    return tools.map((t) => {
      const { $schema: _s, ...parameters } = (zodToJsonSchema as (s: unknown, o: unknown) => unknown)(t.schema, { target: 'openApi3' }) as Record<string, unknown>;
      return { type: 'function', function: { name: t.name, description: t.description, parameters } };
    });
  }

  async execute(tools: ToolDef[], name: string, rawArgs: string, ctx: ToolContext): Promise<ToolOutcome> {
    const tool = tools.find((t) => t.name === name);
    if (!tool) return { result: err(`Unknown tool ${name}`) };
    let args: unknown;
    try {
      args = JSON.parse(rawArgs || '{}');
    } catch {
      return { result: err('Arguments were not valid JSON') };
    }
    const parsed = tool.schema.safeParse(args);
    if (!parsed.success) {
      // A bad argument goes back to the model instead of crashing (§7.2)
      return { result: err(`Invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`) };
    }
    if (tool.mutating && ctx.preview) return { result: err('Preview mode: this action was not performed.') };
    if (tool.mutating && !ctx.customerId) return { result: err('No customer in this conversation') };
    try {
      const result = await tool.run(parsed.data, ctx);
      if (result && typeof result === 'object' && '__outcome' in result) return (result as { __outcome: ToolOutcome }).__outcome;
      return { result };
    } catch (e) {
      if (e instanceof AppError) return { result: err(e.message) };
      throw e;
    }
  }

  // ───────────────────────── tools ─────────────────────────

  private getBusinessInfo(): ToolDef {
    return {
      name: 'get_business_info',
      description: 'Opening hours, address, parking, policies (cancellation, check-in/out) or contact details from the business settings.',
      schema: z.object({ topic: z.enum(['hours', 'address', 'parking', 'policies', 'contact', 'other']) }),
      run: async ({ topic }, ctx) => {
        const s = ctx.settings;
        switch (topic) {
          case 'hours':
            return { opening_hours: hoursSummary(s.businessHours as never), timezone: ctx.tenant.timezone };
          case 'address':
            return { address: s.address ?? 'not set', city: s.city ?? null };
          case 'policies':
            return {
              cancellation_policy: s.cancellationPolicyText ?? 'not set',
              ...(ctx.tenant.vertical === 'hotel' ? { check_in_time: s.checkInTime, check_out_time: s.checkOutTime } : {}),
            };
          case 'contact': {
            const i = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId: ctx.tenant.id } });
            return { whatsapp: i?.waDisplayPhone ?? null, address: s.address ?? null };
          }
          default: {
            const hits = await this.knowledge.search(topic, 3);
            return hits.length ? { articles: hits } : { note: 'No information saved about this. Offer to connect the customer to the team.' };
          }
        }
      },
    };
  }

  private searchKb(): ToolDef {
    return {
      name: 'search_knowledge_base',
      description: "Search the business's FAQ for anything not covered by other tools (parking, payment methods, what to bring, etc.). Returns up to 3 articles.",
      schema: z.object({ query: z.string().min(2).max(200) }),
      run: async ({ query }) => {
        const hits = await this.knowledge.search(query, 3);
        return hits.length ? { articles: hits } : { articles: [], note: 'Nothing found. Say you do not know and offer the team.' };
      },
    };
  }

  private listServices(): ToolDef {
    return {
      name: 'list_services',
      description: 'List services with their real prices, durations and service_id. Call before quoting any price. Optional search matches the service name or category.',
      schema: z.object({ category: z.string().max(60).optional() }),
      run: async ({ category }) => {
        const find = (q?: string) =>
          this.prisma.db.service.findMany({
            where: {
              isActive: true,
              ...(q ? { OR: [{ category: { contains: q, mode: 'insensitive' as const } }, { name: { contains: q, mode: 'insensitive' as const } }] } : {}),
            },
            include: { resourceServices: { include: { resource: { select: { id: true, name: true, isActive: true } } } } },
            orderBy: [{ category: 'asc' }, { name: 'asc' }],
            take: 40,
          });
        const search = category?.trim();
        let rows = await find(search);
        // Nothing matched (e.g. "haircut" vs category "Hair"): return the whole list so the model needn't search again
        const unmatched = !!search && rows.length === 0;
        if (unmatched) rows = await find();
        return {
          ...(unmatched ? { note: `No service matched "${search}". Here is the full list.` } : {}),
          services: rows.map((s) => ({
            service_id: s.id,
            name: s.name,
            category: s.category,
            description: s.description,
            price_kobo: s.priceKobo,
            price: formatNaira(s.priceKobo),
            duration_minutes: s.durationMinutes,
            staff: s.resourceServices.filter((r) => r.resource.isActive).map((r) => ({ staff_id: r.resource.id, name: r.resource.name })),
          })),
        };
      },
    };
  }

  private listRoomTypes(): ToolDef {
    return {
      name: 'list_room_types',
      description: 'List room types with description, max guests, nightly price range and room_type_id. Call before quoting any price.',
      schema: z.object({}),
      run: async (_a, ctx) => {
        const rows = await this.prisma.db.resource.findMany({
          where: { type: 'room_category', isActive: true },
          include: { ratePlans: true },
          orderBy: { name: 'asc' },
        });
        const today = localDate(new Date(), ctx.tenant.timezone);
        return {
          room_types: rows.map((r) => {
            const prices = r.ratePlans
              .filter((p) => !p.validTo || p.validTo.toISOString().slice(0, 10) >= today)
              .map((p) => p.nightlyPriceKobo);
            const min = prices.length ? Math.min(...prices) : null;
            const max = prices.length ? Math.max(...prices) : null;
            return {
              room_type_id: r.id,
              name: r.name,
              description: r.description,
              max_guests: r.capacity,
              nightly_from_kobo: min,
              nightly_to_kobo: max,
              nightly_price: min === null ? 'price not set' : min === max ? formatNaira(min) : `${formatNaira(min)}–${formatNaira(max!)}`,
              note: 'Exact total depends on dates (weekend/seasonal rates) — use check_availability.',
            };
          }),
        };
      },
    };
  }

  private checkSlots(): ToolDef {
    return {
      name: 'check_availability',
      description: 'Find free appointment times for a service on a date. Returns up to 6 slots with starts_at and staff_id to use in create_booking. Never guess times.',
      schema: z.object({ service_id: z.string().uuid(), date: isoDate, staff_id: z.string().uuid().optional() }),
      run: async ({ service_id, date, staff_id }) => {
        const r = await this.availability.slots(service_id, date, staff_id, 6);
        const slots = r.slots.map((s) => ({ starts_at: s.startsAt, time: s.label, staff_id: s.resourceId, staff: s.resourceName, price: s.price, price_kobo: s.priceKobo }));
        const result = {
          service: r.service.name,
          date,
          slots,
          ...(slots.length ? {} : { note: 'No free times that day. Offer another date.' }),
        };
        return {
          __outcome: {
            result,
            slots: r.slots.map((s) => ({ startsAt: s.startsAt, resourceId: s.resourceId, label: s.label, resourceName: s.resourceName })),
          },
        };
      },
    };
  }

  private checkRooms(): ToolDef {
    return {
      name: 'check_availability',
      description: 'Check rooms left and the exact total price for a stay. Check-out day is not a night. Never guess.',
      schema: z.object({
        room_type_id: z.string().uuid().optional(),
        check_in: isoDate,
        check_out: isoDate,
        guests: z.number().int().min(1).max(20).default(1),
        rooms: z.number().int().min(1).max(10).default(1),
      }),
      run: async (a) => {
        const rooms = await this.availability.rooms({ roomTypeId: a.room_type_id, checkIn: a.check_in, checkOut: a.check_out, guests: a.guests, units: a.rooms });
        return {
          check_in: a.check_in,
          check_out: a.check_out,
          nights: rooms[0]?.nights ?? 0,
          options: rooms.map((r) => ({
            room_type_id: r.roomTypeId,
            name: r.name,
            available: r.available,
            rooms_left: r.roomsLeft,
            total_kobo: r.totalKobo,
            total: r.total,
            reason: r.reason,
          })),
        };
      },
    };
  }

  private async rememberName(ctx: ToolContext, name?: string) {
    if (!name || !ctx.customerId) return;
    await this.prisma.db.customer.updateMany({ where: { id: ctx.customerId, name: null }, data: { name } });
  }

  private createSlot(): ToolDef {
    return {
      name: 'create_booking',
      description:
        'Book an appointment. Only after repeating back service, date, time and price and getting a clear YES. Use starts_at and staff_id exactly as returned by check_availability.',
      mutating: true,
      schema: z.object({
        service_id: z.string().uuid(),
        starts_at: z.string().datetime({ offset: true }),
        staff_id: z.string().uuid().optional(),
        customer_name: z.string().min(1).max(120),
        notes: z.string().max(500).optional(),
      }),
      run: async (a, ctx) => {
        await this.rememberName(ctx, a.customer_name);
        const r = await this.bookings.create({
          customerId: ctx.customerId!,
          target: { kind: 'slot', serviceId: a.service_id, startsAt: a.starts_at, resourceId: a.staff_id },
          source: 'whatsapp',
          notes: a.notes,
        });
        return { ...this.bookings.toSummary(r.booking, ctx.tenant.timezone), note: 'Confirmation with a manage link has been sent to the customer.' };
      },
    };
  }

  private createStay(): ToolDef {
    return {
      name: 'create_booking',
      description: 'Book a stay. Only after repeating back room type, dates, guests and total price and getting a clear YES.',
      mutating: true,
      schema: z.object({
        room_type_id: z.string().uuid(),
        check_in: isoDate,
        check_out: isoDate,
        guests: z.number().int().min(1).max(20).default(1),
        rooms: z.number().int().min(1).max(10).default(1),
        customer_name: z.string().min(1).max(120),
        notes: z.string().max(500).optional(),
      }),
      run: async (a, ctx) => {
        await this.rememberName(ctx, a.customer_name);
        const r = await this.bookings.create({
          customerId: ctx.customerId!,
          target: { kind: 'stay', roomTypeId: a.room_type_id, checkIn: a.check_in, checkOut: a.check_out, guests: a.guests, units: a.rooms },
          source: 'whatsapp',
          notes: a.notes,
        });
        return { ...this.bookings.toSummary(r.booking, ctx.tenant.timezone), note: 'Confirmation with a manage link has been sent to the customer.' };
      },
    };
  }

  private async ownBooking(ref: string, ctx: ToolContext) {
    const b = await this.prisma.db.booking.findFirst({ where: { refCode: ref.trim().toUpperCase(), customerId: ctx.customerId! } });
    if (!b) throw new AppError(404, 'NOT_FOUND', `No booking ${ref} for this customer`);
    return b;
  }

  private myBookings(): ToolDef {
    return {
      name: 'get_my_bookings',
      description: "This customer's upcoming bookings.",
      schema: z.object({}),
      run: async (_a, ctx) => {
        if (!ctx.customerId) return { bookings: [] };
        const rows = await this.bookings.upcomingForCustomer(ctx.customerId);
        return { bookings: rows.map((b) => this.bookings.toSummary(b, ctx.tenant.timezone)) };
      },
    };
  }

  private cancelBooking(): ToolDef {
    return {
      name: 'cancel_booking',
      description: 'Cancel one of this customer’s bookings by its reference. Mention the cancellation policy first.',
      mutating: true,
      schema: z.object({ booking_ref: z.string().min(4).max(12), reason: z.string().max(300).optional() }),
      run: async (a, ctx) => {
        const b = await this.ownBooking(a.booking_ref, ctx);
        const r = await this.bookings.cancel(b.id, a.reason ?? 'cancelled by customer on WhatsApp', { notify: false });
        return { booking_ref: r.booking.refCode, status: r.booking.status, cancellation_policy: r.policy };
      },
    };
  }

  private rescheduleSlot(): ToolDef {
    return {
      name: 'reschedule_booking',
      description: 'Move a booking to a new time from check_availability. Confirm the new time with the customer first.',
      mutating: true,
      schema: z.object({
        booking_ref: z.string().min(4).max(12),
        service_id: z.string().uuid().optional(),
        starts_at: z.string().datetime({ offset: true }),
        staff_id: z.string().uuid().optional(),
      }),
      run: async (a, ctx) => {
        const b = await this.ownBooking(a.booking_ref, ctx);
        if (!b.serviceId && !a.service_id) throw new AppError(400, 'VALIDATION_FAILED', 'service_id required');
        const r = await this.bookings.reschedule(b.id, { kind: 'slot', serviceId: a.service_id ?? b.serviceId!, startsAt: a.starts_at, resourceId: a.staff_id }, 'whatsapp');
        return { previous_ref: r.previous, ...this.bookings.toSummary(r.booking, ctx.tenant.timezone) };
      },
    };
  }

  private rescheduleStay(): ToolDef {
    return {
      name: 'reschedule_booking',
      description: 'Change the dates of a stay. Check availability and confirm the new total first.',
      mutating: true,
      schema: z.object({
        booking_ref: z.string().min(4).max(12),
        check_in: isoDate,
        check_out: isoDate,
        room_type_id: z.string().uuid().optional(),
        guests: z.number().int().min(1).max(20).optional(),
      }),
      run: async (a, ctx) => {
        const b = await this.ownBooking(a.booking_ref, ctx);
        const r = await this.bookings.reschedule(
          b.id,
          { kind: 'stay', roomTypeId: a.room_type_id ?? b.resourceId, checkIn: a.check_in, checkOut: a.check_out, guests: a.guests ?? b.guests ?? 1, units: b.units },
          'whatsapp',
        );
        return { previous_ref: r.previous, ...this.bookings.toSummary(r.booking, ctx.tenant.timezone) };
      },
    };
  }

  private joinQueue(): ToolDef {
    return {
      name: 'join_queue',
      description: 'Add the customer to today’s walk-in queue. Returns ticket number, people ahead and estimated wait (always say it is an estimate).',
      mutating: true,
      schema: z.object({ name: z.string().min(1).max(120), service_id: z.string().uuid().optional() }),
      run: async (a, ctx) => {
        await this.rememberName(ctx, a.name);
        const r = await this.queue.join({ customerId: ctx.customerId!, serviceId: a.service_id, channel: 'whatsapp' });
        return { ticket_no: r.ticket.ticketNo, people_ahead: r.status.peopleAhead, estimated_wait: r.status.wait.text, live_status_link: r.statusUrl };
      },
    };
  }

  private queueStatus(): ToolDef {
    return {
      name: 'get_queue_status',
      description: "The customer's place in today's queue and estimated wait.",
      schema: z.object({}),
      run: async (_a, ctx) => {
        if (!ctx.customerId) return { in_queue: false };
        const s = await this.queue.activeForCustomer(ctx.customerId);
        if (!s) return { in_queue: false };
        return { in_queue: true, ticket_no: s.ticketNo, status: s.status, people_ahead: s.peopleAhead, estimated_wait: s.wait.text };
      },
    };
  }

  private captureLead(): ToolDef {
    return {
      name: 'capture_lead',
      description: 'Save an enquiry for the team to follow up (quotes, consultations, anything that cannot be booked directly).',
      mutating: true,
      schema: z.object({ name: z.string().min(1).max(120), need: z.string().min(3).max(1000), preferred_time: z.string().max(120).optional() }),
      run: async (a, ctx) => {
        await this.rememberName(ctx, a.name);
        const lead = await this.prisma.db.lead.create({
          data: { customerId: ctx.customerId!, name: a.name, need: a.need, preferredTime: a.preferred_time } as Prisma.LeadUncheckedCreateInput,
        });
        await this.notifications.alertOwner(`New enquiry from ${a.name}: ${a.need.slice(0, 100)}${a.preferred_time ? ` (prefers ${a.preferred_time})` : ''}`);
        return { saved: true, lead_id: lead.id, note: 'Tell the customer the team will get back to them.' };
      },
    };
  }

  private escalate(): ToolDef {
    return {
      name: 'escalate_to_human',
      description:
        'Hand the chat to a human now: complaints, refunds, angry customers, medical emergencies, a request for a person, or anything you cannot answer from tool results.',
      schema: z.object({ reason: z.string().min(2).max(300) }),
      run: async ({ reason }, ctx) => {
        if (ctx.preview || !ctx.conversationId) return { __outcome: { result: { escalated: true, preview: true }, escalated: true } };
        await this.handoff.toHuman(ctx.conversationId, reason);
        return { __outcome: { result: { escalated: true }, escalated: true } };
      },
    };
  }
}

export { SLOT_VERTICALS };
