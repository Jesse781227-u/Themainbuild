// Numbers for finding and buying (services/shopper-stats.ts): searches and Buy taps on the shoppers'
// number, read with GET /api/v1/internal/shoppers behind the ops key.
import { api, Bot, clearFirestore, db, SHOPPER_PNID, testEnv } from './helpers';
import { createCategories, createProduct } from '../src/services/catalog';
import type { LLMProvider } from '../src/services/ai';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

const KEY = 'k'.repeat(24);
const from = '2348180000001';
const now = () => new Date().toISOString();
let gown = '';
const stats = async (days = 7) => (await api('GET', `/api/v1/internal/shoppers?days=${days}`, { env: testEnv({ OPS_API_KEY: KEY }), headers: { authorization: `Bearer ${KEY}` } })).body.stats;

before(async () => {
  await clearFirestore();
  await db.set(db.doc('businesses', 'st-kemi'), { id: 'st-kemi', name: 'Kemi Fabrics', category: 'fashion_retail', ownerPhone: '+2348031200001', status: 'active', timezone: 'Africa/Lagos', area: 'Surulere', city: 'Lagos', whatsappDisplayNumber: '+234 802 000 0000', createdAt: now(), updatedAt: now() });
  const [cat] = await createCategories(db, 'st-kemi', ['Dresses']);
  gown = (await createProduct(db, { businessId: 'st-kemi', name: 'Ankara Gown', priceKobo: 1_800_000, categoryId: cat.id })).id;
});

test('stats: found, close, missing, buy taps and paid orders; totals only', async () => {
  const ai: LLMProvider = { async chooseTool() { return null; }, async readItemPhoto() { return { item: 'corset', names: [], words: [], colour: null }; } };
  const fetchPhoto = (async (u: string | URL | Request) => (String(u instanceof Request ? u.url : u).startsWith('https://graph.facebook.com/') ? Response.json({ url: 'https://media.test/x', mime_type: 'image/jpeg' }) : new Response('photo', { headers: { 'content-type': 'image/jpeg' } }))) as typeof fetch;
  const bot = new Bot(ai, fetchPhoto);
  const say = (o: { text?: string; choice?: string; image?: { id: string } }) => bot.send('shop', { from, to: SHOPPER_PNID, name: '', ...o });
  await say({ text: 'Surulere' });
  await say({ text: 'ankara gown' });
  await say({ text: 'silk gown' });

  // Nothing listed: said plainly, no buttons, nothing promised, and counted.
  const typed = await say({ text: 'corset' });
  assert.equal(typed.length, 1);
  assert.equal(typed[0].text, 'No shop on Relay has "corset" yet 😕 Try another word or send a photo.');
  const photo = await say({ image: { id: 'p1' } });
  assert.equal(photo.length, 1);
  assert.equal(photo[0].text, 'No shop on Relay has a corset like that yet 😕 Try another photo, or type what you want.');

  await say({ choice: `rbuy:st-kemi:${gown}`, text: 'Buy' });
  const order = { businessId: 'st-kemi', customerId: `st-kemi_wa_${from}`, subtotalKobo: 1_800_000, createdAt: now() };
  await db.set(db.doc('orders', 'st-1'), { id: 'st-1', ...order, status: 'paid' });
  await db.set(db.doc('orders', 'st-2'), { id: 'st-2', ...order, status: 'awaiting_payment' });

  const s = await stats();
  assert.deepEqual(s, { days: 7, shoppers: 1, cameBack: 0, searches: 4, foundListed: 1, buyTaps: 1, buyers: 1, paidOrders: 1, paidKobo: 1_800_000, mostMissing: [{ query: 'corset', times: 2 }] });
  assert.ok(!JSON.stringify(s).includes(from), 'no phone numbers');
});

test('stats: a shopper active on two days came back; older activity is outside the period', async () => {
  const at = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  await db.set(db.doc('shopperEvents', 'old-1'), { phone: `+${from}`, kind: 'search', query: 'wig', found: 'no', at: at(2) });
  await db.set(db.doc('shopperEvents', 'old-2'), { phone: '+2348180000009', kind: 'search', query: 'wig', found: 'no', at: at(20) });
  assert.equal((await stats()).cameBack, 1);
  assert.equal((await stats()).shoppers, 1);
  assert.equal((await stats(30)).shoppers, 2);
});

test('stats: needs the ops key', async () => {
  assert.equal((await api('GET', '/api/v1/internal/shoppers', { env: testEnv({ OPS_API_KEY: KEY }) })).status, 401);
  assert.equal((await api('GET', '/api/v1/internal/shoppers')).status, 404);
});
