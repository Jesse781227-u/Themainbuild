// Bridge settings: sessions.json (git-ignored) plus a few environment overrides.
// Nothing here is a secret except the pointer to the Firebase service account; META_APP_SECRET stays in
// the environment (it is the signature key the Worker already verifies).
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function loadConfig(env = process.env) {
  const file = env.BRIDGE_CONFIG ?? path.join(ROOT, 'sessions.json');
  if (!existsSync(file)) {
    throw new Error(`No ${path.relative(ROOT, file)}. Copy sessions.example.json to sessions.json and fill it in.`);
  }
  // Notepad and older Windows editors add a UTF-8 BOM; JSON.parse chokes on it.
  const raw = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  const apiUrl = String(env.BRIDGE_API_URL ?? raw.apiUrl ?? '').replace(/\/+$/, '');
  if (!apiUrl) throw new Error('apiUrl is required: the Worker base URL, e.g. https://relay-api-staging.0xjave.workers.dev');

  const credentialsPath = env.GOOGLE_APPLICATION_CREDENTIALS ?? raw.credentialsPath;
  if (!credentialsPath) throw new Error('credentialsPath is required: the Firebase service-account JSON the Worker uses.');
  const resolvedCredentials = path.resolve(ROOT, credentialsPath);
  if (!existsSync(resolvedCredentials)) throw new Error(`Firebase service account not found at ${resolvedCredentials}`);

  const secret = env.META_APP_SECRET;
  if (!secret) throw new Error('META_APP_SECRET is not set. It must be the same value the Worker verifies webhooks with.');

  // Inbound photos, voice notes and PDFs are uploaded to the Worker, which needs the ops key.
  const opsKey = env.OPS_API_KEY;
  if (!opsKey) throw new Error('OPS_API_KEY is not set. It must match the Worker\'s OPS_API_KEY so the bridge can upload inbound media.');

  const sessions = (Array.isArray(raw.sessions) ? raw.sessions : []).filter(s => s && s.id && s.phoneNumberId);
  if (!sessions.length) throw new Error('sessions.json needs at least one session with an id and a phoneNumberId.');

  const seen = new Set();
  for (const s of sessions) {
    if (seen.has(s.phoneNumberId)) throw new Error(`Two sessions share phoneNumberId ${s.phoneNumberId}.`);
    seen.add(s.phoneNumberId);
    const phone = String(s.pairWithPhone ?? '').replace(/\D/g, '');
    s.pairWithPhone = phone || null;
    s.displayPhoneNumber = String(s.displayPhoneNumber ?? (phone ? `+${phone}` : ''));
    s.dataPath = path.resolve(ROOT, s.dataPath ?? '.sessions');
    if (s.businessId === 'REPLACE_WITH_THE_SHOP_BUSINESS_ID') throw new Error(`Session ${s.id}: replace businessId in sessions.json with the shop's real business id.`);
  }

  return {
    apiUrl,
    credentialsPath: resolvedCredentials,
    secret,
    opsKey,
    sessions,
    headless: env.BRIDGE_HEADLESS !== 'false',
    chromePath: env.BRIDGE_CHROME_PATH || undefined,
    pollMs: Math.max(1000, Number(env.BRIDGE_POLL_MS ?? 3000)),
  };
}
