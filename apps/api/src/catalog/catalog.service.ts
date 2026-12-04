import { Injectable } from '@nestjs/common';
import { Prisma, ResourceType, Vertical } from '@prisma/client';
import { z } from 'zod';
import {
  blackoutSchema,
  hoursSchema,
  ratePlanSchema,
  resourceSchema,
  serviceSchema,
  updateRatePlanSchema,
  updateResourceSchema,
  updateServiceSchema,
} from '@p3/shared';
import { AuditService } from '../common/audit.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { dateOnly, hhmmToMinutes } from '../common/time';

/** Which resource types each vertical uses (§1). */
const ALLOWED_TYPES: Record<Vertical, ResourceType[]> = {
  hotel: ['room_category'],
  salon: ['staff', 'chair'],
  clinic: ['consult_slot', 'staff'],
  general_sme: ['staff', 'consult_slot'],
};

const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);

/** Services, resources, hours, blackouts and rate plans — all tenant-scoped through prisma.db. */
@Injectable()
export class CatalogService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private async vertical(): Promise<Vertical> {
    const t = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: TenantContext.requireTenantId() } });
    return t.vertical;
  }

  // ── Services ──
  listServices(includeInactive = true) {
    return this.prisma.db.service.findMany({
      where: includeInactive ? {} : { isActive: true },
      orderBy: [{ category: 'asc' }, { name: 'asc' }],
      include: { resourceServices: { select: { resourceId: true } } },
    });
  }

  async getService(id: string) {
    const s = await this.prisma.db.service.findUnique({ where: { id }, include: { resourceServices: { select: { resourceId: true } } } });
    if (!s) throw notFound('Service');
    return s;
  }

  async createService(input: z.infer<typeof serviceSchema>) {
    if ((await this.vertical()) === 'hotel') throw new AppError(400, 'WRONG_VERTICAL', 'Hotels sell room types, not services');
    const s = await this.prisma.db.service.create({ data: input as Prisma.ServiceUncheckedCreateInput });
    await this.audit.log('catalog.service.create', 'service', s.id, input);
    return s;
  }

  async updateService(id: string, input: z.infer<typeof updateServiceSchema>) {
    await this.getService(id);
    const s = await this.prisma.db.service.update({ where: { id }, data: input });
    await this.audit.log('catalog.service.update', 'service', id, input);
    return s;
  }

  /** Hard delete when unused, otherwise deactivate so booking history stays intact. */
  async deleteService(id: string) {
    await this.getService(id);
    const used = await this.prisma.db.booking.count({ where: { serviceId: id } });
    if (used) await this.prisma.db.service.update({ where: { id }, data: { isActive: false } });
    else await this.prisma.db.service.delete({ where: { id } });
    await this.audit.log('catalog.service.delete', 'service', id, { deactivated: !!used });
    return { deleted: !used, deactivated: !!used };
  }

  // ── Resources (staff, chairs, consult slots, room categories) ──
  listResources(type?: ResourceType) {
    return this.prisma.db.resource.findMany({
      where: type ? { type } : {},
      orderBy: [{ type: 'asc' }, { name: 'asc' }],
      include: { resourceServices: { select: { serviceId: true } }, ratePlans: true, availabilityRules: true },
    });
  }

  async getResource(id: string) {
    const r = await this.prisma.db.resource.findUnique({
      where: { id },
      include: { resourceServices: { select: { serviceId: true } }, ratePlans: true, availabilityRules: true },
    });
    if (!r) throw notFound('Resource');
    return r;
  }

  private async assertServices(ids: string[]) {
    if (!ids.length) return;
    const found = await this.prisma.db.service.count({ where: { id: { in: ids } } });
    if (found !== new Set(ids).size) throw new AppError(400, 'VALIDATION_FAILED', 'Unknown service id');
  }

  private async setServices(resourceId: string, serviceIds: string[]) {
    await this.assertServices(serviceIds);
    await this.prisma.db.resourceService.deleteMany({ where: { resourceId } });
    if (serviceIds.length) {
      await this.prisma.db.resourceService.createMany({
        data: [...new Set(serviceIds)].map((serviceId) => ({ resourceId, serviceId })) as Prisma.ResourceServiceCreateManyInput[],
      });
    }
  }

  async createResource(input: z.infer<typeof resourceSchema>) {
    const vertical = await this.vertical();
    if (!ALLOWED_TYPES[vertical].includes(input.type)) {
      throw new AppError(400, 'WRONG_VERTICAL', `A ${vertical} uses: ${ALLOWED_TYPES[vertical].join(', ')}`);
    }
    if (input.type === 'room_category' && !input.totalUnits) {
      throw new AppError(400, 'VALIDATION_FAILED', 'Room categories need totalUnits (how many rooms exist)');
    }
    const { serviceIds, ...data } = input;
    const r = await this.prisma.db.resource.create({ data: data as unknown as Prisma.ResourceUncheckedCreateInput });
    if (serviceIds) await this.setServices(r.id, serviceIds);
    await this.audit.log('catalog.resource.create', 'resource', r.id, input);
    return this.getResource(r.id);
  }

  async updateResource(id: string, input: z.infer<typeof updateResourceSchema>) {
    const existing = await this.getResource(id);
    if (existing.type === 'room_category' && input.totalUnits !== undefined) {
      // Never drop capacity below what is already sold on a future night
      const peak = await this.prisma.db.roomNight.aggregate({
        where: { resourceId: id, date: { gte: dateOnly(new Date().toISOString().slice(0, 10)) } },
        _max: { unitsBooked: true },
      });
      if ((input.totalUnits ?? 0) < (peak._max.unitsBooked ?? 0)) {
        throw new AppError(409, 'CONFLICT', `${peak._max.unitsBooked} rooms are already booked on some future nights`);
      }
    }
    const { serviceIds, ...data } = input;
    await this.prisma.db.resource.update({ where: { id }, data });
    if (serviceIds) await this.setServices(id, serviceIds);
    await this.audit.log('catalog.resource.update', 'resource', id, input);
    return this.getResource(id);
  }

  async deleteResource(id: string) {
    await this.getResource(id);
    const used = await this.prisma.db.booking.count({ where: { resourceId: id } });
    if (used) await this.prisma.db.resource.update({ where: { id }, data: { isActive: false } });
    else await this.prisma.db.resource.delete({ where: { id } });
    await this.audit.log('catalog.resource.delete', 'resource', id, { deactivated: !!used });
    return { deleted: !used, deactivated: !!used };
  }

  // ── Working hours ──
  async getHours(resourceId: string) {
    await this.getResource(resourceId);
    return this.prisma.db.availabilityRule.findMany({ where: { resourceId }, orderBy: [{ weekday: 'asc' }, { startTime: 'asc' }] });
  }

  async putHours(resourceId: string, input: z.infer<typeof hoursSchema>) {
    await this.getResource(resourceId);
    for (const r of input.rules) {
      if (hhmmToMinutes(r.endTime) <= hhmmToMinutes(r.startTime)) {
        throw new AppError(400, 'VALIDATION_FAILED', `End time must be after start time (weekday ${r.weekday})`);
      }
    }
    await this.prisma.db.availabilityRule.deleteMany({ where: { resourceId } });
    if (input.rules.length) {
      await this.prisma.db.availabilityRule.createMany({
        data: input.rules.map((r) => ({ ...r, resourceId })) as Prisma.AvailabilityRuleCreateManyInput[],
      });
    }
    await this.audit.log('catalog.hours.put', 'resource', resourceId, input);
    return this.getHours(resourceId);
  }

  // ── Blackouts ──
  listBlackouts(from?: Date) {
    return this.prisma.db.blackout.findMany({
      where: from ? { endsAt: { gte: from } } : {},
      orderBy: { startsAt: 'asc' },
      include: { resource: { select: { id: true, name: true } } },
    });
  }

  async createBlackout(input: z.infer<typeof blackoutSchema>) {
    if (new Date(input.endsAt) <= new Date(input.startsAt)) throw new AppError(400, 'VALIDATION_FAILED', 'endsAt must be after startsAt');
    if (input.resourceId) await this.getResource(input.resourceId);
    const b = await this.prisma.db.blackout.create({
      data: { ...input, startsAt: new Date(input.startsAt), endsAt: new Date(input.endsAt) } as Prisma.BlackoutUncheckedCreateInput,
    });
    await this.audit.log('catalog.blackout.create', 'blackout', b.id, input);
    return b;
  }

  async deleteBlackout(id: string) {
    const r = await this.prisma.db.blackout.deleteMany({ where: { id } });
    if (!r.count) throw notFound('Blackout');
    await this.audit.log('catalog.blackout.delete', 'blackout', id);
  }

  // ── Rate plans (hotels) ──
  listRatePlans(resourceId?: string) {
    return this.prisma.db.ratePlan.findMany({ where: resourceId ? { resourceId } : {}, orderBy: [{ resourceId: 'asc' }, { priority: 'desc' }] });
  }

  private ratePlanData(input: Partial<z.infer<typeof ratePlanSchema>>) {
    return {
      ...input,
      validFrom: input.validFrom === undefined ? undefined : input.validFrom ? dateOnly(input.validFrom) : null,
      validTo: input.validTo === undefined ? undefined : input.validTo ? dateOnly(input.validTo) : null,
    };
  }

  async createRatePlan(input: z.infer<typeof ratePlanSchema>) {
    const room = await this.getResource(input.resourceId);
    if (room.type !== 'room_category') throw new AppError(400, 'VALIDATION_FAILED', 'Rate plans apply to room categories');
    const p = await this.prisma.db.ratePlan.create({ data: this.ratePlanData(input) as Prisma.RatePlanUncheckedCreateInput });
    await this.audit.log('catalog.rate_plan.create', 'rate_plan', p.id, input);
    return p;
  }

  async updateRatePlan(id: string, input: z.infer<typeof updateRatePlanSchema>) {
    const existing = await this.prisma.db.ratePlan.findUnique({ where: { id } });
    if (!existing) throw notFound('Rate plan');
    if (input.resourceId) await this.getResource(input.resourceId);
    const p = await this.prisma.db.ratePlan.update({ where: { id }, data: this.ratePlanData(input) });
    await this.audit.log('catalog.rate_plan.update', 'rate_plan', id, input);
    return p;
  }

  async deleteRatePlan(id: string) {
    const r = await this.prisma.db.ratePlan.deleteMany({ where: { id } });
    if (!r.count) throw notFound('Rate plan');
    await this.audit.log('catalog.rate_plan.delete', 'rate_plan', id);
  }
}
