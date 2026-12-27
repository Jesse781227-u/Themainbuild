// META_SEND_MODE=bridge: the Worker hands messages to tools/wa-bridge/ instead of Meta. WhatsApp Web has
// no 24-hour window, no buttons and no templates, so those three rules change — everything else (queue,
// routing, idempotency) is untouched.
import { clearFirestore, db, testEnv, seed } from './helpers';
import { getConfig } from '../src/config';
import { routeAll, type ReachCustomer } from '../src/services/reach';
import { bridgeTransport, resolveSender, send, templateText, WindowClosedError } from '../src/services/channel';
import { C } from '../src/db';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

let fx: Awaited<ReturnType<typeof seed>>;
const env = testEnv({ META_SEND_MODE: 'bridge', ADMIN_BOT_ACCESS_TOKEN: '' });
const cfg = getConfig(env);

before(async () => {
  await clearFirestore();
  fx = await seed();
  // A shop connected through the bridge: a number to send from, and no Meta token to send with.
  await db.set(db.doc(C.whatsappConnections, fx.a.id), {
    businessId: fx.a.id, wabaId: 'bridge', phoneNumberId: fx.a.pnid, accessTokenEncrypted: null, status: 'connected', updatedAt: new Date().toISOString(),
  });
  await db.set(db.doc(C.conversations, fx.a.customer), { id: fx.a.customer, businessId: fx.a.id, channel: 'whatsapp', customerId: fx.a.customer, lastInboundAt: new Date(Date.now() - 25 * 3600_000).toISOString(), mode: 'bot' });
});

const lastBridgeSend = async () => {
  const rows = await db.query(C.bridgeSends, [['phoneNumberId', '==', fx.a.pnid]], { limit: 5 });
  return rows.sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)))[0] as any;
};

test('bridge: a text message is queued for the bridge, not sent to Meta', async () => {
  const transport = bridgeTransport(db);
  const { messageId } = await transport.sendWhatsApp({ phoneNumberId: fx.a.pnid, accessToken: '' }, fx.a.customerPhone, { type: 'text', text: 'Your order is ready' });
  assert.match(messageId, /^bridge_/);
  const row = await lastBridgeSend();
  assert.equal(row.id, messageId);
  assert.equal(row.status, 'pending');
  assert.equal(row.to, fx.a.customerPhone);
  assert.equal(row.text, 'Your order is ready');
  assert.equal(row.attempts, 0);
});

test('bridge: no 24-hour window, so an old conversation still gets a free-form reply', async () => {
  const transport = bridgeTransport(db);
  const before = (await db.query(C.bridgeSends, [['phoneNumberId', '==', fx.a.pnid]])).length;
  const out = await send(db, cfg, transport, { from: { businessId: fx.a.id }, conversationId: fx.a.customer, to: fx.a.customerPhone, content: { type: 'text', text: 'Still there?' } });
  assert.match(out.messageId, /^bridge_/);
  const rows = await db.query(C.bridgeSends, [['phoneNumberId', '==', fx.a.pnid]]);
  assert.equal(rows.length, before + 1);
  // The same send under META_SEND_MODE=live would have thrown instead; prove the rule is still enforced there.
  await assert.rejects(send(db, getConfig(testEnv()), bridgeTransport(db), { from: { businessId: fx.a.id }, conversationId: fx.a.customer, to: fx.a.customerPhone, content: { type: 'text', text: 'x' } }), WindowClosedError);
});

test('bridge: buttons and templates reach the phone as readable numbered text', async () => {
  const transport = bridgeTransport(db);
  await transport.sendWhatsApp({ phoneNumberId: fx.a.pnid, accessToken: '' }, fx.a.customerPhone, {
    type: 'interactive',
    interactive: { type: 'button', body: { text: 'Which size?' }, action: { buttons: [{ type: 'reply', reply: { id: 'size:m', title: 'Medium' } }, { type: 'reply', reply: { id: 'size:l', title: 'Large' } }] } },
  });
  let row = await lastBridgeSend();
  assert.match(row.text, /Which size\?/);
  assert.match(row.text, /1\. Medium/);
  assert.match(row.text, /2\. Large/);

  await transport.sendWhatsApp({ phoneNumberId: fx.a.pnid, accessToken: '' }, fx.a.customerPhone, {
    type: 'template', name: 'relay_daily_summary', language: 'en',
    components: [{ type: 'body', parameters: [{ type: 'text', text: '3 orders, ₦12,000' }, { type: 'text', text: '2 to deliver' }] }],
  });
  row = await lastBridgeSend();
  assert.equal(row.text, '3 orders, ₦12,000\n2 to deliver');
});

test('bridge: template text falls back to the name when there is nothing readable', async () => {
  assert.equal(templateText({ type: 'template', name: 'relay_payment_receipt', language: 'en' }), '[template relay_payment_receipt]');
});

test('bridge: the admin bot sends with no Meta token', async () => {
  const sender = await resolveSender(db, cfg, { adminBot: true });
  assert.equal(sender.phoneNumberId, cfg.ADMIN_BOT_PHONE_NUMBER_ID);
  assert.equal(sender.accessToken, '');
});

test('bridge: Instagram DMs need the Meta API and say so', async () => {
  const transport = bridgeTransport(db);
  await assert.rejects(transport.sendInstagram({ igAccountId: 'ig-1', accessToken: '' }, 'igsid-1', 'price?'), /BRIDGE_INSTAGRAM_UNSUPPORTED/);
});

test('bridge: Smart Reach never costs the owner anything, and only writes in open chats', () => {
  const now = new Date('2026-12-28T11:00:00.000Z'); // noon in Lagos
  const customer = (id: string) => ({ id, name: 'Ada', phone: '+2348050000001', channel: 'whatsapp', marketingOptIn: true, orderCount: 0 }) as unknown as ReachCustomer;
  const plan = (mode: 'bridge' | 'live') => routeAll([customer('open'), customer('quiet')], new Map([['open', now.toISOString()], ['quiet', '2026-12-01T11:00:00.000Z']]), { cfg: getConfig(testEnv({ META_SEND_MODE: mode })), usedService: 1000, now, paidOk: true });
  assert.deepEqual(plan('bridge').map(d => [d.route, d.cost]), [['open', 0], [null, 0]]);
  assert.ok(plan('live').every(d => d.route === 'paid_template' && d.cost > 0), 'on the Cloud API both would be paid');
});
