// Search across every live shop, for the shoppers' number (bots/shopper.ts).
// Owner answers (27 Nov 2026): every live shop is in it unless the owner turns it off (SEARCH OFF);
// order is closest name match, then the shopper's area, then in stock; at most 2 cards per shop.
// Sold-out and hidden products are left out: a card should lead to something they can buy.
// TODO(jesse): this reads every live shop's products per search, which is fine for the pilot (tens of
// shops). Past a few hundred shops it needs a search index (e.g. a words array on each product).
import type { Business } from '../domain/business';
import { hasStock, type Product } from '../domain/commerce';
import type { Firestore } from '../lib/firestore';
import { queryWords, wordIn } from '../bots/shop';
import { activeShops } from './active-shops';
import { listCategories, listProducts } from './catalog';

export const PER_SHOP = 2;
export const MAX_RESULTS = 10;

export interface Where { area: string | null; city: string | null }
export interface Hit { product: Product; business: Business; near: 0 | 1 | 2; full: boolean }
export interface Row { product: Product; business: Business; categoryName: string }

// The shop is in the shopper's area (2), their city (1), or elsewhere (0).
export function nearness(b: Pick<Business, 'area' | 'city'>, where: Where): 0 | 1 | 2 {
  const same = (a?: string | null, c?: string | null) => !!a && !!c && a.trim().toLowerCase() === c.trim().toLowerCase();
  if (same(b.area, where.area)) return 2;
  if (same(b.city, where.city)) return 1;
  return 0;
}

// Ranks products from many shops for what the shopper typed. Only the best-covered tier is kept:
// "jollof rice" shows items with both words when any have them, not every kind of rice.
// full: every word was found (in the name or its section).
export function rankAcross(query: string, rows: Row[], where: Where, limits = { perShop: PER_SHOP, max: MAX_RESULTS }): Hit[] {
  const words = queryWords(query);
  if (!words.length) return [];
  const scored = rows.filter(r => r.product.available && !r.product.deletedAt && hasStock(r.product)).map(r => {
    const name = r.product.name.toLowerCase();
    const cat = r.categoryName.toLowerCase();
    const nameHits = words.filter(w => wordIn(w, name)).length;
    const covered = words.filter(w => wordIn(w, name) || wordIn(w, cat)).length;
    return { r, nameHits, covered, near: nearness(r.business, where) };
  }).filter(x => x.covered > 0);
  if (!scored.length) return [];
  const best = Math.max(...scored.map(x => x.covered));
  const tier = scored.filter(x => x.covered === best);
  tier.sort((a, b) => b.nameHits - a.nameHits || b.near - a.near || a.r.product.name.localeCompare(b.r.product.name));
  const perShop = new Map<string, number>();
  const out: Hit[] = [];
  for (const x of tier) {
    const n = perShop.get(x.r.business.id) ?? 0;
    if (n >= limits.perShop) continue;
    perShop.set(x.r.business.id, n + 1);
    out.push({ product: x.r.product, business: x.r.business, near: x.near, full: best === words.length });
    if (out.length >= limits.max) break;
  }
  return out;
}

// A shop shoppers can be sent to: live, reachable on WhatsApp, not paused, and not opted out.
export const searchable = (b: Business) => b.status === 'active' && b.inSearch !== false && !!String(b.whatsappDisplayNumber ?? '').replace(/\D/g, '') && !b.pausedUntil;

// Every product of every searchable shop, with its section's name.
export async function searchRows(db: Firestore): Promise<Row[]> {
  const shops: Business[] = [];
  for await (const b of activeShops(db)) if (searchable(b)) shops.push(b);
  return (await Promise.all(shops.map(async business => {
    const [products, cats] = await Promise.all([listProducts(db, business.id), listCategories(db, business.id)]);
    const catName = new Map(cats.map(c => [c.id, c.name]));
    return products.map(product => ({ product, business, categoryName: catName.get(product.categoryId ?? '') ?? '' }));
  }))).flat();
}

export async function searchShops(db: Firestore, query: string, where: Where): Promise<Hit[]> {
  if (!queryWords(query).length) return [];
  return rankAcross(query, await searchRows(db), where);
}
