# Hosting, HTTPS en back-ups — deploy-gids

Dit document is een concrete stappenlijst voor iemand die toegang heeft tot
een hostingaccount/domeinnaam. Ik kan dit gedeelte niet namens jou uitvoeren
(vereist jouw account, betaalgegevens en DNS-toegang), maar dit is precies
wat er moet gebeuren.

## 1. Server

Eén VPS is voldoende om te beginnen (elke tenant is een licht Node-proces,
zie `docs/saas-architectuur.md`). Aanrader: een Europese provider i.v.m. AVG/
GDPR-dataresidentie (Hetzner, Scaleway, of DigitalOcean Amsterdam-regio).

Minimale specificatie om mee te starten: 2 vCPU, 4 GB RAM, 40 GB schijf —
ruim genoeg voor tientallen tenants (elk tenant-databestand is doorgaans een
paar MB tot enkele tientallen MB).

Zet Node.js 22+ neer, precies zoals in de hoofd-`README.md` beschreven staat.

## 2. Domeinnaam en DNS

1. Registreer een domein (bijv. `stakkx.app`).
2. DNS-records bij je domeinregistrar:
   ```
   A       @              <ip-van-je-server>
   A       *              <ip-van-je-server>     ← wildcard, voor elk tenant-subdomein
   ```
   Eén A-record met `*` als naam dekt alle huidige én toekomstige
   tenant-subdomeinen (`acme.stakkx.app`, `bakker-bv.stakkx.app`, ...) —
   je hoeft niet voor elke nieuwe klant een DNS-record toe te voegen.

## 3. HTTPS: Caddy als reverse proxy

`platform/server.js` praat zelf alleen HTTP (op `PLATFORM_PORT`, standaard
8080) en verwacht een reverse proxy ervoor die HTTPS afhandelt. **Caddy** is
hiervoor de eenvoudigste keuze: het regelt Let's Encrypt-certificaten
automatisch, óók voor een wildcard-domein (met een DNS-provider die een
API biedt voor de DNS-01-uitdaging).

`/etc/caddy/Caddyfile`:
```
stakkx.app, *.stakkx.app {
    reverse_proxy 127.0.0.1:8080
}
```

Voor de wildcard-variant is een DNS-plugin nodig (bijv. `caddy-dns/cloudflare`
als je domein bij Cloudflare zit) — zonder die plugin kan Caddy geen
wildcard-certificaat aanvragen. Zie de Caddy-documentatie voor de exacte
build-stap met die plugin.

## 4. De twee processen als systemd-service

`/etc/systemd/system/stakkx-platform.service`:
```ini
[Unit]
Description=Stakkx SaaS control-plane
After=network.target

[Service]
WorkingDirectory=/opt/stakkx/platform
ExecStart=/usr/bin/node server.js
Restart=always
Environment=PLATFORM_PORT=8080
Environment=STAKKX_BASISDOMEIN=stakkx.app
Environment=STRIPE_SECRET_KEY=__vul_in__
Environment=STRIPE_WEBHOOK_SECRET=__vul_in__
Environment=STRIPE_PRIJS_STARTER=__vul_in__
Environment=STRIPE_PRIJS_TEAM=__vul_in__
Environment=STRIPE_PRIJS_ONDERNEMING=__vul_in__
Environment=PLATFORM_ADMIN_KEY=__genereer_een_lange_willekeurige_sleutel__

[Install]
WantedBy=multi-user.target
```

De losse tenant-processen worden **niet** los als systemd-service opgezet —
die start en bewaakt `platform/proces-beheer.js` zelf, als kind-processen
van `stakkx-platform.service`. Zet in plaats daarvan wél
`Environment=STAKKX_PLATFORM_DATA=/opt/stakkx/platform/data` als de data
buiten de codemap moet staan (aanrader, zodat een her-deploy van de code de
data niet raakt).

```bash
sudo systemctl enable --now caddy
sudo systemctl enable --now stakkx-platform
```

## 5. Back-ups

Dit gebeurt al automatisch, zonder verdere configuratie: elk tenant-proces
is een gewone Stakkx-instantie en roept bij het starten, dagelijks en bij
het afsluiten `backup.js` aan (zie `stakkx-server/server.js:911` en
`stakkx-server/backup.js`). Die back-ups staan in
`<tenant-datamap>/backups/`.

Wat hier bovenop komt, is off-site opslag — een lokale schijf is geen
back-up als de hele server uitvalt:

```bash
# voorbeeld: elke nacht alle tenant-backups naar S3-compatibele opslag
0 3 * * * rclone sync /opt/stakkx/platform/data/tenants s3:stakkx-backups/tenants --include "*/backups/**"
```

(`rclone` werkt met vrijwel elke opslagprovider — S3, Backblaze B2,
Wasabi, etc. Vul het juiste `rclone`-doel in nadat je een opslagprovider
gekozen hebt.)

## 6. Monitoring

`platform/server.js` logt naar stdout (zie `journalctl -u stakkx-platform -f`).
Voor iets meer zicht op afstand: een simpele uptime-check op
`https://stakkx.app/` (bijv. via UptimeRobot of Healthchecks.io) waarschuwt
als de hele control-plane onbereikbaar is. `GET /api/tenants` (met de
`X-Platform-Key`-header) geeft de status van alle tenants voor een eigen
dashboard, mocht dat later nodig zijn.
