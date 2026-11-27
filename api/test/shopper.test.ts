// The shoppers' number: a shopper texts what they want and gets matching items from every live shop,
// each card opening that seller's own WhatsApp chat (owner answers, 27 Nov 2026).
import { Bot, clearFirestore, db, doc, seed, SHOPPER_PNID } from './helpers';
import { createCategories, createProduct } from '../src/services/catalog';
import { rankAcross, PER_SHOP } from '../src/services/shop-search';
import { readPlace, splitPlace } from '../src/bots/shopper';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

const now = () => new Date().toISOString();
async function shop(id: string, name: string, o: { area: string; city: string; number?: string | null; inSearch?: boolean; status?: string }) {
  await db.set(db.doc('businesses', id), { id, name, category: 'food_beverage', ownerPhone: `+23480300${id.length}${id.charCodeAt(id.length - 1)}`, status: o.status ?? 'active', timezone: 'Africa/Lagos', area: o.area, city: o.city, whatsappDisplayNumber: o.number === undefined ? `+234 801 ${String(id.charCodeAt(id.length - 1)).padStart(3, '0')} 0000` : o.number, ...(o.inSearch === undefined ? {} : { inSearch: o.inSearch }), createdAt: now(), updatedAt: now() });
  const [meals] = await createCategories(db, id, ['Meals']);
  return meals.id;
}

let fx: Awaited<ReturnType<typeof seed>>;
before(async () => {
  await clearFirestore();
  fx = await seed();
  const a = await shop('s-yaba', 'Mama Put Yaba', { area: 'Yaba', city: 'Lagos' });
  for (const n of ['Jollof Rice', 'Jollof Rice & Chicken', 'Party Jollof Rice', 'Fried Rice']) await createProduct(db, { businessId: 's-yaba', name: n, priceKobo: 250_000, categoryId: a });
  const b = await shop('s-lekki', 'Lekki Kitchen', { area: 'Lekki', city: 'Lagos' });
  await createProduct(db, { businessId: 's-lekki', name: 'Smoky Jollof Rice', priceKobo: 300_000, categoryId: b });
  await createProduct(db, { businessId: 's-lekki', name: 'Jollof Spaghetti', priceKobo: 200_000, categoryId: b, stock: 0 });
  const c = await shop('s-wuse', 'Abuja Bowls', { area: 'Wuse', city: 'Abuja' });
  await createProduct(db, { businessId: 's-wuse', name: 'Jollof Rice Bowl', priceKobo: 280_000, categoryId: c });
  // Left out: opted out, not connected, not live.
  const d = await shop('s-hidden', 'Hidden Foods', { area: 'Yaba', city: 'Lagos', inSearch: false });
  await createProduct(db, { businessId: 's-hidden', name: 'Jollof Rice Special', priceKobo: 100_000, categoryId: d });
  const e = await shop('s-nonum', 'No Number', { area: 'Yaba', city: 'Lagos', number: null });
  await createProduct(db, { businessId: 's-nonum', name: 'Jollof Rice Deluxe', priceKobo: 100_000, categoryId: e });
  const f = await shop('s-new', 'Not Live', { area: 'Yaba', city: 'Lagos', status: 'onboarding' });
  await createProduct(db, { businessId: 's-new', name: 'Jollof Rice Mini', priceKobo: 100_000, categoryId: f });
});

let n = 0;
const shopper = () => { const from = `23481500000${String(++n).padStart(2, '0')}`; const bot = new Bot(); return { from, say: (text: string) => bot.send('shop', { from, to: SHOPPER_PNID, text, name: '' }) }; };
type Card = { body: { text: string }; action: { parameters: { display_text: string; url: string } } };
const cardsOf = (m: { content: unknown }) => ((m.content as { interactive?: { type: string; action?: { cards?: Card[] } } }).interactive?.action?.cards ?? []);

test('shopper: places and "X in <area>"', () => {
  assert.deepEqual(readPlace('Lekki'), { area: 'Lekki', city: 'Lagos' });
  assert.deepEqual(readPlace('abuja'), { area: null, city: 'Abuja' });
  assert.equal(readPlace('sneakers'), null);
  assert.deepEqual(splitPlace('jollof rice in Yaba'), { query: 'jollof rice', place: { area: 'Yaba', city: 'Lagos' } });
  assert.deepEqual(splitPlace('rice for my mum'), { query: 'rice for my mum', place: null });
});

test('shopper: first message asks the area once, then shows every live shop with it, nearby first', async () => {
  const s = shopper();
  const ask = await s.say('I want jollof rice');
  assert.equal(ask.length, 1);
  assert.match(ask[0].text, /^Which area are you in\?/);
  assert.equal(ask[0].phoneNumberId, SHOPPER_PNID, 'replies come from the shoppers\' number');
  const r = await s.say('Yaba');
  assert.equal(r.length, 1);
  const cards = cardsOf(r[0]);
  assert.ok(cards.length >= 2, 'a carousel');
  assert.match(r[0].text, /^Jollof rice near Yaba 👇/);
  const shopsShown = cards.map(c => c.body.text.split('\n')[2]);
  assert.equal(shopsShown.filter(x => x.startsWith('Mama Put Yaba')).length, PER_SHOP, 'at most 2 cards per shop');
  assert.ok(shopsShown[0].startsWith('Mama Put Yaba'), 'the Yaba shop first');
  assert.ok(shopsShown.some(x => x.startsWith('Lekki Kitchen')) && shopsShown.some(x => x.startsWith('Abuja Bowls')));
  assert.ok(!shopsShown.some(x => /Hidden|No Number|Not Live/.test(x)), 'opted-out, unconnected and not-live shops are left out');
  assert.ok(!cards.some(c => /Fried Rice|Spaghetti/.test(c.body.text)), 'only items with every word; sold out left out');
  // Each card opens that seller's chat with the message ready.
  const first = cards[0].action.parameters;
  assert.equal(first.display_text, 'Chat with seller');
  assert.match(first.url, /^https:\/\/wa\.me\/2348010\d+0000\?text=/);
  assert.match(decodeURIComponent(first.url.split('text=')[1]), /^Hi! I'd like the .*Jollof Rice.* \(₦[\d,]+\)\. I found you on Relay\.$/);
  assert.deepEqual((await doc('shoppers', `+${s.from}`)).area, 'Yaba', 'the area is remembered');
  // Next time: no area question.
  const again = await s.say('jollof');
  assert.ok(cardsOf(again[0]).length >= 2);
});

test('shopper: "hi", a new area, an area in the message, nothing found', async () => {
  const s = shopper();
  assert.match((await s.say('hi'))[0].text, /^Hi 👋 Tell me what you want[\s\S]*Which area are you in\?/);
  assert.match((await s.say('Wuse'))[0].text, /^Got it, Wuse 👍 What are you looking for\?/);
  const r = await s.say('jollof rice');
  assert.ok(cardsOf(r[0])[0].body.text.includes('Abuja Bowls'), 'the Abuja shop first for a Wuse shopper');
  // "Lekki" on its own changes the area and repeats the last search.
  const moved = await s.say('Lekki');
  assert.ok(cardsOf(moved[0])[0].body.text.includes('Lekki Kitchen'));
  const inline = await s.say('jollof rice in Yaba');
  assert.ok(cardsOf(inline[0])[0].body.text.includes('Mama Put Yaba'));
  assert.match((await s.say('ankara gown'))[0].text, /^No shop on Relay has "ankara gown" yet/);
  assert.match((await s.say('change area'))[0].text, /^Which area are you in\?/);
});

test('shopper: one match is a single card with the seller link', async () => {
  const s = shopper();
  await s.say('Lekki');
  const r = await s.say('smoky jollof');
  assert.equal((r[0].content as unknown as { interactive: { type: string } }).interactive.type, 'cta_url');
  assert.match(r[0].text, /Smoky Jollof Rice[\s\S]*Lekki Kitchen · Lekki[\s\S]*Chat with seller: https:\/\/wa\.me\//);
});

test('shopper: ranking caps each shop and keeps the best-covered tier', () => {
  const b = (id: string, area: string) => ({ id, name: id, area, city: 'Lagos', status: 'active' }) as never;
  const p = (id: string, businessId: string, name: string) => ({ id, businessId, name, priceKobo: 1, images: [], available: true, stock: null, deletedAt: null }) as never;
  const rows = [
    { product: p('1', 'x', 'Jollof Rice'), business: b('x', 'Ikeja'), categoryName: 'Meals' },
    { product: p('2', 'x', 'Jollof Rice Large'), business: b('x', 'Ikeja'), categoryName: 'Meals' },
    { product: p('3', 'x', 'Jollof Rice Small'), business: b('x', 'Ikeja'), categoryName: 'Meals' },
    { product: p('4', 'y', 'Jollof Rice'), business: b('y', 'Yaba'), categoryName: 'Meals' },
    { product: p('5', 'z', 'White Rice'), business: b('z', 'Yaba'), categoryName: 'Meals' },
  ];
  const hits = rankAcross('jollof rice', rows, { area: 'Yaba', city: 'Lagos' });
  assert.deepEqual(hits.map(h => h.product.id), ['4', '1', '2']);
  assert.ok(hits.every(h => h.full));
  const loose = rankAcross('ofada rice', rows, { area: 'Yaba', city: 'Lagos' });
  assert.ok(loose.length && !loose[0].full, 'only "rice" matched: shown as closest');
});

test('owner: SEARCH OFF takes the shop out of Relay search, SEARCH ON puts it back', async () => {
  const owner = new Bot();
  const home = await owner.send('admin', { from: fx.a.ownerPhone, text: 'search' });
  assert.match(home[0].text, /^✅ Your shop is in Relay search/);
  assert.deepEqual(home[0].options, ['act:searchoff', 'act:menu']);
  const off = await owner.send('admin', { from: fx.a.ownerPhone, text: 'search off' });
  assert.match(off[0].text, /won't see your products/);
  assert.equal((await doc('businesses', fx.a.id)).inSearch, false);
  await owner.send('admin', { from: fx.a.ownerPhone, text: 'search on' });
  assert.equal((await doc('businesses', fx.a.id)).inSearch, true);
});
