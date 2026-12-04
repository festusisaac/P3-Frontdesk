import { Body, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post } from '@nestjs/common';
import { z } from 'zod';
import { kbArticleSchema, kbTestSchema, updateKbArticleSchema } from '@p3/shared';
import { RequirePermissions } from '../common/auth/auth.guards';
import { AdminController, ZodPipe } from '../common/http';
import { PrismaService } from '../common/prisma/prisma.service';
import { TenantContext } from '../common/tenant/tenant-context';
import { AgentFailure, AgentService } from '../ai/agent.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { KnowledgeService } from './knowledge.service';

@AdminController('kb')
export class KnowledgeController {
  constructor(
    private readonly kb: KnowledgeService,
    private readonly agent: AgentService,
    private readonly prisma: PrismaService,
  ) {}

  @Get() list() {
    return this.kb.list();
  }
  @Get(':id') get(@Param('id', ParseUUIDPipe) id: string) {
    return this.kb.get(id);
  }
  @Post() @RequirePermissions('manageCatalog') create(@Body(new ZodPipe(kbArticleSchema)) b: z.infer<typeof kbArticleSchema>) {
    return this.kb.create(b);
  }
  @Patch(':id') @RequirePermissions('manageCatalog') update(@Param('id', ParseUUIDPipe) id: string, @Body(new ZodPipe(updateKbArticleSchema)) b: z.infer<typeof updateKbArticleSchema>) {
    return this.kb.update(id, b);
  }
  @Delete(':id') @HttpCode(204) @RequirePermissions('manageCatalog') remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.kb.remove(id);
  }

  /** "Try a question": what the AI would answer, with the tool calls it made (read-only). */
  @Post('test')
  @HttpCode(200)
  async test(@Body(new ZodPipe(kbTestSchema)) b: { question: string }) {
    const tenantId = TenantContext.requireTenantId();
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: tenantId } });
    const settings = await this.prisma.db.tenantSettings.findUniqueOrThrow({ where: { tenantId } });
    try {
      const r = await this.agent.preview(tenant, settings, b.question);
      return { answer: r.text, escalated: r.escalated, toolCalls: r.toolLog, matchedArticles: await this.kb.search(b.question, 3) };
    } catch (err) {
      if (err instanceof AgentFailure) throw new AppError(503, 'AI_UNAVAILABLE', `The AI provider is not reachable: ${err.message}`);
      throw err;
    }
  }
}
