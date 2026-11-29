// The mock shops from `npm run seed:shops` (local testing) must work like real ones: a customer can
// say hi, find a product, add it to the cart (picking a size where there is one), and a shopper can
// find them by search. Every message is checked against WhatsApp's limits by the fake transport.
import { Bot, clearFirestore, db, doc, env, SHOPPER_PNID } from './helpers';
import { getConfig } from '../src/config';
import { seedShops, SHOPS } from '../scripts/seed-shops';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

let added: { made: number; products: number };
before(async () => {
  await clearFirestore();
  added = await seedShops(db, getConfig(env));
});

const pnid = (slug: string) => `devmock${String(SHOPS.findIndex(s => s.slug === slug) + 1).padStart(2, '0')}`;
let n = 0;
const customer = () => { const from = `23481700000${String(++n).padStart(2, '0')}`; const bot = new Bot(); return { from, say: (to: string, text: string, choice?: string) => bot.send('shop', { from, to, text, choice, name: '' }) }; };
const cardIds = (m: { content: unknown }) => ((m.content as { interactive?: { action?: { cards?: { action?: { buttons?: { quick_reply?: { id: string } }[] } }[] } } }).interactive?.action?.cards ?? []).flatMap(c => (c.action?.buttons ?? []).map(b => b.quick_reply?.id ?? ''));

test('mock shops: all of them are live, connected and stocked; running it again adds nothing', async () => {
  assert.equal(added.made, SHOPS.length);
  assert.ok(added.products > 150);
  for (const s of SHOPS) {
    const b = await doc('businesses', `mock-${s.slug}`);
    assert.equal(b.status, 'active');
    assert.equal((await doc('whatsappConnections', `mock-${s.slug}`)).status, 'connected');
  }
  assert.deepEqual(await seedShops(db, getConfig(env)), { made: 0, products: 0, photos: 0 });
});

test('mock shops: every shop answers "hi" and shows its menu', async () => {
  for (const s of SHOPS) {
    const c = customer();
    const hi = await c.say(pnid(s.slug), 'hi');
    assert.ok(hi.length >= 1, `${s.name} replied`);
    assert.ok(hi.every(m => m.phoneNumberId === pnid(s.slug)), `${s.name} replies from its own number`);
    const menu = await c.say(pnid(s.slug), 'See the menu', 'menu');
    assert.ok(menu.length >= 1, `${s.name} menu`);
  }
});

test('mock shops: a customer finds jollof at the buka and adds it to the cart', async () => {
  const c = customer();
  const r = await c.say(pnid('yaba-buka'), 'do you have jollof rice?');
  const buy = r.flatMap(cardIds).find(id => id.startsWith('buy:')) ?? r.flatMap(m => m.options).find(id => id.startsWith('buy:'));
  assert.ok(buy, 'a Buy button');
  const added = await c.say(pnid('yaba-buka'), 'Add to cart', buy);
  assert.ok(added.length >= 1);
  const cart = await doc('carts', `mock-yaba-buka_wa_${c.from}`);
  assert.ok(cart?.items?.length, 'the cart has the jollof');
});

test('mock shops: a thrift top asks for a size, and that size goes in the cart', async () => {
  const c = customer();
  const r = await c.say(pnid('yaba-thrift'), 'vintage graphic tee');
  assert.match(r[0].text, /Vintage Graphic Tee[\s\S]*Which size\?/);
  const m = r[0].options.find(id => id.startsWith('addv:') && id.endsWith(':v2'));
  assert.ok(m, 'a size M choice');
  await c.say(pnid('yaba-thrift'), 'M', m);
  const cart = await doc('carts', `mock-yaba-thrift_wa_${c.from}`);
  assert.equal(cart?.items?.[0]?.variantId, 'v2', 'size M is in the cart');
});

test('mock shops: shoppers find them by search', async () => {
  const s = customer();
  await s.say(SHOPPER_PNID, 'Ikoyi');
  const r = await s.say(SHOPPER_PNID, 'hennessy');
  assert.match(r[0].text, /Hennessy VS[\s\S]*Ikoyi Wine & Spirits/);
  const shoes = await s.say(SHOPPER_PNID, 'sneakers');
  assert.match(shoes[0].text, /Ikeja Sneaker Plug/);
});
