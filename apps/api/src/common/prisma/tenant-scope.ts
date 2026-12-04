import { Prisma } from '@prisma/client';
import { TenantContext } from '../tenant/tenant-context';

/**
 * Tenant-owned models: every query on these is forced into the current tenant (§5, layer 2).
 * Keep in sync with schema.prisma — the spec test fails if a model with a required
 * `tenantId` field is missing from this list.
 */
export const TENANT_MODELS = new Set<Prisma.ModelName>([
  'TenantSettings',
  'TenantIntegrations',
  'WaTemplate',
  'Membership',
  'Invite',
  'Resource',
  'Service',
  'ResourceService',
  'RatePlan',
  'AvailabilityRule',
  'Blackout',
  'KbArticle',
  'Customer',
  'Conversation',
  'Message',
  'Booking',
  'RoomNight',
  'QueueTicket',
  'Notification',
  'Lead',
]);

const WHERE_OPS = new Set([
  'findUnique',
  'findUniqueOrThrow',
  'findFirst',
  'findFirstOrThrow',
  'findMany',
  'count',
  'aggregate',
  'groupBy',
  'update',
  'updateMany',
  'updateManyAndReturn',
  'delete',
  'deleteMany',
]);
const CREATE_OPS = new Set(['create']);
const CREATE_MANY_OPS = new Set(['createMany', 'createManyAndReturn']);

export class TenantScopeError extends Error {}

function stampData(data: Record<string, unknown>, tenantId: string, model: string) {
  if (data.tenantId !== undefined && data.tenantId !== tenantId) {
    throw new TenantScopeError(`Refusing to write ${model} for another tenant`);
  }
  if ('tenant' in data) {
    throw new TenantScopeError(`Use tenantId-less unchecked input for ${model}; the tenant is set automatically`);
  }
  return { ...data, tenantId };
}

/**
 * Pure function: returns new args with tenant scoping applied. Exported for unit tests.
 * Note: only top-level where/data are scoped — nested relation writes and raw SQL are not.
 * Always write tenant-owned rows through their own model delegate.
 */
export function scopeArgs(model: string, operation: string, args: any, tenantId: string): any {
  const next = { ...(args ?? {}) };

  if (WHERE_OPS.has(operation)) {
    // Spread then override: a caller can never widen the query to another tenant.
    next.where = { ...(next.where ?? {}), tenantId };
  } else if (CREATE_OPS.has(operation)) {
    next.data = stampData(next.data ?? {}, tenantId, model);
  } else if (CREATE_MANY_OPS.has(operation)) {
    const rows = Array.isArray(next.data) ? next.data : [next.data];
    next.data = rows.map((r: Record<string, unknown>) => stampData(r, tenantId, model));
  } else if (operation === 'upsert') {
    next.where = { ...(next.where ?? {}), tenantId };
    next.create = stampData(next.create ?? {}, tenantId, model);
  }
  return next;
}

/** Prisma client extension that applies scopeArgs to every tenant-owned query. */
export const tenantScopeExtension = Prisma.defineExtension({
  name: 'tenant-scope',
  query: {
    $allModels: {
      async $allOperations({ model, operation, args, query }) {
        if (!TENANT_MODELS.has(model as Prisma.ModelName)) return query(args);
        const tenantId = TenantContext.tenantId();
        if (!tenantId) {
          throw new TenantScopeError(
            `${model}.${operation} called without a tenant in context. ` +
              'Use PrismaService.system for deliberate cross-tenant/system access.',
          );
        }
        return query(scopeArgs(model, operation, args, tenantId));
      },
    },
  },
});
