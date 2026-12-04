import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Picks a stable BullMQ jobId so a webhook retried by Meta is enqueued only once (§6.2).
 * Status updates reuse the message id (sent → delivered → read), so the status is part of the key.
 * BullMQ job ids may not contain ":".
 */
export function firstEventId(body: any): string | undefined {
  const value = body?.entry?.[0]?.changes?.[0]?.value;
  const msg = value?.messages?.[0];
  if (msg?.id) return `msg_${msg.id}`;
  const st = value?.statuses?.[0];
  if (st?.id) return `status_${st.id}_${st.status}`;
  const field = body?.entry?.[0]?.changes?.[0]?.field;
  if (field === 'account_update' && value?.event) return `acct_${body.entry[0].id ?? 'x'}_${value.event}_${body.entry[0].time ?? Date.now()}`;
  // The same template can be APPROVED again after a resubmission, so entry.time is part of the key
  if (value?.message_template_id !== undefined) {
    return `tpl_${value.message_template_id}_${value.event ?? value.new_category ?? 'update'}_${body.entry[0].time ?? Date.now()}`;
  }
  return undefined;
}

/** HMAC-SHA256 over the raw body, compared in constant time with X-Hub-Signature-256. */
export function verifySignature(rawBody: Buffer | undefined, header: string | undefined, secret: string): boolean {
  if (!rawBody || !header || !secret) return false;
  const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
  return header.length === expected.length && timingSafeEqual(Buffer.from(header), Buffer.from(expected));
}
