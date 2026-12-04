import { Body, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import type { ResourceType } from '@prisma/client';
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
import { RequirePermissions } from '../common/auth/auth.guards';
import { AdminController, ZodPipe } from '../common/http';
import { CatalogService } from './catalog.service';

/** Reads are open to all roles (staff need them for bookings); writes need manageCatalog (§5). */
@AdminController('services')
export class ServicesController {
  constructor(private readonly catalog: CatalogService) {}

  @Get() list() {
    return this.catalog.listServices();
  }
  @Get(':id') get(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.getService(id);
  }
  @Post() @RequirePermissions('manageCatalog') create(@Body(new ZodPipe(serviceSchema)) b: any) {
    return this.catalog.createService(b);
  }
  @Patch(':id') @RequirePermissions('manageCatalog') update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateServiceSchema)) b: any) {
    return this.catalog.updateService(id, b);
  }
  @Delete(':id') @RequirePermissions('manageCatalog') remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.deleteService(id);
  }
}

@AdminController('resources')
export class ResourcesController {
  constructor(private readonly catalog: CatalogService) {}

  @Get() list(@Query('type') type?: ResourceType) {
    return this.catalog.listResources(type);
  }
  @Get(':id') get(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.getResource(id);
  }
  @Post() @RequirePermissions('manageCatalog') create(@Body(new ZodPipe(resourceSchema)) b: any) {
    return this.catalog.createResource(b);
  }
  @Patch(':id') @RequirePermissions('manageCatalog') update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateResourceSchema)) b: any) {
    return this.catalog.updateResource(id, b);
  }
  @Delete(':id') @RequirePermissions('manageCatalog') remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.deleteResource(id);
  }
  @Get(':id/hours') hours(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.getHours(id);
  }
  @Put(':id/hours') @RequirePermissions('manageCatalog') putHours(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(hoursSchema)) b: any) {
    return this.catalog.putHours(id, b);
  }
}

@AdminController('blackouts')
export class BlackoutsController {
  constructor(private readonly catalog: CatalogService) {}

  @Get() list(@Query('from') from?: string) {
    return this.catalog.listBlackouts(from ? new Date(from) : undefined);
  }
  @Post() @RequirePermissions('manageCatalog') create(@Body(new ZodPipe(blackoutSchema)) b: any) {
    return this.catalog.createBlackout(b);
  }
  @Delete(':id') @HttpCode(204) @RequirePermissions('manageCatalog') remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.deleteBlackout(id);
  }
}

@AdminController('rate-plans')
export class RatePlansController {
  constructor(private readonly catalog: CatalogService) {}

  @Get() list(@Query('resourceId') resourceId?: string) {
    return this.catalog.listRatePlans(resourceId);
  }
  @Post() @RequirePermissions('manageCatalog') create(@Body(new ZodPipe(ratePlanSchema)) b: any) {
    return this.catalog.createRatePlan(b);
  }
  @Patch(':id') @RequirePermissions('manageCatalog') update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateRatePlanSchema)) b: any) {
    return this.catalog.updateRatePlan(id, b);
  }
  @Delete(':id') @HttpCode(204) @RequirePermissions('manageCatalog') remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.catalog.deleteRatePlan(id);
  }
}
