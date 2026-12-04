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
import { AccessStatusService } from './access-status.service';

/**
 * Access-token claims (§5): sub = user id, tid = active tenant, role in that tenant,
 * pa = platform admin, sup = P3 Hub support session (short-lived, no refresh token).
 */
export interface AccessClaims {
  sub: string;
  tid?: string;
  role?: Role;
  pa?: boolean;
  sup?: boolean;
}

export const PERMISSIONS_KEY = 'permissions';
/** @RequirePermissions('manageCatalog') on a route or controller. */
export const RequirePermissions = (...perms: Permission[]) => SetMetadata(PERMISSIONS_KEY, perms);

export const PLATFORM_ADMIN_KEY = 'platformAdmin';
export const RequirePlatformAdmin = () => SetMetadata(PLATFORM_ADMIN_KEY, true);

/**
 * Verifies the bearer JWT, then re-checks live account state (suspension, disabled user,
 * membership and role, platform-admin flag) through AccessStatusService, and fills TenantContext.
 */
@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly access: AccessStatusService,
  ) {}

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
    claims = await this.access.resolve(claims);
    req.user = claims;
    TenantContext.set({ userId: claims.sub, tenantId: claims.tid, role: claims.role, isPlatformAdmin: !!claims.pa, isSupportSession: !!claims.sup });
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
      // A support-session token is scoped to one business: it can't reach platform routes
      if (!store?.isPlatformAdmin || store.isSupportSession) throw new ForbiddenException();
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
