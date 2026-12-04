// Decides which bot handles an inbound event:
//   - a message to the Relay Admin Bot number → admin handler (the owner managing their business)
//   - a message to the shoppers' number → shopper handler (search every live shop, bots/shopper.ts)
//   - a message to a merchant's connected WhatsApp number or Instagram account → shop handler
//   - anything else (a number we don't know) → ignored
import { C } from '../db';
import type { Config } from '../config';
import type { Firestore } from '../lib/firestore';
import { log } from '../lib/logger';
import type { InboundEvent } from './inbound';
import { readOwner } from './owners';
import { customerConversationId, recordAdminInbound, recordCustomerInbound, recordShopperInbound } from './conversations';
import { shopperBotNumber } from './channel';

export interface AdminContext { db: Firestore; cfg: Config; event: InboundEvent; ownerPhone: string; businessId: string | null; conversationId: string }
// test: the owner trying their own shop from the Admin Bot chat (TEST). Replies come from the Admin
// Bot, payments are pretend and no real orders, stock holds or owner alerts are made.
// relay: the shopper is buying from this shop inside the Relay chat (the shoppers' number, bots/shopper.ts):
// the shop's own assistant answers, but from Relay's number.
export interface ShopContext { db: Firestore; cfg: Config; event: InboundEvent; businessId: string; conversationId: string; test?: boolean; relay?: boolean }
export interface ShopperContext { db: Firestore; cfg: Config; event: InboundEvent; phone: string; conversationId: string }
export interface Handlers {
  admin(ctx: AdminContext): Promise<void>;
  shopper?(ctx: ShopperContext): Promise<void>;
  shop(ctx: ShopContext): Promise<void>;
  ownerEcho?(ctx: ShopContext): Promise<void>;
}

export type Route = 'admin' | 'shopper' | 'shop' | 'owner_echo' | 'ignored';

export async function routeEvent(db: Firestore, cfg: Config, event: InboundEvent, handlers: Handlers): Promise<Route> {
  if (event.source === 'whatsapp' && cfg.ADMIN_BOT_PHONE_NUMBER_ID && event.accountId === cfg.ADMIN_BOT_PHONE_NUMBER_ID) {
    if (event.kind !== 'message') return 'ignored';
    const owner = await db.get(db.doc(C.ownerPhones, event.from));
    const businessId = readOwner(owner)?.activeBusinessId ?? null;
    const conversationId = await recordAdminInbound(db, { ownerPhone: event.from, businessId, at: event.sentAt });
    await handlers.admin({ db, cfg, event, ownerPhone: event.from, businessId, conversationId });
    return 'admin';
  }

  const shopperBot = shopperBotNumber(cfg);
  if (event.source === 'whatsapp' && shopperBot && event.accountId === shopperBot) {
    if (event.kind !== 'message' || !handlers.shopper) return 'ignored';
    const conversationId = await recordShopperInbound(db, { phone: event.from, at: event.sentAt });
    await handlers.shopper({ db, cfg, event, phone: event.from, conversationId });
    return 'shopper';
  }

  const account = await db.get(db.doc(C.channelAccounts, `${event.source}_${event.accountId}`));
  if (!account?.businessId) {
    log('warn', 'inbound_unknown_account', { eventId: event.id, source: event.source });
    return 'ignored';
  }
  const businessId = String(account.businessId);

  if (event.kind === 'echo') {
    if (!handlers.ownerEcho) return 'ignored';
    await handlers.ownerEcho({ db, cfg, event, businessId, conversationId: customerConversationId(businessId, event.source, event.from) });
    return 'owner_echo';
  }

  const conversationId = await recordCustomerInbound(db, {
    businessId, channel: event.source, customerKey: event.from,
    phone: event.source === 'whatsapp' ? event.from : null, name: event.contactName, at: event.sentAt,
    fromAd: event.source === 'whatsapp' && fromAd(event.message), text: event.text, messageId: event.messageId,
  });
  await handlers.shop({ db, cfg, event, businessId, conversationId });
  return 'shop';
}

// A message sent from a click-to-WhatsApp ad carries a referral (source_type "ad", a ctwa_clid).
export function fromAd(message: unknown) {
  const r = (message as { referral?: { source_type?: string; ctwa_clid?: string } } | null)?.referral;
  return !!r && (r.source_type === 'ad' || !!r.ctwa_clid);
}
