// Connecting a shop's own number without Embedded Signup: the pilot path, and the break-glass path
// later. It must write exactly what signup writes, refuse a number that belongs to someone else, and
// leave nothing behind when Meta rejects the token.
import { api, clearFirestore, db, testEnv } from './helpers';
import { decrypt } from '../src/lib/crypto';
import { getConfig } from '../src/config';
import { before, test } from 'node:test';
import assert from 'node:assert/strict';

const OPS = 'abcdef0123456789abcdef0123456789';
const env = testEnv({ OPS_API_KEY: OPS });
const cfg = getConfig(env);
const AUTH = { authorization: `Bearer ${OPS}` };

const metaOk = (name: string, phone: string) => (async () => new Response(JSON.stringify({ verified_name: name, display_phone_number: phone }), { status: 200, headers: { 'content-type': 'application/json' } })) as unknown as typeof fetch;
const metaRejects = (async () => new Response(JSON.stringify({ error: { message: 'Invalid OAuth access token.' } }), { status: 401 })) as unknown as typeof fetch;

const connect = (businessId: string, body: unknown, fetchImpl?: typeof fetch, headers: Record<string, string> = AUTH) =>
  api('POST', `/api/v1/internal/connect/${businessId}`, { body, headers, env, fetch: fetchImpl });

const connection = async (businessId: string) => (await db.get(db.doc('whatsappConnections', businessId))) as { phoneNumberId?: string; wabaId?: string; status?: string; accessTokenEncrypted?: string } | null;
const account = async (phoneNumberId: string) => (await db.get(db.doc('channelAccounts', `whatsapp_${phoneNumberId}`))) as { businessId?: string } | null;

before(async () => {
  await clearFirestore();
  for (const [id, name] of [['biz-a', 'Tee’s Closet'], ['biz-b', 'Mayschills']] as const) {
    await db.set(db.doc('businesses', id), { id, name, category: 'fashion', status: 'active', timezone: 'Africa/Lagos', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  }
});

test('connect: writes the same rows signup writes, and reports what Meta says the number is', async () => {
  const res = await connect('biz-a', { phoneNumberId: 'pn-a', wabaId: 'waba-a', accessToken: 'EAAG-token-1234' }, metaOk('Tee’s Closet', '+2348000000001'));
  assert.equal(res.status, 200);
  assert.equal(res.body.verifiedName, 'Tee’s Closet');
  assert.equal(res.body.displayPhoneNumber, '+2348000000001');

  const conn = await connection('biz-a');
  assert.equal(conn?.status, 'connected');
  assert.equal(conn?.phoneNumberId, 'pn-a');
  assert.equal(conn?.wabaId, 'waba-a');
  assert.equal(decrypt(String(conn?.accessTokenEncrypted), cfg), 'EAAG-token-1234', 'the token is stored encrypted and round-trips');
  assert.equal((await account('pn-a'))?.businessId, 'biz-a', 'inbound from that number routes to the shop');
});

test('connect: a rejected token changes nothing', async () => {
  const res = await connect('biz-b', { phoneNumberId: 'pn-b', accessToken: 'bad-token-0000' }, metaRejects);
  assert.equal(res.status, 400);
  assert.match(res.body.error.code, /META_TOKEN_REJECTED/);
  assert.equal(await connection('biz-b'), null);
  assert.equal(await account('pn-b'), null);
});

test('connect: verify:false skips the Meta call (for a token Meta will not read with)', async () => {
  const noNetwork = (async () => { throw new Error('should not be called'); }) as unknown as typeof fetch;
  const res = await connect('biz-b', { phoneNumberId: 'pn-b', wabaId: 'waba-b', accessToken: 'EAAG-other-5678', verify: false }, noNetwork);
  assert.equal(res.status, 200);
  assert.equal(res.body.verifiedName, null);
  assert.equal((await connection('biz-b'))?.phoneNumberId, 'pn-b');
});

test('connect: a number already connected to another shop is refused', async () => {
  const res = await connect('biz-b', { phoneNumberId: 'pn-a', accessToken: 'EAAG-token-1234', verify: false });
  assert.equal(res.status, 409);
  assert.match(res.body.error.code, /NUMBER_IN_USE/);
  assert.equal((await connection('biz-b'))?.phoneNumberId, 'pn-b', 'biz-b keeps its own number');
});

test('connect: an unknown shop is a 404, and the ops key is required', async () => {
  assert.equal((await connect('nope', { phoneNumberId: 'pn-x', accessToken: 'EAAG-token-1234', verify: false })).status, 404);
  assert.equal((await api('POST', '/api/v1/internal/connect/biz-a', { body: { phoneNumberId: 'pn-a', accessToken: 'EAAG-token-1234' }, headers: { authorization: 'Bearer wrong' }, env })).status, 401);
});

test('connect: re-connecting with a new number stops routing the old one', async () => {
  const res = await connect('biz-a', { phoneNumberId: 'pn-a2', accessToken: 'EAAG-token-9999', verify: false });
  assert.equal(res.status, 200);
  assert.equal((await connection('biz-a'))?.phoneNumberId, 'pn-a2');
  assert.equal(await account('pn-a'), null, 'the old number no longer routes to this shop');
  assert.equal((await account('pn-a2'))?.businessId, 'biz-a');
});

test('disconnect: removes the token and the routing, and says when there is nothing to remove', async () => {
  assert.equal((await api('DELETE', '/api/v1/internal/connect/biz-a', { headers: AUTH, env })).status, 200);
  assert.equal(await connection('biz-a'), null);
  assert.equal(await account('pn-a2'), null);
  assert.equal((await api('DELETE', '/api/v1/internal/connect/biz-a', { headers: AUTH, env })).status, 404);
});
