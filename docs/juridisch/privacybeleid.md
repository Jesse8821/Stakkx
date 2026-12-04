> **CONCEPT — nog niet juridisch gecontroleerd.** Placeholders tussen
> `[haakjes]` invullen met echte gegevens. Laat dit toetsen door een jurist
> of FG voordat het gepubliceerd wordt — met name §4 (sub-verwerkers) moet
> kloppen met de daadwerkelijk gebruikte leveranciers (hostingprovider,
> Stripe, eventuele e-mail-/monitoringdienst).

# Privacybeleid Stakkx

Versie [datum] — [bedrijfsnaam] ("Stakkx", "wij") respecteert de privacy van
iedereen die de Dienst gebruikt. Dit beleid legt uit welke persoonsgegevens
we verwerken, waarom, en welke rechten je hebt.

## 1. Wie we zijn

[bedrijfsnaam], [adres], KVK [KVK-nummer]. Voor vragen over privacy:
[privacy-e-mailadres].

## 2. Twee soorten gegevens

Stakkx verwerkt gegevens op twee niveaus, die we hieronder los behandelen:

- **Accountgegevens** van de Klant zelf (het bedrijf dat een abonnement
  afsluit) — dit valt onder ons eigen verwerkersschap, zie §3.
- **Gegevens die de Klant zelf invoert** in zijn Stakkx-omgeving (namen van
  medewerkers, eventueel klantgegevens van de Klant bij zakelijke verkopen)
  — hiervoor is de Klant de verwerkingsverantwoordelijke en is Stakkx
  verwerker. Dit is geregeld in de Verwerkersovereenkomst (`dpa.md`), niet in
  dit document.

## 3. Welke accountgegevens verzamelen we, en waarom

| Gegeven | Doel | Grondslag |
|---|---|---|
| Bedrijfsnaam, e-mailadres, subdomein | Account aanmaken en de Dienst leveren | Uitvoering overeenkomst |
| Betaalgegevens (verwerkt door Stripe, wij zien geen kaartnummers) | Facturatie | Uitvoering overeenkomst |
| IP-adres en technische logs bij het gebruik van de Dienst | Beveiliging, misbruik voorkomen, storingen oplossen | Gerechtvaardigd belang |
| E-mailadres | Servicemeldingen (facturen, storingen, wijzigingen in deze voorwaarden) | Uitvoering overeenkomst |

We gebruiken geen accountgegevens voor advertentiedoeleinden en verkopen
geen gegevens aan derden.

## 4. Met wie we gegevens delen (sub-verwerkers)

| Partij | Doel | Locatie |
|---|---|---|
| Stripe | Betalingsverwerking | [EU/VS — Stripe's eigen privacybeleid is van toepassing op wat zij verwerken] |
| [hostingprovider] | Hosting van de Dienst | [regio, bijv. EU] |
| [evt. e-mail/monitoring-leverancier] | [doel] | [regio] |

We delen geen gegevens met derden buiten deze lijst, behalve als de wet dat
vereist.

## 5. Bewaartermijn

Accountgegevens bewaren we zolang het abonnement loopt, en daarna nog
[30] dagen (zodat een export mogelijk blijft, zie §8 van de algemene
voorwaarden), tenzij een wettelijke bewaarplicht (bijv. fiscale
bewaarplicht voor facturen, 7 jaar) een langere termijn vereist.

## 6. Beveiliging

Elke Klant draait in een eigen, geïsoleerde omgeving (zie
`docs/saas-architectuur.md`) — gegevens van de ene Klant zijn niet
zichtbaar of bereikbaar voor een andere. Verbindingen lopen via HTTPS.
Wachtwoorden/pincodes worden gehasht opgeslagen, nooit in leesbare vorm.

## 7. Jouw rechten

Je hebt het recht op inzage, correctie, verwijdering, beperking en
overdraagbaarheid van je persoonsgegevens, en het recht om bezwaar te maken
tegen verwerking op basis van gerechtvaardigd belang. Neem hiervoor contact
op via [privacy-e-mailadres]. Je hebt ook het recht een klacht in te dienen
bij de Autoriteit Persoonsgegevens (autoriteitpersoonsgegevens.nl).

## 8. Cookies

De Dienst gebruikt uitsluitend functionele cookies (een sessiecookie om
ingelogd te blijven). Geen trackingcookies, geen advertentiecookies.

## 9. Wijzigingen

We kunnen dit beleid wijzigen; een wezenlijke wijziging kondigen we
tijdig aan via e-mail of in de Dienst.
