// A message arrives in a paired WhatsApp Web session → sign it exactly as Meta would → POST it to the
// Worker's webhook. From there the existing pipeline takes over: verify, save, ack, queue, route.
// Photos, voice notes and PDFs are uploaded to the Worker first, which stores them in R2 and returns the
// id the bots read (see media.mjs and payload.mjs).
import { digits, inboundPayload, sign } from './payload.mjs';
import { uploadMedia } from './media.mjs';

const SKIP_JIDS = new Set(['status@broadcast']);
// WhatsApp Web's names → the Meta message types the bots understand.
const MEDIA_KINDS = { image: 'image', document: 'document', audio: 'audio', ptt: 'audio' };

export function wireInbound({ client, session, apiUrl, secret, opsKey, log }) {
  client.on('message', async msg => {
    try {
      if (msg.fromMe || SKIP_JIDS.has(msg.from) || String(msg.from).endsWith('@g.us')) return;
      const kind = msg.type === 'chat' ? 'text' : MEDIA_KINDS[msg.type];
      if (!kind) {
        log('warn', 'inbound_unsupported', { session: session.id, type: msg.type });
        return;
      }

      let media;
      if (kind !== 'text') {
        if (!msg.hasMedia) {
          log('warn', 'inbound_no_media', { session: session.id, type: msg.type });
          return;
        }
        const file = await msg.downloadMedia();
        if (!file?.data) throw new Error('MEDIA_DOWNLOAD_EMPTY');
        const id = await uploadMedia({ apiUrl, opsKey, data: file.data, mimeType: file.mimetype, filename: file.filename });
        // An image's or document's caption is the person's words; a voice note has none.
        media = { id, mimeType: file.mimetype, filename: file.filename, caption: kind === 'audio' ? '' : msg.body };
        log('info', 'inbound_media_forwarded', { session: session.id, type: kind, id });
      }

      const from = digits(msg.from);
      if (!from) return;
      const payload = inboundPayload({
        phoneNumberId: session.phoneNumberId,
        displayPhoneNumber: session.displayPhoneNumber,
        from,
        id: msg.id?._serialized ?? `bridge-${Date.now()}`,
        name: msg._data?.notifyName ?? '',
        type: kind,
        text: msg.body,
        media,
        timestamp: msg.timestamp,
      });
      const raw = JSON.stringify(payload);
      const res = await fetch(`${apiUrl}/api/v1/webhooks/meta`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw, secret) },
        body: raw,
      });
      if (!res.ok) log('error', 'inbound_rejected', { session: session.id, status: res.status });
      else log('info', 'inbound_forwarded', { session: session.id, type: kind, from: from.replace(/^(\d{4})\d+(\d{2})$/, '$1****$2') });
    } catch (e) {
      log('error', 'inbound_failed', { session: session.id, error: String(e?.message ?? e).slice(0, 160) });
    }
  });
}
