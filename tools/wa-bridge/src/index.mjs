#!/usr/bin/env node
// Relay's pilot WhatsApp Web bridge.
//
//   node src/index.mjs            run every session in sessions.json
//   node src/index.mjs --dry-run  check the config, show a sample payload, touch nothing
//
// Unglamorous truth: this automates WhatsApp Web, which WhatsApp does not support. Accounts can be
// banned. Run it only on dedicated pilot numbers, never a merchant's real line, and never for
// broadcasts (see README.md).
import path from 'node:path';
import { loadConfig, ROOT } from './config.mjs';
import { wireInbound } from './inbound.mjs';
import { inboundPayload } from './payload.mjs';
import { startOutbound } from './outbound.mjs';
import { openStore } from './store.mjs';

const stamp = () => new Date().toISOString().slice(11, 19);
const log = (level, event, fields = {}) =>
  console.log(JSON.stringify({ at: stamp(), level, event, ...fields }));

async function sessionsFromConfig(cfg) {
  const wwebjs = (await import('whatsapp-web.js')).default;
  const { Client, LocalAuth, MessageMedia } = wwebjs;

  const store = openStore(cfg);
  const stops = [];

  for (const session of cfg.sessions) {
    const client = new Client({
      authStrategy: new LocalAuth({ clientId: session.id, dataPath: session.dataPath }),
      puppeteer: {
        headless: cfg.headless,
        executablePath: cfg.chromePath,
        args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
      },
    });

    let pairingTried = false;
    client.on('qr', async qr => {
      log('info', 'qr', { session: session.id, hint: 'scan it, or set pairWithPhone to get an 8-digit code instead' });
      if (session.pairWithPhone && !pairingTried) {
        pairingTried = true;
        try {
          const code = await client.requestPairingCode(session.pairWithPhone);
          log('info', 'pairing_code', { session: session.id, phone: `+${session.pairWithPhone}`, code });
        } catch (e) {
          log('error', 'pairing_code_failed', { session: session.id, error: String(e?.message ?? e) });
        }
      } else {
        const qrcode = (await import('qrcode-terminal')).default;
        qrcode.generate(qr, { small: true });
      }
    });

    client.on('authenticated', () => log('info', 'authenticated', { session: session.id }));
    client.on('auth_failure', m => log('error', 'auth_failure', { session: session.id, message: String(m) }));
    client.on('disconnected', r => log('warn', 'disconnected', { session: session.id, reason: String(r) }));

    client.on('ready', () => {
      log('info', 'ready', { session: session.id, phoneNumberId: session.phoneNumberId });
      const stop = startOutbound({ db: store, client, MessageMedia, session, log, pollMs: cfg.pollMs });
      stops.push(stop);
    });

    wireInbound({ client, session, apiUrl: cfg.apiUrl, secret: cfg.secret, opsKey: cfg.opsKey, log });

    log('info', 'session_starting', { session: session.id, phoneNumberId: session.phoneNumberId, dataPath: path.relative(ROOT, session.dataPath) });
    client.initialize().catch(e => log('error', 'initialize_failed', { session: session.id, error: String(e?.message ?? e) }));
  }

  const shutdown = async signal => {
    log('info', 'shutting_down', { signal });
    for (const stop of stops) stop();
    process.exit(0);
  };
  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

async function main() {
  const cfg = loadConfig();
  const dryRun = process.argv.includes('--dry-run');

  log('info', 'config_ok', {
    apiUrl: cfg.apiUrl,
    sessions: cfg.sessions.map(s => ({ id: s.id, phoneNumberId: s.phoneNumberId, businessId: s.businessId ?? null, pairWithPhone: s.pairWithPhone ? `+${s.pairWithPhone}` : null })),
    headless: cfg.headless,
    chromePath: cfg.chromePath ?? '(bundled)',
  });

  if (dryRun) {
    const sample = inboundPayload({ phoneNumberId: cfg.sessions[0].phoneNumberId, displayPhoneNumber: cfg.sessions[0].displayPhoneNumber, from: '2348090000001', id: 'wamid.bridge.sample', name: 'Sample Customer', text: 'hi', timestamp: Math.floor(Date.now() / 1000) });
    log('info', 'sample_payload', { body: sample });
    log('info', 'dry_run', { note: 'config is valid; nothing was sent, no browser was started' });
    return;
  }

  await sessionsFromConfig(cfg);
}

main().catch(e => {
  log('error', 'fatal', { error: String(e?.message ?? e) });
  process.exit(1);
});
