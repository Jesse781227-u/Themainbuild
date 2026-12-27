// Does finding and buying on Relay work? One row per search and per Buy tap (shopperEvents), and the
// numbers from them: how many requests were filled, how many shoppers paid, how many came back.
// Read with GET /api/v1/internal/shoppers?days=30 (routes/internal.ts).
import { C } from '../db';
import type { Order } from '../domain/commerce';
import type { Firestore } from '../lib/firestore';
import { randomId } from '../lib/crypto';
import { log } from '../lib/logger';
import { lagosDate } from '../lib/time';
import type { Ask } from './asks';
import { customerConversationId } from './conversations';

interface ShopperEvent { phone: string; kind: 'search' | 'buy'; query?: string; photo?: boolean; found?: 'yes' | 'close' | 'no'; businessId?: string; productId?: string; at: string }

// Counting must never break a shopper's chat.
export async function recordShopperEvent(db: Firestore, e: Omit<ShopperEvent, 'at'>, now = new Date()) {
  const id = randomId(12);
  await db.set(db.doc(C.shopperEvents, id), { ...e, at: now.toISOString() }).catch(() => log('warn', 'shopper_event_failed', { kind: e.kind }));
}

export async function shopperStats(db: Firestore, days = 30, now = new Date()) {
  const since = new Date(now.getTime() - days * 24 * 3_600_000).toISOString();
  const [events, asks] = (await Promise.all([
    db.query(C.shopperEvents, [['at', '>=', since]]), db.query(C.asks, [['createdAt', '>=', since]]),
  ])) as unknown as [ShopperEvent[], Ask[]];
  const searches = events.filter(e => e.kind === 'search');
  const daysOf = new Map<string, Set<string>>();
  for (const e of events) daysOf.set(e.phone, (daysOf.get(e.phone) ?? new Set()).add(lagosDate(new Date(e.at))));

  // Paid orders of shoppers who tapped Buy here, at the shop they tapped.
  const pairs = new Map(events.filter(e => e.kind === 'buy' && e.businessId).map(e => [customerConversationId(e.businessId!, 'whatsapp', e.phone), e.phone]));
  const buyers = new Set<string>();
  let paidOrders = 0, paidKobo = 0;
  for (const [customerId, phone] of pairs) {
    const orders = (await db.query(C.orders, [['customerId', '==', customerId]])) as unknown as Order[];
    for (const o of orders) if (o.status === 'paid' && o.createdAt >= since) { paidOrders++; paidKobo += o.subtotalKobo; buyers.add(phone); }
  }
  const missing = new Map<string, number>();
  for (const e of searches) if (e.found === 'no' && e.query) { const q = e.query.toLowerCase(); missing.set(q, (missing.get(q) ?? 0) + 1); }
  return {
    days,
    shoppers: daysOf.size,
    cameBack: [...daysOf.values()].filter(d => d.size > 1).length, // on two or more different days
    searches: searches.length,
    foundListed: searches.filter(e => e.found === 'yes').length,
    askedSellers: asks.length,
    filledBySellers: asks.filter(a => a.offers > 0).length,
    buyTaps: events.filter(e => e.kind === 'buy').length,
    buyers: buyers.size, paidOrders, paidKobo,
    mostMissing: [...missing].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([query, times]) => ({ query, times })),
  };
}
