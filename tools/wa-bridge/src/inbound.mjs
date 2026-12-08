// A message arrives in a paired WhatsApp Web session → sign it exactly as Meta would → POST it to the
// Worker's webhook. From there the existing pipeline takes over: verify, save, ack, queue, route.
import { digits, inboundPayload, sign } from './payload.mjs';

const SKIP_JIDS = new Set(['status@broadcast']);

export function wireInbound({ client, session, apiUrl, secret, log }) {
  client.on('message', async msg => {
    try {
      if (msg.fromMe || SKIP_JIDS.has(msg.from) || String(msg.from).endsWith('@g.us')) return;
      // v1 is text only: photos, voice notes, PDFs and locations need a media upload path first (see README).
      if (msg.type !== 'chat') {
        log('warn', 'inbound_media_skipped', { session: session.id, type: msg.type });
        return;
      }
      const from = digits(msg.from);
      if (!from) return;
      const payload = inboundPayload({
        phoneNumberId: session.phoneNumberId,
        displayPhoneNumber: session.displayPhoneNumber,
        from,
        id: msg.id?._serialized ?? `bridge-${Date.now()}`,
        name: msg._data?.notifyName ?? '',
        text: msg.body,
        timestamp: msg.timestamp,
      });
      const raw = JSON.stringify(payload);
      const res = await fetch(`${apiUrl}/api/v1/webhooks/meta`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-hub-signature-256': sign(raw, secret) },
        body: raw,
      });
      if (!res.ok) log('error', 'inbound_rejected', { session: session.id, status: res.status });
      else log('info', 'inbound_forwarded', { session: session.id, from: from.replace(/^(\d{4})\d+(\d{2})$/, '$1****$2') });
    } catch (e) {
      log('error', 'inbound_failed', { session: session.id, error: String(e?.message ?? e).slice(0, 160) });
    }
  });
}
