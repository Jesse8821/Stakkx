> **CONCEPT — nog niet juridisch gecontroleerd.** Dit is een standaard-opzet
> voor een verwerkersovereenkomst (art. 28 AVG). Placeholders tussen
> `[haakjes]` invullen en door een jurist laten toetsen voordat hij aan
> klanten wordt aangeboden — met name §7 (subverwerkers) en §9
> (aansprakelijkheid) verdienen aandacht.

# Verwerkersovereenkomst (DPA) Stakkx

Tussen **[bedrijfsnaam Klant]** ("Verwerkingsverantwoordelijke") en
**[bedrijfsnaam Stakkx]**, KVK [KVK-nummer] ("Verwerker"), hierna samen
"Partijen".

Deze verwerkersovereenkomst maakt onderdeel uit van en is onlosmakelijk
verbonden met de Overeenkomst tussen Partijen voor het gebruik van de
Stakkx-dienst (zie `algemene-voorwaarden.md`).

## 1. Onderwerp en duur

1.1 Verwerker verwerkt persoonsgegevens namens Verwerkingsverantwoordelijke
uitsluitend in het kader van het leveren van de Stakkx-dienst, en niet voor
eigen doeleinden.

1.2 Deze overeenkomst geldt voor de duur van de Overeenkomst en eindigt van
rechtswege bij beëindiging daarvan.

## 2. Aard, doel en categorieën

**Aard en doel van de verwerking**: opslag en verwerking van gegevens die
Verwerkingsverantwoordelijke zelf invoert in zijn Stakkx-omgeving, ten
behoeve van magazijnbeheer en kassaregistratie.

**Categorieën betrokkenen**: medewerkers van Verwerkingsverantwoordelijke
(als Stakkx-gebruiker, met naam en pincode), en — voor zover
Verwerkingsverantwoordelijke dat zelf invoert — contactpersonen van zijn
eigen zakelijke klanten (naam, e-mail, adres, KVK/btw-nummer bij zakelijke
verkopen in de kassa).

**Categorieën persoonsgegevens**: naam, gebruikersrol, gehashte pincode,
taalvoorkeur; optioneel (indien Verwerkingsverantwoordelijke dit invoert)
contactgegevens van zakelijke klanten. Geen bijzondere categorieën
persoonsgegevens (art. 9 AVG) worden verwerkt.

## 3. Verplichtingen van Verwerker

3.1 Verwerker verwerkt persoonsgegevens uitsluitend op basis van
gedocumenteerde instructies van Verwerkingsverantwoordelijke, tenzij een
wettelijke verplichting anders vereist.

3.2 Verwerker waarborgt dat personen die gegevens onder zijn gezag
verwerken tot geheimhouding verplicht zijn.

3.3 Verwerker treft passende technische en organisatorische maatregelen
(zie §6) en stelt Verwerkingsverantwoordelijke op verzoek op de hoogte van
de belangrijkste daarvan.

## 4. Bijstand aan Verwerkingsverantwoordelijke

Verwerker verleent redelijke medewerking aan verzoeken van
Verwerkingsverantwoordelijke om te voldoen aan diens verplichtingen onder
de AVG, waaronder het afhandelen van verzoeken van betrokkenen (inzage,
correctie, verwijdering) en het uitvoeren van een DPIA indien vereist.

## 5. Datalekken

Verwerker meldt een (vermoeden van een) inbreuk in verband met
persoonsgegevens zonder onredelijke vertraging, en in elk geval binnen
[48] uur nadat Verwerker hiervan kennis heeft genomen, aan
Verwerkingsverantwoordelijke, met de op dat moment beschikbare informatie.

## 6. Beveiligingsmaatregelen

- Elke Klant draait in een eigen, technisch geïsoleerde omgeving (eigen
  proces, eigen databestand) — zie `docs/saas-architectuur.md`.
- Versleuling onderweg via HTTPS/TLS.
- Wachtwoorden/pincodes worden gehasht opgeslagen.
- Toegang tot de onderliggende server is beperkt tot geautoriseerd
  personeel van Verwerker.
- Dagelijkse automatische back-ups per Klant (zie `stakkx-server/backup.js`).

## 7. Subverwerkers

Verwerker maakt gebruik van de volgende subverwerkers:

| Subverwerker | Doel | Locatie |
|---|---|---|
| Stripe | Betalingsverwerking (geen inhoudelijke Klantgegevens, alleen accountgegevens van Verwerkingsverantwoordelijke zelf) | [EU/VS] |
| [hostingprovider] | Hosting | [regio] |

Verwerker mag nieuwe subverwerkers inschakelen na voorafgaande melding aan
Verwerkingsverantwoordelijke, die daartegen binnen [14] dagen bezwaar kan
maken op redelijke gronden.

## 8. Doorgifte buiten de EER

Voor zover een subverwerker gegevens buiten de EER verwerkt, zorgt Verwerker
voor een passend doorgiftemechanisme (bijv. de EU Standard Contractual
Clauses).

## 9. Aansprakelijkheid

Aansprakelijkheid onder deze verwerkersovereenkomst is onderworpen aan de
beperkingen uit de hoofdovereenkomst (§9 `algemene-voorwaarden.md`), voor
zover de AVG dit toelaat.

## 10. Einde van de overeenkomst

Na afloop van de Overeenkomst verwijdert of retourneert Verwerker (naar
keuze van Verwerkingsverantwoordelijke) alle persoonsgegevens, met
inachtneming van de bewaartermijn uit §8 van de algemene voorwaarden
(export blijft [30] dagen beschikbaar) en eventuele wettelijke
bewaarplichten.

## 11. Audit

Verwerker verstrekt Verwerkingsverantwoordelijke op redelijk verzoek de
informatie die nodig is om naleving van dit artikel aan te tonen, en staat
audits toe, uitgevoerd door Verwerkingsverantwoordelijke of een door hem
aangewezen onafhankelijke auditor, met inachtneming van een redelijke
aankondigingstermijn.
