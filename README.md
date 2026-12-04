# Stakkx

**Magazijnbeheer met een kassa erin, dat op één computer in het magazijn draait,
en waar de rest van het team via de browser op meewerkt.**

Geen abonnement, geen cloud, geen database om apart te installeren. Node.js
erop, map neerzetten, `start.bat` dubbelklikken — klaar. Alles staat in één
databasebestand op je eigen computer.

---

## Wat het doet

| | |
|---|---|
| **Voorraad** | Artikelen met SKU, barcode, locatie (magazijn / stelling / vak), minimum, eenheid, aantal per verpakking, foto, notitie en in-/verkoopprijs met btw. |
| **Boeken** | Inboeken, uitboeken, telcorrectie en verplaatsen. De acht artikelen die je het laatst boekte staan als snelknop klaar. |
| **Historie** | Elke mutatie blijft staan, met nummer en naam van wie hem deed. Vergissing? Terugdraaien maakt een tegenboeking — regels verdwijnen nooit. |
| **Kassa** | Afrekenen met scanner of tegels, contant of pin, korting en wisselgeld, een printbare bon en retourneren. Elke bonregel boekt de voorraad af, dus de historie klopt met de kassalade. |
| **Offertes & facturen** | Offertes met één klik omzetten naar een factuur, factuurnummers zonder gaten, creditnota's, betaalstatus en "te laat", een A4 om af te drukken of als PDF op te slaan, en mailen. Voorraad afboeken kies je per factuur. Klanten zijn particulier of zakelijk, KOR kan aan, en definitieve facturen blijven 7 jaar bewaard. Zelf in te stellen: vaste regels, eigen soorten werk (met of zonder budgetmelding), een PCPartPicker-lijst plakken en PDF delen. "Opnieuw" maakt van een verlopen offerte een nieuwe. |
| **Bestellijst** | Alles onder het minimum, gegroepeerd per leverancier, met een besteladvies dat de levertijd meerekent. Bestelmail, CSV, printbare pagina, vaste link. |
| **Grafieken** | Voorraadwaarde over 3, 6 of 12 maanden en verbruik per artikel, met een voorstel voor het minimum. |
| **Scannen** | Met een USB-scanner of met de camera van je telefoon of tablet. |
| **Etiketten** | Code 128 en EAN-13 als scherpe vectortekening, per vel instelbaar. |
| **Meldingen** | Browsermelding bij onderschrijding, een dagelijks CSV-bestand, en een webhook naar Teams, Slack, Discord of ntfy.sh. |
| **Back-ups** | Automatisch bij het starten, elke dag, bij het afsluiten en vlak voor elke riskante handeling. De laatste 40 blijven bewaard. |
| **Twee talen** | Nederlands en Engels, per gebruiker in te stellen. Op één magazijnscherm werkt de een in het Nederlands en de ander in het Engels. |

## Voor wie het gemaakt is

Voor een magazijn waar meerdere mensen tegelijk boeken, op de computer én met
een tablet in de hand tussen de stellingen. Iedereen logt in met een eigen
pincode, zodat in de historie klopt wie wat gedaan heeft.

Er zijn drie rollen:

- **Alleen boeken** — kijken en in-, uit- en overboeken. Geen prijzen, geen
  voorraadwaarde, geen kassa, verder niets wijzigen.
- **Medewerker** — het gewone magazijnwerk: boeken, artikelen beheren,
  verplaatsen, archiveren, etiketten printen — en achter de kassa staan.
- **Beheerder** — daarbovenop instellingen, gebruikers, importeren, back-ups
  en gegevens wissen.

De server bewaakt die rechten zelf. Het is niet alleen een verborgen knop: wie
een adres rechtstreeks aanroept, krijgt hetzelfde nee te horen.

## Nederlands of Engels

De taal hoort bij de persoon en niet bij de computer: in een magazijn staat
vaak één scherm waar meerdere mensen achter elkaar op inloggen. Je kiest hem bij
**Instellingen › Personalisatie**, hij blijft bij je naam op de server staan en
gaat dus met je mee naar een andere computer. Iedereen mag dat zelf doen — ook
wie alleen mag boeken. Op het inlogscherm staat een kleine NL | EN-knop, want
daar is nog niemand ingelogd.

Alles gaat mee: de pagina's, de vensters, de meldingen, de tekstballonnen, de
bestelmail en de schrijfwijze van datums en bedragen. Je eigen gegevens blijven
staan zoals je ze hebt ingetypt — artikelnamen, notities, leveranciers,
eenheden en je bedrijfsnaam worden niet vertaald. De teksten staan in
`public/translations.json`; een sleutel die daar ontbreekt valt terug op het
Nederlands.

## Magazijn en kassa

Linksboven in het menu staat een schakelaar met twee helften. **Magazijn** is
alles hierboven; **Kassa** wisselt het hele menu om naar drie schermen:

- **Afrekenen** — links zoeken of scannen (USB-scanner of camera), rechts
  groeit de bon. Wat het vaakst verkocht wordt staat als tegel klaar. Contant
  of pin, korting over de hele bon, wisselgeld met knopjes voor de gewone
  biljetten, en een bon die je kunt afdrukken.
- **Verkopen** — de bonnen van een dag met omzet, contant, pin en btw. Een
  dagstaat om af te drukken bij het tellen van de lade, een CSV van alle
  bonregels, en per bon: nog eens afdrukken of retourneren.
- **Offertes & facturen** — voor de klanten uit de lijst Klanten (particulier
  of zakelijk; in de oude versie heet die lijst Bedrijven).
  Een offerte wordt met één klik een conceptfactuur; een factuur krijgt pas
  een nummer als je hem definitief maakt, en kan daarna alleen nog met een
  creditnota ongedaan gemaakt worden. Anders dan op de kassa mag je hier zelf
  de prijs invullen en regels zonder artikel maken ("2 uur montage").

Een paar keuzes:

- **De prijzen komen uit het artikel en worden door de server berekend.** Een
  kassa waarop de verkoper zelf het bedrag intypt is geen kassa. Staat er geen
  verkoopprijs bij een artikel, dan gaat de bon niet door en zegt de melding
  welk artikel het is.
- **De bon bewaart de prijzen van dat moment.** Een prijswijziging van morgen
  verandert de omzet van vandaag niet.
- **Elke bonregel is ook een gewone uitboeking**, met "Kassa — bon 12" in de
  historie. Voorraad en kassa vertellen daardoor hetzelfde verhaal.
- **Retourneren gooit niets weg**: er komt een retourbon bij die de artikelen
  weer inboekt, en beide bonnen blijven staan.

---

## Installeren

Op de computer die de server draait:

1. Installeer **Node.js 22 of nieuwer** — <https://nodejs.org>, kies "LTS".
2. Zet de map `stakkx-server` ergens neer, bijvoorbeeld `C:\Stakkx`.
3. Dubbelklik op **`start.bat`**.

Er verschijnt een venster met twee adressen:

```
Op deze computer :  http://localhost:3000
Voor collega's   :  http://192.168.1.25:3000
```

Laat dat venster open staan zolang er gewerkt wordt. Op de andere computers,
telefoons en tablets hoeft niets geïnstalleerd te worden: browser openen, naar
het tweede adres, bladwijzer erop.

De allereerste keer vraagt het scherm om een beheerder aan te maken. Die
persoon voegt daarna de collega's toe.

> **Draaien kost geen enkel pakket.** SQLite en de webserver zitten allebei in
> Node zelf (`node:sqlite`, `node:http`), pincodes worden gehasht met
> `node:crypto`, en de webhook gebruikt de ingebouwde `fetch`. Playwright staat
> alleen bij `devDependencies` en is uitsluitend voor de tests.

## Bijwerken

Stakkx werkt zichzelf bij. De server kijkt twee keer per dag of er een nieuwe
release op GitHub staat; een beheerder ziet dat bij *Instellingen › Mijn
account* en klikt op **Bijwerken**. De server downloadt de zip, controleert de
Ed25519-handtekening en het sha256-controlegetal, maakt een back-up, vervangt
de programmabestanden (nooit `data/` of `node_modules/`) en start opnieuw via
`start.bat`. Start de nieuwe versie niet, dan zet `herstel.js` de vorige versie
en de database terug.

Een release maken: versienummer ophogen en **`maak-release.bat`** dubbelklikken.
Eenmalig vooraf: `node stakkx-server/ontwikkeling/release/maak-sleutels.js`.
Details in hoofdstuk 9 van `LEES-MIJ.txt`.

## Uitgebreide handleiding

`stakkx-server/LEES-MIJ.txt` is de volledige handleiding voor wie de server
beheert: inloggen en pincodes, back-ups terugzetten, de dagelijkse bestellijst,
wat er waar staat, hoe de database zichzelf bijwerkt, en de veelgestelde
vragen.

---

## Hoe het in elkaar zit

```
stakkx-server/
  start.bat            starten met een dubbelklik
  server.js            adressen, sessies, rechten
  db.js                schema, migraties en alle bewerkingen
  backup.js            de automatische kopieën
  bestellijst.js       het dagelijkse bestellijst-bestand
  webhook.js           meldingen naar Teams / Slack / Discord / ntfy.sh
  updater.js           zelf bijwerken: controleren, downloaden, plaatsen
  herstel.js           een mislukte update terugdraaien
  zip.js               zip lezen en schrijven zonder pakketten
  public/Stakkx.html   het hele scherm: opmaak, iconen en logica in één bestand
                       (magazijn én kassa)
  public/translations.json  alle schermteksten in het Nederlands en Engels
  public/zxing.min.js  leest barcodes als de browser dat zelf niet kan
  data/stakkx.db       ALLE gegevens staan hier in
  test/                de testsuite
```

Een paar keuzes die het gedrag verklaren:

- **De server rekent het nieuwe aantal uit**, niet de browser. Twee mensen die
  tegelijk hetzelfde artikel boeken, gaat daardoor goed.
- **Schermen werken zichzelf bij** via server-sent events, met peilen als
  vangnet. Verversen hoeft nooit.
- **De database werkt zichzelf bij** met genummerde migratiestappen, elk in een
  eigen transactie. Een oudere uitvoering weigert te starten op een nieuwere
  database, met uitleg.
- **Verwijderen bestaat bijna niet.** Mutaties worden teruggedraaid, artikelen
  gearchiveerd. Zo blijft de historie iets waar je op kunt bouwen.

## Thema en kleuren

Donker en licht, allebei getest op de WCAG-norm van 4,5:1 voor tekst. De
accentkleur is per installatie in te stellen en wordt automatisch bijgesteld
tot hij op de kaartkleur leesbaar blijft. Alles loopt via CSS-variabelen
bovenaan `public/Stakkx.html`:

```css
:root{
  --accent:#3b9eff;    /* de accentkleur */
  --surface:#171e26;   /* achtergrond van kaarten en de zijbalk */
  --veldrand:#6e767e;  /* rand van invoervelden en knoppen (3:1) */
}
```

## Tests

```bash
npm test            # migraties, database, server en offertes/facturen
npm test            # ...en het bijwerken (test/test-update.js)
npm run test:browser # de echte browser: bediening, overstap, doorloop, offertes/facturen, bijwerken
npm run test:schaal  # 2.000 artikelen en 20.000 mutaties
```

`test/test-doorloop.mjs` maakt onderweg van elk scherm een plaatje in
`test/schermen` — donker, licht en telefoon — zodat je na een verbouwing zelf
kunt kijken of er niets scheef staat.

## Nog te doen

- **https**, nodig zodra het buiten het eigen netwerk gebruikt wordt (en het
  maakt de camerascanner overal bruikbaar)
- Node meeleveren als één `.exe`, zodat er niets geïnstalleerd hoeft te worden
- Prijshistorie bewaren, zodat de waardegrafiek met de prijzen van toen rekent
- Periodieke telrondes (inventarisatie)

## Licentie

MIT — zie `LICENSE.txt`.

Gebouwd samen met Claude (Anthropic).
