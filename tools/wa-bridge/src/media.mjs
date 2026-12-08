// Uploads inbound media to the Worker, which stores it in R2 and hands back an id the bots can read.
// Same 15 MB ceiling as the dev chat upload.
const MAX_BYTES = 15_000_000;

// WhatsApp reports e.g. "audio/ogg; codecs=opus"; the Worker's allowlist matches the bare type.
export const bareMime = mime => String(mime ?? '').split(';')[0].trim().toLowerCase();

export async function uploadMedia({ apiUrl, opsKey, data, mimeType, filename }) {
  const bytes = Buffer.from(String(data ?? ''), 'base64');
  if (!bytes.byteLength) throw new Error('MEDIA_EMPTY');
  if (bytes.byteLength > MAX_BYTES) throw new Error(`MEDIA_TOO_BIG: ${bytes.byteLength}`);

  const res = await fetch(`${apiUrl}/api/v1/internal/media`, {
    method: 'POST',
    headers: { authorization: `Bearer ${opsKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({ data: bytes.toString('base64'), mimeType: bareMime(mimeType), filename }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.id) throw new Error(`MEDIA_UPLOAD_FAILED: ${res.status} ${json?.error?.code ?? ''}`.trim());
  return json.id;
}
