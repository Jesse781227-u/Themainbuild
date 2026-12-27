// "Ask sellers" (27 Dec 2026): when no listed item is what a shopper wants, Relay asks the sellers who
// might have it. A seller who says yes sends a photo and a price (bots/asks.ts); the item goes into
// their shop and to the shopper with a Buy button. So Relay can find things nobody has listed yet,
// and every request adds real stock to search.
//   asks/{id}                       one shopper's request
//   askSellers/{askId}_{businessId} one per seller asked: asked → offered | declined
// The shopper's number is never shown to sellers, only their area and what they want.
import { C } from '../db';
import type { Business, BusinessCategory } from '../domain/business';
import type { Firestore } from '../lib/firestore';
import { queryWords, wordIn } from '../bots/shop';
import { buttons } from '../bots/common';
import { typesOf } from './business-type';
import type { OutboundContent } from './channel';
import { adminConversationId, shopperConversationId } from './conversations';
import { nearness, type Row, type Where } from './shop-search';
import { catalogueType } from './shop-type';

const HOUR = 3_600_000;
export const ASK_MAX_SELLERS = 8;         // sellers asked per request
export const ASKS_PER_SHOP_DAY = 5;       // so no seller is flooded
export const ASKS_PER_SHOPPER_DAY = 5;
// Offers must reach the shopper inside their 24-hour window (they wrote just before this started).
export const ASK_OPEN_MS = 23 * HOUR;
export const ASK_FOLLOW_UP_MS = 3 * HOUR; // no yes by then: the shopper is told once

export interface Ask {
  id: string; phone: string; query: string; photoUrl: string | null;
  area: string | null; city: string | null;
  sellers: number; offers: number; status: 'open' | 'offered' | 'none';
  createdAt: string; expiresAt: string; followUpAt: string | null;
}
export interface AskSeller {
  id: string; askId: string; businessId: string; status: 'asked' | 'offered' | 'declined';
  productId: string | null; createdAt: string; answeredAt: string | null;
}
export const askSellerId = (askId: string, businessId: string) => `${askId}_${businessId}`;
export const askOpen = (a: Pick<Ask, 'expiresAt'>, now = new Date()) => a.expiresAt > now.toISOString();

// The shops worth asking, best first: they sell that kind of thing (a gown → fashion shops). When the
// words don't say what kind it is, only shops that already sell something with one of those words.
// Food only goes to shops in the shopper's city; other things can be sent, so nearby just comes first.
export function likelySellers(wanted: string, rows: Row[], where: Where): Business[] {
  const words = queryWords(wanted);
  if (!words.length) return [];
  const kinds = typesOf(wanted);
  const shops = new Map<string, { business: Business; items: { name: string; category: string }[] }>();
  for (const r of rows) {
    const s = shops.get(r.business.id) ?? { business: r.business, items: [] };
    if (!r.product.deletedAt) s.items.push({ name: r.product.name, category: r.categoryName });
    shops.set(r.business.id, s);
  }
  const foodOnly = kinds.length === 1 && kinds[0] === 'food_beverage';
  return [...shops.values()].map(({ business, items }) => {
    const sells = new Set<BusinessCategory | null>([business.category, catalogueType(items).type]);
    const hits = words.filter(w => w.length >= 4 && items.some(i => wordIn(w, i.name.toLowerCase()) || wordIn(w, i.category.toLowerCase()))).length;
    return { business, hits, near: nearness(business, where), fits: kinds.length ? kinds.some(k => sells.has(k)) : hits > 0 };
  }).filter(x => x.fits && !(foodOnly && where.city && !x.near))
    .sort((a, b) => b.near - a.near || b.hits - a.hits || a.business.id.localeCompare(b.business.id))
    .map(x => x.business);
}

const place = (a: Pick<Ask, 'area' | 'city'>) => a.area ?? a.city ?? 'Nigeria';

// What a seller gets.
export function askSellerMessage(a: Pick<Ask, 'id' | 'query' | 'photoUrl' | 'area' | 'city'>, businessId: string): OutboundContent {
  const m = buttons(`🛍️ A buyer in ${place(a)} wants *${a.query}*. Do you have it?`, [[`ask:yes:${a.id}:${businessId}`, 'Yes, I have it'], [`ask:no:${a.id}:${businessId}`, 'No']]);
  return a.photoUrl ? { ...m, interactive: { ...m.interactive, header: { type: 'image', image: { link: a.photoUrl } } } } : m;
}

export async function shopperAsksToday(db: Firestore, phone: string, now = new Date()) {
  const since = new Date(now.getTime() - 24 * HOUR).toISOString();
  return (await db.query(C.asks, [['phone', '==', phone]])).filter(a => String(a.createdAt) >= since).length;
}

// Saves the request and queues a message to each seller. Safe to run twice for the same id.
// Returns how many sellers were asked, and the outbox ids to send.
export async function createAsk(db: Firestore, input: Pick<Ask, 'id' | 'phone' | 'query' | 'photoUrl' | 'area' | 'city'>, candidates: Business[], now = new Date()): Promise<{ sellers: number; outbox: string[] }> {
  const at = now.toISOString();
  const since = new Date(now.getTime() - 24 * HOUR).toISOString();
  const chosen: Business[] = [];
  for (const b of candidates) {
    if (chosen.length >= ASK_MAX_SELLERS) break;
    if (!b.ownerPhone) continue;
    const today = (await db.query(C.askSellers, [['businessId', '==', b.id]])).filter(s => String(s.createdAt) >= since && s.askId !== input.id).length;
    if (today < ASKS_PER_SHOP_DAY) chosen.push(b);
  }
  const ask: Ask = {
    ...input, sellers: chosen.length, offers: 0, status: chosen.length ? 'open' : 'none', createdAt: at,
    expiresAt: new Date(now.getTime() + ASK_OPEN_MS).toISOString(),
    followUpAt: chosen.length ? new Date(now.getTime() + ASK_FOLLOW_UP_MS).toISOString() : null,
  };
  await db.create(db.doc(C.asks, ask.id), { ...ask });
  const outbox: string[] = [];
  for (const b of chosen) {
    const id = askSellerId(ask.id, b.id);
    const row: AskSeller = { id, askId: ask.id, businessId: b.id, status: 'asked', productId: null, createdAt: at, answeredAt: null };
    await db.create(db.doc(C.askSellers, id), { ...row });
    const content = askSellerMessage(ask, b.id);
    const mid = `${id}_ask`;
    const created = await db.create(db.doc(C.outbox, mid), {
      id: mid, businessId: b.id, audience: 'owner', channel: 'whatsapp', to: b.ownerPhone, conversationId: adminConversationId(b.ownerPhone),
      kind: 'buyer_request', text: `A buyer in ${place(ask)} wants ${ask.query}. Do you have it?`, content,
      // An owner who hasn't written to Relay for a day: the approved template, with the same two buttons.
      template: { key: 'buyer_request', params: [place(ask), ask.query], payloads: [`ask:yes:${ask.id}:${b.id}`, `ask:no:${ask.id}:${b.id}`] },
      status: 'pending', attempts: 0, createdAt: at,
    });
    if (created) outbox.push(mid);
  }
  return { sellers: chosen.length, outbox };
}

// A message to the shopper about their request, from Relay's shoppers' number. Null if already queued.
export async function tellShopper(db: Firestore, ask: Pick<Ask, 'id' | 'phone'>, key: string, businessId: string | null, text: string, content?: OutboundContent, now = new Date()): Promise<string | null> {
  const id = `${ask.id}_${key}`;
  const created = await db.create(db.doc(C.outbox, id), {
    id, businessId, audience: 'shopper', channel: 'whatsapp', to: ask.phone, conversationId: shopperConversationId(ask.phone),
    kind: 'ask_update', text, ...(content ? { content } : {}), status: 'pending', attempts: 0, createdAt: now.toISOString(),
  });
  return created ? id : null;
}

export const noneHaveIt = (query: string) => `None of the sellers I asked have *${query}* right now 😕 Try another word or a photo.`;
export const stillAsking = (query: string) => `No yes yet for *${query}*. I'll message you here if a seller has it.`;

// Every minute: requests with no yes after three hours. The shopper hears once, not silence.
export async function askFollowUps(db: Firestore, now = new Date()): Promise<string[]> {
  const due = (await db.query(C.asks, [['followUpAt', '<=', now.toISOString()]], { limit: 50 })) as unknown as Ask[];
  const ids: string[] = [];
  for (const a of due) {
    if (a.status === 'open' && !a.offers && askOpen(a, now)) {
      const id = await tellShopper(db, a, 'waiting', null, stillAsking(a.query), undefined, now);
      if (id) ids.push(id);
    }
    await db.update(db.doc(C.asks, a.id), { followUpAt: null });
  }
  return ids;
}
