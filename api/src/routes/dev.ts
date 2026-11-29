// Development only: WhatsApp-style chat screens for trying the bots without WhatsApp.
//   /dev/owner     a brand-new business owner chatting with the Relay Admin Bot (signup from "Hi")
//   /dev/customer  a customer chatting with the shop that owner created
//   /dev/shopper   a shopper texting Relay's shoppers' number: cards from every live shop; a card's
//                  "Chat with seller" opens /dev/customer for that shop, with the message typed in
// Open both in two tabs (the customer tab finds the owner tab's shop through localStorage). The
// shop needs a WhatsApp number before customers can reach it: the connect link from signup offers a
// test-mode connect here (POST /dev/connect/:token) that gives it a pretend number.
// Messages typed on a page become signed Meta webhooks and go through the real webhook → queue →
// bot path; replies are captured by send() in log mode (devMessages) and shown on the page.
// Every route here 404s unless RELAY_ENV is development and META_SEND_MODE is log.
import { Hono, type ExecutionContext } from 'hono';
import { commandsPayload } from '../bots/actions';
import { getConfig, type Config } from '../config';
import { C, getDb } from '../db';
import { chatPage } from '../dev/page';
import type { Env } from '../env';
import { hmacSha256Hex } from '../lib/crypto';
import { adminConversationId, customerConversationId } from '../services/conversations';
import { shopperBotNumber } from '../services/channel';
import { getSignupSession } from '../services/signup';
import { readOwner } from '../services/owners';
import { goLive } from '../services/go-live';
import { enqueue } from '../services/queue';
import { saveWhatsAppConnection } from '../services/whatsapp';
import { DEV_MEDIA_PREFIX, devMediaKey } from '../bots/common';

const MAX_UPLOAD_BYTES = 15_000_000;
// Changes every time wrangler dev reloads this module (i.e. on every code change).
// Set on the first request after each reload (Workers report time 0 at startup), so it changes
// every time wrangler dev reloads this module, i.e. on every code change.
let BOOT = '';

type Choice = { id: string; title: string; kind: 'button' | 'list' };
const CUSTOMER_PHONE = '2348090000001';

export const isDevChat = (cfg: Pick<Config, 'RELAY_ENV' | 'META_SEND_MODE'>) => cfg.RELAY_ENV === 'development' && cfg.META_SEND_MODE === 'log';

type Upload = { mediaId: string; kind: 'image' | 'document'; mimeType: string; filename: string; caption: string };

function payload(o: { botNumber: string; from: string; text: string; choice?: Choice; upload?: Upload; name?: string; id: string }) {
  const id = o.id;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const u = o.upload;
  const message = u
    ? (u.kind === 'image'
      ? { from: o.from, id, timestamp, type: 'image', image: { id: u.mediaId, mime_type: u.mimeType, ...(u.caption ? { caption: u.caption } : {}) } }
      : { from: o.from, id, timestamp, type: 'document', document: { id: u.mediaId, mime_type: u.mimeType, filename: u.filename, ...(u.caption ? { caption: u.caption } : {}) } })
    : o.choice
    ? { from: o.from, id, timestamp, type: 'interactive', interactive: o.choice.kind === 'list' ? { type: 'list_reply', list_reply: { id: o.choice.id, title: o.choice.title } } : { type: 'button_reply', button_reply: { id: o.choice.id, title: o.choice.title } } }
    : { from: o.from, id, timestamp, type: 'text', text: { body: o.text } };
  return { object: 'whatsapp_business_account', entry: [{ id: 'waba-dev', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550000000', phone_number_id: o.botNumber }, contacts: [{ wa_id: o.from, profile: { name: o.name ?? '' } }], messages: [message] } }] }] };
}

// The profile name typed in the chat screen's menu (none by default: no made-up people).
const profileName = (s: unknown) => (typeof s === 'string' && s.trim() ? s.trim().slice(0, 40) : undefined);
const digits = (s: unknown) => String(s ?? '').replace(/\D/g, '');

export function devRoutes(getApp: () => { fetch: (req: Request, env: Env, ctx?: ExecutionContext) => Response | Promise<Response> }) {
  const r = new Hono<{ Bindings: Env }>();

  r.use('*', async (c, next) => {
    if (!isDevChat(getConfig(c.env))) return c.json({ success: false, error: { code: 'NOT_FOUND', message: 'Route not found.' } }, 404);
    if (!BOOT) BOOT = String(Date.now());
    await next();
  });

  r.get('/', c => c.redirect('/dev/owner'));
  // What "npm run sync:commands" sets on the real Admin Bot number, shown the same way here.
  const ownerAutomation = () => { const p = commandsPayload(); return { commands: p.commands.map(x => ({ name: x.command_name, hint: x.command_description })), iceBreakers: p.prompts }; };
  r.get('/owner', c => c.html(chatPage({ role: 'owner', botNumber: getConfig(c.env).ADMIN_BOT_PHONE_NUMBER_ID ?? '', title: 'Relay', subtitle: 'Business account', defaultPhone: '', boot: BOOT, photoUrl: '/logo.png', ...ownerAutomation() })));
  r.get('/customer', c => c.html(chatPage({ role: 'customer', botNumber: '', title: 'Shop', subtitle: 'Business account', defaultPhone: CUSTOMER_PHONE, boot: BOOT })));
  r.get('/shopper', c => c.html(chatPage({ role: 'shopper', botNumber: shopperBotNumber(getConfig(c.env)) ?? '', title: 'Relay', subtitle: 'Business account', defaultPhone: '', boot: BOOT, photoUrl: '/logo.png' })));
  // Every connected test shop, with a link to order from it (mock shops come from npm run seed:shops).
  r.get('/shops', async c => {
    const db = getDb(c.env);
    const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]!));
    const rows: { name: string; where: string; kind: string; wa: string; owner: string }[] = [];
    for (const conn of await db.query(C.whatsappConnections, [['status', '==', 'connected']])) {
      const b = await db.get(db.doc(C.businesses, String(conn.businessId)));
      if (!b || b.status === 'deleted' || !digits(b.whatsappDisplayNumber)) continue;
      rows.push({ name: String(b.name), where: [b.area, b.city].filter(Boolean).join(', '), kind: String(b.category ?? ''), wa: digits(b.whatsappDisplayNumber), owner: digits(b.ownerPhone) });
    }
    rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name));
    const list = rows.map(r => `<li><a href="/dev/customer?wa=${r.wa}" target="_blank" rel="noopener"><b>${esc(r.name)}</b></a> <span>${esc(r.where)}</span> <a class="o" href="/dev/owner?as=${r.owner}" target="_blank" rel="noopener">owner chat</a></li>`).join('');
    return c.html(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Test shops</title><style>body{font:15px/1.5 system-ui,sans-serif;max-width:640px;margin:24px auto;padding:0 16px;color:#111b21}li{padding:8px 0;border-bottom:1px solid #e9edef;list-style:none}a{color:#008069;text-decoration:none}span{color:#667781;margin-left:6px}.o{float:right;font-size:13px}ul{padding:0}</style></head><body><h1>Test shops</h1><p>Tap a shop to chat with it as a customer. <a href="/dev/shopper" target="_blank" rel="noopener">Shopper search</a></p>${rows.length ? `<ul>${list}</ul>` : '<p>No shops yet. Run <code>npm run seed:shops</code> in api/, or sign one up in the <a href="/dev/owner">owner chat</a>.</p>'}</body></html>`);
  });
  // Open chat screens reload themselves when the local server restarts with new code.
  r.get('/version', c => c.json({ boot: BOOT }));

  // The shop owned by a phone number, if it has a (test) WhatsApp number yet.
  // Falls back to the most recently connected shop when the owner tab's current number has none
  // (e.g. the owner tab was switched to a new number after signing up).
  r.get('/shop', async c => {
    const db = getDb(c.env);
    // A shop by its WhatsApp number (a shopper tapped "Chat with seller").
    const wa = digits(c.req.query('wa'));
    if (wa) {
      for (const conn of await db.query(C.whatsappConnections, [['status', '==', 'connected']])) {
        const b = await db.get(db.doc(C.businesses, String(conn.businessId)));
        if (b && b.status !== 'deleted' && digits(b.whatsappDisplayNumber) === wa) return c.json({ shop: { botNumber: String(conn.phoneNumberId), name: String(b.name), photoUrl: b.profilePhotoUrl ?? null } });
      }
      return c.json({ shop: null, reason: 'not_connected' });
    }
    const owner = await db.get(db.doc(C.ownerPhones, `+${digits(c.req.query('owner'))}`));
    const active = readOwner(owner)?.activeBusinessId;
    const business = active ? await db.get(db.doc(C.businesses, active)) : null;
    const conn = business ? await db.get(db.doc(C.whatsappConnections, String(business.id))) : null;
    if (business && conn?.status === 'connected') return c.json({ shop: { botNumber: String(conn.phoneNumberId), name: String(business.name), photoUrl: business.profilePhotoUrl ?? null } });
    const latest = (await db.query(C.whatsappConnections, [['status', '==', 'connected']])).sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')))[0];
    const latestBiz = latest ? await db.get(db.doc(C.businesses, String(latest.businessId))) : null;
    if (latest && latestBiz && latestBiz.status !== 'deleted') return c.json({ shop: { botNumber: String(latest.phoneNumberId), name: String(latestBiz.name), photoUrl: latestBiz.profilePhotoUrl ?? null } });
    if (!business) return c.json({ shop: null, reason: 'no_business' });
    return c.json({ shop: null, reason: 'not_connected', name: business.name });
  });

  // Test-mode "Connect WhatsApp": a pretend number, stored exactly like a real connection.
  r.post('/connect/:token', async c => {
    const db = getDb(c.env);
    const cfg = getConfig(c.env);
    const token = c.req.param('token');
    const session = await getSignupSession(db, token);
    if (!session) return c.json({ success: false, error: { code: 'LINK_EXPIRED', message: 'This link has expired or was already used.' } }, 404);
    const phoneNumberId = `dev${digits(session.businessId) || '0'}${String(Date.now()).slice(-6)}`;
    await saveWhatsAppConnection(db, cfg, { businessId: session.businessId, wabaId: 'waba-dev', phoneNumberId, accessToken: 'local-log-mode-placeholder' });
    const at = new Date().toISOString();
    // Each test shop gets its own pretend number, so a shopper's card can open the right one.
    const n = String(Date.now()).slice(-7);
    await db.update(db.doc(C.businesses, session.businessId), { status: 'active', whatsappDisplayNumber: `+234 800 ${n.slice(0, 3)} ${n.slice(3)}`, updatedAt: at });
    await db.update(db.doc(C.signupSessions, token), { usedAt: at, reminderDueAt: null });
    await goLive(db, cfg, { businessId: session.businessId, enqueue: jobs => enqueue(c.env, jobs) });
    return c.json({ success: true });
  });

  // A message typed on a chat screen: record it, then deliver it exactly as Meta would.
  r.post('/send', async c => {
    const cfg = getConfig(c.env);
    const body = await c.req.json<{ botNumber: string; phone: string; text?: string; choice?: Choice; name?: string }>();
    const from = digits(body.phone);
    if (!body.botNumber || from.length < 8) return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'botNumber and phone are required.' } }, 400);
    const text = String(body.choice?.title ?? body.text ?? '').slice(0, 4000);
    if (!text) return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'Type a message.' } }, 400);
    const db = getDb(c.env);
    const at = new Date().toISOString();
    const wamid = `wamid.dev.${crypto.randomUUID()}`;
    await db.set(db.doc(C.devMessages, `${at}_${crypto.randomUUID()}`), { phone: `+${from}`, botNumber: body.botNumber, direction: 'in', content: { type: 'text', text }, messageId: wamid, at });
    const raw = JSON.stringify(payload({ botNumber: body.botNumber, from, text, choice: body.choice, name: profileName(body.name), id: wamid }));
    const req = new Request(new URL('/api/v1/webhooks/meta', c.req.url), { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${hmacSha256Hex(cfg.META_APP_SECRET ?? '', raw)}` }, body: raw });
    let ctx: ExecutionContext | undefined;
    try { ctx = c.executionCtx; } catch { ctx = undefined; }
    const res = await getApp().fetch(req, c.env, ctx);
    return c.json({ success: res.status === 200, status: res.status });
  });

  // A photo or file attached on a chat screen (📎 / 📷): kept in R2 like Meta would keep it, then
  // delivered as a WhatsApp image or document message with that media id.
  r.post('/upload', async c => {
    const cfg = getConfig(c.env);
    const body = await c.req.json<{ botNumber: string; phone: string; filename?: string; mimeType?: string; data?: string; caption?: string; name?: string }>();
    const from = digits(body.phone);
    const mimeType = String(body.mimeType ?? 'application/octet-stream').slice(0, 100);
    const bytes = body.data ? Buffer.from(body.data, 'base64') : null;
    if (!body.botNumber || from.length < 8 || !bytes?.byteLength) return c.json({ success: false, error: { code: 'VALIDATION_ERROR', message: 'botNumber, phone and a file are required.' } }, 400);
    if (bytes.byteLength > MAX_UPLOAD_BYTES) return c.json({ success: false, error: { code: 'FILE_TOO_BIG', message: 'Files up to 15 MB.' } }, 413);
    if (!c.env.PRODUCT_IMAGES) return c.json({ success: false, error: { code: 'NO_STORAGE', message: 'The R2 binding is missing.' } }, 500);
    const mediaId = `${DEV_MEDIA_PREFIX}${crypto.randomUUID().replace(/-/g, '')}`;
    await c.env.PRODUCT_IMAGES.put(devMediaKey(mediaId), bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { httpMetadata: { contentType: mimeType } });
    const upload: Upload = { mediaId, kind: /^image\/(jpeg|png|webp)$/.test(mimeType) ? 'image' : 'document', mimeType, filename: String(body.filename ?? 'file').slice(0, 120), caption: String(body.caption ?? '').slice(0, 1000) };
    const db = getDb(c.env);
    const at = new Date().toISOString();
    const wamid = `wamid.dev.${crypto.randomUUID()}`;
    await db.set(db.doc(C.devMessages, `${at}_${crypto.randomUUID()}`), { phone: `+${from}`, botNumber: body.botNumber, direction: 'in', content: { type: upload.kind === 'image' ? 'image' : 'document', link: `/dev/media/${mediaId}`, filename: upload.filename, caption: upload.caption }, messageId: wamid, at });
    const raw = JSON.stringify(payload({ botNumber: body.botNumber, from, text: '', upload, name: profileName(body.name), id: wamid }));
    const req = new Request(new URL('/api/v1/webhooks/meta', c.req.url), { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': `sha256=${hmacSha256Hex(cfg.META_APP_SECRET ?? '', raw)}` }, body: raw });
    let ctx: ExecutionContext | undefined;
    try { ctx = c.executionCtx; } catch { ctx = undefined; }
    const res = await getApp().fetch(req, c.env, ctx);
    return c.json({ success: res.status === 200, status: res.status, mediaId });
  });

  // The mock shops' product photos (npm run seed:shops), kept here so the dev chat doesn't hang on
  // Wikimedia, which throttles repeat downloads.
  r.put('/photo/:id', async c => {
    const id = c.req.param('id');
    const type = c.req.header('content-type') ?? '';
    if (!/^mock_[a-z0-9]{8,40}$/.test(id) || !c.env.PRODUCT_IMAGES) return c.body(null, 400);
    if (!/^image\/(jpeg|png|webp)$/.test(type)) return c.body(null, 415);
    const bytes = await c.req.arrayBuffer();
    if (!bytes.byteLength || bytes.byteLength > 5_000_000) return c.body(null, 413);
    await c.env.PRODUCT_IMAGES.put(devMediaKey(`${DEV_MEDIA_PREFIX}${id}`), bytes, { httpMetadata: { contentType: type } });
    return c.json({ url: `${getConfig(c.env).API_BASE_URL}/dev/media/${DEV_MEDIA_PREFIX}${id}` });
  });

  // Shows an uploaded photo or file back on the chat screen.
  r.get('/media/:id', async c => {
    const id = c.req.param('id');
    if (!id.startsWith(DEV_MEDIA_PREFIX) || !c.env.PRODUCT_IMAGES) return c.body(null, 404);
    const obj = await c.env.PRODUCT_IMAGES.get(devMediaKey(id));
    if (!obj) return c.body(null, 404);
    return new Response(obj.body, { headers: { 'content-type': obj.httpMetadata?.contentType ?? 'application/octet-stream', 'x-content-type-options': 'nosniff' } });
  });

  // The conversation between one phone and one bot, oldest first.
  r.get('/messages', async c => {
    const phone = `+${digits(c.req.query('phone'))}`;
    const botNumber = String(c.req.query('bot') ?? '');
    const db = getDb(c.env);
    const rows = (await db.query(C.devMessages, [['phone', '==', phone]])).filter(m => m.botNumber === botNumber);
    rows.sort((a, b) => String(a.at).localeCompare(String(b.at)));
    return c.json(rows.map(m => ({ direction: m.direction, content: m.content, at: m.at, messageId: m.messageId ?? null })));
  });

  // "Clear chat": forget the messages and the bot's memory of this chat (cart, signup step).
  r.post('/clear', async c => {
    const body = await c.req.json<{ botNumber: string; phone: string }>();
    const phone = `+${digits(body.phone)}`;
    const db = getDb(c.env);
    const rows = (await db.query(C.devMessages, [['phone', '==', phone]])).filter(m => m.botNumber === body.botNumber);
    const admin = getConfig(c.env).ADMIN_BOT_PHONE_NUMBER_ID;
    const account = await db.get(db.doc(C.channelAccounts, `whatsapp_${body.botNumber}`));
    const conversationId = body.botNumber === admin ? adminConversationId(phone) : account ? customerConversationId(String(account.businessId), 'whatsapp', phone) : null;
    const batch = db.batch();
    for (const m of rows) batch.delete(db.doc(C.devMessages, m._id));
    if (conversationId) { batch.delete(db.doc(C.conversations, conversationId)); batch.delete(db.doc(C.carts, conversationId)); }
    await batch.commit();
    return c.json({ success: true, cleared: rows.length });
  });

  return r;
}
