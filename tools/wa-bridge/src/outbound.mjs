// Sends what the Worker queued in bridgeSends. Same discipline as the Worker's outbox: claim with a
// short lease inside a transaction, send, then mark sent — so a crash or two bridges never double-send.
const COLLECTION = 'bridgeSends';
const LEASE_MS = 2 * 60_000;
const MAX_ATTEMPTS = 5;
const BATCH = 10;

const chatId = to => `${String(to).replace(/\D/g, '')}@c.us`;

async function claim(db, id) {
  return db.runTransaction(async tx => {
    const ref = db.collection(COLLECTION).doc(id);
    const snap = await tx.get(ref);
    if (!snap.exists) return null;
    const m = snap.data();
    if (m.status !== 'pending') return null;
    tx.update(ref, {
      status: 'sending',
      leaseUntil: new Date(Date.now() + LEASE_MS).toISOString(),
      attempts: (m.attempts ?? 0) + 1,
    });
    return m;
  });
}

async function deliver(client, MessageMedia, m) {
  const content = m.content ?? {};
  const to = chatId(m.to);
  if (content.type === 'image' && content.link) {
    const media = await MessageMedia.fromUrl(content.link, { unsafeMime: true });
    return client.sendMessage(to, media, { caption: content.caption ?? '' });
  }
  if (content.type === 'document' && content.link) {
    const media = await MessageMedia.fromUrl(content.link, { unsafeMime: true });
    // The URL is an R2 key with no name; keep the one the Worker already gave the file (receipts).
    if (content.filename) media.filename = content.filename;
    return client.sendMessage(to, media, { sendMediaAsDocument: true, caption: content.caption ?? '' });
  }
  // Reactions need the id of the message being reacted to, which a paired Web session does not share.
  if (content.type === 'reaction') return null;
  // Everything else (buttons, lists, templates) arrives pre-rendered as text by the Worker.
  return client.sendMessage(to, String(m.text ?? ''));
}

export function startOutbound({ db, client, MessageMedia, session, log, pollMs = 3000 }) {
  let busy = false;

  const releaseStuck = async () => {
    const now = new Date().toISOString();
    const stuck = await db.collection(COLLECTION)
      .where('phoneNumberId', '==', session.phoneNumberId)
      .where('status', '==', 'sending')
      .where('leaseUntil', '<=', now)
      .limit(BATCH)
      .get();
    for (const doc of stuck.docs) await doc.ref.update({ status: 'pending', leaseUntil: null });
  };

  const drain = async () => {
    await releaseStuck();
    const due = await db.collection(COLLECTION)
      .where('phoneNumberId', '==', session.phoneNumberId)
      .where('status', '==', 'pending')
      .orderBy('createdAt')
      .limit(BATCH)
      .get();
    for (const doc of due.docs) {
      const claimed = await claim(db, doc.id);
      if (!claimed) continue;   // another bridge (or a previous tick) took it
      const attempts = (claimed.attempts ?? 0) + 1;
      try {
        const sent = await deliver(client, MessageMedia, claimed);
        await db.collection(COLLECTION).doc(doc.id).update({
          status: 'sent',
          leaseUntil: null,
          sentAt: new Date().toISOString(),
          providerMessageId: sent?.id?._serialized ?? null,
        });
        log('info', 'bridge_sent', { session: session.id, id: doc.id, type: claimed.content?.type ?? 'text' });
      } catch (e) {
        const final = attempts >= MAX_ATTEMPTS;
        await db.collection(COLLECTION).doc(doc.id).update({
          status: final ? 'failed' : 'pending',
          leaseUntil: null,
          lastError: String(e?.message ?? e).slice(0, 200),
        });
        log('error', 'bridge_send_failed', { session: session.id, id: doc.id, final, error: String(e?.message ?? e).slice(0, 160) });
      }
    }
  };

  const tick = async () => {
    if (busy) return;
    busy = true;
    try { await drain(); } catch (e) { log('error', 'bridge_poll_failed', { session: session.id, error: String(e?.message ?? e) }); }
    finally { busy = false; }
  };

  const timer = setInterval(tick, pollMs);
  tick();
  return () => clearInterval(timer);
}
