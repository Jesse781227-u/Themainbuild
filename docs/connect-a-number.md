# Connecting a shop's number by hand

The normal path is Embedded Signup in the Admin Bot, which needs Meta Business Verification and Tech
Provider status. Until that clears, a shop can be connected from the numbers and a token you read out of
Meta — the same rows get written, so sending, routing and webhooks work exactly the same way. This is also
the break-glass path if Embedded Signup fails for a shop later.

## What you need first

- A phone number **not already on WhatsApp** (consumer or Business app). A cheap spare SIM is enough: it is
  only used once, to receive the registration OTP. After that the number lives in the Cloud API and no
  phone has to stay online.
- The shop's own Meta business portfolio (their trading name — the display name is reviewed against it).
- A payment method on the WhatsApp Business Account. Nothing sends without one.
- The shop's business id in Relay (it exists once the owner has been through signup, even before connecting).

## Steps

1. **Add the number** in WhatsApp Manager → *Account tools → Phone numbers → Add phone number*, under the
   shop's WABA. Name the display name as the shop is known to customers.
2. **Register it** and take the OTP on the spare SIM. If Meta offers to add a two-step PIN, keep it
   somewhere safe — it is needed to re-register the number.
3. **Share the assets with Relay's app**: Business settings → *Accounts → WhatsApp Business Accounts* →
   assign the WABA (and its number) to Relay's Meta app, or to a System User of that app.
4. **Create a System User token** (Business settings → *Users → System users*): give the user the WABA and
   the number, then generate a token with `whatsapp_business_messaging`. Choose a long-lived/never-expiring
   token — an expiring one silently disconnects the shop months later.
5. **Point the webhook** at the Worker: app → WhatsApp → Configuration → callback URL
   `https://<your-worker>/api/v1/webhooks/meta`, verify token = the Worker's `META_VERIFY_TOKEN`,
   subscribed field **messages**. (This is per app, not per shop.)
6. **Connect it in Relay** with the ops key:

   ```bash
   curl -X POST "https://relay-api-staging.0xjave.workers.dev/api/v1/internal/connect/<businessId>" \
     -H "authorization: Bearer $OPS_API_KEY" \
     -H 'content-type: application/json' \
     -d '{"phoneNumberId":"1234567890","wabaId":"9876543210","accessToken":"EAAG..."}'
   ```

   Relay asks Meta what the number is and returns `verifiedName` and `displayPhoneNumber`, so a wrong
   token fails here instead of at the first customer. Add `"verify": false` only if the token genuinely
   cannot read the number; the connection is then stored blind.
7. **Smoke test**: from a personal phone, message the number. The shop bot's welcome should arrive, and
   `message_sent` / `inbound` lines appear in the Worker logs.

## Undoing it

```bash
curl -X DELETE "https://relay-api-staging.0xjave.workers.dev/api/v1/internal/connect/<businessId>" \
  -H "authorization: Bearer $OPS_API_KEY"
```

That forgets the token and stops routing the number to the shop. The WABA and the number stay in Meta —
remove them there too if the shop is leaving for good.

## Things that bite

- **Unverified businesses have a low daily ceiling** (roughly 250 unique recipients; confirm the current
  number in WhatsApp Manager). Fine for a pilot, not for a launch.
- **The 24-hour rule still applies.** Free-form replies only inside 24 hours of the customer's message;
  outside it, an approved template is required — which is why broadcasts stay off until the marketing rate
  is set.
- **Rotating `TOKEN_ENCRYPTION_KEY` breaks every stored token.** Re-connect every shop after a rotation.
- **One number, one shop.** Relay refuses a number that another shop already owns (`NUMBER_IN_USE`).
- If the token is rejected with an OAuth error, the usual cause is that the WABA was never assigned to the
  app/System User — step 3.
