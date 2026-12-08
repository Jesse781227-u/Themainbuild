// Shopping by photo, on the shoppers' number (bots/shopper.ts): a shopper sends a photo ("who sells
// this in Surulere?") and gets the same item, the same in other colours, and look-alikes from
// different shops, nearby first. Asked for 3 Dec 2026, after the landing page showed it.
//   1. The AI says what the photo shows in shop words ("dress", + "maxi", "cowrie", colour "red").
//   2. Shops' products of that kind are the candidates (same ranking as a typed search, more of them).
//   3. The AI compares the shopper's photo with each candidate's own photo: same / colour / like.
// Products without a photo of their own can't be compared, so they are left out. If the compare step
// fails, the typed-search result for those words is shown instead, without the labels.
import type { Firestore } from '../lib/firestore';
import { log } from '../lib/logger';
import type { ItemLook, ItemMatch, LLMProvider } from './ai';
import { nearness, PER_SHOP, MAX_RESULTS, rankAcross, searchRows, type Hit, type Row, type Where } from './shop-search';

export type Image = { mimeType: string; bytes: Uint8Array };
export interface PhotoHit extends Hit { match: ItemMatch | null }
export type PhotoResult = { look: ItemLook; hits: PhotoHit[] } | { look: ItemLook | null; hits: [] };

const CANDIDATES = 12;   // photos sent to the AI in one compare
const ORDER: Record<ItemMatch, number> = { same: 0, colour: 1, like: 2 };

// Candidates: products named like the item or what else shops call it ("gown", "dress"), then by
// the extra words ("cowrie print"). Only products with a photo of their own; at most CANDIDATES.
export function candidates(look: ItemLook, rows: Row[], where: Where): Hit[] {
  const wide = { perShop: 4, max: CANDIDATES * 2 };
  const seen = new Set<string>();
  const out: Hit[] = [];
  for (const q of [look.item, ...(look.names ?? []), look.words.join(' ')]) {
    if (!q.trim()) continue;
    for (const h of rankAcross(q, rows, where, wide)) {
      if (seen.has(h.product.id) || !h.product.images.length) continue;
      seen.add(h.product.id);
      out.push(h);
    }
  }
  return out.slice(0, CANDIDATES);
}

// Same item first, then other colours, then look-alikes; nearby first within each; 2 per shop.
export function orderMatches(hits: Hit[], matches: (ItemMatch | null)[], where: Where): PhotoHit[] {
  const kept = hits.map((h, i) => ({ ...h, match: matches[i] ?? null })).filter(h => h.match) as PhotoHit[];
  kept.sort((a, b) => ORDER[a.match!] - ORDER[b.match!] || nearness(b.business, where) - nearness(a.business, where));
  const perShop = new Map<string, number>();
  return kept.filter(h => {
    const n = perShop.get(h.business.id) ?? 0;
    if (n >= PER_SHOP) return false;
    perShop.set(h.business.id, n + 1);
    return true;
  }).slice(0, MAX_RESULTS);
}

export async function searchByPhoto(db: Firestore, llm: LLMProvider | null, photo: Image, where: Where, opts: { note?: string; load: (url: string) => Promise<Image | null> }): Promise<PhotoResult | null> {
  if (!llm?.readItemPhoto) return null;
  const look = await llm.readItemPhoto({ photo, note: opts.note });
  if (!look) return { look: null, hits: [] };
  const rows = await searchRows(db);
  const pool = candidates(look, rows, where);
  const loaded = (await Promise.all(pool.map(async h => ({ h, img: await opts.load(h.product.images[0]).catch(() => null) })))).filter(x => x.img && x.img.bytes.byteLength);
  if (loaded.length && llm.compareItems) {
    try {
      const matches = await llm.compareItems({ photo, items: loaded.map(x => ({ name: x.h.product.name, photo: x.img! })) });
      return { look, hits: orderMatches(loaded.map(x => x.h), matches, where) as PhotoHit[] };
    } catch (e) {
      log('warn', 'photo_compare_failed', { error: String(e instanceof Error ? e.message : e).slice(0, 120) });
    }
  }
  // No compare: what a typed search for those words would show.
  const typed = rankAcross([look.colour ?? '', ...look.words, look.item].join(' '), rows, where);
  const hits = (typed.length ? typed : candidates(look, rows, where)).map(h => ({ ...h, match: null }));
  return hits.length ? { look, hits } : { look, hits: [] };
}
