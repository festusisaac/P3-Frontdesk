import { Body, Controller, Get, HttpCode, Post, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { acceptInviteSchema, loginSchema, registerSchema, switchTenantSchema } from '@p3/shared';
import { JwtAuthGuard, type AccessClaims } from '../common/auth/auth.guards';
import { CurrentUser, ZodPipe } from '../common/http';
import { AppConfig } from '../config/app-config';
import { AuthResult, AuthService } from './auth.service';

const COOKIE = 'p3_rt';
const COOKIE_PATH = '/api/auth';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly cfg: AppConfig,
  ) {}

  private meta(req: Request) {
    return { userAgent: req.headers['user-agent'], ip: req.ip };
  }

  /** Sets the refresh cookie and returns the public part of the session. */
  private send(res: Response, r: AuthResult) {
    res.cookie(COOKIE, r.refreshToken, {
      httpOnly: true,
      secure: this.cfg.isProd,
      sameSite: 'lax',
      path: COOKIE_PATH,
      expires: r.refreshExpiresAt,
    });
    return { accessToken: r.accessToken, user: r.user, tenant: r.tenant, memberships: r.memberships };
  }

  @Post('register')
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async register(@Body(new ZodPipe(registerSchema)) body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.send(res, await this.auth.register(body, this.meta(req)));
  }

  /** §13: login 5/min per IP */
  @Post('login')
  @HttpCode(200)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async login(@Body(new ZodPipe(loginSchema)) body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.send(res, await this.auth.login(body.email, body.password, this.meta(req)));
  }

  @Post('refresh')
  @HttpCode(200)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async refresh(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.send(res, await this.auth.refresh(req.cookies?.[COOKIE], this.meta(req)));
  }

  @Post('logout')
  @HttpCode(204)
  async logout(@Req() req: Request, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(req.cookies?.[COOKIE]);
    res.clearCookie(COOKIE, { path: COOKIE_PATH });
  }

  @Post('switch-tenant')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  async switchTenant(
    @CurrentUser() user: AccessClaims,
    @Body(new ZodPipe(switchTenantSchema)) body: { tenantId: string },
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    return this.send(res, await this.auth.switchTenant(user, body.tenantId, req.cookies?.[COOKIE], this.meta(req)));
  }

  @Post('invite/accept')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  async acceptInvite(@Body(new ZodPipe(acceptInviteSchema)) body: any, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    return this.send(res, await this.auth.acceptInvite(body.token, body.password, body.name, this.meta(req)));
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  me(@CurrentUser() user: AccessClaims) {
    return this.auth.me(user.sub, user.tid);
  }
}
