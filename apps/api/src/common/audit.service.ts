import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from './prisma/prisma.service';
import { TenantContext } from './tenant/tenant-context';

/** Writes audit_logs rows (§5). Never throws — auditing must not break the action itself. */
@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);
  constructor(private readonly prisma: PrismaService) {}

  async log(action: string, entity: string, entityId?: string | null, diff?: unknown, tenantId?: string | null) {
    const store = TenantContext.get();
    try {
      await this.prisma.system.auditLog.create({
        data: {
          tenantId: tenantId === undefined ? (store?.tenantId ?? null) : tenantId,
          actorUserId: store?.userId ?? null,
          action,
          entity,
          entityId: entityId ?? null,
          diff:
            store?.isSupportSession
              ? ({ ...(diff && typeof diff === 'object' && !Array.isArray(diff) ? diff : diff === undefined ? {} : { value: diff }), viaSupportSession: true } as Prisma.InputJsonValue)
              : diff === undefined
                ? Prisma.JsonNull
                : (diff as Prisma.InputJsonValue),
        },
      });
    } catch (err) {
      this.logger.warn(`audit log failed: ${(err as Error).message}`);
    }
  }
}

const REF_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; // no 0/O, 1/I/L

/** Booking reference like P3-7K2Q (§4). Uniqueness is enforced by the DB; callers retry on clash. */
export function newRefCode(): string {
  let s = '';
  for (let i = 0; i < 4; i++) s += REF_ALPHABET[Math.floor(Math.random() * REF_ALPHABET.length)];
  return `P3-${s}`;
}

/** +2348012345678 → +234801****678 (§7.4 privacy) */
export function maskPhone(phone: string): string {
  if (phone.length < 8) return '****';
  return phone.slice(0, 7) + '****' + phone.slice(-3);
}

/** Normalise a WhatsApp wa_id ("2348012345678") or local Nigerian number to E.164. */
export function toE164(raw: string): string {
  const digits = raw.replace(/\D/g, '');
  if (raw.trim().startsWith('+')) return `+${digits}`;
  if (digits.startsWith('0') && digits.length === 11) return `+234${digits.slice(1)}`;
  return `+${digits}`;
}

/** True for Prisma unique-constraint violations (P2002). */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

/** Postgres error detection across Prisma error classes (raw queries surface SQLSTATE in the message). */
export function pgErrorMatches(err: unknown, needle: string | RegExp): boolean {
  const e = err as { message?: string; meta?: unknown };
  const text = `${e?.message ?? ''} ${JSON.stringify(e?.meta ?? '')}`;
  return typeof needle === 'string' ? text.includes(needle) : needle.test(text);
}
