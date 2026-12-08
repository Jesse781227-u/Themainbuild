# Relay

Relay runs a small business's shop inside WhatsApp (and, next, Instagram DMs), for SMEs in Nigeria. There is no merchant dashboard.

- **Owners** manage their business by chatting with the Relay **Admin Bot** (a Relay-owned WhatsApp number): products, stock, orders, debts and reports, by text or voice note.
- **Customers** message the merchant's **own WhatsApp Business number**, which is connected through Meta Embedded Signup with coexistence. Relay's **Shop Bot** answers there: product carousels, checkout, Bachs payment details, payment confirmation and delivery. It hands over to the owner when it's unsure.

The pivot is in progress on `pivot/whatsapp-native`. The audit, decisions and phase plan are in [docs/PIVOT_AUDIT.md](docs/PIVOT_AUDIT.md). The pre-pivot web app is preserved at the tag `pre-pivot`.

## Architecture

- **API on Cloudflare Workers**: owns all data and all bot logic. Meta and Bachs webhooks are signature-verified, idempotent, saved, acknowledged, then processed from a Cloudflare Queue. Hono on Workers, talking to Firestore over REST (`api/src/lib/firestore.ts`), with Workers Assets for the legal pages and R2 for product images.
- **Firestore**: flat top-level collections, each document carrying a `businessId`. No client access (deny-all rules). Only the API reads and writes, using service-account credentials.
- **AI**: Gemini parses intents and picks typed tools. OpenAI transcribes voice notes. The model never writes to Firestore: tools validate with zod and write within the caller's business.
- **Payments**: Bachs, split at source. Each merchant has their own Bachs account; owners see one 4.5% fee (max ₦4,000): Relay's 3% of the goods (capped at ₦2,000, never on delivery) plus Bachs's 1.5% of the transfer (capped at ₦2,000), recorded separately; the owner chooses whether customers pay both on top or the owner absorbs them. All money is integer kobo.
- **Scheduled jobs**: Cron Triggers on the same Worker (stock-hold release, the 20:00 Africa/Lagos daily summary).
- **Outside the 24-hour window** only approved templates can be sent. They are listed in [docs/meta-templates.md](docs/meta-templates.md). Broadcasts go only to customers who opted in (SUBSCRIBE / STOP), and the owner sees the audience size and cost first.
- **Meta-required pages**: `api/public/` (Privacy, Terms, Data Deletion), served as static assets. These are drafts awaiting legal review.

## Local development

```text
cd api && npm install
cp .dev.vars.example .dev.vars   # secrets for `wrangler dev`; RELAY_ENV etc. come from wrangler.toml
cd .. && npm run dev             # Firestore emulator + `wrangler dev` (http://localhost:8787)
```

The emulator needs Java 21; `npm run dev` fetches the Firebase CLI with npx. `wrangler dev` runs the Worker locally with a local queue, R2 bucket and rate limiter. To fire the cron handler locally, run `npx wrangler dev --test-scheduled` and open `/__scheduled?cron=*+*+*+*+*`.

## Trying the bots locally

With `META_SEND_MODE=log` in `api/.dev.vars`, replies are never sent to Meta. `ADMIN_BOT_ACCESS_TOKEN` still needs a value (any placeholder works in log mode).

**In the browser:** two WhatsApp-style chat screens (use the browser's mobile emulation for the real look):

- http://localhost:8787/dev/owner is a brand-new business owner chatting with the Relay Admin Bot: say "Hi" and sign up.
- http://localhost:8787/dev/customer is a customer of the shop that owner creates. It shows the shop once signup is done and the connect link has been used: in the local chat that link has a **Connect (test mode)** button that gives the shop a pretend number.

The ⋮ menu has Clear chat and "Start as a new business owner / customer" (a new number). Each message goes through the real signed webhook, queue and bot code. These pages only exist when `RELAY_ENV=development` and `META_SEND_MODE=log`. Running `npm test` wipes the emulator.

**From the terminal:** replies are also printed in the `wrangler dev` console. Send signed, Meta-shaped webhooks with the simulator:

```text
cd api
npm run simulate -- admin "hi"                                   # onboarding starts
npm run simulate -- admin "add Jollof rice, 2500, 10"
npm run simulate -- shop --to <merchant phone_number_id> "hi"
npm run simulate -- shop --to <id> --choice add:<productId> "Add to cart"
npm run simulate -- echo --to <id> --from 2348090000001 "I'll take it from here"   # owner takeover
npm run simulate -- instagram --to <ig account id> --from igsid-1 "price?"
```

The bots work without AI keys: plain commands ("products", "restock rice 5", "RLY-ABCDE paid") are matched by rules. With `GEMINI_API_KEY` set, other messages go to Gemini, which can only pick one of the bot's typed tools. With `OPENAI_API_KEY` set, voice notes are transcribed.

### Real WhatsApp before Meta verification (pilot only)

`META_SEND_MODE=bridge` hands messages to [tools/wa-bridge](tools/wa-bridge/README.md), which pairs real
numbers with WhatsApp Web in a headless browser and forwards inbound messages as signed webhooks. It is
unofficial, can get numbers banned, and is meant only for dedicated pilot numbers — never a merchant's
real line, never broadcasts. Everything else in the Worker stays the same.

## Tests

```text
npm run test:emulators --prefix api
```

This runs the API tests against the Firestore emulator under the `demo-relay` project. CI runs the same command on every push.

## Deployment

```text
npm run deploy:staging --prefix api      # or deploy:production
```

`wrangler.toml` defines the development, staging and production environments: one queue (plus dead-letter queue) and one R2 bucket each, and the cron triggers. Create those resources once per environment with `npx wrangler queues create` and `npx wrangler r2 bucket create`, and deploy `firestore.indexes.json` (including the TTL policy on `inboundEvents.expireAt`) with `firebase deploy --only firestore`.

Secrets are set with `npx wrangler secret put <NAME> --env <env>`, never committed. Outside development the Worker refuses to serve without:
- the Firebase service account (`FIREBASE_PROJECT_ID`, `FIREBASE_CLIENT_EMAIL`, `FIREBASE_PRIVATE_KEY`);
- a 64-hex-character `TOKEN_ENCRYPTION_KEY`;
- `META_APP_SECRET`;
- a `META_VERIFY_TOKEN` of at least 16 characters.

It also refuses `FIRESTORE_EMULATOR_HOST` outside development. Development, staging and production use separate Firebase projects, Workers environments and provider credentials.

**Connecting a shop's number without Embedded Signup** (pilot onboarding, or break-glass): the ops-key
endpoint in [docs/connect-a-number.md](docs/connect-a-number.md) takes the `phoneNumberId`, WABA id and a
System User token, checks them against Meta, and writes the same rows signup writes. `DELETE` on the same
path disconnects. Nothing in the bots changes.

## Tracker

`npm run dev` also serves the one-week tracker at http://localhost:4700 (or `npm run tracker` on its own) ([tools/mvp-tracker/tasks.mjs](tools/mvp-tracker/tasks.mjs)).
