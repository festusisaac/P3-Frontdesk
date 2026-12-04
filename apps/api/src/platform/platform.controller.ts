import { applyDecorators, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import {
  planSchema,
  platformAdminCreateSchema,
  platformAuditQuery,
  platformCreateTenantSchema,
  platformDeleteTenantSchema,
  platformFailedNotificationsQuery,
  platformInviteSchema,
  platformSuspendSchema,
  platformSupportSessionSchema,
  platformTenantsQuery,
  platformTenantUpdateSchema,
  platformUsersQuery,
  templateSubmitSchema,
  updatePlanSchema,
  usageHistoryQuery,
  usageQuery,
  whatsappIntegrationSchema,
} from '@p3/shared';
import { JwtAuthGuard, PermissionsGuard, RequirePlatformAdmin } from '../common/auth/auth.guards';
import { ZodPipe } from '../common/http';
import { PlatformService } from './platform.service';

/** /api/platform/<path>: P3 Hub super-admins only (§5). Every change is audited in PlatformService. */
function PlatformApi(path: string) {
  return applyDecorators(
    Controller(path ? `platform/${path}` : 'platform'),
    UseGuards(JwtAuthGuard, PermissionsGuard),
    RequirePlatformAdmin(),
    ApiBearerAuth(),
    ApiTags(`platform${path ? `:${path}` : ''}`),
  );
}

const reasonSchema = z.object({ reason: z.string().trim().min(3).max(500) });

@PlatformApi('')
export class PlatformOverviewController {
  constructor(private readonly platform: PlatformService) {}

  @Get('overview')
  overview() {
    return this.platform.overview();
  }

  @Get('usage')
  usage(@Query(new ZodPipe(usageQuery)) q: z.infer<typeof usageQuery>) {
    return this.platform.usageAll(q.month);
  }

  /** §16: who pays Meta for each business, and any problems */
  @Get('billing')
  billing() {
    return this.platform.billingOverview();
  }

  @Get('audit-logs')
  auditLogs(@Query(new ZodPipe(platformAuditQuery)) q: z.infer<typeof platformAuditQuery>) {
    return this.platform.auditLogs(q);
  }
}

@PlatformApi('tenants')
export class PlatformTenantsController {
  constructor(private readonly platform: PlatformService) {}

  @Get()
  list(@Query(new ZodPipe(platformTenantsQuery)) q: z.infer<typeof platformTenantsQuery>) {
    return this.platform.listTenants(q);
  }

  @Post()
  create(@Body(new ZodPipe(platformCreateTenantSchema)) body: z.infer<typeof platformCreateTenantSchema>) {
    return this.platform.createTenant(body);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.getTenant(id);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(platformTenantUpdateSchema)) body: z.infer<typeof platformTenantUpdateSchema>) {
    return this.platform.updateTenant(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(platformDeleteTenantSchema)) body: z.infer<typeof platformDeleteTenantSchema>) {
    return this.platform.deleteTenant(id, body.confirmSlug);
  }

  @Post(':id/suspend')
  @HttpCode(200)
  suspend(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(platformSuspendSchema)) body: z.infer<typeof platformSuspendSchema>) {
    return this.platform.suspend(id, body.reason);
  }

  @Post(':id/reactivate')
  @HttpCode(200)
  reactivate(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.reactivate(id);
  }

  @Get(':id/usage')
  usage(@Param('id', ParseUUIDPipe) id: string, @Query(new ZodPipe(usageHistoryQuery)) q: z.infer<typeof usageHistoryQuery>) {
    return this.platform.usageTenant(id, q.months);
  }

  @Post(':id/support-session')
  supportSession(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(platformSupportSessionSchema)) body: z.infer<typeof platformSupportSessionSchema>) {
    return this.platform.supportSession(id, body.reason);
  }

  @Put(':id/integrations/whatsapp')
  connectWhatsApp(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(whatsappIntegrationSchema)) body: z.infer<typeof whatsappIntegrationSchema>) {
    return this.platform.connectWhatsApp(id, body);
  }

  @Get(':id/integrations/whatsapp/templates')
  templates(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.whatsappTemplates(id, 'list');
  }

  @Post(':id/integrations/whatsapp/templates/sync')
  @HttpCode(200)
  syncTemplates(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.whatsappTemplates(id, 'sync');
  }

  @Post(':id/integrations/whatsapp/templates/submit')
  @HttpCode(200)
  submitTemplates(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(templateSubmitSchema)) body: z.infer<typeof templateSubmitSchema>) {
    return this.platform.whatsappTemplates(id, 'submit', body.resubmit);
  }

  @Post(':id/integrations/whatsapp/billing')
  @HttpCode(200)
  retryBilling(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.retryBilling(id);
  }

  @Delete(':id/integrations/whatsapp')
  disconnectWhatsApp(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.disconnectWhatsApp(id);
  }

  @Post(':id/invites')
  invite(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(platformInviteSchema)) body: z.infer<typeof platformInviteSchema>) {
    return this.platform.invite(id, body);
  }

  @Delete(':id/invites/:inviteId')
  @HttpCode(204)
  revokeInvite(@Param('id', ParseUUIDPipe) id: string, @Param('inviteId', ParseUUIDPipe) inviteId: string) {
    return this.platform.revokeInvite(id, inviteId);
  }

  @Delete(':id/members/:membershipId')
  @HttpCode(204)
  removeMember(@Param('id', ParseUUIDPipe) id: string, @Param('membershipId', ParseUUIDPipe) membershipId: string) {
    return this.platform.removeMember(id, membershipId);
  }
}

@PlatformApi('plans')
export class PlatformPlansController {
  constructor(private readonly platform: PlatformService) {}

  @Get()
  list() {
    return this.platform.listPlans();
  }

  @Post()
  create(@Body(new ZodPipe(planSchema)) body: z.infer<typeof planSchema>) {
    return this.platform.createPlan(body);
  }

  @Patch(':code')
  update(@Param('code') code: string, @Body(new ZodPipe(updatePlanSchema)) body: z.infer<typeof updatePlanSchema>) {
    return this.platform.updatePlan(code, body);
  }

  @Delete(':code')
  remove(@Param('code') code: string) {
    return this.platform.deletePlan(code);
  }
}

@PlatformApi('admins')
export class PlatformAdminsController {
  constructor(private readonly platform: PlatformService) {}

  @Get()
  list() {
    return this.platform.listAdmins();
  }

  @Post()
  add(@Body(new ZodPipe(platformAdminCreateSchema)) body: z.infer<typeof platformAdminCreateSchema>) {
    return this.platform.addAdmin(body);
  }

  @Delete(':userId')
  @HttpCode(204)
  remove(@Param('userId', ParseUUIDPipe) userId: string) {
    return this.platform.removeAdmin(userId);
  }
}

@PlatformApi('users')
export class PlatformUsersController {
  constructor(private readonly platform: PlatformService) {}

  @Get()
  list(@Query(new ZodPipe(platformUsersQuery)) q: z.infer<typeof platformUsersQuery>) {
    return this.platform.listUsers(q);
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.getUser(id);
  }

  @Post(':id/disable')
  @HttpCode(200)
  disable(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(reasonSchema)) body: z.infer<typeof reasonSchema>) {
    return this.platform.disableUser(id, body.reason);
  }

  @Post(':id/enable')
  @HttpCode(200)
  enable(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.enableUser(id);
  }

  @Post(':id/revoke-sessions')
  @HttpCode(200)
  revokeSessions(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.revokeSessions(id);
  }
}

@PlatformApi('ops')
export class PlatformOpsController {
  constructor(private readonly platform: PlatformService) {}

  @Get('queues')
  queues() {
    return this.platform.queueCounts();
  }

  @Get('queues/:name/failed')
  failedJobs(@Param('name') name: string, @Query('limit') limit?: string) {
    return this.platform.failedJobs(name, Number(limit) || 50);
  }

  @Post('queues/:name/retry-failed')
  @HttpCode(200)
  retryFailed(@Param('name') name: string) {
    return this.platform.retryFailedJobs(name);
  }

  @Get('notifications/failed')
  failedNotifications(@Query(new ZodPipe(platformFailedNotificationsQuery)) q: z.infer<typeof platformFailedNotificationsQuery>) {
    return this.platform.failedNotifications(q);
  }

  @Post('notifications/:id/retry')
  @HttpCode(200)
  retryNotification(@Param('id', ParseUUIDPipe) id: string) {
    return this.platform.retryNotification(id);
  }
}

export const PLATFORM_CONTROLLERS = [
  PlatformOverviewController,
  PlatformTenantsController,
  PlatformPlansController,
  PlatformAdminsController,
  PlatformUsersController,
  PlatformOpsController,
];
