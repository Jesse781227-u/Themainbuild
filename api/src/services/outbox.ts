// Messages produced by pipelines (receipts, owner alerts) are written to the outbox in the same
// transaction as the change that caused them, then sent from the queue. A message is sent at most
// once: it is claimed with a lease before sending and marked sent afterwards.
import { C } from '../db';
import type { OutboundContent } from './channel';
import type { Config } from '../config';
import type { Firestore } from '../lib/firestore';
import { increment } from '../lib/firestore';
import { log } from '../lib/logger';
import type { OutboxMessage } from './on-paid';
import { send, WindowClosedError, type Transport } from './channel';
import { buttons } from '../bots/common';

// A document (the receipt) on top of a button message.
const withHeader = (c: ReturnType<typeof buttons>, doc: { link: string; filename: string } | null): OutboundContent => (doc ? { ...c, interactive: { ...c.interactive, header: { type: 'document', document: doc } } } as OutboundContent : c);

const LEASE_MS = 2 * 60_000;
const MARKETING = new Set(['reach', 'broadcast']);
export const MAX_SEND_ATTEMPTS = 5;

export type OutboxResult = 'sent' | 'already_done' | 'busy' | 'blocked_window' | 'retry' | 'failed';

export async function processOutbox(db: Firestore, cfg: Config, transport: Transport, id: string, now = new Date()): Promise<OutboxResult> {
  const claimed = await db.runTransaction(async tx => {
    const m = (await tx.get(db.doc(C.outbox, id))) as OutboxMessage | null;
    if (!m || ['sent', 'blocked_window', 'failed'].includes(m.status)) return 'already_done' as const;
    if (m.status === 'sending' && m.leaseUntil && m.leaseUntil > now.toISOString()) return 'busy' as const;
    tx.update(db.doc(C.outbox, id), { status: 'sending', leaseUntil: new Date(now.getTime() + LEASE_MS).toISOString(), attempts: increment(1) });
    return { ...m, attempts: m.attempts + 1 };
  });
  if (typeof claimed === 'string') return claimed;

  try {
    // A customer who last talked to this shop inside the Relay chat gets order news there (receipt,
    // ready, out for delivery). Marketing always comes from the shop's own number.
    const viaRelay = claimed.audience === 'customer' && !MARKETING.has(claimed.kind) && ((await db.get(db.doc(C.conversations, claimed.conversationId)))?.via === 'relay');
    const from = claimed.audience === 'owner' ? { adminBot: true as const } : viaRelay || claimed.audience === 'shopper' ? { shopperBot: true as const } : { businessId: claimed.businessId };
    const base = { from, conversationId: claimed.conversationId, to: claimed.to, now };
    let messageId: string;
    let viaTemplate = false;
    if (claimed.paidTemplate && claimed.channel === 'whatsapp') {
      const t = claimed.paidTemplate;
      const components: Record<string, unknown>[] = [
        ...(t.headerImage ? [{ type: 'header', parameters: [{ type: 'image', image: { link: t.headerImage } }] }] : []),
        { type: 'body', parameters: t.params.map(text => ({ type: 'text', text: text.slice(0, 1000) })) },
      ];
      ({ messageId } = await send(db, cfg, transport, { ...base, content: { type: 'template', name: t.name, language: cfg.TEMPLATE_LANGUAGE, components } as OutboundContent }));
      await db.update(db.doc(C.outbox, id), { status: 'sent', leaseUntil: null, sentAt: new Date().toISOString(), providerMessageId: messageId, viaTemplate: true });
      return 'sent';
    }
    try {
      const doc = claimed.document ? { link: `${cfg.API_BASE_URL}${claimed.document.path}`, filename: claimed.document.filename } : null;
      const content: OutboundContent = claimed.content ? claimed.content : claimed.buttons?.length
        ? withHeader(buttons(claimed.text.slice(0, 1024), claimed.buttons.map(b => [b.id, b.title] as [string, string])), doc)
        : claimed.document
        ? { type: 'document', link: `${cfg.API_BASE_URL}${claimed.document.path}`, filename: claimed.document.filename, caption: claimed.text.slice(0, 1024) }
        : { type: 'text', text: claimed.text };
      ({ messageId } = await send(db, cfg, transport, { ...base, content }));
    } catch (e) {
      // Relay's number has no approved templates of the shop's: outside the window it waits.
      if (!(e instanceof WindowClosedError) || !claimed.template || claimed.channel !== 'whatsapp' || viaRelay || claimed.audience === 'shopper') throw e;
      // Outside the window: the approved template (Y11) carries the same information.
      const t = claimed.template;
      const name = { daily_summary: cfg.DAILY_SUMMARY_TEMPLATE, broadcast: cfg.BROADCAST_TEMPLATE, receipt: cfg.RECEIPT_TEMPLATE, buyer_request: cfg.BUYER_REQUEST_TEMPLATE }[t.key];
      ({ messageId } = await send(db, cfg, transport, { ...base, content: { type: 'template', name, language: cfg.TEMPLATE_LANGUAGE, components: [{ type: 'body', parameters: t.params.map(text => ({ type: 'text', text: text.slice(0, 1000) })) }, ...(t.payloads ?? []).map((payload, index) => ({ type: 'button', sub_type: 'quick_reply', index: String(index), parameters: [{ type: 'payload', payload }] }))] } }));
      viaTemplate = true;
    }
    await db.update(db.doc(C.outbox, id), { status: 'sent', leaseUntil: null, sentAt: new Date().toISOString(), providerMessageId: messageId, viaTemplate });
    return 'sent';
  } catch (e) {
    if (e instanceof WindowClosedError) {
      await db.update(db.doc(C.outbox, id), { status: 'blocked_window', leaseUntil: null });
      log('warn', 'outbox_window_closed', { outboxId: id, kind: claimed.kind });
      return 'blocked_window';
    }
    const final = claimed.attempts >= MAX_SEND_ATTEMPTS;
    await db.update(db.doc(C.outbox, id), { status: final ? 'failed' : 'pending', leaseUntil: null, lastError: String(e instanceof Error ? e.message : e).slice(0, 200) });
    log('error', 'outbox_send_failed', { outboxId: id, kind: claimed.kind, attempt: claimed.attempts, error: String(e instanceof Error ? e.message : e).slice(0, 200) });
    return final ? 'failed' : 'retry';
  }
}

export async function findStuckOutbox(db: Firestore, now = new Date(), limit = 50) {
  const cutoff = new Date(now.getTime() - LEASE_MS).toISOString();
  const pending = await db.query(C.outbox, [['status', '==', 'pending'], ['createdAt', '<=', cutoff]], { limit });
  const expired = await db.query(C.outbox, [['status', '==', 'sending'], ['leaseUntil', '<=', now.toISOString()]], { limit });
  return [...pending, ...expired].map(m => m._id);
}
