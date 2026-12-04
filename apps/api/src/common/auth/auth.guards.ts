import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { Permission, Role, ROLE_PERMISSIONS } from '@p3/shared';
import { TenantContext } from '../tenant/tenant-context';

/** Access-token claims (§5): sub = user id, tid = active tenant, role in that tenant, pa = platform admin. */
export interface AccessClaims {
  sub: string;
  tid?: string;
  role?: Role;
  pa?: boolean;
}

export const PERMISSIONS_KEY = 'permissions';
/** @RequirePermissions('manageCatalog') on a route or controller. */
export const RequirePermissions = (...perms: Permission[]) => SetMetadata(PERMISSIONS_KEY, perms);

export const PLATFORM_ADMIN_KEY = 'platformAdmin';
export const RequirePlatformAdmin = () => SetMetadata(PLATFORM_ADMIN_KEY, true);

/**
 * Verifies the bearer JWT and fills TenantContext for admin routes.
 * Membership is re-checked when the token is issued (login / switch-tenant); the
 * short 15-minute access TTL bounds how long a removed member keeps access.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const req = ctx.switchToHttp().getRequest<Request & { user?: AccessClaims }>();
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException('Missing bearer token');
    let claims: AccessClaims;
    try {
      claims = await this.jwt.verifyAsync<AccessClaims>(header.slice(7));
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
    req.user = claims;
    TenantContext.set({ userId: claims.sub, tenantId: claims.tid, role: claims.role, isPlatformAdmin: !!claims.pa });
    return true;
  }
}

/** Enforces the role → permission matrix. Use after JwtAuthGuard. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    const store = TenantContext.get();
    const needsPlatform = this.reflector.getAllAndOverride<boolean>(PLATFORM_ADMIN_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (needsPlatform) {
      if (!store?.isPlatformAdmin) throw new ForbiddenException();
      return true;
    }
    const required = this.reflector.getAllAndOverride<Permission[]>(PERMISSIONS_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!store?.tenantId || !store.role) throw new ForbiddenException('Select a business first');
    if (!required?.length) return true;
    const granted = ROLE_PERMISSIONS[store.role];
    if (!required.every((p) => granted.includes(p))) throw new ForbiddenException();
    return true;
  }
}
