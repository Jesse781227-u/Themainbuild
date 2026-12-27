// For the people at Relay who pay out by hand until the Bachs payouts API exists, and who check KYC.
// Off (404) unless OPS_API_KEY is set; every call needs "Authorization: Bearer <OPS_API_KEY>".
//   GET  /api/v1/internal/payouts/:id        the payout and the full bank details to pay it
//   POST /api/v1/internal/payouts/:id        { "status": "paid", "reference": "..." } or { "status": "failed", "reason": "..." }
//   POST /api/v1/internal/kyc/:businessId    { "status": "verified" } or { "status": "rejected", "reason": "..." }
// The owner is told on WhatsApp either way. A failed payout goes back into the wallet.
//   POST /api/v1/internal/media              { "data": "<base64>", "mimeType": "image/jpeg", "filename": "..." } → { id }
//                                            (tools/wa-bridge/ uploads inbound photos, voice notes and PDFs here)
//   POST /api/v1/internal/connect/:businessId { "phoneNumberId": "...", "wabaId": "...", "accessToken": "..." }
//   DELETE /api/v1/internal/connect/:businessId
//                                            connecting a shop's own number without Embedded Signup
//   GET  /api/v1/internal/shoppers?days=30   finding and buying: searches, found, paid, came back, most missing
import { Hono } from 'hono';
import { shopperStats } from '../services/shopper-stats';
import { storeBridgeMedia } from '../services/bridge-media';
import { submitShopTemplates } from '../services/go-live';
import { z } from 'zod';
import { getConfig } from '../config';
import { C, getDb } from '../db';
import type { Env } from '../env';
import { safeEqual } from '../lib/crypto';
import { log } from '../lib/logger';
import { formatKobo } from '../lib/money';
import type { Business } from '../domain/business';
import { adminConversationId } from '../services/conversations';
import { enqueue } from '../services/queue';
import { bankLine, getKyc, kycDetails, settlePayout, type Payout } from '../services/wallet';
import { removeWhatsAppConnection, saveWhatsAppConnection } from '../services/whatsapp';

// Media from the WhatsApp Web bridge (tools/wa-bridge/): WhatsApp Web hands it the bytes, so it uploads
// them here and the webhook carries an R2 key. Same limits as the dev chat upload.
const mediaBody = z.object({ data: z.string().min(1), mimeType: z.string().min(3).max(100), filename: z.string().max(200).optional() });

// Connecting a shop's own number without Embedded Signup (pilot onboarding, and break-glass later):
// the operator reads the ids and a System User token from Meta and hands them over once.
const connectBody = z.object({
  phoneNumberId: z.string().trim().min(3).max(64),
  wabaId: z.string().trim().min(3).max(64).optional(),
  accessToken: z.string().min(10).max(4096),
  verify: z.boolean().optional(),   // default true: ask Meta whether the token can read the number
});

const payoutBody = z.union([
  z.object({ status: z.literal('paid'), reference: z.string().trim().max(120).optional() }),
  z.object({ status: z.literal('failed'), reason: z.string().trim().max(200).optional() }),
]);
const kycBody = z.union([z.object({ status: z.literal('verified') }), z.object({ status: z.literal('rejected'), reason: z.string().trim().max(200).optional() })]);

export function internalRoutes(deps: { fetch?: typeof fetch } = {}) {
  const internalFetch = deps.fetch;
  const r = new Hono<{ Bindings: Env }>();

  r.use('*', async (c, next) => {
    const key = getConfig(c.env).OPS_API_KEY;
    if (!key) return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Not found.' } }, 404);
    const sent = (c.req.header('authorization') ?? '').replace(/^Bearer\s+/i, '');
    if (!sent || !safeEqual(sent, key)) return c.json({ success: false, error: { code: 'UNAUTHORIZED', message: 'Wrong or missing key.' } }, 401);
    await next();
  });

  // Tells the owner, through the outbox (sent inside their 24-hour window).
  const tellOwner = async (env: Env, business: Business, kind: string, key: string, text: string, buttons?: { id: string; title: string }[]) => {
    if (!business.ownerPhone) return;
    const db = getDb(env);
    const id = `${business.id}_${kind}_${key}`.replace(/[^A-Za-z0-9_-]/g, '_');
    const created = await db.create(db.doc(C.outbox, id), { id, businessId: business.id, audience: 'owner', channel: 'whatsapp', to: business.ownerPhone, conversationId: adminConversationId(business.ownerPhone), kind, text, status: 'pending', attempts: 0, createdAt: new Date().toISOString(), ...(buttons ? { buttons } : {}) });
    if (created) await enqueue(env, [{ kind: 'outbox', messageId: id }]);
  };

  r.get('/payouts/:id', async c => {
    const db = getDb(c.env);
    const p = (await db.get(db.doc(C.payouts, c.req.param('id')))) as Payout | null;
    if (!p) return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'No such payout.' } }, 404);
    const kyc = await getKyc(db, p.businessId);
    return c.json({ success: true, payout: p, bank: kyc ? kycDetails(getConfig(c.env), kyc) : null });
  });

  r.post('/payouts/:id', async c => {
    const body = payoutBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Send {"status":"paid"} or {"status":"failed"}.' } }, 400);
    const db = getDb(c.env);
    const id = c.req.param('id');
    const existing = (await db.get(db.doc(C.payouts, id))) as Payout | null;
    if (!existing) return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'No such payout.' } }, 404);
    const res = await settlePayout(db, existing.businessId, id, body.data.status === 'paid' ? { status: 'paid', reference: body.data.reference ?? null } : { status: 'failed', reason: body.data.reason ?? null });
    if (!res.ok) return c.json({ success: false, error: { code: res.reason.toUpperCase(), message: res.reason === 'already_settled' ? `Already ${res.payout?.status}.` : 'No such payout.' } }, 409);
    const business = (await db.get(db.doc(C.businesses, existing.businessId))) as Business | null;
    const p = res.payout;
    if (business) {
      if (p.status === 'paid') await tellOwner(c.env, business, 'payout_paid', id, `✅ ${formatKobo(p.amountKobo)} has been sent to ${p.bank.name} ••${p.bank.last4} (withdrawal ${p.id}).`, [{ id: 'act:wallet', title: 'My wallet' }, { id: 'act:menu', title: 'Menu' }]);
      else await tellOwner(c.env, business, 'payout_failed', id, `⚠️ Withdrawal ${p.id} of ${formatKobo(p.amountKobo)} didn't go through${p.reason ? ` (${p.reason})` : ''}. The money is back in your wallet. Reply *CALL* if you need help.`, [{ id: 'act:wallet', title: 'My wallet' }, { id: 'act:call', title: 'Talk to a person' }]);
    }
    log('info', 'payout_settled', { businessId: existing.businessId, payoutId: id, status: p.status });
    return c.json({ success: true, payout: p });
  });

  // How finding and buying is going (services/shopper-stats.ts). Totals only, no phone numbers.
  r.get('/shoppers', async c => {
    const days = Math.min(365, Math.max(1, Math.floor(Number(c.req.query('days'))) || 30));
    return c.json({ success: true, stats: await shopperStats(getDb(c.env), days) });
  });

  // Send (or resend) a shop's marketing templates to Meta for review.
  r.post('/templates/:businessId', async c => {
    const db = getDb(c.env);
    const business = (await db.get(db.doc(C.businesses, c.req.param('businessId')))) as Business | null;
    if (!business) return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'No such shop.' } }, 404);
    const results = await submitShopTemplates(db, getConfig(c.env), { ...business, id: c.req.param('businessId') }, internalFetch ?? fetch);
    return c.json({ success: true, results });
  });

  r.post('/kyc/:businessId', async c => {
    const body = kycBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Send {"status":"verified"} or {"status":"rejected","reason":"..."}.' } }, 400);
    const db = getDb(c.env);
    const businessId = c.req.param('businessId');
    const kyc = await getKyc(db, businessId);
    if (!kyc) return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'No details submitted for that shop.' } }, 404);
    const reason = body.data.status === 'rejected' ? body.data.reason ?? null : null;
    await db.update(db.doc(C.kyc, businessId), { status: body.data.status, reason, reviewedAt: new Date().toISOString() });
    const business = (await db.get(db.doc(C.businesses, businessId))) as Business | null;
    if (business) {
      if (body.data.status === 'verified') await tellOwner(c.env, business, 'kyc_verified', kyc.submittedAt, `You're verified ✅ You can now withdraw to ${bankLine(kyc)}.`, [{ id: 'act:withdraw', title: 'Withdraw now' }, { id: 'act:menu', title: 'Menu' }]);
      else await tellOwner(c.env, business, 'kyc_rejected', kyc.submittedAt, `We couldn't confirm your bank details${reason ? `: ${reason}` : ''}. Please verify again with the details exactly as your bank has them.`, [{ id: 'act:verify', title: 'Verify again' }, { id: 'act:call', title: 'Talk to a person' }]);
    }
    log('info', 'kyc_reviewed', { businessId, status: body.data.status });
    return c.json({ success: true, status: body.data.status });
  });

  // A photo, voice note or PDF the bridge received. Stored in R2; the caller puts `id` in the webhook
  // payload's media object, and fetchMedia() reads it back from the same bucket.
  r.post('/media', async c => {
    const body = mediaBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Send {"data": "<base64>", "mimeType": "image/jpeg", "filename": "..."}.' } }, 400);
    if (!c.env.PRODUCT_IMAGES) return c.json({ success: false, error: { code: 'NO_STORAGE', message: 'The R2 binding is missing.' } }, 500);
    const bytes = Buffer.from(body.data.data, 'base64');
    const stored = await storeBridgeMedia(c.env.PRODUCT_IMAGES, body.data.mimeType, bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer);
    if ('error' in stored) {
      const status = stored.error === 'UNSUPPORTED_TYPE' ? 415 : stored.error === 'FILE_TOO_BIG' ? 413 : 400;
      const message = stored.error === 'UNSUPPORTED_TYPE' ? `Unsupported media type ${stored.mimeType ?? body.data.mimeType}.` : stored.error === 'FILE_TOO_BIG' ? 'Files up to 15 MB.' : 'The file is empty.';
      return c.json({ success: false, error: { code: stored.error, message } }, status);
    }
    log('info', 'bridge_media_uploaded', { id: stored.id, mimeType: stored.mimeType, bytes: stored.bytes });
    return c.json({ success: true, id: stored.id, bytes: stored.bytes });
  });

  // Connect a shop's own WhatsApp number from ids and a System User token, without Embedded Signup.
  // Writes exactly what the signup flow writes, so routing, sending and webhooks all work unchanged.
  r.post('/connect/:businessId', async c => {
    const businessId = c.req.param('businessId');
    const body = connectBody.safeParse(await c.req.json().catch(() => null));
    if (!body.success) return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Send {"phoneNumberId":"...","wabaId":"...","accessToken":"..."}.' } }, 400);
    const { phoneNumberId, wabaId, accessToken } = body.data;
    const db = getDb(c.env);
    const cfg = getConfig(c.env);
    const business = (await db.get(db.doc(C.businesses, businessId))) as { id?: string } | null;
    if (!business) return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'No such shop.' } }, 404);

    // One number, one shop: refuse a number another shop already owns.
    const claimed = await db.get(db.doc(C.channelAccounts, `whatsapp_${phoneNumberId}`));
    if (claimed?.businessId && String(claimed.businessId) !== businessId) {
      return c.json({ success: false, error: { code: 'NUMBER_IN_USE', message: 'That number is already connected to another shop.' } }, 409);
    }

    type MetaNumber = { display_phone_number?: string; verified_name?: string };
    let meta: MetaNumber | null = null;
    if (body.data.verify !== false) {
      const doFetch = internalFetch ?? fetch;
      const res = await doFetch(`https://graph.facebook.com/${cfg.META_GRAPH_VERSION}/${encodeURIComponent(phoneNumberId)}?fields=display_phone_number,verified_name`, {
        headers: { authorization: `Bearer ${accessToken}` },
      });
      if (!res.ok) {
        const detail = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        return c.json({ success: false, error: { code: 'META_TOKEN_REJECTED', message: `Meta refused the token for that number (${res.status}${detail.error?.message ? `: ${detail.error.message}` : ''}).` } }, 400);
      }
      meta = (await res.json().catch(() => null)) as MetaNumber | null;
    }

    // Re-connecting a shop with a different number must not leave the old number routed to it.
    const previous = await db.get(db.doc(C.whatsappConnections, businessId));
    const previousId = previous?.phoneNumberId ? String(previous.phoneNumberId) : null;
    if (previousId && previousId !== phoneNumberId) await db.delete(db.doc(C.channelAccounts, `whatsapp_${previousId}`));

    await saveWhatsAppConnection(db, cfg, { businessId, wabaId: wabaId ?? '', phoneNumberId, accessToken });
    log('info', 'whatsapp_connected_by_hand', { businessId, phoneNumberId, verified: Boolean(meta) });
    return c.json({
      success: true, businessId, phoneNumberId,
      displayPhoneNumber: meta?.display_phone_number ?? null,
      verifiedName: meta?.verified_name ?? null,
    });
  });

  // Disconnect a shop's number (undo the above, or take a shop off the pilot).
  r.delete('/connect/:businessId', async c => {
    const businessId = c.req.param('businessId');
    const db = getDb(c.env);
    const { phoneNumberId } = await removeWhatsAppConnection(db, businessId);
    if (!phoneNumberId) return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'That shop has no WhatsApp number connected.' } }, 404);
    log('info', 'whatsapp_disconnected_by_hand', { businessId, phoneNumberId });
    return c.json({ success: true, businessId, phoneNumberId });
  });

  return r;
}
