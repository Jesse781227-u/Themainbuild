// Media that arrives through the WhatsApp Web bridge (tools/wa-bridge/). Meta hands us a media id the
// Worker resolves through Graph; WhatsApp Web hands the bridge the bytes, so the bridge uploads them here,
// they are stored in R2, and the webhook carries this prefix instead of a Meta id. fetchMedia() reads
// them back from the same bucket.
import type { R2BucketLike } from '../env';

export const BRIDGE_MEDIA_PREFIX = 'bridgemedia_';
export const MAX_BRIDGE_MEDIA_BYTES = 15_000_000;
export const bridgeMediaKey = (id: string) => `bridge-uploads/${id.slice(BRIDGE_MEDIA_PREFIX.length)}`;

// Meta accepts almost any document, so the bridge does too — the bots decide what they can read.
// Anything that isn't obviously a picture, a voice note or a document is refused.
export const allowedBridgeMedia = (mime: string) =>
  /^(image|audio)\//.test(mime) || ['application/pdf', 'application/octet-stream', 'text/plain', 'text/csv'].includes(mime);

export type BridgeMediaError = 'UNSUPPORTED_TYPE' | 'FILE_TOO_BIG' | 'EMPTY';
export type StoredBridgeMedia = { id: string; bytes: number; mimeType: string };

export async function storeBridgeMedia(bucket: R2BucketLike, mimeType: string, bytes: ArrayBuffer): Promise<StoredBridgeMedia | { error: BridgeMediaError; mimeType?: string }> {
  // WhatsApp reports "audio/ogg; codecs=opus"; store the bare type.
  const mime = String(mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (!allowedBridgeMedia(mime)) return { error: 'UNSUPPORTED_TYPE', mimeType: mime };
  if (!bytes.byteLength) return { error: 'EMPTY' };
  if (bytes.byteLength > MAX_BRIDGE_MEDIA_BYTES) return { error: 'FILE_TOO_BIG' };
  const name = crypto.randomUUID().replace(/-/g, '');
  await bucket.put(`bridge-uploads/${name}`, bytes, { httpMetadata: { contentType: mime } });
  return { id: `${BRIDGE_MEDIA_PREFIX}${name}`, bytes: bytes.byteLength, mimeType: mime };
}

export async function readBridgeMedia(bucket: R2BucketLike, mediaId: string): Promise<{ bytes: ArrayBuffer; mimeType: string }> {
  const obj = await bucket.get(bridgeMediaKey(mediaId));
  if (!obj) throw new Error('MEDIA_LOOKUP_FAILED: 404');
  return { bytes: await new Response(obj.body).arrayBuffer(), mimeType: obj.httpMetadata?.contentType ?? 'application/octet-stream' };
}
