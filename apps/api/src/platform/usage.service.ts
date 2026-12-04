import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Plan } from '@prisma/client';
import Redis from 'ioredis';
import { RtEvent, rtRoom } from '@p3/shared';
import { AuditService } from '../common/audit.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { REDIS } from '../common/redis/redis.module';
import { TenantContext } from '../common/tenant/tenant-context';
import { zonedToUtc } from '../common/time';
import { AppConfig } from '../config/app-config';
import { TermiiClient } from '../notifications/termii.client';
import { RealtimePublisher } from '../realtime/realtime';

/** Usage months follow Lagos time: P3 Hub bills Nigerian businesses by calendar month. */
export const BILLING_TZ = 'Africa/Lagos';
/** §16: "Near the cap, switch reminders to Termii SMS" */
export const WA_SOFT_CAP = 0.9;
const ALERT_LEVELS = [0.8, 1] as const;
const CACHE_S = 60;

export type Metric = 'whatsapp' | 'ai';

export interface TenantUsage {
  month: string;
  whatsapp: { total: number; templates: number; service: number };
  sms: number;
  aiReplies: number;
  tokens: { in: number; out: number };
  bookings: number;
  queueTickets: number;
  conversations: number;
}

export interface UsageLimits {
  plan: Pick<Plan, 'code' | 'name' | 'priceKobo' | 'waMessageCap' | 'aiReplyCap' | 'staffSeatCap'>;
  usage: TenantUsage;
  seats: { used: number; pendingInvites: number; cap: number | null };
  percent: { whatsapp: number | null; ai: number | null };
}

export function currentMonth(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: BILLING_TZ, year: 'numeric', month: '2-digit' }).format(now).slice(0, 7);
}

export function shiftMonth(month: string, delta: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 + delta, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export function monthRange(month: string) {
  return { gte: zonedToUtc(`${month}-01`, '00:00', BILLING_TZ), lt: zonedToUtc(`${shiftMonth(month, 1)}-01`, '00:00', BILLING_TZ) };
}

const pct = (used: number, cap: number | null | undefined) => (cap === null || cap === undefined ? null : cap === 0 ? 100 : Math.round((used / cap) * 1000) / 10);

/**
 * Per-tenant monthly usage and plan caps (§16): counts every outbound WhatsApp message and AI
 * reply, enforces the plan's caps on the hot path (cached), and alerts P3 Hub near and at a cap.
 * Uses the system client: callers are the platform admin and background jobs, which pass tenantId.
 */
@Injectable()
export class UsageService {
  private readonly logger = new Logger(UsageService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly audit: AuditService,
    private readonly realtime: RealtimePublisher,
    private readonly termii: TermiiClient,
    private readonly cfg: AppConfig,
  ) {}

  async forTenant(tenantId: string, month = currentMonth()): Promise<TenantUsage> {
    const range = monthRange(month);
    const p = this.prisma.system;
    const [wa, ai, sms, tokens, bookings, queueTickets, conversations] = await Promise.all([
      p.message.groupBy({ by: ['type'], where: { tenantId, direction: 'out', waMessageId: { not: null }, createdAt: range }, _count: true }),
      p.message.count({ where: { tenantId, direction: 'out', sender: 'ai', createdAt: range } }),
      p.notification.count({ where: { tenantId, channel: 'sms', status: 'sent', sentAt: range } }),
      p.message.aggregate({ where: { tenantId, createdAt: range }, _sum: { tokensIn: true, tokensOut: true } }),
      p.booking.count({ where: { tenantId, createdAt: range } }),
      p.queueTicket.count({ where: { tenantId, joinedAt: range } }),
      p.conversation.count({ where: { tenantId, createdAt: range } }),
    ]);
    const total = wa.reduce((s, r) => s + r._count, 0);
    const templates = wa.filter((r) => r.type === 'template').reduce((s, r) => s + r._count, 0);
    return {
      month,
      whatsapp: { total, templates, service: total - templates },
      sms,
      aiReplies: ai,
      tokens: { in: tokens._sum.tokensIn ?? 0, out: tokens._sum.tokensOut ?? 0 },
      bookings,
      queueTickets,
      conversations,
    };
  }

  /** Every tenant's usage for one month, in a handful of grouped queries (platform usage page). */
  async forAll(month = currentMonth()) {
    const range = monthRange(month);
    const p = this.prisma.system;
    const [tenants, wa, ai, sms, tokens, bookings] = await Promise.all([
      p.tenant.findMany({ orderBy: { name: 'asc' }, include: { planRef: true } }),
      p.message.groupBy({ by: ['tenantId', 'type'], where: { direction: 'out', waMessageId: { not: null }, createdAt: range }, _count: true }),
      p.message.groupBy({ by: ['tenantId'], where: { direction: 'out', sender: 'ai', createdAt: range }, _count: true }),
      p.notification.groupBy({ by: ['tenantId'], where: { channel: 'sms', status: 'sent', sentAt: range }, _count: true }),
      p.message.groupBy({ by: ['tenantId'], where: { createdAt: range }, _sum: { tokensIn: true, tokensOut: true } }),
      p.booking.groupBy({ by: ['tenantId'], where: { createdAt: range }, _count: true }),
    ]);
    const one = <T extends { tenantId: string }>(rows: T[], id: string) => rows.find((r) => r.tenantId === id);
    const rows = tenants.map((t) => {
      const mine = wa.filter((r) => r.tenantId === t.id);
      const total = mine.reduce((s, r) => s + r._count, 0);
      const templates = mine.filter((r) => r.type === 'template').reduce((s, r) => s + r._count, 0);
      const aiReplies = one(ai, t.id)?._count ?? 0;
      const tk = one(tokens, t.id)?._sum;
      return {
        tenant: { id: t.id, name: t.name, slug: t.slug, vertical: t.vertical, status: t.status },
        plan: { code: t.planRef.code, name: t.planRef.name, waMessageCap: t.planRef.waMessageCap, aiReplyCap: t.planRef.aiReplyCap },
        whatsapp: { total, templates, service: total - templates },
        sms: one(sms, t.id)?._count ?? 0,
        aiReplies,
        tokens: { in: tk?.tokensIn ?? 0, out: tk?.tokensOut ?? 0 },
        bookings: one(bookings, t.id)?._count ?? 0,
        percent: { whatsapp: pct(total, t.planRef.waMessageCap), ai: pct(aiReplies, t.planRef.aiReplyCap) },
      };
    });
    const totals = rows.reduce(
      (s, r) => ({
        whatsapp: s.whatsapp + r.whatsapp.total,
        templates: s.templates + r.whatsapp.templates,
        sms: s.sms + r.sms,
        aiReplies: s.aiReplies + r.aiReplies,
        tokensIn: s.tokensIn + r.tokens.in,
        tokensOut: s.tokensOut + r.tokens.out,
        bookings: s.bookings + r.bookings,
      }),
      { whatsapp: 0, templates: 0, sms: 0, aiReplies: 0, tokensIn: 0, tokensOut: 0, bookings: 0 },
    );
    return { month, totals, tenants: rows };
  }

  async history(tenantId: string, months: number) {
    const now = currentMonth();
    const list = Array.from({ length: months }, (_, i) => shiftMonth(now, -i)).reverse();
    return Promise.all(list.map((m) => this.forTenant(tenantId, m)));
  }

  async limits(tenantId: string, month = currentMonth()): Promise<UsageLimits> {
    const tenant = await this.prisma.system.tenant.findUniqueOrThrow({ where: { id: tenantId }, include: { planRef: true } });
    const [usage, members, invites] = await Promise.all([
      this.forTenant(tenantId, month),
      this.prisma.system.membership.count({ where: { tenantId } }),
      this.prisma.system.invite.count({ where: { tenantId, acceptedAt: null, expiresAt: { gt: new Date() } } }),
    ]);
    const plan = tenant.planRef;
    return {
      plan: { code: plan.code, name: plan.name, priceKobo: plan.priceKobo, waMessageCap: plan.waMessageCap, aiReplyCap: plan.aiReplyCap, staffSeatCap: plan.staffSeatCap },
      usage,
      seats: { used: members, pendingInvites: invites, cap: plan.staffSeatCap },
      percent: { whatsapp: pct(usage.whatsapp.total, plan.waMessageCap), ai: pct(usage.aiReplies, plan.aiReplyCap) },
    };
  }

  // ── Hot-path checks (cached; a minute of drift past a cap is acceptable) ──

  private async capState(tenantId: string, metric: Metric): Promise<{ used: number; cap: number | null }> {
    const month = currentMonth();
    const key = `usage:${metric}:${tenantId}:${month}`;
    const hit = await this.redis.get(key).catch(() => null);
    if (hit) {
      const [used, cap] = hit.split('|');
      return { used: Number(used), cap: cap === '' ? null : Number(cap) };
    }
    const tenant = await this.prisma.system.tenant.findUnique({ where: { id: tenantId }, include: { planRef: true } });
    const cap = (metric === 'whatsapp' ? tenant?.planRef.waMessageCap : tenant?.planRef.aiReplyCap) ?? null;
    let used = 0;
    if (cap !== null) {
      const range = monthRange(month);
      used =
        metric === 'whatsapp'
          ? await this.prisma.system.message.count({ where: { tenantId, direction: 'out', waMessageId: { not: null }, createdAt: range } })
          : await this.prisma.system.message.count({ where: { tenantId, direction: 'out', sender: 'ai', createdAt: range } });
    }
    await this.redis.set(key, `${used}|${cap ?? ''}`, 'EX', CACHE_S).catch(() => {});
    return { used, cap };
  }

  /** ≥ 90 % of the WhatsApp cap: reminders go by SMS instead of paid templates (§16). */
  async waNearCap(tenantId = TenantContext.requireTenantId()): Promise<boolean> {
    const { used, cap } = await this.capState(tenantId, 'whatsapp');
    return cap !== null && used >= cap * WA_SOFT_CAP;
  }

  /** AI reply cap reached: new messages go to staff instead of the AI. */
  async aiCapReached(tenantId = TenantContext.requireTenantId()): Promise<boolean> {
    const { used, cap } = await this.capState(tenantId, 'ai');
    const reached = cap !== null && used >= cap;
    if (reached) await this.maybeAlert(tenantId, 'ai', used, cap, 1);
    return reached;
  }

  /** A plan change must take effect right away, not after the cache expires. */
  async invalidate(tenantId: string) {
    const month = currentMonth();
    await this.redis.del(`usage:whatsapp:${tenantId}:${month}`, `usage:ai:${tenantId}:${month}`).catch(() => {});
  }

  // ── Alerts ──

  /** Hourly (maintenance queue): alert P3 Hub once per month per metric at 80 % and 100 %. */
  async checkThresholds() {
    const month = currentMonth();
    const tenants = await this.prisma.system.tenant.findMany({
      where: { status: { not: 'suspended' }, planRef: { OR: [{ waMessageCap: { not: null } }, { aiReplyCap: { not: null } }] } },
      include: { planRef: true },
    });
    let alerts = 0;
    for (const t of tenants) {
      const u = await this.forTenant(t.id, month);
      for (const level of ALERT_LEVELS) {
        if (t.planRef.waMessageCap !== null && u.whatsapp.total >= t.planRef.waMessageCap * level) {
          if (await this.maybeAlert(t.id, 'whatsapp', u.whatsapp.total, t.planRef.waMessageCap, level)) alerts++;
        }
        if (t.planRef.aiReplyCap !== null && u.aiReplies >= t.planRef.aiReplyCap * level) {
          if (await this.maybeAlert(t.id, 'ai', u.aiReplies, t.planRef.aiReplyCap, level)) alerts++;
        }
      }
    }
    return { checked: tenants.length, alerts };
  }

  private async maybeAlert(tenantId: string, metric: Metric, used: number, cap: number, level: number): Promise<boolean> {
    const month = currentMonth();
    const first = await this.redis.set(`usage-alert:${tenantId}:${month}:${metric}:${level}`, '1', 'EX', 40 * 86_400, 'NX').catch(() => null);
    if (!first) return false;
    const tenant = await this.prisma.system.tenant.findUnique({ where: { id: tenantId }, include: { settings: true } });
    if (!tenant) return false;
    const what = metric === 'whatsapp' ? 'WhatsApp messages' : 'AI replies';
    const effect =
      level >= 1
        ? metric === 'whatsapp'
          ? 'Reminders now go by SMS.'
          : 'New chats now go to staff instead of the AI.'
        : metric === 'whatsapp'
          ? 'At 90% reminders switch to SMS.'
          : 'At 100% chats go to staff.';
    const text = `${tenant.name}: ${used}/${cap} ${what} used this month (${Math.round(level * 100)}%). ${effect}`;

    const payload = { tenantId, tenantName: tenant.name, slug: tenant.slug, metric, used, cap, level, month, text };
    await this.audit.log('platform.usage_alert', 'tenant', tenantId, payload, tenantId);
    this.realtime.emit(rtRoom.platform(), RtEvent.platformAlert, payload);

    const hubPhone = this.cfg.get('PLATFORM_ALERT_PHONE');
    if (hubPhone) {
      await this.termii.send(hubPhone, `P3 Hub alert: ${text}`.slice(0, 160)).catch((err: Error) => this.logger.warn(`hub alert SMS failed: ${err.message}`));
    }
    // The business owner hears about it too (SMS; their own WhatsApp line may be what is capped)
    const ownerPhone = tenant.settings?.ownerAlertPhone;
    if (ownerPhone) {
      const ownerText = `P3 FrontDesk: you have used ${Math.round((used / cap) * 100)}% of this month's ${what}. ${effect} Contact P3 Hub to upgrade.`;
      await this.termii.send(ownerPhone, ownerText.slice(0, 160)).catch((err: Error) => this.logger.warn(`owner usage SMS failed: ${err.message}`));
    }
    this.logger.log(`usage alert: ${text}`);
    return true;
  }
}
