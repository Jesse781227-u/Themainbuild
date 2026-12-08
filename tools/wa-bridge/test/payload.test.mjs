// Plain node:test — no esbuild, no emulator, so these run anywhere the bridge runs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { digits, inboundPayload, sign } from '../src/payload.mjs';
import { bareMime, uploadMedia } from '../src/media.mjs';

const base = { phoneNumberId: 'bridge-shop-1', displayPhoneNumber: '+2348000000001', from: '2348090000001', id: 'wamid.1', name: 'Ada', timestamp: 1765000000 };
const messageOf = payload => payload.entry[0].changes[0].value.messages[0];

test('text: the Worker\'s parser shape, unchanged', () => {
  const m = messageOf(inboundPayload({ ...base, type: 'text', text: 'hi' }));
  assert.equal(m.type, 'text');
  assert.equal(m.text.body, 'hi');
  assert.equal(m.id, 'wamid.1');
  assert.equal(inboundPayload(base).entry[0].changes[0].value.metadata.phone_number_id, 'bridge-shop-1');
});

test('image: carries the uploaded R2 id and the caption as the text', () => {
  const m = messageOf(inboundPayload({ ...base, type: 'image', text: 'this one', media: { id: 'bridgemedia_abc', mimeType: 'image/jpeg', caption: 'this one' } }));
  assert.equal(m.type, 'image');
  assert.equal(m.image.id, 'bridgemedia_abc');
  assert.equal(m.image.mime_type, 'image/jpeg');
  assert.equal(m.image.caption, 'this one');
});

test('document: keeps the filename so the bots can name the PDF', () => {
  const m = messageOf(inboundPayload({ ...base, type: 'document', media: { id: 'bridgemedia_doc', mimeType: 'application/pdf', filename: 'price-list.pdf' } }));
  assert.equal(m.type, 'document');
  assert.equal(m.document.filename, 'price-list.pdf');
  assert.equal(m.document.mime_type, 'application/pdf');
});

test('audio: marked as a voice note, which is what triggers transcription', () => {
  const m = messageOf(inboundPayload({ ...base, type: 'audio', media: { id: 'bridgemedia_voice', mimeType: 'audio/ogg' } }));
  assert.equal(m.type, 'audio');
  assert.equal(m.audio.voice, true);
  assert.equal(m.audio.mime_type, 'audio/ogg');
});

test('an unsupported type fails loudly instead of sending a broken payload', () => {
  assert.throws(() => inboundPayload({ ...base, type: 'video', media: { id: 'x' } }), /unsupported message type/);
});

test('digits strips the WhatsApp jid, sign is a sha256 header', () => {
  assert.equal(digits('2348090000001@c.us'), '2348090000001');
  assert.equal(digits('2348090000001@g.us'), '2348090000001');
  assert.match(sign('{"a":1}', 'secret'), /^sha256=[a-f0-9]{64}$/);
  assert.equal(sign('{"a":1}', 'secret'), sign('{"a":1}', 'secret'), 'deterministic');
  assert.notEqual(sign('{"a":1}', 'secret'), sign('{"a":1}', 'other'));
});

test('bareMime drops the codec parameters WhatsApp adds', () => {
  assert.equal(bareMime('audio/ogg; codecs=opus'), 'audio/ogg');
  assert.equal(bareMime('IMAGE/JPEG'), 'image/jpeg');
  assert.equal(bareMime(undefined), '');
});

test('uploadMedia posts base64 to the Worker with the ops key', async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    calls.push({ url, opts });
    return new Response(JSON.stringify({ success: true, id: 'bridgemedia_uploaded' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const id = await uploadMedia({ apiUrl: 'https://worker.test', opsKey: 'ops-key', data: Buffer.from('hello').toString('base64'), mimeType: 'image/jpeg; charset=binary', filename: 'a.jpg' });
    assert.equal(id, 'bridgemedia_uploaded');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, 'https://worker.test/api/v1/internal/media');
    assert.equal(calls[0].opts.headers.authorization, 'Bearer ops-key');
    const body = JSON.parse(calls[0].opts.body);
    assert.equal(body.mimeType, 'image/jpeg', 'the codec parameter is stripped');
    assert.equal(Buffer.from(body.data, 'base64').toString(), 'hello');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('uploadMedia rejects empty and oversized files before calling the network', async () => {
  await assert.rejects(uploadMedia({ apiUrl: 'https://worker.test', opsKey: 'k', data: '', mimeType: 'image/png' }), /MEDIA_EMPTY/);
  const big = Buffer.alloc(15_000_001).toString('base64');
  await assert.rejects(uploadMedia({ apiUrl: 'https://worker.test', opsKey: 'k', data: big, mimeType: 'image/png' }), /MEDIA_TOO_BIG/);
});
