#!/usr/bin/env node
// Registers each shop session's synthetic number with the Worker's routing tables, so an inbound message
// from that number reaches the shop bot and the shop bot can reply from it. Idempotent.
//
//   node src/seed.mjs
//
// The admin session is not seeded: its phoneNumberId only has to match ADMIN_BOT_PHONE_NUMBER_ID.
import { loadConfig } from './config.mjs';
import { openStore } from './store.mjs';

const cfg = loadConfig();
const db = openStore(cfg);

for (const s of cfg.sessions) {
  if (!s.businessId) {
    console.log(`${s.id}: admin session — set ADMIN_BOT_PHONE_NUMBER_ID=${s.phoneNumberId} on the Worker instead.`);
    continue;
  }
  const business = await db.collection('businesses').doc(s.businessId).get();
  if (!business.exists) {
    console.warn(`${s.id}: no businesses/${s.businessId} document — check the businessId in sessions.json.`);
    continue;
  }
  const now = new Date().toISOString();
  await db.collection('channelAccounts').doc(`whatsapp_${s.phoneNumberId}`).set({
    id: `whatsapp_${s.phoneNumberId}`,
    businessId: s.businessId,
    channel: 'whatsapp',
    accountId: s.phoneNumberId,
  }, { merge: true });
  const existing = await db.collection('whatsappConnections').doc(s.businessId).get();
  const hadMetaToken = Boolean(existing.get('accessTokenEncrypted'));
  await db.collection('whatsappConnections').doc(s.businessId).set({
    businessId: s.businessId,
    wabaId: 'bridge',
    phoneNumberId: s.phoneNumberId,
    accessTokenEncrypted: null,
    status: 'connected',
    updatedAt: now,
  }, { merge: true });
  console.log(`${s.id}: routed whatsapp_${s.phoneNumberId} → ${business.get('name') ?? s.businessId}${hadMetaToken ? ' (replaced a Meta token: switch back with META_SEND_MODE=live and re-connect)' : ''}`);
}
console.log('Done.');
