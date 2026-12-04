import { Body, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Query } from '@nestjs/common';
import { z } from 'zod';
import { customerQuery, updateCustomerSchema } from '@p3/shared';
import { RequirePermissions } from '../common/auth/auth.guards';
import { AdminController, ZodPipe } from '../common/http';
import { CustomersService } from './customers.service';

@AdminController('customers')
export class CustomersController {
  constructor(private readonly customers: CustomersService) {}

  @Get()
  list(@Query(new ZodPipe(customerQuery)) q: z.infer<typeof customerQuery>) {
    return this.customers.list(q);
  }

  /** CSV export (§11.1) — reports permission (owner, manager) */
  @Get('export.csv')
  @RequirePermissions('viewReports')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="customers.csv"')
  exportCsv() {
    return this.customers.exportCsv();
  }

  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.get(id);
  }

  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateCustomerSchema)) body: z.infer<typeof updateCustomerSchema>) {
    return this.customers.update(id, body);
  }

  /** NDPA subject access request */
  @Get(':id/export')
  @RequirePermissions('viewReports')
  exportData(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.exportData(id);
  }

  /** NDPA erasure request — anonymises the customer */
  @Delete(':id')
  @HttpCode(204)
  @RequirePermissions('viewReports')
  erase(@Param('id', ParseUUIDPipe) id: string) {
    return this.customers.erase(id);
  }
}
