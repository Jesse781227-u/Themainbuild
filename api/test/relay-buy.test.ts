// Buying inside the Relay chat (asked 4 Dec 2026): a shopper taps Buy on a search card and the shop's
// own assistant takes the order right there (cart, checkout, payment), from Relay's number. A "Chat
// with seller" link follows Buy. The receipt comes back to the Relay chat. SEARCH goes back to search.
import { api, Bot, clearFirestore, db, doc, SHOPPER_PNID } from './helpers';
import { createCategories, createProduct } from '../src/services/catalog';
import { processOutbox } from '../src/services/outbox';
import { getConfig } from '../src/config';
import { env } from './helpers';
import { WHAT_ASK } from '../src/bots/shopper';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

const now = () => new Date().toISOString();
let rice = '';
before(async () => {
  await clearFirestore();
  await db.set(db.doc('businesses', 'r-mama'), { id: 'r-mama', name: 'Mama Put Yaba', category: 'food_beverage', ownerPhone: '+2348030000777', status: 'active', timezone: 'Africa/Lagos', area: 'Yaba', city: 'Lagos', whatsappDisplayNumber: '+234 801 777 0000', createdAt: now(), updatedAt: now() });
  const [meals] = await createCategories(db, 'r-mama', ['Meals']);
  rice = (await createProduct(db, { businessId: 'r-mama', name: 'Jollof Rice', priceKobo: 250_000, categoryId: meals.id, stock: 10 })).id;
  await createProduct(db, { businessId: 'r-mama', name: 'Jollof Rice & Chicken', priceKobo: 350_000, categoryId: meals.id, stock: 10 });
});

type Card = { body: { text: string }; action: { buttons: { quick_reply: { id: string; title: string } }[] } };
const cardsOf = (m: { content: unknown }) => ((m.content as { interactive?: { action?: { cards?: Card[] } } }).interactive?.action?.cards ?? []);

test('relay buy: Buy on a card → the shop takes the order in the Relay chat → pay → the receipt comes here', async () => {
  const bot = new Bot();
  const from = '2348170000001';
  const say = (o: { text?: string; choice?: string }) => bot.send('shop', { from, to: SHOPPER_PNID, name: 'Ada', ...o });
  await say({ text: 'Yaba' });
  const [results] = await say({ text: 'jollof rice' });
  const cards = cardsOf(results);
  assert.ok(cards.length >= 2);
  assert.match(results.text, /Tap \*Buy\* to order right here\./);
  const plain = cards.find(c => c.body.text.startsWith('*Jollof Rice*\n'))!;
  assert.deepEqual(plain.action.buttons.map(b => b.quick_reply), [{ id: `rbuy:r-mama:${rice}`, title: 'Buy' }]);

  // Buy: it's in the cart at Mama Put, said from Relay's number, then the seller's chat link.
  const bought = await say({ choice: `rbuy:r-mama:${rice}`, text: 'Buy' });
  assert.ok(bought.every(m => m.phoneNumberId === SHOPPER_PNID), 'all from Relay\'s number');
  assert.match(bought[0].text, /Added 1 × Jollof Rice to your cart 🛒[\s\S]*🛍️ Mama Put Yaba · send SEARCH to look at other shops/);
  const link = bought[bought.length - 1];
  assert.equal((link.content as unknown as { interactive: { type: string } }).interactive.type, 'cta_url');
  assert.match(link.text, /Questions for Mama Put Yaba\? Ask them in their own chat\.[\s\S]*Chat with seller: https:\/\/wa\.me\/2348017770000/);
  const convId = `r-mama_wa_${from}`;
  assert.equal((await doc('carts', convId)).items[0].productId, rice, 'the same cart as in the shop\'s own chat');
  assert.equal((await doc('conversations', convId)).via, 'relay');

  // Typed text goes to the shop now, not to search.
  const cart = await say({ text: 'cart' });
  assert.match(cart[0].text, /1 × Jollof Rice/);
  const confirm = await say({ choice: 'checkout', text: 'Checkout' });
  assert.match(confirm[0].text, /Pickup: free/);
  const [pay] = await say({ choice: 'confirm', text: 'Confirm order' });
  assert.equal(pay.phoneNumberId, SHOPPER_PNID);
  const token = /\/pay\/([A-Za-z0-9]+)/.exec(pay.text)![1];

  // Paid: the receipt comes to the Relay chat.
  assert.deepEqual((await api('POST', `/pay/${token}`, {})).body, { success: true });
  await bot.drain();
  const order = await doc('orders', (await doc('payLinks', token)).orderId);
  assert.equal(order.status, 'paid');
  const receipt = bot.transport.sent.find(m => m.content.type === 'document' && m.to.includes(from.slice(-6)));
  assert.ok(receipt, 'a receipt was sent');
  assert.equal(receipt.phoneNumberId, SHOPPER_PNID);

  // "Talk to the owner": the shop's own chat, no takeover (the owner can't answer in Relay's chat).
  const human = await say({ text: 'talk to the owner' });
  assert.match(human[0].text, /You can talk to Mama Put Yaba in their own chat 👇[\s\S]*https:\/\/wa\.me\//);
  assert.notEqual((await doc('conversations', convId)).mode, 'owner');

  // SEARCH: back to looking across shops.
  assert.equal((await say({ text: 'search' }))[0].text, WHAT_ASK);
  const [again] = await say({ text: 'jollof rice' });
  assert.ok(cardsOf(again).length >= 2, 'a search again, not the shop');
});

test('relay buy: order news (ready, out for delivery) follow the customer to the Relay chat; marketing does not', async () => {
  const cfg = getConfig(env);
  const convId = 'r-mama_wa_2348170000001';
  const bot = new Bot();
  for (const [id, kind] of [['o-ready', 'order_ready'], ['o-reach', 'reach']] as const) {
    await db.set(db.doc('outbox', id), { id, businessId: 'r-mama', audience: 'customer', channel: 'whatsapp', to: '+2348170000001', conversationId: convId, kind, text: 'Your order is ready', status: 'pending', attempts: 0, createdAt: now() });
  }
  assert.equal(await processOutbox(db, cfg, bot.transport, 'o-ready'), 'sent');
  assert.equal(bot.transport.sent.at(-1)!.phoneNumberId, SHOPPER_PNID);
  // Marketing stays on the shop's number (here not connected, so it can't go).
  assert.notEqual(await processOutbox(db, cfg, bot.transport, 'o-reach'), 'sent');
});

test('relay buy: a card for a shop that left search, or a gone product, says so', async () => {
  const bot = new Bot();
  const from = '2348170000002';
  const say = (o: { text?: string; choice?: string }) => bot.send('shop', { from, to: SHOPPER_PNID, name: '', ...o });
  await say({ text: 'Yaba' });
  assert.match((await say({ choice: 'rbuy:r-mama:nope', text: 'Buy' }))[0].text, /^Sorry, that item isn't available any more/);
});
