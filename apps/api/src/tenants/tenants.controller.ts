import { Body, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put } from '@nestjs/common';
import {
  deleteTenantSchema,
  embeddedSignupSchema,
  inviteSchema,
  templateSubmitSchema,
  updateMemberSchema,
  updateTenantSchema,
  whatsappIntegrationSchema,
} from '@p3/shared';
import { RequirePermissions } from '../common/auth/auth.guards';
import { AdminController, ZodPipe } from '../common/http';
import { TenantsService } from './tenants.service';
import { TemplatesService } from '../whatsapp/templates.service';
import { WhatsAppOnboardingService } from '../whatsapp/onboarding.service';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';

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
  constructor(
    private readonly tenants: TenantsService,
    private readonly templates: TemplatesService,
    private readonly onboarding: WhatsAppOnboardingService,
  ) {}

  /** What the web app needs to open Meta's Embedded Signup popup (no secrets) */
  @Get('whatsapp/signup-config')
  @RequirePermissions('manageIntegrations')
  signupConfig() {
    return this.onboarding.signupConfig();
  }

  /** Finish Embedded Signup: { code, wabaId, phoneNumberId?, businessId?, mode } from the popup */
  @Post('whatsapp/embedded-signup')
  @HttpCode(200)
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequirePermissions('manageIntegrations')
  embeddedSignup(@Body(new ZodPipe(embeddedSignupSchema)) body: z.infer<typeof embeddedSignupSchema>) {
    return this.onboarding.complete(body);
  }

  /** Reminder templates and Meta's review status (§6.5) */
  @Get('whatsapp/templates')
  @RequirePermissions('manageIntegrations')
  listTemplates() {
    return this.templates.list();
  }

  @Post('whatsapp/templates/sync')
  @HttpCode(200)
  @RequirePermissions('manageIntegrations')
  syncTemplates() {
    return this.templates.sync();
  }

  /** Submit missing templates; with resubmit=true also edit + resubmit rejected or paused ones */
  @Post('whatsapp/templates/submit')
  @HttpCode(200)
  @RequirePermissions('manageIntegrations')
  submitTemplates(@Body(new ZodPipe(templateSubmitSchema)) body: { resubmit: boolean }) {
    return this.templates.provision({ resubmit: body.resubmit });
  }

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
