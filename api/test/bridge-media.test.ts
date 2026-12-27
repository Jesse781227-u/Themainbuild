// Inbound media from the WhatsApp Web bridge: the bridge uploads the bytes, the Worker keeps them in R2
// under bridge-uploads/, and the bots read them from there instead of calling Meta's Graph API.
import { api, testEnv } from './helpers';
import { fetchMedia, type BotDeps } from '../src/bots/common';
import { BRIDGE_MEDIA_PREFIX, bridgeMediaKey } from '../src/services/bridge-media';
import { getConfig } from '../src/config';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const OPS = '0123456789abcdef0123456789abcdef';
const AUTH = { authorization: `Bearer ${OPS}` };
const files = new Map<string, { bytes: ArrayBuffer; type: string }>();
const bucket = {
  async get(key: string) {
    const f = files.get(key);
    return f ? { body: new Response(f.bytes).body!, httpEtag: 'x', httpMetadata: { contentType: f.type } } : null;
  },
  async put(key: string, value: ArrayBuffer, opts?: { httpMetadata?: { contentType?: string } }) {
    files.set(key, { bytes: value, type: opts?.httpMetadata?.contentType ?? 'application/octet-stream' });
  },
};
const env = testEnv({ OPS_API_KEY: OPS, PRODUCT_IMAGES: bucket });
const cfg = getConfig(env);
const deps = { images: bucket } as unknown as BotDeps;
const PNG = Buffer.from('89504e470d0a1a0a0000000d4948445200000001', 'hex');

test('bridge media: the ops upload endpoint stores the file in R2 and returns an id', async () => {
  const res = await api('POST', '/api/v1/internal/media', { body: { data: PNG.toString('base64'), mimeType: 'image/png', filename: 'photo.png' }, env, headers: AUTH });
  assert.equal(res.status, 200);
  assert.match(res.body.id, new RegExp(`^${BRIDGE_MEDIA_PREFIX}[a-f0-9]{32}$`));
  const stored = files.get(bridgeMediaKey(res.body.id));
  assert.ok(stored, 'stored under bridge-uploads/');
  assert.equal(stored.type, 'image/png');
  assert.deepEqual(new Uint8Array(stored.bytes), new Uint8Array(PNG));
});

test('bridge media: fetchMedia reads the uploaded file back from R2', async () => {
  const id = `${BRIDGE_MEDIA_PREFIX}${'a'.repeat(32)}`;
  files.set(bridgeMediaKey(id), { bytes: PNG.buffer.slice(PNG.byteOffset, PNG.byteOffset + PNG.byteLength) as ArrayBuffer, type: 'image/png' });
  const media = await fetchMedia(cfg, deps, '', id);
  assert.equal(media.mimeType, 'image/png');
  assert.equal(media.bytes.byteLength, PNG.byteLength);
  await assert.rejects(fetchMedia(cfg, deps, '', `${BRIDGE_MEDIA_PREFIX}missing`), /MEDIA_LOOKUP_FAILED/);
});

test('bridge media: the ops key is required, and wrong keys get nothing', async () => {
  const body = { data: PNG.toString('base64'), mimeType: 'image/png' };
  assert.equal((await api('POST', '/api/v1/internal/media', { body, env: testEnv({ PRODUCT_IMAGES: bucket }) })).status, 404, 'no OPS_API_KEY: the route does not exist');
  assert.equal((await api('POST', '/api/v1/internal/media', { body, env, headers: { authorization: 'Bearer nope' } })).status, 401);
});

test('bridge media: pictures, voice notes and documents are allowed, executables are not', async () => {
  const upload = (mimeType: string) => api('POST', '/api/v1/internal/media', { body: { data: PNG.toString('base64'), mimeType }, env, headers: AUTH });
  assert.equal((await upload('audio/ogg')).status, 200);
  assert.equal((await upload('application/pdf')).status, 200);
  assert.equal((await upload('text/csv')).status, 200, 'a spreadsheet exported as CSV');
  assert.equal((await upload('application/octet-stream')).status, 200, 'WhatsApp does not always know the type');
  assert.equal((await upload('application/x-msdownload')).status, 415);
});
