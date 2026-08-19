# Stakkx — Magazijnbeheer 📦

Stakkx is een moderne, snelle en toegankelijke webinterface voor magazijnbeheer. Het systeem biedt een overzichtelijk dashboard met realtime statistieken, een geavanceerde zoekbalk in de zijbalk en een flexibel themasysteem. Ontworpen met een sterke focus op bruikbaarheid en efficiëntie op de werkvloer.

## ✨ Kenmerken

- **Dynamisch Dashboard**: Direct inzicht in voorraadniveaus met kleurgecodeerde statusindicatoren (Ok, Waarschuwing, Gevaar).
- **Slimme Zoekbalk**: Snel zoeken naar artikelen direct vanuit de zijbalk met direct visuele feedback (`.navZoekLijst`).
- **Toegankelijkheid (A11y) Eerst**: 
  - Volledig toetsenbordvriendelijk met opvallende en duidelijke `:focus-visible` indicatoren.
  - Voldoet aan de strenge WCAG 4.5:1 contrastnormen voor tekst in zowel lichte als donkere modi.
- **Hybride Thema-ondersteuning**: Schakel naadloos tussen een rustgevend donker thema (standaard) en een hoog-contrast licht thema via CSS Custom Properties.
- **Responsive Design**: Een flexibele lay-out die zich moeiteloos aanpast aan verschillende schermformaten en tablets.

## 🛠️ Technologieën

- **HTML5**: Semantische structuur voor optimale toegankelijkheid en SEO.
- **CSS3 (Modern)**: Gebruik van CSS-variabelen (`:root`), Flexbox, CSS Grid (`auto-fit`), en vloeiende transities/animaties.
- **Vanilla JavaScript**: (Indien van toepassing) Lichtgewicht en snel, zonder zware externe bibliotheken.

## 🚀 Lokaal Starten

Stakkx is uitgerust met een eenvoudig opstartscript, waardoor je geen ingewikkelde commando's in de terminal hoeft te typen.

1. **Kloon de repository:**
   ```bash
   git clone https://github.com
   ```
2. **Start de applicatie:**
   - Open de map `stakks-server`.
   - Dubbelklik op het bestand `start.bat`.
   
Dit script start automatisch de lokale server en opent de Stakkx-magazijninterface in je standaardbrowser.

## 🎨 Thema's Aanpassen

Het kleurenpalet wordt volledig beheerd via CSS-variabelen. Wil je de themakleuren aanpassen? Dit doe je eenvoudig in de `:root` (voor donker) of `html[data-thema="licht"]` (voor licht) secties in de stylesheet:

```css
:root {
  --accent: #3b9eff;       /* De primaire accentkleur */
  --surface: #171e26;      /* Achtergrond van kaarten en zijbalk */
  --veldrand: #6e767e;     /* Randen voor invoervelden (voldoet aan 3:1 contrast) */
}
```

## 📄 Licentie & Credits

- **Ontwikkeling**: Dit project is volledig gegenereerd en ontwikkeld met behulp van **Claude** (Anthropic AI).
- **Licentie**: Dit project is vrijgegeven onder de **MIT-licentie**. Zie het `LICENSE` bestand voor de volledige voorwaarden.
