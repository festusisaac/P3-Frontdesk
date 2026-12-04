import {
  applyDecorators,
  Controller,
  createParamDecorator,
  ExecutionContext,
  Injectable,
  PipeTransform,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { ZodTypeAny, z } from 'zod';
import { JwtAuthGuard, PermissionsGuard, type AccessClaims } from './auth/auth.guards';
import { TenantContext } from './tenant/tenant-context';

/** `@Body(new ZodPipe(schema))` — validates and returns the parsed value. ZodError → 400 via the filter. */
@Injectable()
export class ZodPipe<S extends ZodTypeAny> implements PipeTransform<unknown, z.infer<S>> {
  constructor(private readonly schema: S) {}
  transform(value: unknown): z.infer<S> {
    return this.schema.parse(value ?? {});
  }
}

/** Admin API controller: /api/admin/<path>, JWT required, tenant from the token (§5). */
export function AdminController(path: string) {
  return applyDecorators(
    Controller(`admin/${path}`),
    UseGuards(JwtAuthGuard, PermissionsGuard),
    ApiBearerAuth(),
    ApiTags(`admin:${path || 'tenant'}`),
  );
}

/** The authenticated user's claims. */
export const CurrentUser = createParamDecorator(
  (_: unknown, ctx: ExecutionContext): AccessClaims => ctx.switchToHttp().getRequest().user,
);

/** Current tenant id from the context (set by guards). */
export const TenantId = createParamDecorator((): string => TenantContext.requireTenantId());

/** Cursor pagination over id-ordered results (§12): fetch limit+1, return nextCursor. */
export function paginate<T extends { id: string }>(rows: T[], limit: number) {
  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  return { items, nextCursor: hasMore ? items[items.length - 1]!.id : null };
}

export function cursorArgs(cursor: string | undefined, limit: number) {
  return { take: limit + 1, ...(cursor ? { cursor: { id: cursor }, skip: 1 } : {}) };
}
