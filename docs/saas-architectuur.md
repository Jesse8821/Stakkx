# Multi-tenant architectuur — SaaS-migratie

Stakkx is gebouwd als één proces dat één databasebestand bedient
(`data/stakkx.db`), lokaal geïnstalleerd per magazijn. Voor de SaaS-migratie
kiezen we ervoor die aanname **niet** aan te tasten: `db.js` en `server.js`
blijven ongewijzigd. In plaats daarvan komt er een nieuwe, dunne laag
(`platform/`) eromheen die meerdere klanten (tenants) elk hun eigen,
volledig geïsoleerde Stakkx-proces geeft.

## Kernbeslissing: één proces + één databasebestand per tenant

`server.js` ondersteunt vandaag al twee omgevingsvariabelen:

- `STAKKX_DATA` — waar het databasebestand en de back-ups staan
- `PORT` — op welke poort dit proces luistert

Dat is precies genoeg om tenant-scheiding te bouwen zonder `db.js` aan te
raken:

```
platform/data/tenants/<tenant-id>/stakkx.db     ← eigen bestand per klant
                                                    (STAKKX_DATA wijst hierheen)
```

Elke tenant draait als een **eigen kind-proces** van `node stakkx-server/server.js`,
met een eigen poort (vanaf 4000, oplopend) en eigen `STAKKX_DATA`. Dat proces
is functioneel identiek aan de losse installatie van vandaag: eigen
sessies, eigen back-ups (start/dagelijks/afsluiten — bestaat al in
`backup.js`, dus gratis meegekregen), eigen pincodes, eigen instellingen.

**Waarom dit boven één gedeelde database met `tenant_id`:**
- Geen enkele van de ~2500 regels in `db.js` hoeft te weten dat er meerdere
  klanten bestaan — geen risico dat een vergeten `WHERE tenant_id = ?` de
  gegevens van klant A aan klant B laat zien.
- Een back-up, een export of "alle gegevens wissen" raakt per definitie maar
  één klant — geen kans op een fout die alle klanten tegelijk treft.
- Een tenant weghalen is een map verwijderen, geen `DELETE ... WHERE tenant_id`
  die overal recht moet krijgen.
- Nadeel, bewust geaccepteerd: elke tenant kost een eigen Node-proces
  (~30-50 MB geheugen in rust). Bij honderden actieve tenants tegelijk wordt
  dat een aandachtspunt; bij de schaal waar Stakkx nu voor gebouwd wordt
  (MKB-magazijnen) weegt dat niet op tegen de isolatie-winst.

## De nieuwe laag: `platform/`

```
platform/
  server.js            control-plane server: marketing/pricing-site,
                        aanmeld-flow, Stripe-webhook, reverse proxy
  tenants.js            tenant-register (eigen kleine SQLite: platform/data/platform.db)
  poorten.js             volgende vrije poort uitgeven (vanaf 4000)
  proces-beheer.js       kind-processen starten/stoppen/herstarten
  stripe.js              Checkout-sessies aanmaken, webhook-handtekening checken
  backup-alle-tenants.js  overzicht/health-check over alle tenant-back-ups heen
  public/
    pricing.html          prijspagina (marketing)
    aanmelden.html         aanmeldformulier → Stripe Checkout
    geschorst.html         getoond bij een niet-actief abonnement
```

### Hoe een request binnenkomt

`platform/server.js` is het enige proces dat van buiten bereikbaar is
(achter de HTTPS-reverse-proxy, zie `docs/hosting-deploy.md`). Op basis van
de `Host`-header:

1. **Hoofddomein / www** (`stakkx.app`) → prijspagina, aanmeldformulier,
   Stripe-webhook.
2. **Tenant-subdomein** (`acme.stakkx.app`) → opgezocht in het
   tenant-register:
   - bestaat niet → 404
   - status `geschorst`/`opgezegd` → `geschorst.html`
   - status `actief` → ruw request doorgezet (reverse-proxy) naar
     `127.0.0.1:<tenants poort>`, waar het onveranderde Stakkx-proces van
     die klant draait.

### Levenscyclus van een tenant

1. Klant vult `aanmelden.html` in (bedrijfsnaam, gewenst subdomein, e-mail,
   plan) → `POST /api/aanmelden`.
2. `tenants.js` maakt een rij met status `nieuw`, wijst een poort toe, maakt
   de datamap aan.
3. `stripe.js` maakt een Stripe Checkout-sessie (abonnement, het gekozen
   plan) en de klant wordt daarheen doorgestuurd.
4. Stripe stuurt na betaling een `checkout.session.completed`-webhook →
   `proces-beheer.js` start het kind-proces → status wordt `actief`.
5. Bij `customer.subscription.deleted` of een mislukte betaling
   (`invoice.payment_failed` met meerdere pogingen) → status `geschorst`,
   proces gestopt maar **data blijft staan** (net als "archiveren" i.p.v.
   "verwijderen" in `db.js` — hetzelfde principe, nu op tenant-niveau).
6. Een geschorste tenant die weer betaalt → proces opnieuw gestart, status
   terug naar `actief`. Niets van de data is weg.

### Wat dit bewust niet doet

- Geen gedeelde login tussen tenants: elke klant logt in met zijn eigen
  pincode in zijn eigen, volledig geïsoleerde Stakkx-installatie — precies
  zoals vandaag.
- Geen aanpassing van de rechtenlogica, de kassa, of wat dan ook in
  `Stakkx.html`/`server.js`/`db.js`.
- Geen automatische schaling naar meerdere machines (dat is voor als het
  aantal tenants groot genoeg wordt om dat te rechtvaardigen — dan draait
  `platform/server.js` op een load balancer met de proces-beheer-informatie
  in een gedeelde store i.p.v. in-memory; vandaag onnodige complexiteit).
