# Relay WhatsApp Web bridge (pilot only)

Sends and receives Relay's WhatsApp messages through **WhatsApp Web** in a headless browser, for pilot
numbers that cannot go through Meta Embedded Signup yet. The Worker keeps everything it already does —
queue, leases, retries, bots, idempotency. This process is just a transport with a browser.

> **This is unofficial.** It automates WhatsApp Web, which WhatsApp does not support, and numbers can be
> banned. Use dedicated pilot numbers only — never a merchant's real line — and never run Smart Reach or
> broadcasts through it. Treat it as a bridge to the pilot, then move to the Cloud API.

## How it fits

```
WhatsApp ──▶ paired Web session ──▶ signed Meta-shaped webhook ──▶ Worker (/api/v1/webhooks/meta)
                                                                        │ queue → bot
WhatsApp ◀── sendMessage ◀── bridgeSends (Firestore) ◀──────────────────┘ (META_SEND_MODE=bridge)
```

- **Outbound:** `transportFor()` returns `bridgeTransport`, which writes each message to `bridgeSends`.
  This process claims pending rows (transaction + lease), sends them, and marks them sent.
- **Inbound:** a `message` event becomes the payload shape `api/scripts/simulate-webhook.ts` already
  produces, HMAC-signed with `META_APP_SECRET`, so the Worker's existing verification, dedupe, queue and
  routing apply unchanged.
- **Buttons, lists and templates** don't exist on WhatsApp Web. The Worker renders them as numbered text
  (`toText`), and the bots already accept a typed number.
- **Inbound media** (photos, voice notes, PDFs) is uploaded to the Worker's `/api/v1/internal/media`, which
  stores it in R2 and returns a `bridgemedia_…` id; the bots read it from there instead of calling Graph.
  That is what makes photo search, product photos, PDF menus and voice notes work over the bridge.

## Prerequisites

- Node 20+.
- A Chromium-based browser. On Windows, Edge is already installed; set `BRIDGE_CHROME_PATH` to it (see
  below) and install with `PUPPETEER_SKIP_DOWNLOAD=true` to avoid a second browser download.
- The Firebase service-account JSON the Worker uses.
- The same `META_APP_SECRET` the Worker verifies webhooks with.
- The Worker's `OPS_API_KEY`, so inbound photos, voice notes and PDFs can be uploaded (see below).

## 1. Configure the Worker

On the environment you are piloting (staging):

```
META_SEND_MODE=bridge
ADMIN_BOT_PHONE_NUMBER_ID=bridge-admin-1      # must match the admin session below
ADMIN_BOT_ACCESS_TOKEN=                       # not needed in bridge mode
```

`npm run deploy:staging --prefix api` afterwards. `META_SEND_MODE=log` is still development-only;
`bridge` is deliberately allowed outside development and is the switch to revert to `live` later.

## 2. Configure the bridge

```powershell
cd tools/wa-bridge
copy sessions.example.json sessions.json
$env:PUPPETEER_SKIP_DOWNLOAD = 'true'
npm install
```

Fill `sessions.json`: one entry per number. For the pilot: the Relay Admin Bot number plus one shop.

```json
{
  "apiUrl": "https://relay-api-staging.0xjave.workers.dev",
  "credentialsPath": "../../relayafrica-fcc2a-firebase-adminsdk-fbsvc-37cb338ebb.json",
  "sessions": [
    { "id": "relay-admin", "phoneNumberId": "bridge-admin-1", "pairWithPhone": "2349013406288" },
    { "id": "shop-pilot-1", "phoneNumberId": "bridge-shop-1", "pairWithPhone": "2348000000001", "businessId": "<shop business id>" }
  ]
}
```

Then point the bridge at a browser if Puppeteer has none:

```powershell
$env:BRIDGE_CHROME_PATH = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
$env:META_APP_SECRET = '<same value as the Worker>'
$env:OPS_API_KEY = '<same value as the Worker>'
```

## 3. Register the shop number, then pair

```powershell
npm run seed        # writes channelAccounts + whatsappConnections for the shop session
npm run dry-run     # validates the config without starting a browser
npm start
```

Each session prints either a QR (scan it in WhatsApp → Linked devices) or, when `pairWithPhone` is set,
an **8-digit pairing code** to type on that phone. Sessions persist in `.sessions/`, so pairing happens
once per number. Deleting a session folder un-pairs it.

## 4. Check it end to end

1. WhatsApp `hi` to the shop number → the shop bot's welcome should arrive in WhatsApp, and
   `bridge_sent` / `inbound_forwarded` lines appear in the bridge log.
2. WhatsApp `hi` to the Relay number → the Admin Bot should start onboarding.
3. Send a product photo, then a voice note, then a PDF price list; each should log
   `inbound_media_forwarded` and be understood (voice notes need `OPENAI_API_KEY` on the Worker).
4. Then the pilot scripts: signup, `add …`, a customer order, `TEST` mode.

## Known limits

- **Not every message type.** Images, documents and voice notes are forwarded; video, stickers, locations
  and contacts are skipped with `inbound_unsupported`. Files over 15 MB are refused.
- **No owner echoes.** Replies the owner types in the WhatsApp app are not forwarded, so the takeover
  signal (`smb_message_echoes`) is missing; the bot may answer over the owner.
- **No reactions, no template approval, no delivery/read diagnostics**, no Instagram (the bridge throws
  `BRIDGE_INSTAGRAM_UNSUPPORTED` if a DM is routed to it).
- **It must stay awake.** A laptop that sleeps stops the shop's replies. Use a small always-on machine.
- **One process per number session.** All sessions can share one process, but each needs its own phone.
- **At-most-once, mostly.** A crash between `sendMessage` and the "sent" write can re-send one message
  after the lease expires. Acceptable for a pilot; not for money.
- **`bridgeSends` grows.** Sent rows are kept as an audit trail; clear old ones
  (`status == 'sent'`) with a scheduled job before they clutter the console.
- **R2 grows too.** Inbound media is kept under `bridge-uploads/`; add an R2 lifecycle rule (or a small
  cleanup job) if the pilot runs for long. A media upload whose webhook is rejected leaves an orphan there.

## Rolling back

Set `META_SEND_MODE=live` on the Worker and redeploy; then un-pair the numbers in WhatsApp → Linked
devices and delete `tools/wa-bridge/.sessions/`. `seed` overwrote the shop's `whatsappConnections` row, so
a shop that had a real Meta connection needs to re-connect through Embedded Signup.
