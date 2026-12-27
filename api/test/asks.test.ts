// "Ask sellers" (27 Dec 2026): nothing listed matches → Relay asks sellers who might have it → one
// sends a photo and a price → it's in their shop and the shopper can buy it in the Relay chat.
import { api, Bot, clearFirestore, db, doc, env, SHOPPER_PNID, testEnv } from './helpers';
import { getConfig } from '../src/config';
import { createCategories, createProduct, listProducts } from '../src/services/catalog';
import { askFollowUps, ASKS_PER_SHOP_DAY, ASKS_PER_SHOPPER_DAY, likelySellers } from '../src/services/asks';
import { processOutbox } from '../src/services/outbox';
import { searchRows } from '../src/services/shop-search';
import type { LLMProvider } from '../src/services/ai';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';

const now = () => new Date().toISOString();
const files = new Map<string, unknown>();
(env as unknown as { PRODUCT_IMAGES: unknown }).PRODUCT_IMAGES = {
  async put(key: string, bytes: unknown) { files.set(key, bytes); },
  async get() { return null; },
};
const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://graph.facebook.com/')) return Response.json({ url: 'https://media.test/x', mime_type: 'image/jpeg' });
  if (url.startsWith('https://media.test/')) return new Response('photo-bytes', { headers: { 'content-type': 'image/jpeg' } });
  return new Response('not found', { status: 404 });
}) as typeof fetch;

const OWNER = { kemi: '2348031100001', tee: '2348031100002', mama: '2348031100003', abuja: '2348031100004' };
async function shop(id: keyof typeof OWNER, name: string, category: string, area: string, city: string, section: string, item: string, extra: object = {}) {
  await db.set(db.doc('businesses', id), { id, name, category, ownerPhone: `+${OWNER[id]}`, status: 'active', timezone: 'Africa/Lagos', area, city, whatsappDisplayNumber: '+234 802 000 0000', createdAt: now(), updatedAt: now(), ...extra });
  await db.set(db.doc('ownerPhones', `+${OWNER[id]}`), { businessId: id });
  const [cat] = await createCategories(db, id, [section]);
  await createProduct(db, { businessId: id, name: item, priceKobo: 500_000, categoryId: cat.id });
}
beforeEach(async () => {
  env.EVENTS.sent.length = 0;
  files.clear();
  await clearFirestore();
  await shop('kemi', 'Kemi Fabrics', 'fashion_retail', 'Surulere', 'Lagos', 'Dresses', 'Blue Maxi Dress');
  await shop('tee', "Tee's Closet", 'fashion_retail', 'Yaba', 'Lagos', 'Tops', 'Crop Top');
  await shop('mama', 'Mama Put', 'food_beverage', 'Surulere', 'Lagos', 'Meals', 'Jollof Rice');
  await shop('abuja', 'Abuja Bowls', 'food_beverage', 'Wuse', 'Abuja', 'Meals', 'Fried Rice');
});

let n = 0;
function people(llm: LLMProvider | null = null) {
  const bot = new Bot(llm, fakeFetch);
  const from = `23481800000${String(++n).padStart(2, '0')}`;
  const sentTo = (phone: string) => bot.transport.sent.filter(m => m.to.replace(/\D/g, '') === phone);
  return {
    bot, from, sentTo,
    shopper: (o: { text?: string; choice?: string; image?: { id: string; caption?: string } }) => bot.send('shop', { from, to: SHOPPER_PNID, name: '', ...o }).then(r => r.filter(m => m.to.replace(/\D/g, '') === from)),
    owner: (who: keyof typeof OWNER, o: { text?: string; choice?: string; image?: { id: string; caption?: string } }) => bot.send('admin', { from: OWNER[who], ...o }).then(r => r.filter(m => m.to.replace(/\D/g, '') === OWNER[who])),
  };
}
type P = ReturnType<typeof people>;
// Owners write first, so their 24-hour window is open.
async function askFor(p: P, item: string, area = 'Surulere') {
  for (const who of Object.keys(OWNER) as (keyof typeof OWNER)[]) await p.owner(who, { text: 'menu' });
  await p.shopper({ text: area });
  const [none] = await p.shopper({ text: item });
  const go = none.options.find(o => o.startsWith('ask:go:'));
  assert.ok(go, `Ask sellers is offered: ${none.text}`);
  return { none, go, reply: await p.shopper({ choice: go, text: 'Ask sellers' }), askId: go.slice(7) };
}

test('asks: nothing listed → sellers asked → photo + price → the shopper gets it with Buy, and buys', async () => {
  const p = people();
  const { none, reply, askId } = await askFor(p, 'corset');
  assert.match(none.text, /^No shop on Relay has "corset" yet 😕 Want me to ask sellers who might\?/);
  assert.match(reply[0].text, /^Asked 2 sellers for \*corset\* 👍[\s\S]*They see your area, not your number\./);
  const request = p.sentTo(OWNER.kemi).at(-1)!;
  const words = JSON.stringify(request.content);
  assert.match(words, /A buyer in Surulere wants \*corset\*\. Do you have it\?/);
  assert.ok(!words.includes(p.from), "the shopper's number is not shown");
  assert.ok(!JSON.stringify(p.sentTo(OWNER.mama)).includes('corset'), 'a food shop is not asked for a corset');

  assert.match((await p.owner('kemi', { choice: `ask:yes:${askId}:kemi`, text: 'Yes, I have it' }))[0].text, /^Send its photo with the price/);
  const done = await p.owner('kemi', { image: { id: 'm1', caption: 'Black lace corset 18000' } });
  assert.match(done[0].text, /^Sent to the buyer 👍 \*Black lace corset\*, ₦18,000\. It's in your shop too\./);
  const item = (await listProducts(db, 'kemi')).find(x => x.name === 'Black lace corset')!;
  assert.equal(item.priceKobo, 1_800_000);
  assert.equal(item.images.length, 1);

  const offer = p.sentTo(p.from).at(-1)!;
  assert.equal(offer.phoneNumberId, SHOPPER_PNID);
  assert.match(JSON.stringify(offer.content), /Kemi Fabrics has it 👇[\s\S]*Black lace corset[\s\S]*₦18,000/);
  const bought = await p.shopper({ choice: `rbuy:kemi:${item.id}`, text: 'Buy' });
  assert.match(bought[0].text, /Added 1 × Black lace corset to your cart/);
  // Listed now: the next shopper finds it without asking anyone.
  const next = people();
  await next.shopper({ text: 'Yaba' });
  assert.match((await next.shopper({ text: 'lace corset' }))[0].text, /Black lace corset/);
  assert.match((await p.owner('kemi', { choice: `ask:yes:${askId}:kemi`, text: 'Yes' }))[0].text, /already sent/);
});

test('asks: price first then photo or "No photo"; photo first then price; a command is still a command', async () => {
  const p = people();
  const { askId } = await askFor(p, 'corset');
  await p.owner('kemi', { choice: `ask:yes:${askId}:kemi`, text: 'Yes' });
  assert.ok(!/How much|photo of it/.test((await p.owner('kemi', { text: 'products' }))[0].text), 'products lists products');
  const price = await p.owner('kemi', { text: '18k' });
  assert.match(price[0].text, /^₦18,000 👍 Now send a photo/);
  assert.match((await p.owner('kemi', { choice: 'ask:skip', text: 'No photo' }))[0].text, /^Sent to the buyer 👍 \*Corset\*, ₦18,000/);

  await p.owner('tee', { choice: `ask:yes:${askId}:tee`, text: 'Yes' });
  assert.match((await p.owner('tee', { image: { id: 'm2' } }))[0].text, /How much is it\?/);
  assert.match((await p.owner('tee', { text: '15000' }))[0].text, /^Sent to the buyer 👍 \*Corset\*, ₦15,000/);
  assert.equal((await doc('asks', askId)).offers, 2);
});

test('asks: a typed yes or no works; when everyone says no the shopper is told', async () => {
  const p = people();
  const { askId } = await askFor(p, 'corset');
  assert.equal((await p.owner('kemi', { text: 'no' }))[0].text, 'OK 👍');
  assert.equal((await doc('askSellers', `${askId}_kemi`)).status, 'declined');
  await p.owner('tee', { choice: `ask:no:${askId}:tee`, text: 'No' });
  assert.match(JSON.stringify(p.sentTo(p.from).at(-1)!.content), /None of the sellers I asked have \*corset\*/);
  assert.equal((await doc('asks', askId)).status, 'none');
});

test("asks: another owner can't answer; a closed request adds nothing", async () => {
  const p = people();
  const { askId } = await askFor(p, 'corset');
  assert.match((await p.owner('mama', { choice: `ask:yes:${askId}:kemi`, text: 'Yes' }))[0].text, /has closed/);
  await db.update(db.doc('asks', askId), { expiresAt: '2020-01-01T00:00:00.000Z' });
  assert.match((await p.owner('kemi', { choice: `ask:yes:${askId}:kemi`, text: 'Yes' }))[0].text, /has closed/);
  assert.equal((await listProducts(db, 'kemi')).length, 1);
});

test('asks: who gets asked (kind of shop, nearby first, food only in the same city)', async () => {
  const rows = await searchRows(db);
  const ids = (q: string, area: string, city: string) => likelySellers(q, rows, { area, city }).map(b => b.id);
  assert.deepEqual(ids('corset', 'Yaba', 'Lagos'), ['tee', 'kemi']);
  assert.deepEqual(ids('shawarma', 'Yaba', 'Lagos'), ['mama']);
  assert.deepEqual(ids('corset', 'Wuse', 'Abuja').sort(), ['kemi', 'tee']);
  assert.deepEqual(ids('xyzzy', 'Yaba', 'Lagos'), []);
  await db.update(db.doc('businesses', 'tee'), { inSearch: false });
  assert.deepEqual(likelySellers('corset', await searchRows(db), { area: 'Yaba', city: 'Lagos' }).map(b => b.id), ['kemi'], 'SEARCH OFF: not asked');
});

test('asks: limits per shop and per shopper; no button when nobody could have it', async () => {
  const p = people();
  await p.shopper({ text: 'Yaba' });
  const none = await p.shopper({ text: 'xyzzy' });
  assert.deepEqual(none[0].options, []);
  assert.match(none[0].text, /Try another word\.$/);
  for (let i = 0; i < ASKS_PER_SHOP_DAY; i++) await db.set(db.doc('askSellers', `old${i}_kemi`), { id: `old${i}_kemi`, askId: `old${i}`, businessId: 'kemi', status: 'asked', createdAt: now() });
  const { reply } = await askFor(p, 'corset');
  assert.match(reply[0].text, /^Asked 1 seller for/);
  for (let i = 0; i < ASKS_PER_SHOPPER_DAY; i++) await db.set(db.doc('asks', `old${i}`), { id: `old${i}`, phone: `+${p.from}`, createdAt: now() });
  assert.match((await askFor(p, 'kimono')).reply[0].text, /times a day for you/);
});

test('asks: outside the owner window it goes as the approved template with the same buttons', async () => {
  const p = people();
  const { askId } = await askFor(p, 'corset');
  const id = `${askId}_kemi_ask`;
  await db.update(db.doc('outbox', id), { status: 'pending', leaseUntil: null });
  await db.update(db.doc('conversations', `admin_${OWNER.kemi}`), { lastInboundAt: '2020-01-01T00:00:00.000Z' });
  assert.equal(await processOutbox(db, getConfig(env), p.bot.transport, id), 'sent');
  const t = p.bot.transport.sent.at(-1)!.content as unknown as { type: string; name: string; components: { parameters: { payload?: string; text?: string }[] }[] };
  assert.equal(t.name, 'relay_buyer_request');
  assert.deepEqual(t.components[0].parameters.map(x => x.text), ['Surulere', 'corset']);
  assert.deepEqual(t.components.slice(1).map(c => c.parameters[0].payload), [`ask:yes:${askId}:kemi`, `ask:no:${askId}:kemi`]);
});

test('asks: no yes after three hours → one message to the shopper, once', async () => {
  const p = people();
  const { askId } = await askFor(p, 'corset');
  assert.deepEqual(await askFollowUps(db), []);
  const later = new Date(Date.now() + 3.1 * 3_600_000);
  assert.deepEqual(await askFollowUps(db, later), [`${askId}_waiting`]);
  assert.deepEqual(await askFollowUps(db, later), []);
});

test('asks: a photo nobody has goes to sellers with the photo', async () => {
  const ai: LLMProvider = { async chooseTool() { return null; }, async readItemPhoto() { return { item: 'corset', names: [], words: ['lace'], colour: 'black' }; } };
  const p = people(ai);
  await p.shopper({ text: 'Surulere' });
  const [none] = await p.shopper({ image: { id: 'want-this' } });
  assert.match(none.text, /^No shop on Relay has a corset like that yet/);
  await p.owner('kemi', { text: 'menu' });
  const r = await p.shopper({ choice: none.options[0], text: 'Ask sellers' });
  assert.match(r[0].text, /for \*black corset\*[\s\S]*They see your photo and area/);
  const [key] = [...files.keys()];
  assert.match(key, /^asks\/[A-Za-z0-9_-]+\.jpg$/);
  assert.ok(JSON.stringify(p.sentTo(OWNER.kemi).at(-1)!.content).includes(`/media/${key}`));
});

test('shopper numbers: requests, filled, buy taps and missing items, behind the ops key', async () => {
  const p = people();
  const { askId } = await askFor(p, 'corset');
  await p.owner('kemi', { choice: `ask:yes:${askId}:kemi`, text: 'Yes' });
  await p.owner('kemi', { image: { id: 'm1', caption: '18000' } });
  const item = (await listProducts(db, 'kemi')).find(x => x.name === 'Corset')!;
  await p.shopper({ choice: `rbuy:kemi:${item.id}`, text: 'Buy' });
  await db.set(db.doc('orders', 'o1'), { id: 'o1', businessId: 'kemi', customerId: `kemi_wa_${p.from}`, status: 'paid', subtotalKobo: 1_800_000, createdAt: now() });
  const e = testEnv({ OPS_API_KEY: 'k'.repeat(24) });
  assert.equal((await api('GET', '/api/v1/internal/shoppers', { env: e })).status, 401);
  const { stats } = (await api('GET', '/api/v1/internal/shoppers?days=7', { env: e, headers: { authorization: `Bearer ${'k'.repeat(24)}` } })).body;
  assert.deepEqual({ ...stats }, { days: 7, shoppers: 1, cameBack: 0, searches: 1, foundListed: 0, askedSellers: 1, filledBySellers: 1, buyTaps: 1, buyers: 1, paidOrders: 1, paidKobo: 1_800_000, mostMissing: [{ query: 'corset', times: 1 }] });
  assert.ok(!JSON.stringify(stats).includes(p.from));
});
