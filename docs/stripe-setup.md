# Stripe-account en producten — stappenlijst

Ik kan geen Stripe-account voor je aanmaken (vereist jouw bedrijfsgegevens,
bankrekening en identiteitsverificatie). De code in `platform/stripe.js` is
al klaar en verwacht precies de configuratie hieronder.

## 1. Account

1. Ga naar <https://dashboard.stripe.com/register> en maak een account aan
   met de bedrijfsgegevens van Stakkx.
2. Doorloop de activatie (KVK-nummer, bankrekening, identiteitscontrole) —
   zonder dit blijft het account in test mode en kun je geen echte
   betalingen ontvangen.

## 2. Producten en prijzen aanmaken

In het Stripe-dashboard, **Product catalog → Add product**, één product per
plan uit `platform/public/pricing.html`:

| Product      | Prijsmodel                        | Bedrag (concept, zie pricing.html) |
|--------------|------------------------------------|-------------------------------------|
| Starter      | Recurring, maandelijks              | €29                                  |
| Team         | Recurring, maandelijks              | €59                                  |
| Onderneming  | Op maat — desgewenst zelf handmatig factureren, hoeft niet per se via Checkout |

Na het aanmaken van elke prijs krijg je een prijs-id (`price_...`). Zet die
in de omgevingsvariabelen van `platform/server.js` (zie
`docs/hosting-deploy.md`):

```
STRIPE_PRIJS_STARTER=price_xxxxxxxxxxxxx
STRIPE_PRIJS_TEAM=price_xxxxxxxxxxxxx
```

## 3. API-sleutel

**Developers → API keys** → kopieer de **Secret key** (begint met `sk_live_`
in productie, `sk_test_` tijdens het testen) naar `STRIPE_SECRET_KEY`.

**Gebruik eerst de testsleutel** (`sk_test_...`) en Stripe se testkaartnummer
`4242 4242 4242 4242` (elke toekomstige datum, elke CVC) om de hele
aanmeld-en-betaalflow te beproeven voordat er iets op `sk_live_` staat.

## 4. Webhook instellen

**Developers → Webhooks → Add endpoint**:

- URL: `https://stakkx.app/webhook/stripe`
- Events om op te abonneren:
  - `checkout.session.completed`
  - `customer.subscription.updated`
  - `customer.subscription.deleted`

Na het aanmaken toont Stripe een **signing secret** (`whsec_...`) — zet die
in `STRIPE_WEBHOOK_SECRET`. Zonder deze stap verwerpt
`platform/stripe.js#verifieerWebhook` elk binnenkomend event (met opzet:
zonder handtekeningcontrole zou iedereen die het adres kent tenants kunnen
"activeren").

## 5. Klantportaal (voor opzeggen/betaalmethode wijzigen)

**Settings → Billing → Customer portal** → activeren. Dit geeft elke klant
een link (via `stripe.billingPortal.sessions.create` — nog niet in de code,
eenvoudig toe te voegen aan `platform/stripe.js` zodra dit nodig is) waarmee
ze zelf hun betaalmethode of abonnement kunnen aanpassen, zonder dat wij
daar tussen hoeven te zitten. Vervang de placeholder-link in
`platform/public/geschorst.html` door de echte portaallink zodra dit
ingericht is.

## 6. Testen vóór livegang

Met de testsleutel:

1. `platform/server.js` en één losse `stakkx-server`-poort lokaal starten.
2. `POST /api/aanmelden` met een test-subdomein.
3. Checkout afronden met testkaart `4242 4242 4242 4242`.
4. Controleren dat de webhook binnenkomt (Stripe CLI: `stripe listen --forward-to localhost:8080/webhook/stripe`)
   en dat de tenant in `platform/tenants.js` op status `actief` komt en het
   kind-proces start (zie console-log "proces gestart op poort ...").
5. In het Stripe-dashboard het test-abonnement opzeggen → controleren dat de
   tenant naar `geschorst` gaat en het proces stopt.

Pas na een geslaagde test-run de sleutels vervangen door de `sk_live_`/
`whsec_...` van het echte, geactiveerde account.
