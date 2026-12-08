// The Meta-shaped webhook the Worker already knows how to verify and parse (api/scripts/simulate-webhook.ts
// builds the same shape). Keeping the bridge on Meta's contract means inbound needs no new route, no new
// signature scheme and no new idempotency story: /api/v1/webhooks/meta does all of it.
import crypto from 'node:crypto';

export const digits = jid => String(jid ?? '').split('@')[0].replace(/\D/g, '');

export function inboundPayload(o) {
  const ts = String(o.timestamp ?? Math.floor(Date.now() / 1000));
  const text = { from: o.from, id: o.id, timestamp: ts, type: 'text', text: { body: String(o.text ?? '') } };
  return {
    object: 'whatsapp_business_account',
    entry: [{
      id: 'bridge',
      changes: [{
        field: 'messages',
        value: {
          messaging_product: 'whatsapp',
          metadata: { display_phone_number: o.displayPhoneNumber ?? '', phone_number_id: o.phoneNumberId },
          contacts: [{ wa_id: o.from, profile: { name: o.name || 'WhatsApp user' } }],
          messages: [text],
        },
      }],
    }],
  };
}

export const sign = (raw, secret) => 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
