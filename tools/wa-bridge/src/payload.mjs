// The Meta-shaped webhook the Worker already knows how to verify and parse (api/scripts/simulate-webhook.ts
// builds the same shape). Keeping the bridge on Meta's contract means inbound needs no new route, no new
// signature scheme and no new idempotency story: /api/v1/webhooks/meta does all of it.
//
// Media is the one place the contract bends: Meta sends a media *id* the Worker resolves through Graph,
// but WhatsApp Web hands the bridge the bytes. So the bridge uploads them to /internal/media and puts
// the resulting R2 id (`bridgemedia_…`) where Meta would put its id — fetchMedia() reads it back from the
// same bucket.
import crypto from 'node:crypto';

export const digits = jid => String(jid ?? '').split('@')[0].replace(/\D/g, '');

// media: { id, mimeType, filename?, caption? } for image/document/audio
export function inboundPayload(o) {
  const ts = String(o.timestamp ?? Math.floor(Date.now() / 1000));
  const base = { from: o.from, id: o.id, timestamp: ts };
  const media = o.media ?? {};
  const captionText = o.caption ?? media.caption;
  const caption = captionText ? { caption: String(captionText).slice(0, 1000) } : {};

  let message;
  if (!o.type || o.type === 'text') {
    message = { ...base, type: 'text', text: { body: String(o.text ?? '') } };
  } else if (o.type === 'image') {
    message = { ...base, type: 'image', image: { id: media.id, mime_type: media.mimeType ?? 'image/jpeg', ...caption } };
  } else if (o.type === 'document') {
    message = { ...base, type: 'document', document: { id: media.id, mime_type: media.mimeType ?? 'application/pdf', filename: media.filename || 'file', ...caption } };
  } else if (o.type === 'audio') {
    // WhatsApp Web voice notes are OGG/Opus; OpenAI transcribes them like Meta's.
    message = { ...base, type: 'audio', audio: { id: media.id, mime_type: media.mimeType ?? 'audio/ogg', voice: true } };
  } else {
    throw new Error(`unsupported message type ${o.type}`);
  }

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
          messages: [message],
        },
      }],
    }],
  };
}

export const sign = (raw, secret) => 'sha256=' + crypto.createHmac('sha256', secret).update(raw).digest('hex');
