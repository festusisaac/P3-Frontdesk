import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { Conversation, Customer, Message, MessageType } from '@prisma/client';
import { Queue } from 'bullmq';
import Redis from 'ioredis';
import { QueueName } from '@p3/shared';
import { isUniqueViolation, toE164 } from '../common/audit.service';
import { PrismaService } from '../common/prisma/prisma.service';
import { REDIS } from '../common/redis/redis.module';
import { TenantContext } from '../common/tenant/tenant-context';
import { AgentFailure, AgentService, FALLBACK_REPLY } from '../ai/agent.service';
import { SttClient } from '../ai/llm.client';
import { ConversationStore } from '../conversations/conversation.store';
import { HandoffService, matchesHandoff } from '../conversations/handoff.service';
import { CustomersService } from '../customers/customers.service';
import { DeliveryService } from '../notifications/delivery.service';
import { WhatsAppClient } from './whatsapp.client';
import { UsageService } from '../platform/usage.service';
import { TemplateStatusEvent, TemplatesService } from './templates.service';
import { WhatsAppOnboardingService } from './onboarding.service';

const UNSUPPORTED_REPLY = "Thanks! For now I can only understand text and voice notes. Please type your message or send a voice note.";
const VOICE_FAIL_REPLY = "Sorry, I couldn't hear that voice note clearly. Please type your message or send it again.";
const STOP_WORDS = new Set(['stop', 'unsubscribe', 'stop all', 'opt out']);
const START_WORDS = new Set(['start', 'unstop', 'subscribe']);
const MAX_VOICE_SECONDS = 180;
const LOCK_MS = 30_000;
/** A chat handed over only because the AI failed goes back to the AI on the next message after this long */
const AI_RETRY_AFTER_MS = 10 * 60_000;

interface WaMessage {
  id: string;
  from: string;
  timestamp?: string;
  type: string;
  text?: { body: string };
  interactive?: { type: string; button_reply?: { id: string; title: string }; list_reply?: { id: string; title: string; description?: string } };
  button?: { text: string; payload?: string };
  audio?: { id: string; mime_type?: string; voice?: boolean };
  context?: { id: string };
}

interface WaValue {
  messaging_product?: string;
  metadata?: { phone_number_id: string; display_phone_number?: string };
  contacts?: { wa_id: string; profile?: { name?: string } }[];
  messages?: WaMessage[];
  statuses?: { id: string; status: string; recipient_id?: string; errors?: { code: number; title?: string; message?: string }[] }[];
  /** Coexistence: messages the owner sent from the WhatsApp Business app on their phone */
  message_echoes?: (WaMessage & { to: string })[];
}

/** Turns an inbound message into text the agent can read (§6.3 step 5). */
export function normalise(m: WaMessage): { type: MessageType; text: string | null; mediaId?: string } {
  switch (m.type) {
    case 'text':
      return { type: 'text', text: m.text?.body ?? '' };
    case 'interactive': {
      const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
      if (!r) return { type: 'interactive', text: null };
      // e.g. slot|2026-12-05T09:00:00.000Z|<staff id>
      if (r.id.startsWith('slot|')) {
        const [, startsAt, staffId] = r.id.split('|');
        return { type: 'interactive', text: `I'll take ${r.title} (starts_at ${startsAt}, staff_id ${staffId})` };
      }
      return { type: 'interactive', text: r.title };
    }
    case 'button':
      return { type: 'interactive', text: m.button?.text ?? m.button?.payload ?? '' };
    case 'audio':
      return { type: 'audio', text: null, mediaId: m.audio?.id };
    case 'image':
      return { type: 'image', text: null };
    default:
      return { type: 'other', text: null };
  }
}

/** The whatsapp-inbound worker (§6.3) and voice-note transcription (§6.4). */
@Injectable()
export class InboundService {
  private readonly logger = new Logger(InboundService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly wa: WhatsAppClient,
    private readonly stt: SttClient,
    private readonly customers: CustomersService,
    private readonly store: ConversationStore,
    private readonly handoff: HandoffService,
    private readonly agent: AgentService,
    private readonly delivery: DeliveryService,
    @InjectQueue(QueueName.stt) private readonly sttQueue: Queue,
    private readonly usage: UsageService,
    private readonly templates: TemplatesService,
    private readonly onboarding: WhatsAppOnboardingService,
  ) {}

  /** One webhook payload may hold several entries / changes / messages. */
  async handleEvent(body: { entry?: { id?: string; changes?: { field?: string; value?: WaValue }[] }[] }) {
    for (const entry of body.entry ?? []) {
      for (const change of entry.changes ?? []) {
        // Account lifecycle (Embedded Signup, offboarding, bans) and coexistence sync progress
        if (change.field === 'account_update' && change.value) {
          await this.onboarding.handleAccountUpdate(entry.id ?? '', change.value as never);
          continue;
        }
        if ((change.field === 'history' || change.field === 'smb_app_state_sync') && change.value) {
          await this.onboarding.handleCoexSync(entry.id ?? '', change.field, change.value as never);
          continue;
        }
        // Template review results are per WhatsApp Business Account (entry.id), not per number
        if ((change.field === 'message_template_status_update' || change.field === 'template_category_update') && entry.id && change.value) {
          await this.templates.applyWebhook(entry.id, change.field, change.value as unknown as TemplateStatusEvent);
          continue;
        }
        const value = change.value;
        const phoneNumberId = value?.metadata?.phone_number_id;
        if (!value || !phoneNumberId) continue;
        // Step 1: find the tenant from metadata.phone_number_id
        const integration = await this.prisma.system.tenantIntegrations.findUnique({ where: { waPhoneNumberId: phoneNumberId }, include: { tenant: true } });
        if (!integration) {
          this.logger.warn(`Webhook for unknown phone_number_id ${phoneNumberId} — dropped`);
          continue;
        }
        if (integration.tenant.status === 'suspended') continue;
        await TenantContext.run({ tenantId: integration.tenantId }, async () => {
          for (const s of value.statuses ?? []) await this.handleStatus(s);
          for (const e of value.message_echoes ?? []) await this.handleEcho(e);
          for (const m of value.messages ?? []) await this.handleMessage(m, value);
        });
      }
    }
  }

  /** Step 2: Redis is the fast check, processed_events the permanent one. */
  private async firstTime(key: string): Promise<boolean> {
    const ok = await this.redis.set(`wa:msg:${key}`, '1', 'EX', 86_400, 'NX');
    if (ok === null) return false;
    try {
      await this.prisma.system.processedEvent.create({ data: { source: 'whatsapp', eventKey: key } });
      return true;
    } catch (err) {
      if (isUniqueViolation(err)) return false;
      await this.redis.del(`wa:msg:${key}`);
      throw err;
    }
  }

  /** Step 3: sent / delivered / read / failed */
  private async handleStatus(s: NonNullable<WaValue['statuses']>[number]) {
    const map: Record<string, 'sent' | 'delivered' | 'read' | 'failed'> = { sent: 'sent', delivered: 'delivered', read: 'read', failed: 'failed' };
    const status = map[s.status];
    if (!status) return;
    // Never move backwards (read → delivered arrives out of order sometimes)
    const order = ['queued', 'sent', 'delivered', 'read'];
    const msg = await this.prisma.db.message.findFirst({ where: { waMessageId: s.id } });
    if (!msg) return;
    if (status !== 'failed' && order.indexOf(msg.status) >= order.indexOf(status)) return;
    await this.prisma.db.message.update({
      where: { id: msg.id },
      data: { status, error: s.errors?.[0] ? `${s.errors[0].code}: ${s.errors[0].message ?? s.errors[0].title ?? ''}` : undefined },
    });
  }

  /** Coexistence: the owner replied from the phone app → staff reply, chat switches to HUMAN. */
  private async handleEcho(e: WaMessage & { to: string }) {
    if (!(await this.firstTime(`echo:${e.id}`))) return;
    const customer = await this.customers.upsertByPhone(toE164(e.to));
    const conv = await this.store.getOrCreateOpen(customer.id, 'whatsapp');
    const n = normalise(e);
    await this.prisma.db.message.create({
      data: {
        tenantId: TenantContext.requireTenantId(),
        conversationId: conv.id,
        direction: 'out',
        sender: 'staff',
        type: n.type,
        body: n.text ?? `[${e.type}]`,
        waMessageId: e.id,
        status: 'sent',
      },
    });
    await this.prisma.db.conversation.update({ where: { id: conv.id }, data: { lastMessageAt: new Date(), lastStaffReplyAt: new Date() } });
    if (conv.mode === 'AI') await this.handoff.toHuman(conv.id, 'owner replied from phone', { byUserId: undefined, notifyCustomer: false });
  }

  private async handleMessage(m: WaMessage, value: WaValue) {
    if (!(await this.firstTime(m.id))) return;

    // Step 4: upsert customer and open conversation
    const contact = value.contacts?.find((c) => c.wa_id === m.from) ?? value.contacts?.[0];
    const customer = await this.customers.upsertByPhone(toE164(m.from), contact?.profile?.name ?? null);
    const conv = await this.store.getOrCreateOpen(customer.id, 'whatsapp');

    // Step 5 + 6: normalise and save (also pushes to the dashboard)
    const n = normalise(m);
    const saved = await this.store.addMessage({
      conversationId: conv.id,
      direction: 'in',
      sender: 'customer',
      type: n.type,
      body: n.text,
      mediaRef: n.mediaId,
      waMessageId: m.id,
      status: 'received',
    });
    const cred = await this.wa.credentials(TenantContext.requireTenantId());
    if (cred) void this.wa.markRead(cred, m.id);

    if (n.type === 'audio' && n.mediaId) {
      await this.sttQueue.add('transcribe', { tenantId: TenantContext.requireTenantId(), messageId: saved.id }, { jobId: `stt_${saved.id}` });
      return;
    }
    if (n.text === null) {
      await this.reply(customer, UNSUPPORTED_REPLY, 'system');
      return;
    }
    await this.afterText(conv, customer, saved, n.text);
  }

  /** §6.4: runs in the stt queue */
  async transcribe(messageId: string) {
    const msg = await this.prisma.db.message.findUniqueOrThrow({ where: { id: messageId } });
    const conv = await this.prisma.db.conversation.findUniqueOrThrow({ where: { id: msg.conversationId }, include: { customer: true } });
    let transcript = '';
    try {
      const cred = await this.wa.credentials(msg.tenantId);
      if (!cred || !msg.mediaRef) throw new Error('no credentials or media');
      const media = await this.wa.downloadMedia(cred, msg.mediaRef, 8 * 1024 * 1024);
      // ~3 minutes of Opus voice is well under 1.5 MB; larger means too long
      if (media.data.length > MAX_VOICE_SECONDS * 8 * 1024) throw new Error('voice note too long');
      transcript = await this.stt.transcribe(media.data, media.mimeType);
    } catch (err) {
      this.logger.warn(`transcription failed for ${messageId}: ${(err as Error).message}`);
    }
    if (!transcript) {
      await this.prisma.db.message.update({ where: { id: messageId }, data: { transcript: null, error: 'transcription failed' } });
      if (conv.mode === 'AI') await this.reply(conv.customer, VOICE_FAIL_REPLY, 'system');
      return;
    }
    const updated = await this.prisma.db.message.update({ where: { id: messageId }, data: { transcript } });
    this.store.emitConversation(conv, { messageUpdated: updated });
    await this.afterText(conv, conv.customer, updated, transcript);
  }

  /** Steps 7–10: opt-outs, mode check, handoff triggers, lock, AI, send. */
  private async afterText(conv: Conversation, customer: Customer, msg: Message, text: string) {
    const word = text.trim().toLowerCase();
    if (STOP_WORDS.has(word)) {
      // §13: STOP sets opt_in_sms = false and stops reminders
      await this.prisma.db.customer.update({ where: { id: customer.id }, data: { optInSms: false, optInMarketing: false } });
      await this.prisma.db.notification.updateMany({ where: { customerId: customer.id, status: 'pending' }, data: { status: 'cancelled' } });
      await this.reply(customer, "You've been unsubscribed from reminders and alerts. Reply START to turn them back on.", 'system');
      return;
    }
    if (START_WORDS.has(word)) {
      await this.prisma.db.customer.update({ where: { id: customer.id }, data: { optInSms: true } });
      await this.reply(customer, "You're subscribed again. How can I help?", 'system');
      return;
    }

    const fresh = await this.prisma.db.conversation.findUniqueOrThrow({ where: { id: conv.id } });
    if (fresh.mode === 'HUMAN') {
      // Handed over only because the AI broke, and no staff member has replied since: after a short
      // pause give the AI another go instead of leaving the customer unanswered for hours.
      const technical = fresh.handoffReason === 'AI unavailable' && fresh.handoffAt;
      const staffReplied = fresh.lastStaffReplyAt && fresh.handoffAt && fresh.lastStaffReplyAt > fresh.handoffAt;
      if (!technical || staffReplied || Date.now() - fresh.handoffAt!.getTime() < AI_RETRY_AFTER_MS) return; // staff reply from the inbox
      await this.handoff.toAi(fresh.id);
    }

    const settings = await this.prisma.db.tenantSettings.findUnique({ where: { tenantId: conv.tenantId } });
    if (matchesHandoff(text, settings?.handoffKeywords ?? [])) {
      await this.handoff.toHuman(conv.id, 'customer asked for a person');
      return;
    }

    // §16: the plan's monthly AI reply cap is used up → staff answer instead
    if (await this.usage.aiCapReached(conv.tenantId)) {
      await this.handoff.toHuman(conv.id, 'monthly AI reply limit reached');
      return;
    }

    // Step 9: one AI turn at a time per conversation, in order
    const lockKey = `lock:conv:${conv.id}`;
    const token = msg.id;
    const deadline = Date.now() + LOCK_MS;
    while (!(await this.redis.set(lockKey, token, 'PX', LOCK_MS, 'NX'))) {
      if (Date.now() > deadline) throw new Error(`conversation ${conv.id} lock timeout`);
      await new Promise((r) => setTimeout(r, 300));
    }
    try {
      // A newer message arrived while we waited: its own turn will answer both
      const latest = await this.prisma.db.message.findFirst({ where: { conversationId: conv.id, direction: 'in' }, orderBy: { createdAt: 'desc' } });
      if (latest && latest.id !== msg.id && latest.createdAt > msg.createdAt) return;
      // The AI is about to answer: show "typing…" so the wait feels short
      if (msg.waMessageId) {
        const cred = await this.wa.credentials(conv.tenantId);
        if (cred) void this.wa.markRead(cred, msg.waMessageId, true);
      }
      await this.runAgent(conv.id, customer);
    } finally {
      // Release only our own lock
      await this.redis.eval("if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, lockKey, token);
    }
  }

  private async runAgent(conversationId: string, customer: Customer) {
    try {
      const r = await this.agent.respond(conversationId);
      if (r.text) {
        await this.delivery.deliverOrQueue({
          customerId: customer.id,
          text: r.text,
          interactive: r.interactive,
          channels: ['wa_text'],
          sender: 'ai',
          toolCalls: { tools: r.toolLog, ...(r.interactive ? { interactive: r.interactive } : {}) },
          tokensIn: r.tokensIn,
          tokensOut: r.tokensOut,
        });
      } else if (r.toolLog.length) {
        // Escalated without a reply text: keep the tool log for staff (§7.4 logging)
        await this.store.addMessage({
          conversationId,
          direction: 'out',
          sender: 'system',
          type: 'text',
          body: `AI handed over: ${r.escalationReason ?? 'escalated'}`,
          status: 'sent',
          toolCalls: { tools: r.toolLog } as never,
          tokensIn: r.tokensIn,
          tokensOut: r.tokensOut,
        });
      }
      if (r.escalated) await this.handoff.toHuman(conversationId, r.escalationReason ?? 'escalated by AI', { notifyCustomer: !r.text });
    } catch (err) {
      if (!(err instanceof AgentFailure)) throw err;
      // §7.3: on LLM failure send the fallback and alert staff
      this.logger.error(`AI turn failed: ${err.message}`);
      await this.reply(customer, FALLBACK_REPLY, 'system');
      await this.handoff.toHuman(conversationId, 'AI unavailable', { notifyCustomer: false });
    }
  }

  private async reply(customer: Customer, text: string, sender: 'ai' | 'system') {
    await this.delivery.deliverOrQueue({ customerId: customer.id, text, channels: ['wa_text'], sender }).catch((e) => this.logger.warn(`reply failed: ${(e as Error).message}`));
  }
}
