import { Injectable, Logger } from '@nestjs/common';
import { EncryptionService } from '../common/crypto/encryption.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { AppConfig } from '../config/app-config';

export interface WaCredentials {
  tenantId: string;
  phoneNumberId: string;
  accessToken: string;
  templatesEnabled: boolean;
  templateLang: string;
}

export interface WaButton {
  id: string;
  title: string;
}
export interface WaListRow {
  id: string;
  title: string;
  description?: string;
}
export type WaInteractive =
  | { type: 'buttons'; buttons: WaButton[] }
  | { type: 'list'; buttonLabel: string; rows: WaListRow[] };

/** Meta error codes that mean "try again later" (rate limits, temporary outages). */
const TRANSIENT_CODES = new Set([4, 17, 32, 613, 80007, 130429, 131016, 131048, 131056, 133004]);
/** Outside the 24-hour window — fall back to a template or SMS. */
export const RE_ENGAGEMENT_CODE = 131047;

export class WhatsAppApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code?: number,
  ) {
    super(message);
  }
  get transient(): boolean {
    return this.status === 429 || this.status >= 500 || (this.code !== undefined && TRANSIENT_CODES.has(this.code));
  }
}

const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);

/** Thin client for the WhatsApp Cloud API (§6.4, §6.5). */
@Injectable()
export class WhatsAppClient {
  private readonly logger = new Logger(WhatsAppClient.name);

  constructor(
    private readonly cfg: AppConfig,
    private readonly prisma: PrismaService,
    private readonly crypto: EncryptionService,
  ) {}

  private get base() {
    return `${this.cfg.get('META_GRAPH_BASE_URL')}/${this.cfg.get('META_GRAPH_VERSION')}`;
  }

  /** Decrypted credentials for a tenant, or null when WhatsApp is not connected. */
  async credentials(tenantId: string): Promise<WaCredentials | null> {
    const i = await this.prisma.system.tenantIntegrations.findUnique({ where: { tenantId } });
    if (!i?.waPhoneNumberId || !i.waAccessTokenEnc) return null;
    return {
      tenantId,
      phoneNumberId: i.waPhoneNumberId,
      accessToken: this.crypto.decrypt(i.waAccessTokenEnc),
      templatesEnabled: i.waTemplatesEnabled,
      templateLang: i.waTemplateLang,
    };
  }

  private async call<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${this.base}/${path}`, {
        ...init,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers },
        signal: AbortSignal.timeout(15_000),
      });
    } catch (err) {
      throw new WhatsAppApiError(`Network error: ${(err as Error).message}`, 503);
    }
    const body = (await res.json().catch(() => ({}))) as { error?: { message?: string; code?: number } } & T;
    if (!res.ok) {
      throw new WhatsAppApiError(body.error?.message ?? `HTTP ${res.status}`, res.status, body.error?.code);
    }
    return body;
  }

  private async send(cred: WaCredentials, to: string, payload: Record<string, unknown>): Promise<string> {
    const r = await this.call<{ messages?: { id: string }[] }>(cred.accessToken, `${cred.phoneNumberId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: to.replace(/\D/g, ''), ...payload }),
    });
    const id = r.messages?.[0]?.id;
    if (!id) throw new WhatsAppApiError('No message id returned', 502);
    return id;
  }

  sendText(cred: WaCredentials, to: string, text: string) {
    return this.send(cred, to, { type: 'text', text: { body: clip(text, 4096), preview_url: true } });
  }

  /** Reply buttons (max 3) or a list message (max 10 rows) — §6.5 */
  sendInteractive(cred: WaCredentials, to: string, body: string, interactive: WaInteractive) {
    if (interactive.type === 'buttons') {
      return this.send(cred, to, {
        type: 'interactive',
        interactive: {
          type: 'button',
          body: { text: clip(body, 1024) },
          action: {
            buttons: interactive.buttons.slice(0, 3).map((b) => ({ type: 'reply', reply: { id: clip(b.id, 256), title: clip(b.title, 20) } })),
          },
        },
      });
    }
    return this.send(cred, to, {
      type: 'interactive',
      interactive: {
        type: 'list',
        body: { text: clip(body, 1024) },
        action: {
          button: clip(interactive.buttonLabel, 20),
          sections: [
            {
              title: 'Options',
              rows: interactive.rows.slice(0, 10).map((r) => ({
                id: clip(r.id, 200),
                title: clip(r.title, 24),
                ...(r.description ? { description: clip(r.description, 72) } : {}),
              })),
            },
          ],
        },
      },
    });
  }

  sendTemplate(cred: WaCredentials, to: string, name: string, params: string[]) {
    return this.send(cred, to, {
      type: 'template',
      template: {
        name,
        language: { code: cred.templateLang },
        components: params.length
          ? [{ type: 'body', parameters: params.map((p) => ({ type: 'text', text: clip(p || '-', 300) })) }]
          : [],
      },
    });
  }

  /** Verifies a phone number id + token pair; returns the display number. */
  async getPhoneNumber(phoneNumberId: string, accessToken: string) {
    return this.call<{ display_phone_number?: string; verified_name?: string }>(
      accessToken,
      `${phoneNumberId}?fields=display_phone_number,verified_name`,
    );
  }

  /** §6.4: media id → short-lived URL → bytes (OGG/Opus for voice notes). */
  async downloadMedia(cred: WaCredentials, mediaId: string, maxBytes = 16 * 1024 * 1024): Promise<{ data: Buffer; mimeType: string }> {
    const meta = await this.call<{ url: string; mime_type: string; file_size?: number }>(cred.accessToken, mediaId);
    if (meta.file_size && meta.file_size > maxBytes) throw new WhatsAppApiError('Media too large', 413);
    const res = await fetch(meta.url, { headers: { Authorization: `Bearer ${cred.accessToken}` }, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new WhatsAppApiError(`Media download failed: HTTP ${res.status}`, res.status);
    const data = Buffer.from(await res.arrayBuffer());
    if (data.length > maxBytes) throw new WhatsAppApiError('Media too large', 413);
    return { data, mimeType: meta.mime_type };
  }

  /** Blue ticks; failures are ignored. */
  async markRead(cred: WaCredentials, waMessageId: string) {
    try {
      await this.call(cred.accessToken, `${cred.phoneNumberId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: waMessageId }),
      });
    } catch (err) {
      this.logger.debug(`markRead failed: ${(err as Error).message}`);
    }
  }
}
