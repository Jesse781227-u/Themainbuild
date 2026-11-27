// The shoppers' number: anyone texts Relay what they want, with no signup, and gets matching items
// from every live shop as swipe cards (photo, name, price, shop). Each card's button opens that
// seller's own WhatsApp chat with a message ready to send, and the shop's assistant takes it from there.
// Owner answers (27 Nov 2026): its own number (not the Admin Bot's); the shopper's area is always
// asked once and remembered, and nearby sellers come first (services/shop-search.ts).
//   "hi"                     → what are you looking for? (area first, if we don't have it)
//   "jollof rice"            → area question if new, then the cards
//   "jollof rice in Lekki"   → that area is saved, then the cards
//   "Lekki" / "change area"  → a new area (and the last search again)
import { C } from '../db';
import { formatKobo } from '../lib/money';
import { log } from '../lib/logger';
import { linkCarousel, clip, fitTitle } from '../services/carousel';
import { send, type OutboundContent } from '../services/channel';
import { shopLink } from '../services/broadcasts';
import { knownArea, knownCity, parseLocation, tidyPlace } from '../services/location';
import type { ShopperContext } from '../services/router';
import { searchShops, type Hit, type Where } from '../services/shop-search';
import { showTyping } from '../services/presence';
import { imageFor } from './product-cards';
import { queryWords } from './shop';
import { readInput, transcribeVoice, type BotDeps } from './common';

export interface Shopper { phone: string; area: string | null; city: string | null; awaiting?: 'area' | null; pending?: string | null; lastQuery?: string | null; updatedAt: string }

const GREETING = /^(hi+|hello+|hey+|hiya|helo|good (morning|afternoon|evening|day)|how far|how you dey|hi there|hello there|morning|evening|afternoon)(\s+relay)?[\s!.,🙂👋😊]*$/i;
const CHANGE_AREA = /^(change|new|update|set|my)\s+(area|location)$|^(area|location)$/i;
export const AREA_ASK = 'Which area are you in? e.g. Yaba, Lekki, Wuse';
export const WHAT_ASK = 'What are you looking for? e.g. jollof rice, sneakers, wig';

// A place Relay knows: "Lekki" → { area: 'Lekki', city: 'Lagos' }, "Abuja" → { city: 'Abuja' }.
export function readPlace(text: string): Where | null {
  const t = text.trim().replace(/[.!]+$/, '');
  if (!t) return null;
  const city = knownCity(t);
  if (city) return { area: null, city };
  const l = parseLocation(t);
  if (l.area && knownArea(l.area)) return { area: l.area, city: l.city ?? knownArea(l.area) };
  if (l.city && !l.area) return { area: null, city: l.city };
  return null;
}

// "jollof rice in Lekki" → { query: 'jollof rice', place: Lekki }. Only places Relay knows count.
export function splitPlace(text: string): { query: string; place: Where | null } {
  const m = /^(.+?)\s+(?:in|at|around|for|near|for delivery to|to)\s+([a-z][a-z .'-]{1,30})$/i.exec(text.trim().replace(/[?.!]+$/, ''));
  const place = m ? readPlace(m[2]) : null;
  return place ? { query: m![1], place } : { query: text, place: null };
}

// The message the shopper sends the seller when they tap a card.
export const sellerMessage = (h: Hit) => `Hi! I'd like the ${h.product.name} (${formatKobo(h.product.priceKobo)}). I found you on Relay.`;

const placeName = (w: Where) => w.area ?? w.city ?? '';

export function resultsMessage(cfg: { API_BASE_URL: string }, query: string, hits: Hit[], where: Where): OutboundContent {
  const what = clip(queryWords(query).join(' ') || query, 40);
  const near = hits.some(h => h.near > 0);
  const card = (h: Hit) => ({
    imageUrl: imageFor(cfg, h.product),
    body: `*${h.product.name}*\n${formatKobo(h.product.priceKobo)}\n${h.business.name}${h.business.area ? ` · ${h.business.area}` : ''}`,
    url: shopLink(h.business.whatsappDisplayNumber, sellerMessage(h))!,
  });
  const intro = !hits[0].full ? `Closest to "${what}" I found 👇` : near ? `${cap(what)} near ${placeName(where)} 👇` : `${cap(what)} 👇 None in ${placeName(where)} yet, these are from other areas.`;
  if (hits.length === 1) {
    const c = card(hits[0]);
    return { type: 'interactive', interactive: { type: 'cta_url', header: { type: 'image', image: { link: c.imageUrl } }, body: { text: `${intro}\n\n${c.body}` }, action: { name: 'cta_url', parameters: { display_text: fitTitle('Chat with seller', 20), url: c.url } } } };
  }
  return linkCarousel(`${intro}\nTap a card to chat with the seller.`, hits.map(h => ({ ...card(h), button: 'Chat with seller' })));
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export async function handleShopper(ctx: ShopperContext, deps: BotDeps) {
  const { db, cfg } = ctx;
  const reply = (content: OutboundContent | string) => send(db, cfg, deps.transport, { from: { shopperBot: true }, conversationId: ctx.conversationId, to: ctx.phone, content: typeof content === 'string' ? { type: 'text', text: content } : content });
  await showTyping(db, cfg, deps.transport, { shopperBot: true }, ctx.phone, ctx.event.messageId);
  const ref = db.doc(C.shoppers, ctx.phone);
  const me = ((await db.get(ref)) as Shopper | null) ?? { phone: ctx.phone, area: null, city: null, awaiting: null, pending: null, lastQuery: null, updatedAt: '' };
  const save = async (patch: Partial<Shopper>) => { Object.assign(me, patch); await db.set(ref, { ...me, updatedAt: new Date().toISOString() }, { merge: true }); };

  const input = readInput(ctx.event);
  let text = input.text;
  if (input.audioId) {
    const token = cfg.SHOPPER_BOT_ACCESS_TOKEN ?? cfg.ADMIN_BOT_ACCESS_TOKEN;
    const heard = token ? await transcribeVoice(cfg, deps, token, input.audioId).catch(() => null) : null;
    if (!heard) return reply("Sorry, I couldn't listen to that. Please type what you're looking for.");
    text = heard;
  }
  text = text.trim();
  if (!text) return reply(WHAT_ASK);
  const hasArea = !!(me.area || me.city);

  // ── A new area ──
  if (CHANGE_AREA.test(text)) { await save({ awaiting: 'area' }); return reply(AREA_ASK); }
  if (me.awaiting === 'area' || !hasArea) {
    const place = readPlace(text);
    // A short answer to the area question that Relay doesn't know is still taken as their area,
    // unless it's something shops sell ("sneakers"): then it's what they want.
    const short = !place && me.awaiting === 'area' && text.split(/\s+/).length <= 3 && !GREETING.test(text);
    const typed = short && !(await searchShops(db, text, { area: null, city: null })).length ? { area: tidyPlace(text), city: null } : null;
    const where = place ?? typed;
    if (where) {
      await save({ area: where.area, city: where.city, awaiting: null });
      const q = me.pending ?? null;
      await save({ pending: null });
      if (!q) return reply(`Got it, ${placeName(where)} 👍 ${WHAT_ASK}`);
      return search(q);
    }
    if (!hasArea) {
      // Their first message: keep what they want, ask the area once.
      const { query, place: inline } = splitPlace(text);
      if (inline) { await save({ area: inline.area, city: inline.city, awaiting: null, pending: null }); return search(query); }
      const wants = !GREETING.test(text) && queryWords(text).length ? text : me.pending ?? null;
      await save({ awaiting: 'area', pending: wants });
      return reply(GREETING.test(text) ? `Hi 👋 Tell me what you want and I'll find shops that sell it.\n\n${AREA_ASK}` : AREA_ASK);
    }
    await save({ awaiting: null }); // they moved on to a search instead
  }

  // ── Area known ──
  if (GREETING.test(text)) return reply(`Hi 👋 ${WHAT_ASK}`);
  const justPlace = readPlace(text);
  if (justPlace && queryWords(text).every(w => placeName(justPlace).toLowerCase().includes(w))) {
    await save({ area: justPlace.area, city: justPlace.city });
    return me.lastQuery ? search(me.lastQuery) : reply(`Got it, ${placeName(justPlace)} 👍 ${WHAT_ASK}`);
  }
  const { query, place } = splitPlace(text);
  if (place) await save({ area: place.area, city: place.city });
  return search(query);

  async function search(query: string) {
    if (!queryWords(query).length) return reply(WHAT_ASK);
    const where: Where = { area: me.area, city: me.city };
    const hits = await searchShops(db, query, where);
    await save({ lastQuery: query });
    log('info', 'shopper_search', { words: queryWords(query).length, results: hits.length, shops: new Set(hits.map(h => h.business.id)).size });
    if (!hits.length) return reply(`No shop on Relay has "${clip(query, 40)}" yet 😕 Try another word.`);
    return reply(resultsMessage(cfg, query, hits, where));
  }
}
