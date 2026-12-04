import { createHmac } from 'node:crypto';
import { firstEventId, verifySignature } from './whatsapp-signature';

describe('WhatsApp webhook helpers', () => {
  const secret = 'test-secret';
  const raw = Buffer.from('{"object":"whatsapp_business_account"}');
  const good = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');

  it('accepts a valid signature', () => {
    expect(verifySignature(raw, good, secret)).toBe(true);
  });

  it('rejects a tampered body, missing header or missing secret', () => {
    expect(verifySignature(Buffer.from('{}'), good, secret)).toBe(false);
    expect(verifySignature(raw, undefined, secret)).toBe(false);
    expect(verifySignature(raw, good, '')).toBe(false);
  });

  it('builds distinct job ids for message and each status', () => {
    const wrap = (value: object) => ({ entry: [{ changes: [{ value }] }] });
    expect(firstEventId(wrap({ messages: [{ id: 'wamid.1' }] }))).toBe('msg_wamid.1');
    expect(firstEventId(wrap({ statuses: [{ id: 'wamid.1', status: 'read' }] }))).toBe('status_wamid.1_read');
    expect(firstEventId({})).toBeUndefined();
  });

  it('keys template updates by id, event and time, so a re-approval is not dropped', () => {
    const tpl = (event: string, time: number) => ({ entry: [{ id: 'waba', time, changes: [{ field: 'message_template_status_update', value: { event, message_template_id: 77 } }] }] });
    expect(firstEventId(tpl('APPROVED', 1))).toBe('tpl_77_APPROVED_1');
    expect(firstEventId(tpl('APPROVED', 2))).not.toBe(firstEventId(tpl('APPROVED', 1)));
    expect(firstEventId(tpl('APPROVED', 1))).not.toContain(':');
  });
});
