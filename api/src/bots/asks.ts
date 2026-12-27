// The seller's side of "ask sellers" (services/asks.ts), in the owner's chat with Relay:
//   "A buyer in Surulere wants red gown. Do you have it?" [Yes, I have it] [No]
//   yes → a photo with the price as its caption (or the two one after the other)
//   → the item is in their shop, and the shopper gets it with a Buy button.
// Choice ids: ask:yes:<askId>:<businessId> · ask:no:<askId>:<businessId> · ask:skip (no photo).
import { C } from '../db';
import type { Business } from '../domain/business';
import { totalStock, type Product } from '../domain/commerce';
import type { DocRef, Firestore } from '../lib/firestore';
import { increment } from '../lib/firestore';
import { log } from '../lib/logger';
import { formatKobo, nairaToKobo } from '../lib/money';
import type { Config } from '../config';
import type { OutboundContent } from '../services/channel';
import { askOpen, askSellerId, noneHaveIt, tellShopper, type Ask, type AskSeller } from '../services/asks';
import { createCategories, createProduct, findCategory, listCategories, listProducts } from '../services/catalog';
import { titleCase } from '../services/match';
import { nearness } from '../services/shop-search';
import { guessCategory } from './category-guess';
import { buttons, type BotDeps } from './common';
import { parseProduct, variantsFrom } from './products-flow';
import { linkCards } from './shopper';

const DRAFT_MS = 30 * 60_000; // how long the next photo or price counts as the answer
export interface AskDraft { askId: string; businessId: string; at: string; name?: string | null; priceKobo?: number | null; imageUrl?: string | null; options?: NonNullable<ReturnType<typeof parseProduct>>['options'] }

interface Args {
  db: Firestore; cfg: Config; deps: BotDeps; convRef: DocRef; ownerPhone: string;
  draft: AskDraft | null; choiceId: string | null; text: string; hasImage: boolean;
  isCommand: (t: string) => boolean;
  photo: (business: Business) => Promise<string | null>; // stores the photo they sent
  reply: (c: OutboundContent | string) => Promise<unknown>;
}

export const SEND_ITEM = 'Send its photo with the price as the caption, e.g. *18000*.\n\nI\'ll show it to the buyer and add it to your shop.';
const CLOSED = 'That buyer\'s request has closed. Nothing to do 👍';
const menu: [string, string] = ['act:menu', 'Menu'];

// True when the message was an answer to a buyer's request (and has been replied to).
export async function handleAskInput(a: Args): Promise<boolean> {
  const { db, reply } = a;
  const saveDraft = (d: AskDraft | null) => db.set(a.convRef, { askDraft: d }, { merge: true });
  const [kind, act, askId, businessId] = (a.choiceId ?? '').split(':');

  if (kind === 'ask' && (act === 'yes' || act === 'no')) {
    const [ask, row, business] = (await db.getAll([db.doc(C.asks, askId), db.doc(C.askSellers, askSellerId(askId, businessId)), db.doc(C.businesses, businessId)])) as [Ask | null, AskSeller | null, Business | null];
    if (!ask || !row || !business || business.ownerPhone !== a.ownerPhone) { await reply(CLOSED); return true; }
    if (row.status === 'offered') { await reply(buttons('You already sent this buyer your item 👍', [menu])); return true; }
    if (act === 'no') {
      if (row.status === 'asked') await decline(a, ask, row);
      if (a.draft?.askId === askId) await saveDraft(null);
      await reply('OK 👍');
      return true;
    }
    if (!askOpen(ask)) { await reply(CLOSED); return true; }
    await saveDraft({ askId, businessId, at: new Date().toISOString() });
    await reply(SEND_ITEM);
    return true;
  }

  const d = a.draft;
  const live = !!d && Date.now() - Date.parse(d.at) < DRAFT_MS;
  const skip = a.choiceId === 'ask:skip';
  if (!live) { if (skip) { await reply(CLOSED); return true; } return false; }
  if (a.choiceId && !skip) return false;
  if (!skip && !a.hasImage && (!a.text.trim() || a.isCommand(a.text))) return false;

  const [ask, business] = (await db.getAll([db.doc(C.asks, d.askId), db.doc(C.businesses, d.businessId)])) as [Ask | null, Business | null];
  if (!ask || !business) { await saveDraft(null); return false; }

  const next: AskDraft = { ...d, at: new Date().toISOString() };
  if (!skip) {
    const bare = nairaToKobo(a.text.trim());
    const line = bare ? null : parseProduct(a.text);
    if (!a.hasImage && !bare && !line) return false; // not an answer: a normal message
    if (bare) next.priceKobo = bare;
    if (line) Object.assign(next, { name: line.name, priceKobo: line.priceKobo, options: line.options });
    if (a.hasImage) {
      next.imageUrl = await a.photo(business);
      if (!next.imageUrl) { await saveDraft(next); await reply("I couldn't open that photo. Please send it again."); return true; }
    }
  }
  if (!next.priceKobo) { await saveDraft(next); await reply('Nice 👍 How much is it? e.g. *18000*'); return true; }
  if (!next.imageUrl && !skip) { await saveDraft(next); await reply(buttons(`${formatKobo(next.priceKobo)} 👍 Now send a photo of it.`, [['ask:skip', 'No photo']])); return true; }

  const product = await listItem(a, business, ask, next, next.priceKobo);
  await saveDraft(null);
  const sent = askOpen(ask) && (await offer(a, business, ask, product));
  const name = `*${product.name}*, ${formatKobo(product.priceKobo)}`;
  await reply(buttons(sent ? `Sent to the buyer 👍 ${name}. It's in your shop too.` : `That buyer's request has closed, but ${name} is now in your shop.`, [[`pedit:${product.id}`, 'Fix it'], menu]));
  return true;
}

// The item in their shop: updated when they already have one by that name, else new.
async function listItem(a: Args, business: Business, ask: Ask, d: AskDraft, priceKobo: number): Promise<Product> {
  const { db } = a;
  const name = titleCase(d.name || ask.query).slice(0, 120);
  const at = new Date().toISOString();
  const products = await listProducts(db, business.id);
  const same = products.find(p => p.name.toLowerCase() === name.toLowerCase());
  if (same) {
    // They just said they have it: a count of 0 is out of date.
    const patch = { priceKobo, available: true, updatedAt: at, ...(d.imageUrl ? { images: [d.imageUrl, ...same.images].slice(0, 10) } : {}), ...(!same.variants?.length && same.stock === 0 ? { stock: 1 } : {}) };
    await db.update(db.doc(C.products, same.id), patch);
    return { ...same, ...patch };
  }
  let cats = await listCategories(db, business.id);
  if (!cats.length) cats = await createCategories(db, business.id, ['General']);
  const guess = await guessCategory(name, cats, a.deps.llm ?? null, d.imageUrl);
  // Not sure which section: "Other", so the owner isn't asked while a buyer waits.
  const cat = (guess.confident && guess.category) || findCategory(cats, 'Other') || (await createCategories(db, business.id, ['Other']))[0];
  const variants = d.options?.length ? variantsFrom(d.options, null) : null;
  const id = askSellerId(ask.id, business.id).slice(0, 64);
  try {
    return await createProduct(db, { id, businessId: business.id, name, priceKobo, categoryId: cat.id, images: d.imageUrl ? [d.imageUrl] : [], stock: variants ? totalStock(variants) : null, optionNames: variants ? d.options!.map(o => o.name) : null, variants });
  } catch (e) {
    // The same answer processed twice.
    const made = (await db.get(db.doc(C.products, id))) as Product | null;
    if (made?.businessId === business.id) return made;
    throw e;
  }
}

// The shopper gets it, with Buy. Counted once per seller.
async function offer(a: Args, business: Business, ask: Ask, product: Product): Promise<boolean> {
  const { db, cfg, deps } = a;
  const first = await db.runTransaction(async tx => {
    const ref = db.doc(C.askSellers, askSellerId(ask.id, business.id));
    const row = (await tx.get(ref)) as AskSeller | null;
    if (!row || row.status === 'offered') return false;
    tx.update(ref, { status: 'offered', productId: product.id, answeredAt: new Date().toISOString() });
    tx.update(db.doc(C.asks, ask.id), { status: 'offered', offers: increment(1), followUpAt: null });
    return true;
  });
  const card = linkCards(cfg, `${business.name} has it 👇`, [{ product, business, near: nearness(business, ask), full: true }]);
  const id = await tellShopper(db, ask, `offer_${business.id}`, business.id, `${business.name} has ${product.name}, ${formatKobo(product.priceKobo)}`, card);
  if (id) await deps.enqueue([{ kind: 'outbox', messageId: id }]);
  if (first) log('info', 'ask_offered', { askId: ask.id, businessId: business.id, minutes: Math.round((Date.now() - Date.parse(ask.createdAt)) / 60_000) });
  return true;
}

// Everyone said no: the shopper is told, instead of waiting for nothing.
async function decline(a: Args, ask: Ask, row: AskSeller) {
  const { db, deps } = a;
  await db.update(db.doc(C.askSellers, row.id), { status: 'declined', answeredAt: new Date().toISOString() });
  const all = (await db.query(C.askSellers, [['askId', '==', ask.id]])) as unknown as AskSeller[];
  if (!all.every(s => s.status === 'declined') || !askOpen(ask)) return;
  await db.update(db.doc(C.asks, ask.id), { status: 'none', followUpAt: null });
  const id = await tellShopper(db, ask, 'none', null, noneHaveIt(ask.query));
  if (id) await deps.enqueue([{ kind: 'outbox', messageId: id }]);
}
