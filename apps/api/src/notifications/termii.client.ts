import { Injectable, Logger } from '@nestjs/common';
import { AppConfig } from '../config/app-config';

export class SmsError extends Error {
  constructor(
    message: string,
    readonly transient: boolean,
  ) {
    super(message);
  }
}

/**
 * Termii SMS (§10.1): POST {TERMII_BASE_URL}/api/sms/send, `dnd` channel so transactional
 * messages reach Do-Not-Disturb numbers. Kept under 160 characters (one unit).
 * Without TERMII_API_KEY in development the message is logged instead of sent.
 */
@Injectable()
export class TermiiClient {
  private readonly logger = new Logger(TermiiClient.name);
  constructor(private readonly cfg: AppConfig) {}

  get configured() {
    return !!this.cfg.get('TERMII_API_KEY') || !this.cfg.isProd;
  }

  async send(to: string, text: string, senderId?: string | null): Promise<{ messageId?: string; logged?: boolean }> {
    const sms = text.length > 160 ? text.slice(0, 157) + '...' : text;
    const apiKey = this.cfg.get('TERMII_API_KEY');
    if (!apiKey) {
      if (this.cfg.isProd) throw new SmsError('TERMII_API_KEY not set', false);
      this.logger.warn(`[dev SMS → ${to}] ${sms}`);
      return { logged: true };
    }
    let res: Response;
    try {
      res = await fetch(`${this.cfg.get('TERMII_BASE_URL')}/api/sms/send`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: apiKey,
          to: to.replace(/\D/g, ''),
          from: senderId || this.cfg.get('TERMII_SENDER_ID'),
          sms,
          type: 'plain',
          channel: 'dnd',
        }),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new SmsError(`Termii network error: ${(err as Error).message}`, true);
    }
    const body = (await res.json().catch(() => ({}))) as { message_id?: string; message?: string };
    if (!res.ok) throw new SmsError(`Termii ${res.status}: ${body.message ?? 'error'}`, res.status === 429 || res.status >= 500);
    return { messageId: body.message_id };
  }
}
