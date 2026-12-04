// Shopping by photo on the shoppers' number (asked 3 Dec 2026): a photo of a dress, "who sells this in
// Surulere?", gets the same dress, other colours and look-alikes from different shops, then each card
// opens that seller's chat. The AI is faked: the "photos" are short byte strings it reads back.
import { Bot, clearFirestore, db, SHOPPER_PNID } from './helpers';
import { createCategories, createProduct } from '../src/services/catalog';
import { candidates, orderMatches } from '../src/services/photo-search';
import { photoResultsMessage, PHOTO_NOT_READ, PHOTO_UNCLEAR } from '../src/bots/shopper';
import type { ItemMatch, LLMProvider } from '../src/services/ai';
import type { Hit, Row } from '../src/services/shop-search';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

const now = () => new Date().toISOString();
const IMG = 'https://img.test/';
async function shop(id: string, name: string, area: string, items: [name: string, naira: number, photo: string | null][], section = 'Dresses') {
  await db.set(db.doc('businesses', id), { id, name, category: 'fashion', ownerPhone: `+23480311${id.length}${id.charCodeAt(1)}`, status: 'active', timezone: 'Africa/Lagos', area, city: 'Lagos', whatsappDisplayNumber: `+234 802 ${String(id.charCodeAt(1)).padStart(3, '0')} 0000`, createdAt: now(), updatedAt: now() });
  const [cat] = await createCategories(db, id, [section]);
  for (const [n, naira, photo] of items) await createProduct(db, { businessId: id, name: n, priceKobo: naira * 100, categoryId: cat.id, images: photo ? [`${IMG}${photo}`] : [] });
}

before(async () => {
  await clearFirestore();
  await shop('p-kemi', 'Kemi Fabrics', 'Surulere', [['Cowrie Print Maxi Dress', 24_000, 'red']]);
  await shop('p-wrap', 'Wrap Queen', 'Surulere', [['Ankara Head Wrap', 5_000, 'wrap']], 'Accessories');
  await shop('p-tee', "Tee's Closet", 'Surulere', [['Cowrie Print Maxi Dress, blue', 23_500, 'blue'], ['Cowrie Print Maxi Dress, mustard', 23_500, 'mustard'], ['Cowrie Maxi Dress, green', 23_500, 'green']]);
  await shop('p-tomi', 'Tomi Wears', 'Yaba', [['Smocked Ankara Gown', 19_000, 'pink'], ['Plain Shift Dress', 15_000, 'shift'], ['Lace Dress', 30_000, null]]);
  await shop('p-food', 'Mama Put', 'Surulere', [['Jollof Rice', 2_500, 'jollof']], 'Meals');
});

// What the fake AI "sees": the photo's bytes are its name.
const MATCH: Record<string, ItemMatch | null> = { red: 'same', blue: 'colour', mustard: 'colour', green: 'colour', pink: 'like', shift: null, wrap: null, jollof: null };
const fakeAI = (o: { unclear?: boolean; compareFails?: boolean } = {}): LLMProvider & { compared: string[][] } => {
  const compared: string[][] = [];
  return {
    compared,
    async chooseTool() { return null; },
    async readItemPhoto({ photo }) { return o.unclear || new TextDecoder().decode(photo.bytes) !== 'shopper-dress' ? null : { item: 'gown', names: ['dress', 'maxi'], words: ['cowrie', 'print'], colour: 'red' }; },
    async compareItems({ items }) {
      compared.push(items.map(i => new TextDecoder().decode(i.photo.bytes)));
      if (o.compareFails) throw new Error('GEMINI_FAILED: 503');
      return items.map(i => MATCH[new TextDecoder().decode(i.photo.bytes)] ?? null);
    },
  };
};
// The network: Meta's media lookup and download, and the shops' product photos.
const fakeFetch = (async (input: string | URL | Request) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('https://graph.facebook.com/')) return Response.json({ url: `https://media.test/${url.split('/').pop()}`, mime_type: 'image/jpeg' });
  if (url.startsWith('https://media.test/')) return new Response(url.endsWith('photo-dress') ? 'shopper-dress' : 'a-cat', { headers: { 'content-type': 'image/jpeg' } });
  if (url.startsWith(IMG)) return new Response(url.slice(IMG.length), { headers: { 'content-type': 'image/jpeg' } });
  return new Response('not found', { status: 404 });
}) as typeof fetch;

let n = 0;
const shopper = (llm: LLMProvider | null = fakeAI()) => {
  const from = `23481600000${String(++n).padStart(2, '0')}`;
  const bot = new Bot(llm, fakeFetch);
  return { from, bot, say: (text: string) => bot.send('shop', { from, to: SHOPPER_PNID, text, name: '' }), photo: (id: string, caption?: string) => bot.send('shop', { from, to: SHOPPER_PNID, name: '', image: { id, caption } }) };
};
type Card = { body: { text: string }; action: { parameters: { display_text: string; url: string } } };
const cardsOf = (m: { content: unknown }) => ((m.content as { interactive?: { action?: { cards?: Card[] } } }).interactive?.action?.cards ?? []);

test('photo search: "who sells this in Surulere?" → same dress, other colours, look-alikes, each opening the seller', async () => {
  const ai = fakeAI();
  const s = shopper(ai);
  const r = await s.photo('photo-dress', 'who sells this in Surulere?');
  assert.equal(r.length, 1);
  assert.match(r[0].text, /^Found 4 near Surulere 👇 The same gown, other colours and some that look like it\./);
  const cards = cardsOf(r[0]);
  assert.deepEqual(cards.map(c => c.body.text.split('\n')[0]), ['_Same dress_', '_Other colour_', '_Other colour_', '_Looks like it_']);
  assert.match(cards[0].body.text, /\*Cowrie Print Maxi Dress\*\n₦24,000\nKemi Fabrics · Surulere/);
  assert.match(cards[3].body.text, /Smocked Ankara Gown/);
  assert.ok(cards.every(c => c.action.parameters.display_text === 'Chat with seller'));
  assert.match(decodeURIComponent(cards[0].action.parameters.url), /I'd like the Cowrie Print Maxi Dress \(₦24,000\)\. I found you on Relay\./);
  // Only dresses with their own photo were compared: no head wrap, no jollof, no photo-less lace dress.
  assert.deepEqual(ai.compared[0].sort(), ['blue', 'green', 'mustard', 'pink', 'red', 'shift']);
  // 2 per shop: one of Tee's three colours is left out.
  assert.equal(cards.filter(c => /Tee's Closet/.test(c.body.text)).length, 2);
});

test('photo search: a new shopper with no area is asked once, then the photo is searched', async () => {
  const s = shopper();
  const ask = await s.photo('photo-dress');
  assert.equal(ask.length, 1);
  assert.match(ask[0].text, /Which area are you in\?/);
  const r = await s.say('Surulere');
  assert.equal(r.length, 1);
  assert.match(r[0].text, /^Found 4 near Surulere 👇/);
  // The area is kept: the next photo goes straight to results.
  const again = await s.photo('photo-dress');
  assert.match(again[0].text, /^Found 4 near Surulere/);
});

test('photo search: nothing nearby says so; a photo with no product, or no AI, asks for words', async () => {
  const far = shopper();
  await far.say('jollof in Wuse');
  const r = await far.photo('photo-dress');
  assert.match(r[0].text, /^Found 4 👇 None in Wuse yet, these are from other areas\./);

  const cat = shopper();
  assert.equal((await cat.photo('photo-cat', 'Surulere'))[0].text, PHOTO_UNCLEAR);
  const noAi = shopper(null);
  assert.equal((await noAi.photo('photo-dress', 'Surulere'))[0].text, PHOTO_NOT_READ);
});

test('photo search: when the compare step fails, the words from the photo are searched instead (no labels)', async () => {
  const s = shopper(fakeAI({ compareFails: true }));
  const r = await s.photo('photo-dress', 'Surulere');
  const cards = cardsOf(r[0]);
  assert.ok(cards.length >= 2);
  assert.ok(cards.every(c => c.body.text.startsWith('*Cowrie')), 'cowrie dresses, no tag line');
});

test('photo search: ordering and labels', () => {
  const b = (id: string, area: string) => ({ id, name: id, area, city: 'Lagos' }) as Hit['business'];
  const h = (name: string, biz: Hit['business']) => ({ product: { name, images: ['x'] }, business: biz, near: 0, full: true }) as unknown as Hit;
  const near = b('a', 'Surulere'), far = b('b', 'Yaba');
  const hits = [h('like-far', far), h('same-far', far), h('colour-near', near), h('like-near', near), h('none', near)];
  const out = orderMatches(hits, ['like', 'same', 'colour', 'like', null], { area: 'Surulere', city: 'Lagos' });
  assert.deepEqual(out.map(x => x.product.name), ['same-far', 'colour-near', 'like-near', 'like-far']);
  // A long item name isn't put in the label.
  const msg = photoResultsMessage({ API_BASE_URL: 'https://api.test' }, { item: 'leather crossbody handbag' }, [{ ...out[0], match: 'same' }, { ...out[2], match: 'like' }] as never, { area: 'Surulere', city: 'Lagos' });
  assert.match(JSON.stringify(msg), /The same item and some that look like it/);
  assert.match(JSON.stringify(msg), /_Same item_/);
  // Candidates: products with no photo are left out.
  const rows = [{ product: { name: 'Red Dress', images: [], available: true, deletedAt: null, stock: null }, business: near, categoryName: '' }] as unknown as Row[];
  assert.deepEqual(candidates({ item: 'dress', words: [], colour: null }, rows, { area: null, city: null }), []);
});
