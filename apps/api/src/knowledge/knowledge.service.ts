import { Injectable } from '@nestjs/common';
import { KbArticle, Prisma } from '@prisma/client';
import { z } from 'zod';
import { kbArticleSchema, updateKbArticleSchema } from '@p3/shared';
import { AuditService } from '../common/audit.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';

const STOP = new Set(
  'a an and are as at be by can do does for from have how i in is it me my of on or our the to what when where which who why will with you your we us pls please abeg'.split(' '),
);

export function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 1 && !STOP.has(w));
}

/** Simple keyword ranking: title and tag hits weigh more than body hits. */
export function rankArticles(articles: KbArticle[], query: string, top = 3) {
  const terms = tokenize(query);
  if (!terms.length) return [];
  return articles
    .map((a) => {
      const title = tokenize(a.title);
      const body = tokenize(a.body);
      const tags = a.tags.flatMap((t) => tokenize(t));
      let score = 0;
      for (const t of terms) {
        const pre = (w: string) => w === t || (t.length >= 4 && (w.startsWith(t) || t.startsWith(w)) && w.length >= 4);
        if (title.some(pre)) score += 3;
        if (tags.some(pre)) score += 2;
        score += Math.min(3, body.filter(pre).length);
      }
      return { article: a, score };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, top);
}

/** FAQ articles the AI may quote (§4 kb_articles, §7.2 search_knowledge_base). */
@Injectable()
export class KnowledgeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  list() {
    return this.prisma.db.kbArticle.findMany({ orderBy: { updatedAt: 'desc' } });
  }

  async get(id: string) {
    const a = await this.prisma.db.kbArticle.findUnique({ where: { id } });
    if (!a) throw new AppError(404, 'NOT_FOUND', 'Article not found');
    return a;
  }

  async create(input: z.infer<typeof kbArticleSchema>) {
    const a = await this.prisma.db.kbArticle.create({ data: input as Prisma.KbArticleUncheckedCreateInput });
    await this.audit.log('kb.create', 'kb_article', a.id, { title: a.title });
    return a;
  }

  async update(id: string, input: z.infer<typeof updateKbArticleSchema>) {
    await this.get(id);
    const a = await this.prisma.db.kbArticle.update({ where: { id }, data: input });
    await this.audit.log('kb.update', 'kb_article', id, input);
    return a;
  }

  async remove(id: string) {
    await this.get(id);
    await this.prisma.db.kbArticle.delete({ where: { id } });
    await this.audit.log('kb.delete', 'kb_article', id);
  }

  async search(query: string, top = 3) {
    const articles = await this.prisma.db.kbArticle.findMany({ where: { isActive: true }, take: 500 });
    return rankArticles(articles, query, top).map((r) => ({ id: r.article.id, title: r.article.title, body: r.article.body }));
  }
}
