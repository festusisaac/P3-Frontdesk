import { Inject, Injectable, Logger } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import Redis from 'ioredis';
import { randomInt } from 'node:crypto';
import { safeEqual, sha256 } from '../common/crypto/encryption.service';
import { AppError } from '../common/filters/all-exceptions.filter';
import { PrismaService } from '../common/prisma/prisma.service';
import { REDIS } from '../common/redis/redis.module';
import { TenantContext } from '../common/tenant/tenant-context';
import { AppConfig } from '../config/app-config';
import { isWindowOpen } from '../conversations/conversation.store';
import { TermiiClient } from '../notifications/termii.client';
import { WhatsAppClient } from '../whatsapp/whatsapp.client';

const TTL_S = 600;
const MAX_SENDS = 3; // §13: OTP 3 per 10 min per phone
const MAX_TRIES = 5;

/**
 * Phone check before a web booking (§11.2). The code goes by WhatsApp when the customer has an
 * open window with this business, otherwise by Termii SMS. Verification returns a short-lived
 * token signed with a separate secret, so it can never be used as an access token.
 */
@Injectable()
export class OtpService {
  private readonly logger = new Logger(OtpService.name);

  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly jwt: JwtService,
    private readonly cfg: AppConfig,
    private readonly prisma: PrismaService,
    private readonly wa: WhatsAppClient,
    private readonly termii: TermiiClient,
  ) {}

  private get secret() {
    return `${this.cfg.get('JWT_REFRESH_SECRET')}:otp`;
  }

  async send(phone: string, businessName: string) {
    const tid = TenantContext.requireTenantId();
    const rl = `otp:rl:${tid}:${phone}`;
    const sends = await this.redis.incr(rl);
    if (sends === 1) await this.redis.expire(rl, TTL_S);
    if (sends > MAX_SENDS) throw new AppError(429, 'RATE_LIMITED', 'Too many codes requested. Please wait 10 minutes.');

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    await this.redis.set(`otp:code:${tid}:${phone}`, sha256(code), 'EX', TTL_S);
    await this.redis.del(`otp:tries:${tid}:${phone}`);
    const text = `${code} is your ${businessName} booking code. It expires in 10 minutes.`;

    let via: 'whatsapp' | 'sms' = 'sms';
    const customer = await this.prisma.db.customer.findFirst({ where: { phoneE164: phone } });
    const cred = await this.wa.credentials(tid);
    if (customer && cred) {
      const conv = await this.prisma.db.conversation.findFirst({ where: { customerId: customer.id, channel: 'whatsapp', status: 'open' } });
      if (isWindowOpen(conv)) {
        try {
          await this.wa.sendText(cred, phone, text);
          via = 'whatsapp';
        } catch (err) {
          this.logger.warn(`OTP via WhatsApp failed, falling back to SMS: ${(err as Error).message}`);
        }
      }
    }
    if (via === 'sms') {
      const integ = await this.prisma.db.tenantIntegrations.findUnique({ where: { tenantId: tid } });
      await this.termii.send(phone, text, integ?.termiiSenderId);
    }
    return { sent: true, via, expiresInSeconds: TTL_S, ...(this.cfg.get('NODE_ENV') === 'development' ? { devCode: code } : {}) };
  }

  async verify(phone: string, code: string) {
    const tid = TenantContext.requireTenantId();
    const key = `otp:code:${tid}:${phone}`;
    const tries = await this.redis.incr(`otp:tries:${tid}:${phone}`);
    await this.redis.expire(`otp:tries:${tid}:${phone}`, TTL_S);
    if (tries > MAX_TRIES) {
      await this.redis.del(key);
      throw new AppError(429, 'RATE_LIMITED', 'Too many attempts. Request a new code.');
    }
    const stored = await this.redis.get(key);
    if (!stored || !safeEqual(stored, sha256(code))) throw new AppError(400, 'OTP_INVALID', 'That code is wrong or has expired');
    await this.redis.del(key);
    const otpToken = await this.jwt.signAsync({ typ: 'otp', tid, phone }, { secret: this.secret, expiresIn: '30m' });
    return { otpToken };
  }

  /** Returns the verified phone, or throws. */
  async consume(otpToken: string): Promise<string> {
    try {
      const p = await this.jwt.verifyAsync<{ typ: string; tid: string; phone: string }>(otpToken, { secret: this.secret });
      if (p.typ !== 'otp' || p.tid !== TenantContext.requireTenantId()) throw new Error('wrong token');
      return p.phone;
    } catch {
      throw new AppError(401, 'OTP_REQUIRED', 'Please confirm your phone number again');
    }
  }
}
