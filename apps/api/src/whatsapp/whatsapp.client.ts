import { Injectable, Logger } from '@nestjs/common';
import { EncryptionService } from '../common/crypto/encryption.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { AppConfig } from '../config/app-config';

export interface WaCredentials {
  tenantId: string;
  phoneNumberId: string;
  wabaId: string | null;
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
      wabaId: i.waWabaId,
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
        headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}), 'Content-Type': 'application/json', ...init.headers },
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

  /** Submit a message template to a WhatsApp Business Account for Meta review (§6.5). */
  createTemplate(
    accessToken: string,
    wabaId: string,
    t: { name: string; language: string; category: string; body: string; example: string[] },
  ) {
    return this.call<{ id: string; status?: string; category?: string }>(accessToken, `${wabaId}/message_templates`, {
      method: 'POST',
      body: JSON.stringify({
        name: t.name,
        language: t.language,
        category: t.category,
        components: [{ type: 'BODY', text: t.body, ...(t.example.length ? { example: { body_text: [t.example] } } : {}) }],
      }),
    });
  }

  /** Edit a rejected or paused template's body; Meta reviews it again. */
  editTemplate(accessToken: string, templateId: string, t: { category: string; body: string; example: string[] }) {
    return this.call<{ success?: boolean }>(accessToken, templateId, {
      method: 'POST',
      body: JSON.stringify({
        category: t.category,
        components: [{ type: 'BODY', text: t.body, ...(t.example.length ? { example: { body_text: [t.example] } } : {}) }],
      }),
    });
  }

  /** Every template on the account (follows paging; WABAs rarely hold more than a few hundred). */
  async listTemplates(accessToken: string, wabaId: string) {
    type Row = { id: string; name: string; language: string; status: string; category?: string; rejected_reason?: string };
    const all: Row[] = [];
    let after: string | undefined;
    for (let page = 0; page < 10; page++) {
      const q = new URLSearchParams({ fields: 'id,name,language,status,category,rejected_reason', limit: '100', ...(after ? { after } : {}) });
      const r = await this.call<{ data?: Row[]; paging?: { cursors?: { after?: string }; next?: string } }>(accessToken, `${wabaId}/message_templates?${q}`);
      all.push(...(r.data ?? []));
      after = r.paging?.next ? r.paging.cursors?.after : undefined;
      if (!after) break;
    }
    return all;
  }

  // ── Embedded Signup onboarding (§16) ──

  /** Exchange the Embedded Signup code (valid 5 minutes) for a business integration system-user token. */
  exchangeCode(code: string) {
    const q = new URLSearchParams({ client_id: this.cfg.get('META_APP_ID'), client_secret: this.cfg.get('META_APP_SECRET'), code });
    return this.call<{ access_token: string; token_type?: string }>('', `oauth/access_token?${q}`);
  }

  /** Subscribe our app to the business's WABA webhooks (messages, statuses, templates, echoes). */
  subscribeApp(accessToken: string, wabaId: string) {
    return this.call<{ success: boolean }>(accessToken, `${wabaId}/subscribed_apps`, { method: 'POST' });
  }

  /** Register a number for Cloud API with a two-step verification PIN. Not for coexistence numbers. */
  registerNumber(accessToken: string, phoneNumberId: string, pin: string) {
    return this.call<{ success: boolean }>(accessToken, `${phoneNumberId}/register`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', pin }),
    });
  }

  async listPhoneNumbers(accessToken: string, wabaId: string) {
    const r = await this.call<{ data?: { id: string; display_phone_number?: string; verified_name?: string }[] }>(
      accessToken,
      `${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name`,
    );
    return r.data ?? [];
  }

  /** Coexistence: ask Meta to send the WhatsApp Business app's contacts or chat history (once each, within 24 h). */
  smbSync(accessToken: string, phoneNumberId: string, syncType: 'smb_app_state_sync' | 'history') {
    return this.call<{ messaging_product?: string; request_id?: string }>(accessToken, `${phoneNumberId}/smb_app_data`, {
      method: 'POST',
      body: JSON.stringify({ messaging_product: 'whatsapp', sync_type: syncType }),
    });
  }

  // ── Billing: P3 Hub's credit line pays for each business (§16) ──

  /** Solution Partner: share P3 Hub's credit line with the business and attach it to their WABA in one call. */
  shareCreditLine(systemToken: string, creditLineId: string, wabaId: string, currency: string) {
    const q = new URLSearchParams({ waba_id: wabaId, waba_currency: currency });
    return this.call<{ allocation_config_id?: string; waba_id?: string }>(systemToken, `${creditLineId}/whatsapp_credit_sharing_and_attach?${q}`, { method: 'POST' });
  }

  /** The funding source Meta bills for this WABA (null when no payment method or credit line). */
  async fundingId(accessToken: string, wabaId: string): Promise<string | null> {
    const r = await this.call<{ primary_funding_id?: string }>(accessToken, `${wabaId}?fields=primary_funding_id`);
    return r.primary_funding_id ?? null;
  }

  /** The credential an allocation shares: must equal the WABA's primary_funding_id. */
  async allocationCredential(systemToken: string, allocationId: string): Promise<string | null> {
    const r = await this.call<{ receiving_credential?: { id?: string } }>(systemToken, `${allocationId}?fields=receiving_credential`);
    return r.receiving_credential?.id ?? null;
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

  /**
   * Blue ticks; with `typing`, also shows "typing…" to the customer until we reply (Meta hides it
   * after 25 s or when our message arrives). Failures are ignored.
   */
  async markRead(cred: WaCredentials, waMessageId: string, typing = false) {
    try {
      await this.call(cred.accessToken, `${cred.phoneNumberId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ messaging_product: 'whatsapp', status: 'read', message_id: waMessageId, ...(typing ? { typing_indicator: { type: 'text' } } : {}) }),
      });
    } catch (err) {
      this.logger.debug(`markRead failed: ${(err as Error).message}`);
    }
  }
}
