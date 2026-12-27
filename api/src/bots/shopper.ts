// The shoppers' number: anyone texts Relay what they want, with no signup, and gets matching items
// from every live shop as swipe cards (photo, name, price, shop). Each card's button opens that
// seller's own WhatsApp chat with a message ready to send, and the shop's assistant takes it from there.
// Owner answers (27 Nov 2026): its own number (not the Admin Bot's); the shopper's area is always
// asked once and remembered, and nearby sellers come first (services/shop-search.ts).
//   "hi"                     → what are you looking for? (area first, if we don't have it)
//   "jollof rice"            → area question if new, then the cards
//   "jollof rice in Lekki"   → that area is saved, then the cards
//   "Lekki" / "change area"  → a new area (and the last search again)
//   a photo ("who sells this in Surulere?") → the same item, other colours and look-alikes
//                                             (services/photo-search.ts; area asked first if new)
import { C } from '../db';
import { formatKobo } from '../lib/money';
import { log } from '../lib/logger';
import { carousel, clip } from '../services/carousel';
import { send, type OutboundContent } from '../services/channel';
import { shopLink } from '../services/broadcasts';
import { knownArea, knownCity, parseLocation, tidyPlace } from '../services/location';
import type { ShopperContext } from '../services/router';
import { rankAcross, searchRows, searchShops, type Hit, type Row, type Where } from '../services/shop-search';
import { ASKS_PER_SHOPPER_DAY, createAsk, likelySellers, shopperAsksToday } from '../services/asks';
import { recordShopperEvent } from '../services/shopper-stats';
import { randomId } from '../lib/crypto';
import { showTyping } from '../services/presence';
import { imageFor } from './product-cards';
import { queryWords } from './shop';
import { buttons, fetchMedia, readInput, transcribeVoice, type BotDeps } from './common';
import { handleShop } from './shop';
import { customerConversationId, recordCustomerInbound } from '../services/conversations';
import type { Business } from '../domain/business';
import type { Product } from '../domain/commerce';
import { searchable } from '../services/shop-search';
import { searchByPhoto, type Image, type PhotoHit } from '../services/photo-search';
import type { Config } from '../config';
import type { ItemLook } from '../services/ai';

export interface Shopper { phone: string; area: string | null; city: string | null; awaiting?: 'area' | null; pending?: string | null; pendingPhoto?: { id: string; note: string } | null; shop?: { id: string; at: string } | null; pendingAsk?: PendingAsk | null; lastQuery?: string | null; updatedAt: string }

// "Ask sellers" was offered for this; tapping it sends the request (services/asks.ts).
// kind: more words for what it is (from a photo), to pick the right shops.
interface PendingAsk { id: string; query: string; kind: string; imageId: string | null }

const GREETING = /^(hi+|hello+|hey+|hiya|helo|good (morning|afternoon|evening|day)|how far|how you dey|hi there|hello there|morning|evening|afternoon)(\s+relay)?[\s!.,🙂👋😊]*$/i;
const CHANGE_AREA = /^(change|new|update|set|my)\s+(area|location)$|^(area|location)$/i;
export const AREA_ASK = 'Which area are you in? e.g. Yaba, Lekki, Wuse';
export const NOT_IT = 'Not the one? I can ask sellers if they have it.';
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


const placeName = (w: Where) => w.area ?? w.city ?? '';

// Swipe cards (or one card) with a Buy button: the shopper orders right here in the Relay chat
// (asked 4 Dec 2026). After Buy, a "Chat with seller" link follows for anyone who'd rather talk to
// the shop. tag: a first line, e.g. "Same dress".
export const buyId = (h: Hit) => `rbuy:${h.business.id}:${h.product.id}`;
export function linkCards(cfg: { API_BASE_URL: string }, intro: string, hits: Hit[], tag: (h: Hit) => string | null = () => null): OutboundContent {
  const card = (h: Hit) => {
    const t = tag(h);
    return {
      imageUrl: imageFor(cfg, h.product),
      body: `${t ? `_${t}_\n` : ''}*${h.product.name}*\n${formatKobo(h.product.priceKobo)}\n${h.business.name}${h.business.area ? ` · ${h.business.area}` : ''}`,
    };
  };
  if (hits.length === 1) {
    const c = card(hits[0]);
    const one = buttons(`${intro}\n\n${c.body}`, [[buyId(hits[0]), 'Buy']]);
    return { ...one, interactive: { ...one.interactive, header: { type: 'image', image: { link: c.imageUrl } } } } as OutboundContent;
  }
  return carousel(`${intro}\nTap *Buy* to order right here.`, hits.map(h => ({ ...card(h), buttons: [[buyId(h), 'Buy']] as [string, string][] })));
}

// After Buy: the shop's own chat, for questions.
export const sellerLinkMessage = (b: Pick<Business, 'name' | 'whatsappDisplayNumber'>, productName: string): OutboundContent | null => {
  const url = shopLink(b.whatsappDisplayNumber, `Hi! I'm asking about the ${productName}. I found you on Relay.`);
  return url ? { type: 'interactive', interactive: { type: 'cta_url', body: { text: `Questions for ${b.name}? Ask them in their own chat.` }, action: { name: 'cta_url', parameters: { display_text: 'Chat with seller', url } } } } : null;
};
// How long a shopper stays "in" a shop after their last message there.
export const SHOP_HOURS = 12;
const LEAVE_SHOP = /^(search|new search|search again|find something else|other shops?|back to search|back|exit|leave)$/i;

export function resultsMessage(cfg: { API_BASE_URL: string }, query: string, hits: Hit[], where: Where): OutboundContent {
  const what = clip(queryWords(query).join(' ') || query, 40);
  const near = hits.some(h => h.near > 0);
  const intro = !hits[0].full ? `Closest to "${what}" I found 👇` : near ? `${cap(what)} near ${placeName(where)} 👇` : `${cap(what)} 👇 None in ${placeName(where)} yet, these are from other areas.`;
  return linkCards(cfg, intro, hits);
}

// Photo results: "Found 5 near Surulere 👇 The same dress, other colours and some that look like it."
// look: what the photo shows; a card's label uses the word in that shop's own name ("Same dress").
export function photoResultsMessage(cfg: { API_BASE_URL: string }, look: Pick<ItemLook, 'item' | 'names'>, hits: PhotoHit[], where: Where): OutboundContent {
  const item = look.item;
  const short = item.split(/\s+/).length <= 2 && item.length <= 14;
  const word = (name: string) => [item, ...(look.names ?? [])].find(w => w.split(/\s+/).length <= 2 && w.length <= 14 && name.toLowerCase().includes(w));
  const has = (m: PhotoHit['match']) => hits.some(h => h.match === m);
  const kinds = [has('same') && `the same ${short ? item : 'item'}`, has('colour') && 'other colours', has('like') && 'some that look like it'].filter(Boolean) as string[];
  const what = kinds.length ? cap(kinds.length > 1 ? `${kinds.slice(0, -1).join(', ')} and ${kinds[kinds.length - 1]}` : kinds[0]) + '.' : '';
  const near = hits.some(h => h.near > 0);
  const intro = near ? `Found ${hits.length} near ${placeName(where)} 👇 ${what}` : `Found ${hits.length} 👇 None in ${placeName(where)} yet, these are from other areas.${what ? ` ${what}` : ''}`;
  const tag = (h: Hit) => { const m = (h as PhotoHit).match; return m === 'same' ? (word(h.product.name) ? `Same ${word(h.product.name)}` : 'Same item') : m === 'colour' ? 'Other colour' : m === 'like' ? 'Looks like it' : null; };
  return linkCards(cfg, intro.trim(), hits, tag);
}

export const PHOTO_NOT_READ = "Sorry, I can't look at photos right now 😕 Please type what you want, e.g. red ankara dress.";
export const PHOTO_UNCLEAR = "I couldn't tell what's in that photo 🤔 Type what you want, e.g. red ankara dress.";

// A product photo for the AI to compare: ours from storage, others fetched (jpeg/png/webp, max 4 MB).
async function loadImage(cfg: Pick<Config, 'API_BASE_URL'>, deps: BotDeps, url: string): Promise<Image | null> {
  const key = url.startsWith(`${cfg.API_BASE_URL}/media/`) ? url.slice(`${cfg.API_BASE_URL}/media/`.length) : null;
  if (key && deps.images) {
    const obj = await deps.images.get(key);
    if (obj) return { mimeType: obj.httpMetadata?.contentType ?? 'image/jpeg', bytes: new Uint8Array(await new Response(obj.body).arrayBuffer()) };
  }
  const res = await deps.fetch(url).catch(() => null);
  const mimeType = (res?.headers.get('content-type') ?? '').split(';')[0];
  if (!res?.ok || !/^image\/(jpeg|png|webp)$/.test(mimeType)) return null;
  const bytes = new Uint8Array(await res.arrayBuffer());
  return bytes.byteLength <= 4_000_000 ? { mimeType, bytes } : null;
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

  // ── Buying from a shop inside this chat ──
  // Buy on a card: that shop's assistant takes over here (cart, sizes, delivery, payment), from Relay's
  // number. Everything they send goes to it until they send SEARCH, a photo, or come back 12h later.
  const tapped = input.choiceId?.startsWith('rbuy:') ? input.choiceId.split(':') : null;
  // ── Ask sellers for something no shop has listed ──
  if (input.choiceId?.startsWith('ask:go:')) return askSellers(input.choiceId.slice(7));
  if (tapped) {
    const [, businessId, productId] = tapped;
    const [business, product] = (await db.getAll([db.doc(C.businesses, businessId), db.doc(C.products, productId)])) as [Business | null, Product | null];
    if (!business || !searchable(business) || !product || product.businessId !== businessId) return reply("Sorry, that item isn't available any more. Send me what you're looking for and I'll find others.");
    await save({ shop: { id: businessId, at: new Date().toISOString() } });
    await recordShopperEvent(db, { phone: ctx.phone, kind: 'buy', businessId, productId });
    await toShop(businessId, `buy:${productId}`, true);
    const link = sellerLinkMessage(business, product.name);
    if (link) await reply(link);
    return;
  }
  const inShop = me.shop && Date.now() - new Date(me.shop.at).getTime() < SHOP_HOURS * 3_600_000 ? me.shop : null;
  if (inShop) {
    if (input.choiceId === 'rsearch' || LEAVE_SHOP.test(input.text.trim())) { await save({ shop: null }); return reply(WHAT_ASK); }
    if (!input.imageId) { await save({ shop: { id: inShop.id, at: new Date().toISOString() } }); return toShop(inShop.id); }
    await save({ shop: null }); // a photo: a new search
  }

  let text = input.text;
  if (input.audioId) {
    const token = cfg.SHOPPER_BOT_ACCESS_TOKEN ?? cfg.ADMIN_BOT_ACCESS_TOKEN;
    const heard = token ? await transcribeVoice(cfg, deps, token, input.audioId).catch(() => null) : null;
    if (!heard) return reply("Sorry, I couldn't listen to that. Please type what you're looking for.");
    text = heard;
  }
  text = text.trim();

  // ── A photo of what they want ──
  if (input.imageId) {
    const { place } = splitPlace(text);
    const where = place ?? readPlace(text);
    if (where) await save({ area: where.area, city: where.city, awaiting: null });
    if (!(me.area || me.city)) { await save({ awaiting: 'area', pending: null, pendingPhoto: { id: input.imageId, note: text } }); return reply(`I'll find it 👀 ${AREA_ASK}`); }
    return photoSearch({ id: input.imageId, note: text });
  }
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
      const photo = me.pendingPhoto ?? null;
      await save({ pending: null, pendingPhoto: null });
      if (photo) return photoSearch(photo);
      if (!q) return reply(`Got it, ${placeName(where)} 👍 ${WHAT_ASK}`);
      return search(q);
    }
    if (!hasArea) {
      // Their first message: keep what they want, ask the area once.
      const { query, place: inline } = splitPlace(text);
      if (inline) { await save({ area: inline.area, city: inline.city, awaiting: null, pending: null }); return search(query); }
      const wants = !GREETING.test(text) && queryWords(text).length ? text : me.pending ?? null;
      await save({ awaiting: 'area', pending: wants, pendingPhoto: null });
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
    const rows = await searchRows(db);
    const hits = rankAcross(query, rows, where);
    await save({ lastQuery: query });
    log('info', 'shopper_search', { words: queryWords(query).length, results: hits.length, shops: new Set(hits.map(h => h.business.id)).size });
    await recordShopperEvent(db, { phone: ctx.phone, kind: 'search', query: clip(query, 80), photo: false, found: !hits.length ? 'no' : hits[0].full ? 'yes' : 'close' });
    const what = queryWords(query).join(' ');
    const ask = hits.length && hits[0].full ? null : await offerAsk(rows, { query: clip(what, 60), kind: query, imageId: null });
    if (!hits.length) {
      const none = `No shop on Relay has "${clip(query, 40)}" yet 😕`;
      return reply(ask ? buttons(`${none} Want me to ask sellers who might?`, [[ask, 'Ask sellers']]) : `${none} Try another word.`);
    }
    await reply(resultsMessage(cfg, query, hits, where));
    if (ask) return reply(buttons(NOT_IT, [[ask, 'Ask sellers']]));
  }

  // Keeps what they want and gives the button's id. Null when there's no seller worth asking, so the
  // button is never a dead end.
  async function offerAsk(rows: Row[], want: Omit<PendingAsk, 'id'>): Promise<string | null> {
    if (!likelySellers(want.kind, rows, { area: me.area, city: me.city }).length) return null;
    const id = randomId(9);
    await save({ pendingAsk: { id, ...want } });
    return `ask:go:${id}`;
  }

  async function askSellers(id: string) {
    const want = me.pendingAsk;
    if (!want || want.id !== id) return reply(`That request is no longer open. ${WHAT_ASK}`);
    if (me.shop) await save({ shop: null });
    if (await shopperAsksToday(db, ctx.phone) >= ASKS_PER_SHOPPER_DAY) return reply(`I can ask sellers ${ASKS_PER_SHOPPER_DAY} times a day for you. Try again tomorrow, or search for something else.`);
    const photoUrl = want.imageId ? await keepPhoto(id, want.imageId) : null;
    const candidates = likelySellers(want.kind, await searchRows(db), { area: me.area, city: me.city });
    const { sellers, outbox } = await createAsk(db, { id, phone: ctx.phone, query: want.query, photoUrl, area: me.area, city: me.city }, candidates);
    await deps.enqueue(outbox.map(messageId => ({ kind: 'outbox' as const, messageId })));
    await save({ pendingAsk: null });
    log('info', 'ask_created', { askId: id, sellers, photo: !!photoUrl });
    if (!sellers) return reply(`I couldn't reach a seller for *${want.query}* today 😕 Try again tomorrow.`);
    return reply(`Asked ${sellers} seller${sellers === 1 ? '' : 's'} for *${want.query}* 👍 I'll message you here when one has it.\n\nThey see ${photoUrl ? 'your photo and area' : 'your area'}, not your number.`);
  }

  // The shopper's photo where sellers' WhatsApp can load it (Meta's own link needs our token).
  async function keepPhoto(id: string, imageId: string): Promise<string | null> {
    if (!deps.images) return null;
    const token = cfg.SHOPPER_BOT_ACCESS_TOKEN ?? cfg.ADMIN_BOT_ACCESS_TOKEN ?? '';
    try {
      const { bytes, mimeType } = await fetchMedia(cfg, deps, token, imageId);
      const key = `asks/${id}.${mimeType.includes('png') ? 'png' : mimeType.includes('webp') ? 'webp' : 'jpg'}`;
      await deps.images.put(key, bytes, { httpMetadata: { contentType: mimeType } });
      return `${cfg.API_BASE_URL}/media/${key}`;
    } catch (e) {
      log('warn', 'ask_photo_failed', { error: String(e instanceof Error ? e.message : e).slice(0, 120) });
      return null;
    }
  }

  // The shop's own assistant, answering in this chat. choice: a tap to act on (Buy on a card).
  async function toShop(businessId: string, choice?: string, entering = false) {
    const conversationId = customerConversationId(businessId, 'whatsapp', ctx.phone);
    await recordCustomerInbound(db, { businessId, channel: 'whatsapp', customerKey: ctx.phone, phone: ctx.phone, name: ctx.event.contactName, at: ctx.event.sentAt, text: choice ? null : ctx.event.text, messageId: ctx.event.messageId, relay: true });
    // They came from Relay's cards, so the shop's welcome isn't needed.
    if (entering) {
      const conv = await db.get(db.doc(C.conversations, conversationId));
      const shop = (conv?.shop ?? {}) as Record<string, unknown>;
      await db.set(db.doc(C.conversations, conversationId), { shop: { step: 'browse', ...shop, greetedAt: new Date().toISOString() } }, { merge: true });
    }
    const event = choice ? { ...ctx.event, text: null, message: { type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: choice, title: 'Buy' } } } } : ctx.event;
    await handleShop({ db, cfg, event, businessId, conversationId, relay: true }, deps);
  }

  async function photoSearch(p: { id: string; note: string }) {
    const where: Where = { area: me.area, city: me.city };
    const token = cfg.SHOPPER_BOT_ACCESS_TOKEN ?? cfg.ADMIN_BOT_ACCESS_TOKEN ?? '';
    const media = await fetchMedia(cfg, deps, token, p.id).catch(() => null);
    if (!media) return reply("Sorry, I couldn't open that photo. Please send it again, or type what you want.");
    const photo: Image = { mimeType: media.mimeType, bytes: new Uint8Array(media.bytes) };
    const res = await searchByPhoto(db, deps.llm, photo, where, { note: p.note, load: url => loadImage(cfg, deps, url) })
      .catch(e => { log('warn', 'photo_search_failed', { error: String(e instanceof Error ? e.message : e).slice(0, 120) }); return null; });
    if (!res) return reply(PHOTO_NOT_READ);
    if (!res.look) return reply(PHOTO_UNCLEAR);
    const { look } = res;
    await save({ lastQuery: [look.colour, look.item].filter(Boolean).join(' ') });
    log('info', 'shopper_photo_search', { results: res.hits.length, shops: new Set(res.hits.map(h => h.business.id)).size, same: res.hits.filter(h => h.match === 'same').length });
    // The same item, or no compare was made (then there are no labels to judge by).
    const same = res.hits.some(h => h.match === 'same' || h.match === null);
    const query = clip([look.colour, look.item].filter(Boolean).join(' '), 60);
    await recordShopperEvent(db, { phone: ctx.phone, kind: 'search', query, photo: true, found: !res.hits.length ? 'no' : same ? 'yes' : 'close' });
    const ask = same ? null : await offerAsk(await searchRows(db), { query, kind: [look.item, ...(look.names ?? []), ...look.words].join(' '), imageId: p.id });
    if (!res.hits.length) {
      const none = `No shop on Relay has a ${clip(look.item, 30)} like that yet 😕`;
      return reply(ask ? buttons(`${none} Want me to ask sellers who might?`, [[ask, 'Ask sellers']]) : `${none} Try another photo, or type what you want.`);
    }
    await reply(photoResultsMessage(cfg, look, res.hits, where));
    if (ask) return reply(buttons(NOT_IT, [[ask, 'Ask sellers']]));
  }
}
