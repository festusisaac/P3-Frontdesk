import { Body, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import {
  deleteTenantSchema,
  inviteSchema,
  updateMemberSchema,
  updateTenantSchema,
  whatsappIntegrationSchema,
} from '@p3/shared';
import { RequirePermissions } from '../common/auth/auth.guards';
import { AdminController, ZodPipe } from '../common/http';
import { TenantsService } from './tenants.service';

@AdminController('tenant')
export class TenantController {
  constructor(private readonly tenants: TenantsService) {}

  @Get()
  get() {
    return this.tenants.get();
  }

  @Patch()
  @RequirePermissions('manageCatalog')
  update(@Body(new ZodPipe(updateTenantSchema)) body: any) {
    return this.tenants.update(body);
  }

  @Delete()
  @HttpCode(204)
  @RequirePermissions('deleteTenant')
  remove(@Body(new ZodPipe(deleteTenantSchema)) body: { confirmSlug: string }) {
    return this.tenants.remove(body.confirmSlug);
  }
}

@AdminController('integrations')
export class IntegrationsController {
  constructor(private readonly tenants: TenantsService) {}

  @Put('whatsapp')
  @RequirePermissions('manageIntegrations')
  saveWhatsApp(@Body(new ZodPipe(whatsappIntegrationSchema)) body: any) {
    return this.tenants.saveWhatsApp(body);
  }
}

@AdminController('team')
export class TeamController {
  constructor(private readonly tenants: TenantsService) {}

  @Get()
  list() {
    return this.tenants.team();
  }

  @Post()
  @RequirePermissions('inviteUsers')
  invite(@Body(new ZodPipe(inviteSchema)) body: any) {
    return this.tenants.invite(body);
  }

  /** Role changes (owner) or on-duty toggle (self, or manager+) */
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateMemberSchema)) body: any) {
    return this.tenants.updateMember(id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('inviteUsers')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenants.removeMember(id);
  }

  @Delete('invites/:id')
  @HttpCode(204)
  @RequirePermissions('inviteUsers')
  revokeInvite(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenants.revokeInvite(id);
  }
}
