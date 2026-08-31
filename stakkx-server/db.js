"use strict";
/* =====================================================================
   Stakkx — database
   SQLite via node:sqlite (zit in Node zelf, geen extra pakketten nodig).
   Alle gegevens staan in één bestand: data/stakkx.db
   ===================================================================== */

let DatabaseSync;
try{
  ({ DatabaseSync } = require("node:sqlite"));
}catch(e){
  console.error("\n  Deze Node.js is te oud voor Stakkx (gevonden: " + process.version + ").");
  console.error("  Installeer Node.js 22 of nieuwer via https://nodejs.org en start opnieuw.\n");
  process.exit(1);
}
const path   = require("node:path");
const fs     = require("node:fs");
const crypto = require("node:crypto");

const STD_INST = {
  bedrijf: "Stakkx",
  ondertitel: "MAGAZIJNBEHEER",
  thema: "donker",
  accent: "#3b9eff",
  skuPrefix: "SF-",
  skuStart: 1001,
  lbMagazijn: "Magazijn",
  lbStelling: "Stelling",
  lbVak: "Vak",
  sessieUren: 8,           // na hoeveel uur zonder werken je opnieuw moet inloggen
  bestelExport: false,     // elke dag een bestellijst-bestand wegschrijven?
  bestelExportTijd: "07:30",
  webhook: "",             // adres dat een POST krijgt als iets onder het minimum zakt
  bonKop: "",
  bonVoet: "Bedankt en tot ziens",
  bonBtwLabel: "Btw",
  bonSubtotaalLabel: "Subtotaal (excl. btw)",
  bonTotaalLabel: "Totaal",
  bonKortingLabel: "Korting",
  bonBetaaldLabel: "Betaald met",
  bonOntvangenLabel: "Ontvangen",
  bonWisselgeldLabel: "Wisselgeld",
  bonAangeslagenLabel: "Aangeslagen door",
  /* Eigen gegevens voor op de factuur bij een zakelijke aankoop. */
  bedrijfAdres: "",
  bedrijfKvk: "",
  bedrijfBtw: ""
};

/* Hoeveel mutaties het scherm meekrijgt. De database bewaart ze allemaal;
   dit is puur om de browser niet te overladen. */
const MUT_VENSTER = 2000;

let db = null;

/* ---------------- Openen en schema ---------------- */

function open(bestand){
  fs.mkdirSync(path.dirname(bestand), { recursive: true });
  db = new DatabaseSync(bestand);
  db.exec("PRAGMA journal_mode = WAL");     // meerdere lezers naast één schrijver
  db.exec("PRAGMA foreign_keys = ON");
  db.exec("PRAGMA busy_timeout = 5000");
  schema();
  return db;
}

/* ---------------- Waarom één plek per artikel? ----------------
   Een artikel heeft hier precies één locatie (magazijn / stelling / vak) en
   één voorraadaantal. Dat is een bewuste keuze, geen vergetelheid.

   De volledige variant zou een aparte tabel zijn — voorraad_per_locatie met
   (artikel, magazijn, stelling, vak, aantal) — en dan verandert álles mee:
   elke boeking moet vragen "van welke plek?", de voorraadtabel toont ineens
   meerdere regels per artikel, de bestellijst moet optellen over plekken, de
   CSV-import en de back-up krijgen een geneste vorm, etiketten weten niet meer
   welke plek erop moet, en het minimum geldt per artikel of per plek — twee
   verschillende antwoorden die je allebei moet uitleggen.

   Wat het in dit magazijn zou opleveren, doen twee bestaande dingen al:
   - **verplaatsen** is een eigen boekingstype (van-locatie / naar-locatie).
     Ligt iets ergens anders, dan boek je dat en staat het in de historie.
   - het **notitieveld** op het artikel is de plek voor "ligt ook nog een doos
     op zolder" zolang dat een uitzondering is.

   Wordt het regel in plaats van uitzondering — meerdere echte magazijnen met
   eigen tellingen — dan is dit het moment om die tabel alsnog te maken, met
   een migratiestap die de huidige locatie als eerste regel wegschrijft. Tot
   die tijd weegt de eenvoud zwaarder: één artikel, één aantal, geen twijfel
   over waar de voorraad staat. */

function schema(){
  db.exec(`
    CREATE TABLE IF NOT EXISTS artikelen (
      id           TEXT PRIMARY KEY,
      sku          TEXT NOT NULL,
      naam         TEXT NOT NULL DEFAULT '',
      barcode      TEXT NOT NULL DEFAULT '',
      magazijn     TEXT NOT NULL DEFAULT '',
      stelling     TEXT NOT NULL DEFAULT '',
      vak          TEXT NOT NULL DEFAULT '',
      aantal       INTEGER NOT NULL DEFAULT 0,
      "min"        INTEGER NOT NULL DEFAULT 0,
      eenheid      TEXT NOT NULL DEFAULT 'stuks',
      leverancier  TEXT NOT NULL DEFAULT '',
      bestelaantal INTEGER NOT NULL DEFAULT 0,
      inkoop       REAL,
      verkoop      REAL,
      btw          INTEGER NOT NULL DEFAULT 21,
      aangemaakt   TEXT NOT NULL DEFAULT '',
      besteld_tijd    TEXT,
      besteld_door    TEXT,
      besteld_notitie TEXT,
      foto_versie  INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_art_sku ON artikelen(lower(sku));
    CREATE INDEX IF NOT EXISTS ix_art_barcode   ON artikelen(barcode);
    CREATE INDEX IF NOT EXISTS ix_art_magazijn  ON artikelen(magazijn);

    CREATE TABLE IF NOT EXISTS fotos (
      artikel_id TEXT PRIMARY KEY REFERENCES artikelen(id) ON DELETE CASCADE,
      mime       TEXT NOT NULL DEFAULT 'image/jpeg',
      data       BLOB NOT NULL
    );

    CREATE TABLE IF NOT EXISTS mutaties (
      id         TEXT PRIMARY KEY,
      artikel_id TEXT,
      sku        TEXT NOT NULL DEFAULT '',
      naam       TEXT NOT NULL DEFAULT '',
      type       TEXT NOT NULL DEFAULT 'in',
      aantal     INTEGER NOT NULL DEFAULT 0,
      van        INTEGER NOT NULL DEFAULT 0,
      naar       INTEGER NOT NULL DEFAULT 0,
      door       TEXT NOT NULL DEFAULT '',
      notitie    TEXT NOT NULL DEFAULT '',
      tijd       TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS ix_mut_tijd ON mutaties(tijd DESC);
    CREATE INDEX IF NOT EXISTS ix_mut_art  ON mutaties(artikel_id);
    CREATE INDEX IF NOT EXISTS ix_mut_door ON mutaties(door);

    CREATE TABLE IF NOT EXISTS gebruikers (
      naam TEXT PRIMARY KEY
    );

    CREATE TABLE IF NOT EXISTS meta (
      sleutel TEXT PRIMARY KEY,
      waarde  TEXT NOT NULL
    );
  `);
  if(meta("versie") === null) zetMeta("versie", "1");
  if(meta("volgnr") === null) zetMeta("volgnr", "1");
  if(meta("inst")   === null) zetMeta("inst", JSON.stringify(STD_INST));
  /* Een database die nog geen schemaversie kent, is de allereerste opzet.
     Ook een gloednieuwe database begint op 1 en loopt daarna alle migraties
     langs, zodat een verse installatie er precies zo uitziet als een
     bijgewerkte. */
  if(meta("schemaversie") === null) zetMeta("schemaversie", "1");
  migreer();
}

/* ---------------- Migraties ----------------
   Verandert het datamodel, dan komt er hieronder een stap bij met een hoger
   nummer. Elke stap draait één keer, in een eigen transactie: gaat er iets
   mis, dan blijft de database staan zoals hij was. Zo kan een bestaande
   installatie altijd bijwerken zonder dat er gegevens verloren gaan. */

function kolommen(tabel){
  return db.prepare(`PRAGMA table_info(${tabel})`).all().map(r => r.name);
}
/* Kolom erbij zetten als hij er nog niet is (een tweede keer draaien mag). */
function kolomErbij(tabel, naam, definitie){
  if(kolommen(tabel).includes(naam)) return false;
  db.exec(`ALTER TABLE ${tabel} ADD COLUMN ${definitie}`);
  return true;
}
function tabelBestaat(naam){
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(naam);
}

const MIGRATIES = [
  {
    v: 2,
    naam: "sneller zoeken in de historie van één artikel",
    doe(){
      db.exec("CREATE INDEX IF NOT EXISTS ix_mut_art_tijd ON mutaties(artikel_id, tijd DESC)");
    }
  },
  {
    v: 3,
    naam: "inloggen met een pincode",
    doe(){
      kolomErbij("gebruikers", "pincode",    "pincode TEXT NOT NULL DEFAULT ''");
      kolomErbij("gebruikers", "rol",        "rol TEXT NOT NULL DEFAULT 'medewerker'");
      kolomErbij("gebruikers", "tijdelijk",  "tijdelijk INTEGER NOT NULL DEFAULT 0");
      kolomErbij("gebruikers", "aangemaakt", "aangemaakt TEXT NOT NULL DEFAULT ''");
      kolomErbij("gebruikers", "mislukt",    "mislukt INTEGER NOT NULL DEFAULT 0");
      kolomErbij("gebruikers", "wacht_tot",  "wacht_tot TEXT");
      db.exec(`
        CREATE TABLE IF NOT EXISTS sessies (
          token     TEXT PRIMARY KEY,
          gebruiker TEXT NOT NULL,
          gemaakt   TEXT NOT NULL,
          gezien    TEXT NOT NULL,
          verloopt  TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ix_ses_geb ON sessies(gebruiker);
      `);
      /* Iedereen die er al was, krijgt een tijdelijke pincode. Die staat op het
         inlogscherm en in het serververster, zodat niemand buitengesloten raakt.
         Bij de eerste keer inloggen moet hij gewijzigd worden. */
      gevenTijdelijkePincodes();
      /* Zonder beheerder kan niemand meer bij de instellingen. Jesse is de
         eigenaar; bestaat die naam niet, dan wordt de eerste gebruiker het. */
      const namen = db.prepare("SELECT naam FROM gebruikers ORDER BY naam").all().map(r => r.naam);
      const albeheerder = db.prepare("SELECT count(*) n FROM gebruikers WHERE rol = 'beheerder'").get().n;
      if(!albeheerder && namen.length){
        const baas = namen.find(n => n.toLowerCase() === "jesse") || namen[0];
        db.prepare("UPDATE gebruikers SET rol = 'beheerder' WHERE naam = ?").run(baas);
      }
    }
  },
  {
    v: 4,
    naam: "mutaties krijgen een nummer en kunnen teruggedraaid worden",
    doe(){
      kolomErbij("mutaties", "nr",                "nr INTEGER");
      kolomErbij("mutaties", "terugdraaiing_van",  "terugdraaiing_van TEXT");
      kolomErbij("mutaties", "teruggedraaid_door", "teruggedraaid_door TEXT");
      /* Bestaande regels krijgen op volgorde van tijd een nummer, zodat de
         historie ook met terugwerkende kracht te benoemen is: "mutatie #12". */
      const rijen = db.prepare("SELECT id FROM mutaties ORDER BY tijd ASC, rowid ASC").all();
      const zet = db.prepare("UPDATE mutaties SET nr = ? WHERE id = ?");
      rijen.forEach((r, i) => zet.run(i + 1, r.id));
      zetMeta("mutnr", rijen.length);
      db.exec("CREATE INDEX IF NOT EXISTS ix_mut_nr ON mutaties(nr)");
    }
  },
  {
    v: 5,
    naam: "artikelen kunnen gearchiveerd worden",
    doe(){
      kolomErbij("artikelen", "gearchiveerd",      "gearchiveerd INTEGER NOT NULL DEFAULT 0");
      kolomErbij("artikelen", "gearchiveerd_tijd", "gearchiveerd_tijd TEXT");
      db.exec("CREATE INDEX IF NOT EXISTS ix_art_archief ON artikelen(gearchiveerd)");
    }
  },
  {
    v: 6,
    naam: "leveranciers worden een eigen lijst",
    doe(){
      db.exec(`
        CREATE TABLE IF NOT EXISTS leveranciers (
          id          TEXT PRIMARY KEY,
          naam        TEXT NOT NULL,
          contact     TEXT NOT NULL DEFAULT '',
          email       TEXT NOT NULL DEFAULT '',
          telefoon    TEXT NOT NULL DEFAULT '',
          klantnummer TEXT NOT NULL DEFAULT '',
          levertijd   INTEGER NOT NULL DEFAULT 0,
          notitie     TEXT NOT NULL DEFAULT '',
          aangemaakt  TEXT NOT NULL DEFAULT ''
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_lev_naam ON leveranciers(lower(trim(naam)));
      `);
      kolomErbij("artikelen", "leverancier_id", "leverancier_id TEXT");
      db.exec("CREATE INDEX IF NOT EXISTS ix_art_lev ON artikelen(leverancier_id)");

      /* De losse tekstvelden omzetten naar echte leveranciers. "Verpakking BV",
         "verpakking bv" en " Verpakking  BV " zijn dezelfde partij, dus die
         voegen we samen. De meest gebruikte schrijfwijze wint. */
      const rijen = db.prepare(
        "SELECT trim(leverancier) naam, count(*) n FROM artikelen " +
        "WHERE trim(leverancier) <> '' GROUP BY trim(leverancier)").all();
      const groepen = new Map();
      for(const r of rijen){
        const sleutel = r.naam.toLowerCase().replace(/\s+/g, " ").trim();
        const g = groepen.get(sleutel) || { varianten: [], totaal: 0 };
        g.varianten.push({ naam: r.naam, n: r.n });
        g.totaal += r.n;
        groepen.set(sleutel, g);
      }
      const verslag = [];
      const inLev = db.prepare(
        "INSERT INTO leveranciers(id,naam,aangemaakt) VALUES(?,?,?)");
      const koppel = db.prepare(
        "UPDATE artikelen SET leverancier_id = ?, leverancier = ? WHERE lower(replace(trim(leverancier),'  ',' ')) = ? OR trim(leverancier) = ?");
      for(const [sleutel, g] of groepen){
        g.varianten.sort((a,b) => b.n - a.n || a.naam.localeCompare(b.naam,"nl"));
        const naam = g.varianten[0].naam;
        const id = uid();
        inLev.run(id, naam, nu());
        /* alle schrijfwijzen aan deze leverancier hangen */
        for(const v of g.varianten){
          db.prepare("UPDATE artikelen SET leverancier_id = ?, leverancier = ? WHERE trim(leverancier) = ?")
            .run(id, naam, v.naam);
        }
        if(g.varianten.length > 1){
          verslag.push({ naam, artikelen: g.totaal, varianten: g.varianten.map(v => v.naam) });
        }
      }
      /* Wat is samengevoegd bewaren we, zodat de app het één keer kan laten
         zien in plaats van het stilletjes te doen. */
      if(verslag.length) zetMeta("leveranciersSamengevoegd", JSON.stringify(verslag));
    }
  },
  {
    v: 7,
    naam: "verplaatsen tussen locaties en aantal per verpakking",
    doe(){
      kolomErbij("mutaties", "van_locatie",  "van_locatie TEXT");
      kolomErbij("mutaties", "naar_locatie", "naar_locatie TEXT");
      kolomErbij("artikelen", "verpakking",  "verpakking INTEGER NOT NULL DEFAULT 0");
    }
  },
  {
    v: 8,
    naam: "een vrij notitieveld bij het artikel",
    doe(){
      /* Ruimte voor wat niet in een vakje past: hoe je het bestelt, waar het
         voor gebruikt wordt, welke maat de vervanger heeft. Los van de
         "besteld"-notitie, want die hoort bij één bestelling. */
      kolomErbij("artikelen", "notitie", "notitie TEXT NOT NULL DEFAULT ''");
    }
  },
  {
    v: 9,
    naam: "iedere gebruiker zijn eigen taal",
    doe(){
      /* De taal hoort bij de persoon, niet bij de computer: in een magazijn
         staat één scherm waar meerdere mensen achter elkaar op inloggen.
         Leeg betekent "nog niet gekozen" en valt terug op het Nederlands —
         zo verandert er niets voor wie er al mee werkte. */
      kolomErbij("gebruikers", "taal", "taal TEXT NOT NULL DEFAULT ''");
    }
  },
  {
    v: 10,
    naam: "kassa: bonnen en bonregels",
    doe(){
      /* De bon bewaart de prijzen van het moment van verkopen. Verandert de
         verkoopprijs van een artikel morgen, dan blijft de bon van vandaag
         kloppen — en de dagomzet dus ook. */
      db.exec(`
        CREATE TABLE IF NOT EXISTS verkopen (
          id          TEXT PRIMARY KEY,
          nr          INTEGER NOT NULL DEFAULT 0,
          tijd        TEXT NOT NULL DEFAULT '',
          door        TEXT NOT NULL DEFAULT '',
          betaalwijze TEXT NOT NULL DEFAULT 'contant',
          subtotaal   REAL NOT NULL DEFAULT 0,   -- exclusief btw, na korting
          btw         REAL NOT NULL DEFAULT 0,   -- btw-bedrag, na korting
          korting     REAL NOT NULL DEFAULT 0,   -- inclusief btw
          totaal      REAL NOT NULL DEFAULT 0,   -- wat er betaald is (incl. btw)
          gegeven     REAL,                      -- contant meegekregen
          wisselgeld  REAL,
          klant       TEXT NOT NULL DEFAULT '',
          notitie     TEXT NOT NULL DEFAULT '',
          soort       TEXT NOT NULL DEFAULT 'verkoop',   -- verkoop of retour
          retour_van  TEXT                       -- bij een retour: de oorspronkelijke bon
        );
        CREATE INDEX IF NOT EXISTS ix_verk_tijd   ON verkopen(tijd DESC);
        CREATE INDEX IF NOT EXISTS ix_verk_retour ON verkopen(retour_van);

        CREATE TABLE IF NOT EXISTS verkoopregels (
          id         TEXT PRIMARY KEY,
          verkoop_id TEXT NOT NULL REFERENCES verkopen(id) ON DELETE CASCADE,
          artikel_id TEXT,
          sku        TEXT NOT NULL DEFAULT '',
          naam       TEXT NOT NULL DEFAULT '',
          aantal     INTEGER NOT NULL DEFAULT 0,
          eenheid    TEXT NOT NULL DEFAULT '',
          prijs      REAL NOT NULL DEFAULT 0,    -- stuksprijs exclusief btw
          btw        INTEGER NOT NULL DEFAULT 21,
          regel      REAL NOT NULL DEFAULT 0     -- aantal x prijs, exclusief btw
        );
        CREATE INDEX IF NOT EXISTS ix_verkregel_bon ON verkoopregels(verkoop_id);
        CREATE INDEX IF NOT EXISTS ix_verkregel_art ON verkoopregels(artikel_id);
      `);
      if(meta("verkoopnr") === null) zetMeta("verkoopnr", "0");
    }
  },
  {
    v: 11,
    naam: "bedrijven en zakelijke aankopen (ook op rekening)",
    doe(){
      /* Zelfde opzet als leveranciers: een los adresboek, geen tekstveld. */
      db.exec(`
        CREATE TABLE IF NOT EXISTS bedrijven (
          id             TEXT PRIMARY KEY,
          naam           TEXT NOT NULL,
          contactpersoon TEXT NOT NULL DEFAULT '',
          email          TEXT NOT NULL DEFAULT '',
          telefoon       TEXT NOT NULL DEFAULT '',
          adres          TEXT NOT NULL DEFAULT '',
          kvkNummer      TEXT NOT NULL DEFAULT '',
          btwNummer      TEXT NOT NULL DEFAULT '',
          notitie        TEXT NOT NULL DEFAULT '',
          aangemaakt     TEXT NOT NULL DEFAULT ''
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_bedr_naam ON bedrijven(lower(trim(naam)));
      `);

      /* Een zakelijke bon bewaart een momentopname van het bedrijf — verandert
         het adres van het bedrijf morgen, dan blijft de factuur van vandaag
         kloppen, net als bij de prijzen op een gewone bon. Daarnaast houdt
         "betaald" bij of een bon die op rekening ging al is voldaan; een
         bestaande bon is altijd al betaald (die is immers contant of pin). */
      kolomErbij("verkopen", "bedrijf_id",     "bedrijf_id TEXT");
      kolomErbij("verkopen", "bedrijf_naam",   "bedrijf_naam TEXT NOT NULL DEFAULT ''");
      kolomErbij("verkopen", "bedrijf_adres",  "bedrijf_adres TEXT NOT NULL DEFAULT ''");
      kolomErbij("verkopen", "bedrijf_kvk",    "bedrijf_kvk TEXT NOT NULL DEFAULT ''");
      kolomErbij("verkopen", "bedrijf_btw",    "bedrijf_btw TEXT NOT NULL DEFAULT ''");
      kolomErbij("verkopen", "betaald",        "betaald INTEGER NOT NULL DEFAULT 1");
      kolomErbij("verkopen", "betaald_tijd",   "betaald_tijd TEXT");
      kolomErbij("verkopen", "betaald_door",   "betaald_door TEXT");
      db.exec("CREATE INDEX IF NOT EXISTS ix_verk_bedrijf ON verkopen(bedrijf_id)");
      db.exec("CREATE INDEX IF NOT EXISTS ix_verk_openstaand ON verkopen(betaalwijze, betaald)");
    }
  },
  {
    v: 12,
    naam: "inloggen zonder pincode (per gebruiker)",
    doe(){
      /* Een beheerder kan dit per collega aanzetten: die logt dan in door
         gewoon zijn naam aan te klikken, zonder pincode. Handig voor een
         gedeeld toestel op de vloer; het blijft per persoon een bewuste keuze. */
      kolomErbij("gebruikers", "zonder_pincode", "zonder_pincode INTEGER NOT NULL DEFAULT 0");
    }
  },
  {
    v: 13,
    naam: "API-sleutels voor derde partijen",
    doe(){
      /* Een derde partij (webshop, boekhouding, ...) krijgt geen naam en
         pincode, maar één lange sleutel. Alleen de hash staat in de database
         — precies zoals bij een pincode kan niemand, ook een beheerder niet,
         een uitgegeven sleutel achteraf nog aflezen. */
      db.exec(`
        CREATE TABLE IF NOT EXISTS api_sleutels (
          id              TEXT PRIMARY KEY,
          naam            TEXT NOT NULL,
          sleutel_hash    TEXT NOT NULL,
          voorvoegsel     TEXT NOT NULL DEFAULT '',
          schrijven       INTEGER NOT NULL DEFAULT 0,
          aangemaakt      TEXT NOT NULL DEFAULT '',
          aangemaakt_door TEXT NOT NULL DEFAULT '',
          laatst_gebruikt TEXT
        );
        CREATE UNIQUE INDEX IF NOT EXISTS ux_apisleutel_hash ON api_sleutels(sleutel_hash);
      `);
    }
  }
];

/* Hoogste versienummer dat deze uitvoering van Stakkx kent. */
const SCHEMA_VERSIE = MIGRATIES.reduce((h, m) => Math.max(h, m.v), 1);

function schemaVersie(){ return Number(meta("schemaversie")) || 1; }

function migreer(stil){
  let huidig = schemaVersie();
  if(huidig > SCHEMA_VERSIE)
    throw new Error(
      `De gegevens zijn gemaakt met een nieuwere versie van Stakkx (databaseversie ${huidig}, ` +
      `dit programma kent ${SCHEMA_VERSIE}). Werk Stakkx bij op deze computer.`);
  const gedaan = [];
  for(const m of MIGRATIES){
    if(m.v <= huidig) continue;
    transactie(() => {
      m.doe();
      zetMeta("schemaversie", m.v);
    });
    huidig = m.v;
    gedaan.push(m);
    if(!stil) console.log(`  Database bijgewerkt naar versie ${m.v} — ${m.naam}`);
  }
  return gedaan;
}

function sluit(){ if(db){ db.close(); db = null; } }
function handle(){ return db; }

/* ---------------- Kleine hulpjes ---------------- */

function meta(sleutel){
  const r = db.prepare("SELECT waarde FROM meta WHERE sleutel = ?").get(sleutel);
  return r ? r.waarde : null;
}
function zetMeta(sleutel, waarde){
  db.prepare("INSERT INTO meta(sleutel,waarde) VALUES(?,?) " +
             "ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde")
    .run(sleutel, String(waarde));
}

/* Teller die bij elke wijziging omhoog gaat. Andere computers zien daaraan
   dat er iets veranderd is en halen de nieuwe gegevens op. */
function versie(){ return Number(meta("versie")) || 1; }
function bumpVersie(){
  const v = versie() + 1;
  zetMeta("versie", v);
  return v;
}

/* Alles-of-niets. Bij een fout wordt niets weggeschreven. */
function transactie(fn){
  db.exec("BEGIN IMMEDIATE");
  try{
    const uit = fn();
    db.exec("COMMIT");
    return uit;
  }catch(e){
    try{ db.exec("ROLLBACK"); }catch(_){}
    throw e;
  }
}

/* Een fout met een leesbare Nederlandse melding. Staat er een veldnaam bij,
   dan zet het scherm de melding onder het juiste invoervak. */
class Fout extends Error {
  constructor(melding, code, veld){ super(melding); this.code = code || 400; this.veld = veld || null; }
}

const tekst = v => v === null || v === undefined ? "" : String(v);
const geheel = v => { const n = Math.floor(Number(v)); return Number.isFinite(n) ? n : 0; };
const nietNeg = v => Math.max(0, geheel(v));
/* Leeg veld = prijs onbekend (NULL in de database), anders een bedrag >= 0. */
function bedrag(v){
  if(v === "" || v === null || v === undefined) return null;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
}
const btwVan = v => [0,9,21].includes(Number(v)) ? Number(v) : 21;
const nu = () => new Date().toISOString();

/* ---------------- Invoer controleren ----------------
   De browser controleert de invoer ook, maar dat is een gemak — geen slot.
   Wie rechtstreeks naar de server praat (of een oude pagina open heeft
   staan) komt hier langs. Elke melding is Nederlands en noemt het veld,
   zodat het scherm hem onder het juiste vak kan zetten. */

/* Geheel getal >= 0. Leeg mag, dat wordt 0. */
function geheelStrikt(waarde, veld, omschrijving){
  if(waarde === "" || waarde === null || waarde === undefined) return 0;
  const t = String(waarde).trim().replace(",", ".");
  const n = Number(t);
  if(t === "" ) return 0;
  if(!Number.isFinite(n))
    throw new Fout(`${omschrijving} moet een getal zijn.`, 400, veld);
  if(n < 0)
    throw new Fout(`${omschrijving} kan niet negatief zijn.`, 400, veld);
  if(!Number.isInteger(n))
    throw new Fout(`${omschrijving} moet een heel getal zijn — halve stuks bestaan niet.`, 400, veld);
  if(n > 1000000000)
    throw new Fout(`${omschrijving} is onwaarschijnlijk hoog. Klopt dit wel?`, 400, veld);
  return n;
}

/* Bedrag >= 0, of leeg (dan is de prijs niet bekend). */
function bedragStrikt(waarde, veld, omschrijving){
  if(waarde === "" || waarde === null || waarde === undefined) return null;
  const t = String(waarde).trim().replace(/[€\s]/g, "").replace(",", ".");
  if(t === "") return null;
  const n = Number(t);
  if(!Number.isFinite(n))
    throw new Fout(`${omschrijving} moet een bedrag zijn, bijvoorbeeld 12,50.`, 400, veld);
  if(n < 0)
    throw new Fout(`${omschrijving} kan niet negatief zijn.`, 400, veld);
  return Math.round(n * 100) / 100;
}

function tekstStrikt(waarde, veld, omschrijving, max, verplicht){
  const t = tekst(waarde).trim();
  if(verplicht && !t) throw new Fout(`Vul ${omschrijving} in.`, 400, veld);
  if(t.length > max)
    throw new Fout(`${omschrijving[0].toUpperCase()}${omschrijving.slice(1)} mag hoogstens ${max} tekens lang zijn ` +
                   `(nu ${t.length}).`, 400, veld);
  return t;
}

let teller = 0;
function uid(){
  teller = (teller + 1) % 46656;
  return Date.now().toString(36) + teller.toString(36).padStart(3,"0") +
         Math.random().toString(36).slice(2,6);
}

/* ---------------- Artikelen ---------------- */

const ART_KOLOMMEN = `id, sku, naam, barcode, magazijn, stelling, vak, aantal, "min", eenheid,
  leverancier, bestelaantal, inkoop, verkoop, btw, aangemaakt,
  besteld_tijd, besteld_door, besteld_notitie, foto_versie,
  gearchiveerd, gearchiveerd_tijd, leverancier_id, verpakking, notitie`;

/* Databaserij -> het artikelobject dat de app kent. */
function rijNaarArtikel(r){
  const a = {
    id: r.id, sku: r.sku, naam: r.naam, barcode: r.barcode,
    magazijn: r.magazijn, stelling: r.stelling, vak: r.vak,
    aantal: r.aantal, min: r.min, eenheid: r.eenheid,
    verpakking: Number(r.verpakking) || 0,
    notitie: r.notitie || "",
    leverancier: r.leverancier, leverancierId: r.leverancier_id || "", bestelaantal: r.bestelaantal,
    inkoop:  r.inkoop  === null ? "" : r.inkoop,
    verkoop: r.verkoop === null ? "" : r.verkoop,
    btw: r.btw,
    aangemaakt: r.aangemaakt,
    /* De foto is een adres, geen berg tekst. Het versienummer erachter zorgt
       dat de browser een nieuwe foto meteen ziet en de oude niet blijft tonen. */
    foto: r.foto_versie > 0 ? `api/foto/${r.id}?v=${r.foto_versie}` : "",
    /* Gearchiveerd = uit het zicht, maar niet weg: de historie blijft staan. */
    gearchiveerd: !!r.gearchiveerd,
    gearchiveerdTijd: r.gearchiveerd_tijd || ""
  };
  if(r.besteld_tijd){
    a.besteld = { tijd: r.besteld_tijd, door: r.besteld_door || "", notitie: r.besteld_notitie || "" };
  }
  return a;
}

function artikelen(){
  return db.prepare(`SELECT ${ART_KOLOMMEN} FROM artikelen`).all().map(rijNaarArtikel);
}
function artikel(id){
  const r = db.prepare(`SELECT ${ART_KOLOMMEN} FROM artikelen WHERE id = ?`).get(id);
  return r ? rijNaarArtikel(r) : null;
}

function skuVrij(sku, behalveId){
  const r = db.prepare("SELECT id FROM artikelen WHERE lower(sku) = lower(?)").get(tekst(sku));
  return !r || r.id === behalveId;
}
function barcodeVrij(bc, behalveId){
  const b = tekst(bc).trim();
  if(!b) return true;
  const r = db.prepare("SELECT id FROM artikelen WHERE barcode = ?").get(b);
  return !r || r.id === behalveId;
}

/* Eerstvolgende artikelnummer dat nog niet bestaat. */
function volgendeSku(prefixOverride){
  const i = inst();
  const pre = tekst(prefixOverride !== undefined && prefixOverride !== null && prefixOverride !== ""
    ? prefixOverride : i.skuPrefix) || STD_INST.skuPrefix;
  const start = Math.max(1, Number(i.skuStart) || STD_INST.skuStart);
  let n = start + Math.max(0, (Number(meta("volgnr")) || 1) - 1);
  let s;
  do { s = pre + String(n); n++; } while(!skuVrij(s));
  return s;
}

/* strikt = de invoer komt van een mens uit het formulier: fout is fout.
   Zonder strikt (CSV-import, back-up terugzetten) maken we er het beste van,
   want een enkele rare cel mag geen heel bestand tegenhouden. */
/* De teller met de hand goedzetten. De beheerder geeft het nummer op dat het
   volgende artikel moet krijgen; wij rekenen dat terug naar de teller. */
function zetVolgendNummer(nummer){
  const n = geheelStrikt(nummer, "volgend", "Het volgende nummer");
  if(n < 1) throw new Fout("Het volgende nummer moet 1 of hoger zijn.", 400, "volgend");
  const start = Math.max(1, Number(inst().skuStart) || STD_INST.skuStart);
  const volg = Math.max(1, n - start + 1);
  return transactie(() => {
    zetMeta("volgnr", volg);
    bumpVersie();
    return { volgnr: volg, sku: volgendeSku() };
  });
}

function velden(v, strikt){
  if(!strikt) return {
    sku:          tekst(v.sku).trim(),
    naam:         tekst(v.naam).trim(),
    barcode:      tekst(v.barcode).trim(),
    magazijn:     tekst(v.magazijn).trim(),
    stelling:     tekst(v.stelling).trim(),
    vak:          tekst(v.vak).trim(),
    min:          nietNeg(v.min),
    eenheid:      tekst(v.eenheid).trim() || "stuks",
    leverancier:  tekst(v.leverancier).trim(),
    bestelaantal: nietNeg(v.bestelaantal),
    verpakking:   nietNeg(v.verpakking),
    notitie:      tekst(v.notitie).slice(0, 2000),
    inkoop:       bedrag(v.inkoop),
    verkoop:      bedrag(v.verkoop),
    btw:          btwVan(v.btw)
  };
  const btw = v.btw === "" || v.btw === undefined || v.btw === null ? 21 : Number(v.btw);
  if(![0,9,21].includes(btw))
    throw new Fout("Kies een btw-tarief van 0%, 9% of 21%.", 400, "btw");
  return {
    sku:          tekstStrikt(v.sku,  "sku",  "een SKU / artikelnummer", 40, true),
    naam:         tekstStrikt(v.naam, "naam", "een omschrijving", 120, true),
    barcode:      tekstStrikt(v.barcode, "barcode", "de barcode", 64, false),
    magazijn:     tekstStrikt(v.magazijn, "magazijn", "het magazijn", 24, false),
    stelling:     tekstStrikt(v.stelling, "stelling", "de stelling", 24, false),
    vak:          tekstStrikt(v.vak, "vak", "het vak", 24, false),
    min:          geheelStrikt(v.min, "min", "De minimumvoorraad"),
    eenheid:      tekstStrikt(v.eenheid, "eenheid", "de eenheid", 20, false) || "stuks",
    leverancier:  tekstStrikt(v.leverancier, "leverancier", "de leverancier", 80, false),
    bestelaantal: geheelStrikt(v.bestelaantal, "bestelaantal", "Het bestelaantal"),
    verpakking:   geheelStrikt(v.verpakking, "verpakking", "Het aantal per verpakking"),
    notitie:      tekstStrikt(v.notitie, "notitie", "de notitie", 2000, false),
    inkoop:       bedragStrikt(v.inkoop, "inkoop", "De inkoopprijs"),
    verkoop:      bedragStrikt(v.verkoop, "verkoop", "De verkoopprijs"),
    btw
  };
}

function controleer(v, id){
  if(!v.sku)  throw new Fout("Vul een SKU / artikelnummer in.", 400, "sku");
  if(!v.naam) throw new Fout("Vul een omschrijving in.", 400, "naam");
  if(!skuVrij(v.sku, id))
    throw new Fout(`Er bestaat al een artikel met SKU ${v.sku}. Kies een ander artikelnummer.`, 409, "sku");
  if(!barcodeVrij(v.barcode, id))
    throw new Fout("Deze barcode is al gekoppeld aan een ander artikel.", 409, "barcode");
}

/* foto: "data:image/...;base64,..." = nieuwe foto, "" = weghalen,
   undefined/null = laten zoals het is. */
function zetFoto(id, foto){
  if(foto === undefined || foto === null) return;
  if(foto === ""){
    db.prepare("DELETE FROM fotos WHERE artikel_id = ?").run(id);
    db.prepare("UPDATE artikelen SET foto_versie = 0 WHERE id = ?").run(id);
    return;
  }
  const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(String(foto));
  if(!m){
    // al een adres (api/foto/...): de foto is niet gewijzigd
    if(/^api\/foto\//.test(String(foto))) return;
    throw new Fout("De foto kon niet worden gelezen.");
  }
  const data = Buffer.from(m[2], "base64");
  if(data.length > 5 * 1024 * 1024) throw new Fout("Die foto is te groot (max 5 MB).");
  db.prepare("INSERT INTO fotos(artikel_id,mime,data) VALUES(?,?,?) " +
             "ON CONFLICT(artikel_id) DO UPDATE SET mime = excluded.mime, data = excluded.data")
    .run(id, m[1], new Uint8Array(data));
  db.prepare("UPDATE artikelen SET foto_versie = foto_versie + 1 WHERE id = ?").run(id);
}

function foto(id){
  const r = db.prepare("SELECT f.mime, f.data, a.foto_versie FROM fotos f " +
                       "JOIN artikelen a ON a.id = f.artikel_id WHERE f.artikel_id = ?").get(id);
  return r ? { mime: r.mime, data: Buffer.from(r.data), versie: r.foto_versie } : null;
}

function nieuwArtikel(v, door){
  return transactie(() => {
    const w = velden(v, true);
    controleer(w, null);
    const id = uid();
    const aantal = geheelStrikt(v.aantal, "aantal", "De beginvoorraad");
    const lev = bepaalLeverancier(v);
    db.prepare(`INSERT INTO artikelen
      (id,sku,naam,barcode,magazijn,stelling,vak,aantal,"min",eenheid,leverancier,leverancier_id,
       bestelaantal,verpakking,notitie,inkoop,verkoop,btw,aangemaakt)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, w.sku, w.naam, w.barcode, w.magazijn, w.stelling, w.vak, aantal, w.min,
           w.eenheid, lev.naam, lev.id, w.bestelaantal, w.verpakking, w.notitie,
           w.inkoop, w.verkoop, w.btw, nu());
    zetFoto(id, v.foto);
    zetMeta("volgnr", (Number(meta("volgnr")) || 1) + 1);
    let mutatie = null;
    if(aantal > 0){
      mutatie = schrijfMutatie({ artikelId: id, sku: w.sku, naam: w.naam, type: "in",
        aantal, van: 0, naar: aantal, door: tekst(door) || "—", notitie: "Beginvoorraad" });
    }
    bumpVersie();
    return { artikel: artikel(id), mutatie };
  });
}

function wijzigArtikel(id, v){
  return transactie(() => {
    const bestaat = db.prepare("SELECT id FROM artikelen WHERE id = ?").get(id);
    if(!bestaat) throw new Fout("Dit artikel bestaat niet meer — iemand anders heeft het verwijderd.", 404);
    const w = velden(v, true);
    controleer(w, id);
    const lev = bepaalLeverancier(v);
    db.prepare(`UPDATE artikelen SET sku=?, naam=?, barcode=?, magazijn=?, stelling=?, vak=?,
      "min"=?, eenheid=?, leverancier=?, leverancier_id=?, bestelaantal=?, verpakking=?,
      notitie=?, inkoop=?, verkoop=?, btw=? WHERE id=?`)
      .run(w.sku, w.naam, w.barcode, w.magazijn, w.stelling, w.vak, w.min, w.eenheid,
           lev.naam, lev.id, w.bestelaantal, w.verpakking, w.notitie, w.inkoop, w.verkoop, w.btw, id);
    zetFoto(id, v.foto);
    bumpVersie();
    return artikel(id);
  });
}

/* Archiveren: het artikel verdwijnt uit de voorraadlijst, de bestellijst en
   de tellers, maar de historie blijft compleet. Terugzetten kan altijd. */
function zetArchief(ids, aan){
  const lijst = (Array.isArray(ids) ? ids : [ids]).map(tekst).filter(Boolean);
  if(!lijst.length) return { aangepast: 0, artikelen: [] };
  return transactie(() => {
    const st = db.prepare("UPDATE artikelen SET gearchiveerd = ?, gearchiveerd_tijd = ? WHERE id = ?");
    let n = 0;
    for(const id of lijst){
      st.run(aan ? 1 : 0, aan ? nu() : null, id);
      n += db.prepare("SELECT changes() c").get().c;
    }
    bumpVersie();
    return { aangepast: n, artikelen: lijst.map(id => artikel(id)).filter(Boolean) };
  });
}

/* Echt verwijderen mag alleen als er geen historie aan hangt — anders zou de
   historie naar een artikel wijzen dat niemand meer kan opzoeken. Archiveren
   is in alle andere gevallen de bedoelde weg. */
function verwijderArtikelen(ids){
  const lijst = (Array.isArray(ids) ? ids : [ids]).map(tekst).filter(Boolean);
  if(!lijst.length) return 0;
  return transactie(() => {
    const tel = db.prepare("SELECT count(*) n FROM mutaties WHERE artikel_id = ?");
    const naamVan = db.prepare("SELECT naam, sku FROM artikelen WHERE id = ?");
    for(const id of lijst){
      const n = tel.get(id).n;
      if(n > 0){
        const a = naamVan.get(id);
        throw new Fout(
          `${a ? `"${a.naam}" (${a.sku})` : "Dit artikel"} heeft ${n} mutatie${n === 1 ? "" : "s"} in de historie ` +
          `en kan daarom niet verwijderd worden. Archiveer het in plaats daarvan.`, 409);
      }
    }
    const st = db.prepare("DELETE FROM artikelen WHERE id = ?");
    let n = 0;
    for(const id of lijst){ st.run(id); n += db.prepare("SELECT changes() c").get().c; }
    bumpVersie();
    return n;
  });
}

/* ---------------- Leveranciers ----------------
   Vroeger was de leverancier een los tekstveld per artikel. Eén typefout en
   je had er twee. Nu is het een eigen lijst met contactgegevens en levertijd;
   het artikel verwijst ernaar. De naam blijft ook in het artikel staan, zodat
   oude back-ups en CSV-bestanden gewoon blijven werken. */

function rijNaarLeverancier(r){
  return {
    id: r.id, naam: r.naam, contact: r.contact || "", email: r.email || "",
    telefoon: r.telefoon || "", klantnummer: r.klantnummer || "",
    levertijd: Number(r.levertijd) || 0, notitie: r.notitie || "",
    aangemaakt: r.aangemaakt || "",
    artikelen: r.n === undefined ? undefined : Number(r.n) || 0
  };
}

function leveranciers(){
  return db.prepare(
    `SELECT l.*, (SELECT count(*) FROM artikelen a
                  WHERE a.leverancier_id = l.id AND a.gearchiveerd = 0) n
     FROM leveranciers l ORDER BY lower(l.naam)`).all().map(rijNaarLeverancier);
}

function leverancier(id){
  const r = db.prepare("SELECT * FROM leveranciers WHERE id = ?").get(tekst(id));
  return r ? rijNaarLeverancier(r) : null;
}

function leverancierVelden(v, huidigeId){
  const naam = tekstStrikt(v.naam, "naam", "een naam", 80, true);
  const dubbel = db.prepare(
    "SELECT id FROM leveranciers WHERE lower(trim(naam)) = lower(trim(?))").get(naam);
  if(dubbel && dubbel.id !== huidigeId)
    throw new Fout(`${naam} staat al in de lijst met leveranciers.`, 409, "naam");
  const email = tekstStrikt(v.email, "email", "het e-mailadres", 120, false);
  if(email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    throw new Fout("Dat e-mailadres klopt niet — er moet een @ en een punt in staan.", 400, "email");
  return {
    naam,
    contact:     tekstStrikt(v.contact, "contact", "de contactpersoon", 80, false),
    email,
    telefoon:    tekstStrikt(v.telefoon, "telefoon", "het telefoonnummer", 40, false),
    klantnummer: tekstStrikt(v.klantnummer, "klantnummer", "het klantnummer", 40, false),
    levertijd:   geheelStrikt(v.levertijd, "levertijd", "De levertijd"),
    notitie:     tekstStrikt(v.notitie, "notitie", "de notitie", 400, false)
  };
}

function nieuweLeverancier(v){
  return transactie(() => {
    const w = leverancierVelden(v, null);
    const id = uid();
    db.prepare(`INSERT INTO leveranciers(id,naam,contact,email,telefoon,klantnummer,levertijd,notitie,aangemaakt)
                VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(id, w.naam, w.contact, w.email, w.telefoon, w.klantnummer, w.levertijd, w.notitie, nu());
    bumpVersie();
    return leverancier(id);
  });
}

function wijzigLeverancier(id, v){
  return transactie(() => {
    const bestaat = leverancier(id);
    if(!bestaat) throw new Fout("Deze leverancier bestaat niet (meer).", 404);
    const w = leverancierVelden(v, bestaat.id);
    db.prepare(`UPDATE leveranciers SET naam=?, contact=?, email=?, telefoon=?, klantnummer=?,
                levertijd=?, notitie=? WHERE id=?`)
      .run(w.naam, w.contact, w.email, w.telefoon, w.klantnummer, w.levertijd, w.notitie, bestaat.id);
    /* de naam staat ook bij de artikelen, voor de CSV en oude back-ups */
    db.prepare("UPDATE artikelen SET leverancier = ? WHERE leverancier_id = ?").run(w.naam, bestaat.id);
    bumpVersie();
    return leverancier(bestaat.id);
  });
}

/* Verwijderen kan alleen als er geen artikelen aan hangen — anders zou je
   stilletjes de leverancier van een artikel kwijtraken. */
function verwijderLeverancier(id){
  return transactie(() => {
    const l = leverancier(id);
    if(!l) return leveranciers();
    const n = db.prepare("SELECT count(*) n FROM artikelen WHERE leverancier_id = ?").get(l.id).n;
    if(n > 0)
      throw new Fout(`Er ${n === 1 ? "hangt 1 artikel" : `hangen ${n} artikelen`} aan ${l.naam}. ` +
                     `Zet die eerst op een andere leverancier.`, 409);
    db.prepare("DELETE FROM leveranciers WHERE id = ?").run(l.id);
    bumpVersie();
    return leveranciers();
  });
}

/* Welke leverancier hoort bij dit artikel? Een id heeft voorrang; anders
   zoeken we op naam en maken we hem zo nodig aan (CSV-import, oude back-up). */
function bepaalLeverancier(v){
  const id = tekst(v.leverancierId).trim();
  if(id){
    const l = db.prepare("SELECT id, naam FROM leveranciers WHERE id = ?").get(id);
    if(!l) throw new Fout("Die leverancier bestaat niet (meer).", 400, "leverancier");
    return { id: l.id, naam: l.naam };
  }
  const naam = tekst(v.leverancier).trim().replace(/\s+/g, " ");
  if(!naam) return { id: null, naam: "" };
  const bestaand = db.prepare(
    "SELECT id, naam FROM leveranciers WHERE lower(trim(naam)) = lower(trim(?))").get(naam);
  if(bestaand) return { id: bestaand.id, naam: bestaand.naam };
  const nieuw = uid();
  db.prepare("INSERT INTO leveranciers(id,naam,aangemaakt) VALUES(?,?,?)").run(nieuw, naam, nu());
  return { id: nieuw, naam };
}

/* ---------------- Bedrijven (zakelijke klanten) ----------------
   Een bedrijf is een adresboek, net als een leverancier — alleen aan de
   verkoopkant. Bij het afrekenen kies je een bedrijf uit deze lijst; de
   naam/adres/KVK/btw van dat moment gaan als momentopname op de bon mee. */

function rijNaarBedrijf(r){
  return {
    id: r.id, naam: r.naam, contactpersoon: r.contactpersoon || "",
    email: r.email || "", telefoon: r.telefoon || "", adres: r.adres || "",
    kvkNummer: r.kvkNummer || "", btwNummer: r.btwNummer || "", notitie: r.notitie || "",
    aangemaakt: r.aangemaakt || "",
    verkopen: r.n === undefined ? undefined : Number(r.n) || 0
  };
}

function bedrijven(){
  return db.prepare(
    `SELECT b.*, (SELECT count(*) FROM verkopen v WHERE v.bedrijf_id = b.id) n
     FROM bedrijven b ORDER BY lower(b.naam)`).all().map(rijNaarBedrijf);
}

function bedrijf(id){
  const r = db.prepare("SELECT * FROM bedrijven WHERE id = ?").get(tekst(id));
  return r ? rijNaarBedrijf(r) : null;
}

function bedrijfVelden(v, huidigeId){
  const naam = tekstStrikt(v.naam, "naam", "een naam", 80, true);
  const dubbel = db.prepare(
    "SELECT id FROM bedrijven WHERE lower(trim(naam)) = lower(trim(?))").get(naam);
  if(dubbel && dubbel.id !== huidigeId)
    throw new Fout(`${naam} staat al in de lijst met bedrijven.`, 409, "naam");
  const email = tekstStrikt(v.email, "email", "het e-mailadres", 120, false);
  if(email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    throw new Fout("Dat e-mailadres klopt niet — er moet een @ en een punt in staan.", 400, "email");
  return {
    naam,
    contactpersoon: tekstStrikt(v.contactpersoon, "contactpersoon", "de contactpersoon", 80, false),
    email,
    telefoon:  tekstStrikt(v.telefoon, "telefoon", "het telefoonnummer", 40, false),
    adres:     tekstStrikt(v.adres, "adres", "het adres", 200, false),
    kvkNummer: tekstStrikt(v.kvkNummer, "kvkNummer", "het KVK-nummer", 40, false),
    btwNummer: tekstStrikt(v.btwNummer, "btwNummer", "het btw-nummer", 40, false),
    notitie:   tekstStrikt(v.notitie, "notitie", "de notitie", 400, false)
  };
}

function nieuwBedrijf(v){
  return transactie(() => {
    const w = bedrijfVelden(v, null);
    const id = uid();
    db.prepare(`INSERT INTO bedrijven(id,naam,contactpersoon,email,telefoon,adres,kvkNummer,btwNummer,notitie,aangemaakt)
                VALUES(?,?,?,?,?,?,?,?,?,?)`)
      .run(id, w.naam, w.contactpersoon, w.email, w.telefoon, w.adres, w.kvkNummer, w.btwNummer, w.notitie, nu());
    bumpVersie();
    return bedrijf(id);
  });
}

function wijzigBedrijf(id, v){
  return transactie(() => {
    const bestaat = bedrijf(id);
    if(!bestaat) throw new Fout("Dit bedrijf bestaat niet (meer).", 404);
    const w = bedrijfVelden(v, bestaat.id);
    db.prepare(`UPDATE bedrijven SET naam=?, contactpersoon=?, email=?, telefoon=?, adres=?,
                kvkNummer=?, btwNummer=?, notitie=? WHERE id=?`)
      .run(w.naam, w.contactpersoon, w.email, w.telefoon, w.adres, w.kvkNummer, w.btwNummer, w.notitie, bestaat.id);
    bumpVersie();
    return bedrijf(bestaat.id);
  });
}

/* Verwijderen kan alleen als er geen verkopen aan het bedrijf hangen —
   anders zou je stilletjes de koppeling van een factuur kwijtraken. */
function verwijderBedrijf(id){
  return transactie(() => {
    const b = bedrijf(id);
    if(!b) return bedrijven();
    const n = db.prepare("SELECT count(*) n FROM verkopen WHERE bedrijf_id = ?").get(b.id).n;
    if(n > 0)
      throw new Fout(`Er ${n === 1 ? "hangt 1 verkoop" : `hangen ${n} verkopen`} aan ${b.naam}. ` +
                     `Dat bedrijf kan niet meer weg.`, 409);
    db.prepare("DELETE FROM bedrijven WHERE id = ?").run(b.id);
    bumpVersie();
    return bedrijven();
  });
}

/* ---------------- Meerdere artikelen tegelijk ----------------
   Alleen de velden die echt meegestuurd worden veranderen; de rest blijft
   staan. Zo overschrijft "leverancier toewijzen" niet per ongeluk de
   locatie van vijftig artikelen. */
function bulkWijzig(ids, wijziging){
  const lijst = (Array.isArray(ids) ? ids : [ids]).map(tekst).filter(Boolean);
  if(!lijst.length) return { aangepast: 0, artikelen: [] };
  const w = wijziging && typeof wijziging === "object" ? wijziging : {};
  return transactie(() => {
    const zetten = [], waarden = [];
    if(w.magazijn !== undefined || w.stelling !== undefined || w.vak !== undefined){
      zetten.push('magazijn = ?', 'stelling = ?', 'vak = ?');
      waarden.push(tekstStrikt(w.magazijn, "magazijn", "het magazijn", 24, false),
                   tekstStrikt(w.stelling, "stelling", "de stelling", 24, false),
                   tekstStrikt(w.vak, "vak", "het vak", 24, false));
    }
    if(w.min !== undefined){
      zetten.push('"min" = ?');
      waarden.push(geheelStrikt(w.min, "min", "De minimumvoorraad"));
    }
    if(w.bestelaantal !== undefined){
      zetten.push("bestelaantal = ?");
      waarden.push(geheelStrikt(w.bestelaantal, "bestelaantal", "Het bestelaantal"));
    }
    if(w.leverancierId !== undefined || w.leverancier !== undefined){
      const lev = bepaalLeverancier(w);
      zetten.push("leverancier = ?", "leverancier_id = ?");
      waarden.push(lev.naam, lev.id);
    }
    if(!zetten.length) throw new Fout("Er is niets om te wijzigen.", 400);

    const st = db.prepare(`UPDATE artikelen SET ${zetten.join(", ")} WHERE id = ?`);
    let n = 0;
    for(const id of lijst){
      st.run(...waarden, id);
      n += db.prepare("SELECT changes() c").get().c;
    }
    bumpVersie();
    return { aangepast: n, artikelen: lijst.map(id => artikel(id)).filter(Boolean) };
  });
}

/* ---------------- Boeken ---------------- */
/* Het hart van de meergebruikersversie: het nieuwe aantal wordt hier
   uitgerekend, niet in de browser. Boeken twee mensen tegelijk, dan tellen
   beide boekingen mee in plaats van dat de laatste de eerste overschrijft. */

const BOEK_TYPES = ["in","uit","correctie","verplaatsing"];

function boek({ artikelId, type, aantal, verpakkingen, door, notitie, naarLocatie }){
  const t = BOEK_TYPES.includes(type) ? type : "in";

  return transactie(() => {
    const r = db.prepare('SELECT id, sku, naam, aantal, eenheid, gearchiveerd, verpakking, ' +
                         'magazijn, stelling, vak FROM artikelen WHERE id = ?').get(artikelId);
    if(!r) throw new Fout("Dit artikel bestaat niet meer — iemand anders heeft het verwijderd.", 404);
    if(r.gearchiveerd)
      throw new Fout(`"${r.naam}" is gearchiveerd. Zet het artikel eerst weer op actief als je erop wilt boeken.`, 409);

    /* --- verplaatsen: het aantal blijft gelijk, alleen de plek verandert --- */
    if(t === "verplaatsing"){
      const oud = [r.magazijn, r.stelling, r.vak].filter(x => String(x||"").trim() !== "").join("-") || "—";
      const w = naarLocatie && typeof naarLocatie === "object" ? naarLocatie : {};
      const mag  = tekstStrikt(w.magazijn, "magazijn", "het magazijn", 24, false);
      const stel = tekstStrikt(w.stelling, "stelling", "de stelling", 24, false);
      const vak  = tekstStrikt(w.vak, "vak", "het vak", 24, false);
      const nieuw = [mag, stel, vak].filter(x => x !== "").join("-");
      if(!nieuw) throw new Fout("Vul in waar het artikel naartoe gaat.", 400, "magazijn");
      if(nieuw === oud) throw new Fout("Dat is de plek waar het artikel al ligt.", 400, "magazijn");

      db.prepare("UPDATE artikelen SET magazijn = ?, stelling = ?, vak = ? WHERE id = ?")
        .run(mag, stel, vak, artikelId);
      const mutatie = schrijfMutatie({
        artikelId, sku: r.sku, naam: r.naam, type: t,
        aantal: r.aantal, van: r.aantal, naar: r.aantal,
        door: tekst(door) || "—", notitie: tekst(notitie).trim(),
        vanLocatie: oud, naarLocatie: nieuw
      });
      bumpVersie();
      return { artikel: artikel(artikelId), mutatie };
    }

    /* --- in, uit of correctie --- */
    /* Boeken per verpakking: de server rekent het om, zodat er geen twijfel
       over kan bestaan hoeveel stuks er geboekt zijn. */
    let n, uitleg = "";
    const dozen = geheelStrikt(verpakkingen, "verpakkingen", "Het aantal verpakkingen");
    if(dozen > 0){
      if(!r.verpakking)
        throw new Fout(`Bij "${r.naam}" staat niet hoeveel er in een verpakking zit. ` +
                       `Vul dat eerst in bij het artikel.`, 400, "verpakkingen");
      n = dozen * r.verpakking;
      uitleg = `${dozen} verpakking${dozen === 1 ? "" : "en"} van ${r.verpakking}`;
    }else{
      n = geheelStrikt(aantal, "aantal", "Het aantal");
    }
    if(t !== "correctie" && n === 0)
      throw new Fout("Het aantal moet groter dan 0 zijn.", 400, "aantal");

    const van = r.aantal;
    if(t === "uit" && n > van)
      throw new Fout(`Er liggen maar ${van} ${r.eenheid || "stuks"} van dit artikel. ` +
                     `Gebruik een correctie als de telling niet klopt.`, 409);

    const naar = t === "in" ? van + n : t === "uit" ? van - n : n;
    db.prepare("UPDATE artikelen SET aantal = ? WHERE id = ?").run(naar, artikelId);

    const eigen = tekst(notitie).trim();
    const mutatie = schrijfMutatie({
      artikelId, sku: r.sku, naam: r.naam, type: t,
      aantal: t === "correctie" ? Math.abs(naar - van) : n,
      van, naar, door: tekst(door) || "—",
      notitie: uitleg ? (eigen ? `${uitleg} — ${eigen}` : uitleg) : eigen
    });
    bumpVersie();
    return { artikel: artikel(artikelId), mutatie };
  });
}

/* Eén stuk erbij of eraf, zonder formulier. Zelfde weg, dus ook veilig. */
function boekEen(artikelId, type, door){
  return boek({ artikelId, type, aantal: 1, door, notitie: "Snel geboekt" });
}

/* ---------------- Besteld-tag ---------------- */

function zetBesteld(id, aan, gegevens){
  return transactie(() => {
    const r = db.prepare("SELECT id FROM artikelen WHERE id = ?").get(id);
    if(!r) throw new Fout("Dit artikel bestaat niet meer.", 404);
    if(aan){
      db.prepare("UPDATE artikelen SET besteld_tijd=?, besteld_door=?, besteld_notitie=? WHERE id=?")
        .run(nu(), tekst(gegevens && gegevens.door) || "—", tekst(gegevens && gegevens.notitie).trim(), id);
    }else{
      db.prepare("UPDATE artikelen SET besteld_tijd=NULL, besteld_door=NULL, besteld_notitie=NULL WHERE id=?")
        .run(id);
    }
    bumpVersie();
    return artikel(id);
  });
}

/* ---------------- Mutaties ---------------- */

/* Elke mutatie krijgt een oplopend nummer. Daar verwijst het scherm naar
   ("terugdraaiing van mutatie #123"); het interne id is te lang om voor te
   lezen of op te schrijven. */
function volgendMutatieNr(){
  const n = (Number(meta("mutnr")) || 0) + 1;
  zetMeta("mutnr", n);
  return n;
}

function schrijfMutatie(m){
  const rij = {
    id: uid(), nr: m.nr || volgendMutatieNr(),
    artikelId: m.artikelId || null, sku: tekst(m.sku), naam: tekst(m.naam),
    type: m.type, aantal: geheel(m.aantal), van: geheel(m.van), naar: geheel(m.naar),
    door: tekst(m.door) || "—", notitie: tekst(m.notitie), tijd: m.tijd || nu(),
    terugdraaiingVan: m.terugdraaiingVan || null,
    vanLocatie: m.vanLocatie || null, naarLocatie: m.naarLocatie || null
  };
  db.prepare("INSERT INTO mutaties(id,nr,artikel_id,sku,naam,type,aantal,van,naar,door,notitie,tijd," +
             "terugdraaiing_van,van_locatie,naar_locatie) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(rij.id, rij.nr, rij.artikelId, rij.sku, rij.naam, rij.type, rij.aantal,
         rij.van, rij.naar, rij.door, rij.notitie, rij.tijd, rij.terugdraaiingVan,
         rij.vanLocatie, rij.naarLocatie);
  return rij;
}

function rijNaarMutatie(r){
  return { id: r.id, nr: r.nr, artikelId: r.artikel_id, sku: r.sku, naam: r.naam, type: r.type,
           aantal: r.aantal, van: r.van, naar: r.naar, door: r.door,
           notitie: r.notitie, tijd: r.tijd,
           terugdraaiingVan: r.terugdraaiing_van || null,
           teruggedraaidDoor: r.teruggedraaid_door || null,
           vanLocatie: r.van_locatie || "", naarLocatie: r.naar_locatie || "" };
}

function mutaties(limiet, offset){
  const l = Math.min(Math.max(geheel(limiet) || MUT_VENSTER, 1), 100000);
  const o = Math.max(0, geheel(offset));
  return db.prepare("SELECT * FROM mutaties ORDER BY tijd DESC, rowid DESC LIMIT ? OFFSET ?")
           .all(l, o).map(rijNaarMutatie);
}
/* Alleen de mutaties van één artikel — voor het detailscherm. */
function mutatiesVanArtikel(artikelId, limiet){
  const l = Math.min(Math.max(geheel(limiet) || 12, 1), 1000);
  return {
    mutaties: db.prepare("SELECT * FROM mutaties WHERE artikel_id = ? ORDER BY tijd DESC, rowid DESC LIMIT ?")
                .all(artikelId, l).map(rijNaarMutatie),
    totaal: db.prepare("SELECT count(*) n FROM mutaties WHERE artikel_id = ?").get(artikelId).n
  };
}

/* Zoeken, filteren en sorteren in de historie doet de database, niet de
   browser. Het scherm heeft maar een venster van de laatste mutaties in het
   geheugen; bij tienduizenden regels zou zoeken daarin een half antwoord
   geven. Zo klopt de teller "x van y" ook echt. */
const MUT_SORTEER = {
  tijd: "tijd", nr: "nr", sku: "lower(sku)", naam: "lower(naam)",
  type: "type", door: "lower(trim(door))", delta: "(naar - van)"
};

function zoekMutaties({ zoek, type, door, sorteer, aflopend, limiet, offset } = {}){
  const waar = [], waarden = [];
  if(BOEK_TYPES.includes(type)){ waar.push("type = ?"); waarden.push(type); }
  const wie = tekst(door).trim();
  if(wie){ waar.push("trim(door) = ?"); waarden.push(wie); }
  const q = tekst(zoek).trim();
  if(q){
    /* % en _ betekenen iets in LIKE; iemand die naar "50%" zoekt bedoelt dat
       letterlijk. */
    const p = "%" + q.replace(/[\\%_]/g, m => "\\" + m) + "%";
    waar.push("(sku LIKE ? ESCAPE '\\' OR naam LIKE ? ESCAPE '\\' OR door LIKE ? ESCAPE '\\' " +
              "OR notitie LIKE ? ESCAPE '\\')");
    waarden.push(p, p, p, p);
  }
  const where = waar.length ? "WHERE " + waar.join(" AND ") : "";
  const kolom = MUT_SORTEER[sorteer] || MUT_SORTEER.tijd;
  const richting = aflopend === false ? "ASC" : "DESC";
  const l = Math.min(Math.max(geheel(limiet) || 400, 1), 100000);
  const o = Math.max(0, geheel(offset));
  const rijen = db.prepare(
    `SELECT * FROM mutaties ${where} ORDER BY ${kolom} ${richting}, rowid ${richting} LIMIT ? OFFSET ?`
  ).all(...waarden, l, o).map(rijNaarMutatie);
  const gefilterd = db.prepare(`SELECT count(*) n FROM mutaties ${where}`).get(...waarden).n;
  return { mutaties: rijen, gefilterd, totaal: mutatiesTotaal() };
}

function mutatiesTotaal(){
  return db.prepare("SELECT count(*) n FROM mutaties").get().n;
}

/* ---------------- Terugdraaien ----------------
   Een regel uit de historie halen kan niet meer: dan klopt het logboek niet
   meer met de voorraad. In plaats daarvan komt er een tegengestelde regel
   bij. Allebei blijven ze staan en ze verwijzen naar elkaar. */

function mutatie(id){
  const r = db.prepare("SELECT * FROM mutaties WHERE id = ?").get(tekst(id));
  return r ? rijNaarMutatie(r) : null;
}

function draaiTerug(id, { door, notitie } = {}){
  return transactie(() => {
    const r = db.prepare("SELECT * FROM mutaties WHERE id = ?").get(tekst(id));
    if(!r) throw new Fout("Deze mutatie bestaat niet (meer).", 404);
    if(r.teruggedraaid_door) throw new Fout("Deze mutatie is al teruggedraaid.", 409);
    if(r.terugdraaiing_van)  throw new Fout("Dit is zelf een terugdraaiing; die kun je niet nog eens terugdraaien.", 409);
    if(!r.artikel_id) throw new Fout("Deze regel hoort niet bij een artikel en kan niet teruggedraaid worden.", 409);

    const a = db.prepare('SELECT id, sku, naam, aantal, eenheid, gearchiveerd FROM artikelen WHERE id = ?')
                .get(r.artikel_id);
    if(!a) throw new Fout("Het artikel van deze mutatie bestaat niet meer.", 404);
    if(a.gearchiveerd)
      throw new Fout(`"${a.naam}" is gearchiveerd. Zet het artikel eerst weer op actief.`, 409);

    /* Een verplaatsing draaien we terug door het artikel terug te leggen. */
    if(r.type === "verplaatsing"){
      const terug = tekst(r.van_locatie);
      const delen = terug === "—" ? ["","",""] : terug.split("-");
      db.prepare("UPDATE artikelen SET magazijn = ?, stelling = ?, vak = ? WHERE id = ?")
        .run(delen[0] || "", delen[1] || "", delen[2] || "", a.id);
      const redenV = tekst(notitie).trim();
      const nieuwV = schrijfMutatie({
        artikelId: a.id, sku: a.sku, naam: a.naam, type: "verplaatsing",
        aantal: a.aantal, van: a.aantal, naar: a.aantal,
        door: tekst(door) || "—",
        notitie: `Terugdraaiing van mutatie #${r.nr}` + (redenV ? ` — ${redenV}` : ""),
        terugdraaiingVan: r.id,
        vanLocatie: tekst(r.naar_locatie), naarLocatie: terug
      });
      db.prepare("UPDATE mutaties SET teruggedraaid_door = ? WHERE id = ?").run(nieuwV.id, r.id);
      bumpVersie();
      return { artikel: artikel(a.id), mutatie: nieuwV, origineel: mutatie(r.id) };
    }

    /* We halen precies het verschil van de oorspronkelijke boeking er weer af
       (of tellen het erbij op). Zijn er daarna nog boekingen geweest, dan
       blijven die gewoon meetellen — alleen deze ene wordt ongedaan gemaakt. */
    const verschil = r.naar - r.van;
    const van = a.aantal;
    const naar = van - verschil;
    if(naar < 0)
      throw new Fout(
        `Terugdraaien kan niet: er liggen nu ${van} ${a.eenheid || "stuks"}, en dan zou de voorraad ` +
        `op ${naar} uitkomen. Boek eerst bij, of maak een correctie.`, 409);

    db.prepare("UPDATE artikelen SET aantal = ? WHERE id = ?").run(naar, a.id);

    const reden = tekst(notitie).trim();
    const nieuw = schrijfMutatie({
      artikelId: a.id, sku: a.sku, naam: a.naam, type: "correctie",
      aantal: Math.abs(naar - van), van, naar,
      door: tekst(door) || "—",
      notitie: `Terugdraaiing van mutatie #${r.nr}` + (reden ? ` — ${reden}` : ""),
      terugdraaiingVan: r.id
    });
    db.prepare("UPDATE mutaties SET teruggedraaid_door = ? WHERE id = ?").run(nieuw.id, r.id);
    bumpVersie();
    return { artikel: artikel(a.id), mutatie: nieuw, origineel: mutatie(r.id) };
  });
}

/* Hoeveel gaat er per dag van elk artikel af? Eén vraag aan de database voor
   alle artikelen tegelijk, gemeten over de laatste 90 dagen. Daarmee kan het
   scherm laten zien hoeveel dagen je nog vooruit kunt. */
function verbruikPerDag(dagen){
  const d = Math.min(Math.max(geheel(dagen) || 90, 7), 730);
  const grens = new Date(Date.now() - d * 24 * 3600 * 1000).toISOString();
  const uit = {};
  db.prepare(
    "SELECT artikel_id, sum(van - naar) weg FROM mutaties " +
    "WHERE type = 'uit' AND artikel_id IS NOT NULL AND tijd >= ? GROUP BY artikel_id")
    .all(grens).forEach(r => {
      if(r.weg > 0) uit[r.artikel_id] = Math.round((r.weg / d) * 1000) / 1000;
    });
  return uit;
}

/* ---------------- Bestellijst ----------------
   Wat staat er onder of op het minimum? Dezelfde berekening als op het
   scherm, maar dan op de server — zodat een dagelijks bestand en een vaste
   link precies hetzelfde laten zien. */
function bestellijst(){
  const arts = artikelen().filter(a => !a.gearchiveerd);
  const levs = new Map(leveranciers().map(l => [l.id, l]));
  const perDag = verbruikPerDag(90);
  return arts
    .filter(a => {
      const n = Number(a.aantal) || 0, m = Number(a.min) || 0;
      return n <= 0 || (m > 0 && n <= m);
    })
    .map(a => {
      const tekort = Math.max(0, (Number(a.min) || 0) - (Number(a.aantal) || 0));
      const l = a.leverancierId ? levs.get(a.leverancierId) : null;
      const levertijd = l && l.levertijd ? Number(l.levertijd) : 0;
      const dag = perDag[a.id] || 0;

      /* Het advies houdt rekening met de levertijd: wat er wéggaat terwijl je
         op de levering wacht, plus de helft als speling. Zonder ingevulde
         levertijd rekenen we met twee weken. Zit er een verpakkingsgrootte op
         het artikel, dan ronden we af op hele verpakkingen.
         Dezelfde berekening staat in Stakkx.html (bestelAdvies), zodat het
         scherm, de vaste link en het dagelijkse bestand gelijk lopen. */
      const overbruggen = dag > 0 ? Math.ceil(dag * (levertijd || 14) * 1.5) : 0;
      let bestellen = Math.max(Number(a.bestelaantal) || 0, tekort + overbruggen,
                               a.aantal <= 0 ? 1 : 0);
      const doos = Number(a.verpakking) || 0;
      if(doos > 1 && bestellen > 0) bestellen = Math.ceil(bestellen / doos) * doos;

      /* Hoeveel dagen kun je nog vooruit, en haal je de levertijd? */
      const dagenVoorraad = dag > 0 ? Math.floor((Number(a.aantal) || 0) / dag) : null;
      const dringend = a.aantal <= 0 ||
        (dagenVoorraad !== null && dagenVoorraad < (levertijd || 14));
      return {
        sku: a.sku, naam: a.naam, locatie: [a.magazijn, a.stelling, a.vak].filter(Boolean).join("-"),
        aantal: a.aantal, min: a.min, eenheid: a.eenheid, bestellen,
        tekort, overbruggen, verpakking: doos,
        leverancier: l ? l.naam : (a.leverancier || ""),
        klantnummer: l ? l.klantnummer : "",
        levertijd,
        perDag: dag,
        dagenVoorraad,
        dringend,
        besteld: !!a.besteld,
        status: a.aantal <= 0 ? "niet op voorraad" : "laag"
      };
    })
    .sort((x, y) => (x.besteld ? 1 : 0) - (y.besteld ? 1 : 0)
                 || (y.dringend ? 1 : 0) - (x.dringend ? 1 : 0)
                 || x.leverancier.localeCompare(y.leverancier, "nl")
                 || x.naam.localeCompare(y.naam, "nl"));
}

/* ---------------- Cijfers over tijd ----------------
   De historie vertelt hoe de voorraad zich ontwikkeld heeft. We rekenen van
   nu terug: neem de stand van vandaag en draai de mutaties één voor één
   terug, dan weet je de stand op elke dag daarvoor.

   Let op: we rekenen met de inkoopprijs zoals die NU is. Oude prijzen worden
   niet bewaard, dus dit laat zien hoe de hoeveelheid zich ontwikkelde,
   gewaardeerd tegen de prijs van vandaag. */

function dagSleutel(iso){ return String(iso).slice(0, 10); }

function waardeVerloop(maanden){
  const m = Math.min(Math.max(geheel(maanden) || 6, 1), 24);
  const nuMs = Date.now();
  const startMs = nuMs - m * 30.44 * 24 * 3600 * 1000;

  const arts = db.prepare('SELECT id, aantal, inkoop FROM artikelen').all();
  const prijs = new Map();
  let totaal = 0, stuks = 0;
  for(const a of arts){
    const p = Number(a.inkoop) || 0;
    prijs.set(a.id, p);
    totaal += p * a.aantal;
    stuks  += a.aantal;
  }

  /* Mutaties van nieuw naar oud. Een verplaatsing verandert het aantal niet,
     dus die valt vanzelf weg (van en naar zijn gelijk). */
  const muts = db.prepare(
    "SELECT artikel_id, van, naar, tijd FROM mutaties WHERE artikel_id IS NOT NULL " +
    "AND tijd >= ? ORDER BY tijd DESC, rowid DESC").all(new Date(startMs).toISOString());

  const dagen = Math.ceil((nuMs - startMs) / (24 * 3600 * 1000));
  const stap = Math.max(1, Math.ceil(dagen / 90));      // hoogstens ~90 punten
  const punten = [];
  let i = 0;
  for(let d = 0; d <= dagen; d += stap){
    const eind = new Date(nuMs - d * 24 * 3600 * 1000);
    eind.setHours(23, 59, 59, 999);
    const grens = eind.toISOString();
    while(i < muts.length && muts[i].tijd > grens){
      const p = prijs.get(muts[i].artikel_id);
      const verschil = muts[i].naar - muts[i].van;
      if(p !== undefined) totaal -= p * verschil;
      stuks -= verschil;
      i++;
    }
    punten.push({ dag: dagSleutel(eind.toISOString()), waarde: Math.round(totaal * 100) / 100, stuks });
  }
  punten.reverse();
  return { maanden: m, punten };
}

/* Verbruik van één artikel: hoeveel er per week (of per maand) is uitgeboekt,
   plus het gemiddelde per dag. Daarmee kan de app een minimumvoorraad
   voorstellen die op je eigen cijfers gebaseerd is. */
function verbruik(artikelId, maanden){
  const m = Math.min(Math.max(geheel(maanden) || 6, 1), 24);
  const start = new Date(Date.now() - m * 30.44 * 24 * 3600 * 1000);
  const a = db.prepare('SELECT id, aangemaakt, "min", eenheid, leverancier_id FROM artikelen WHERE id = ?')
              .get(tekst(artikelId));
  if(!a) throw new Fout("Dit artikel bestaat niet (meer).", 404);

  const rijen = db.prepare(
    "SELECT tijd, van, naar FROM mutaties WHERE artikel_id = ? AND type = 'uit' AND tijd >= ? ORDER BY tijd")
    .all(a.id, start.toISOString());

  /* Per week als het over een half jaar of minder gaat, anders per maand:
     anders staan er te veel staafjes in de grafiek. */
  const perMaand = m > 6;
  const bakken = new Map();
  const bakVan = iso => {
    const d = new Date(iso);
    if(perMaand) return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}`;
    const maandag = new Date(d);
    maandag.setDate(d.getDate() - ((d.getDay() + 6) % 7));
    return dagSleutel(maandag.toISOString());
  };
  /* lege perioden krijgen ook een balkje, anders lijkt de grafiek te liegen */
  const nu2 = new Date();
  for(let t = new Date(start); t <= nu2; ){
    bakken.set(bakVan(t.toISOString()), 0);
    if(perMaand) t.setMonth(t.getMonth() + 1); else t.setDate(t.getDate() + 7);
  }
  bakken.set(bakVan(nu2.toISOString()), bakken.get(bakVan(nu2.toISOString())) || 0);

  let totaalUit = 0;
  for(const r of rijen){
    const n = Math.max(0, r.van - r.naar);
    totaalUit += n;
    const k = bakVan(r.tijd);
    bakken.set(k, (bakken.get(k) || 0) + n);
  }

  /* Gemiddelde per dag over de periode dat er iets te meten valt: vanaf het
     moment dat het artikel bestond of zijn eerste mutatie kreeg — wat het
     vroegst is — maar nooit verder terug dan de gekozen periode. */
  const eerste = db.prepare("SELECT min(tijd) t FROM mutaties WHERE artikel_id = ?").get(a.id).t;
  const kandidaten = [a.aangemaakt, eerste].filter(Boolean).map(t => new Date(t).getTime());
  const vroegst = kandidaten.length ? Math.min(...kandidaten) : Date.now();
  const begonnen = Math.max(vroegst, start.getTime());
  const dagen = Math.max(1, Math.round((Date.now() - begonnen) / (24 * 3600 * 1000)));
  const perDag = totaalUit / dagen;

  const lev = a.leverancier_id
    ? db.prepare("SELECT naam, levertijd FROM leveranciers WHERE id = ?").get(a.leverancier_id)
    : null;
  const levertijd = lev && lev.levertijd ? Number(lev.levertijd) : 0;

  /* Voorstel: wat gaat er weg in de levertijd, plus de helft als speling.
     Zonder levertijd rekenen we met twee weken. */
  const dagenVooruit = levertijd || 14;
  const voorstel = perDag > 0 ? Math.max(1, Math.ceil(perDag * dagenVooruit * 1.5)) : 0;

  return {
    artikelId: a.id,
    maanden: m,
    perPeriode: [...bakken.entries()].sort((x,y) => x[0].localeCompare(y[0]))
      .map(([periode, aantal]) => ({ periode, aantal })),
    perMaand,
    totaalUit,
    dagen,
    perDag: Math.round(perDag * 100) / 100,
    perWeek: Math.round(perDag * 7 * 10) / 10,
    levertijd,
    leverancier: lev ? lev.naam : "",
    huidigMinimum: a.min,
    voorstel,
    eenheid: a.eenheid || "stuks"
  };
}

/* ---------------- Kassa ----------------
   Een verkoop is één bon met één of meer regels. Wat er verkocht wordt gaat
   in dezelfde beweging van de voorraad af: elke bonregel schrijft een gewone
   uitboeking in de historie, met het bonnummer in de notitie. Zo blijft er
   één waarheid over de voorraad, en kun je in de historie zien waar iets
   gebleven is zonder de kassa erbij te pakken.

   Drie keuzes die het gedrag verklaren:

   - **De prijzen komen van de server**, uit het artikel, en niet uit het
     scherm. Een kassa waar de verkoper het bedrag mag intypen is geen kassa.
     Staat er geen verkoopprijs bij een artikel, dan gaat de bon niet door en
     zegt de melding welk artikel het is.
   - **De prijzen worden op de bon bewaard.** Verandert de verkoopprijs
     morgen, dan blijft de bon van vandaag kloppen.
   - **Weggooien bestaat niet, ook hier niet.** Een verkoop terugdraaien maakt
     een retourbon die de spullen weer inboekt; beide bonnen blijven staan. */

const BETAALWIJZEN = ["contant", "pin", "op_rekening"];

function betaalwijzeVan(v){
  const s = tekst(v).trim().toLowerCase();
  return BETAALWIJZEN.includes(s) ? s : "contant";
}

/* Op de kassa wordt in hele centen gerekend, niet in kommagetallen. Een
   computer kent 9,075 namelijk als 9,07499999…, en dan wordt van 3 × € 2,50
   met 21% btw ineens € 9,07 in plaats van € 9,08. Alle tussenstappen zijn
   daarom hele getallen; pas op het eind gaat er een komma in.

   Afronden op de helft gaat altijd van nul af, zodat een retourbon van
   −€ 9,075 op hetzelfde bedrag uitkomt als de verkoop van € 9,075 waar hij
   bij hoort. Math.round() maakt daar −9,07 tegenover 9,08 van. */
function rondAf(x){
  const n = Number(x) || 0;
  return n < 0 ? -Math.round(-n) : Math.round(n);
}
const naarCent = n => rondAf((Number(n) || 0) * 100);
const uitCent  = c => rondAf(c) / 100;
/* Een bedrag afronden op centen — voor waarden die uit de database komen. */
const cent = n => uitCent(naarCent(n));

function volgendVerkoopNr(){
  const n = (Number(meta("verkoopnr")) || 0) + 1;
  zetMeta("verkoopnr", n);
  return n;
}

function rijNaarBonregel(r){
  return { id: r.id, artikelId: r.artikel_id, sku: r.sku, naam: r.naam,
           aantal: r.aantal, eenheid: r.eenheid, prijs: r.prijs, btw: r.btw,
           regel: r.regel };
}

function rijNaarVerkoop(r, regels){
  return {
    id: r.id, nr: r.nr, tijd: r.tijd, door: r.door, betaalwijze: r.betaalwijze,
    subtotaal: r.subtotaal, btw: r.btw, korting: r.korting, totaal: r.totaal,
    gegeven: r.gegeven, wisselgeld: r.wisselgeld,
    klant: r.klant, notitie: r.notitie,
    soort: r.soort || "verkoop",
    retourVan: r.retour_van || null,
    geretourneerd: !!r.geretourneerd,
    bedrijfId: r.bedrijf_id || null,
    bedrijfNaam: r.bedrijf_naam || "",
    bedrijfAdres: r.bedrijf_adres || "",
    bedrijfKvk: r.bedrijf_kvk || "",
    bedrijfBtw: r.bedrijf_btw || "",
    betaald: r.betaald === undefined || r.betaald === null ? true : !!r.betaald,
    betaaldTijd: r.betaald_tijd || null,
    betaaldDoor: r.betaald_door || null,
    regels: regels || []
  };
}

/* De bonregels bij een reeks bonnen in één vraag ophalen, in plaats van per
   bon opnieuw. Bij een drukke dag scheelt dat honderden vragen.

   Wel per 500 tegelijk: SQLite laat maar een beperkt aantal vraagtekens in
   één opdracht toe, en een back-up haalt alle bonnen op — dat kunnen er
   tienduizenden zijn. */
function regelsBij(ids){
  const kaart = new Map();
  for(let i = 0; i < ids.length; i += 500){
    const deel = ids.slice(i, i + 500);
    const gaten = deel.map(() => "?").join(",");
    db.prepare(`SELECT * FROM verkoopregels WHERE verkoop_id IN (${gaten}) ORDER BY rowid`)
      .all(...deel)
      .forEach(r => {
        if(!kaart.has(r.verkoop_id)) kaart.set(r.verkoop_id, []);
        kaart.get(r.verkoop_id).push(rijNaarBonregel(r));
      });
  }
  return kaart;
}

/* van en tot zijn tijdstippen (ISO). Het scherm rekent de gekozen dag om naar
   middernacht hier en middernacht morgen, zodat een bon van 00:30 op de juiste
   dag valt ook al staat hij in de database in UTC. */
function verkoopVoorwaarden(van, tot){
  const waar = [], waarden = [];
  if(van){ waar.push("v.tijd >= ?"); waarden.push(tekst(van)); }
  if(tot){ waar.push("v.tijd < ?");  waarden.push(tekst(tot)); }
  return { waar: waar.length ? "WHERE " + waar.join(" AND ") : "", waarden };
}

function verkopen({ van, tot, limiet, openstaand } = {}){
  const l = Math.min(Math.max(geheel(limiet) || 500, 1), 100000);
  /* Een onbetaalde factuur van vorige week hoort niet te verdwijnen zodra je
     "vandaag" kiest — dus negeert deze weergave de datumgrenzen bewust. */
  const { waar, waarden } = openstaand
    ? { waar: "WHERE v.betaalwijze = 'op_rekening' AND v.betaald = 0", waarden: [] }
    : verkoopVoorwaarden(van, tot);
  const rijen = db.prepare(
    `SELECT v.*, EXISTS(SELECT 1 FROM verkopen r WHERE r.retour_van = v.id) geretourneerd
     FROM verkopen v ${waar} ORDER BY v.tijd DESC, v.rowid DESC LIMIT ?`).all(...waarden, l);
  const kaart = regelsBij(rijen.map(r => r.id));
  return rijen.map(r => rijNaarVerkoop(r, kaart.get(r.id) || []));
}

function verkoop(id){
  const r = db.prepare(
    `SELECT v.*, EXISTS(SELECT 1 FROM verkopen x WHERE x.retour_van = v.id) geretourneerd
     FROM verkopen v WHERE v.id = ?`).get(tekst(id));
  if(!r) return null;
  return rijNaarVerkoop(r, regelsBij([r.id]).get(r.id) || []);
}

/* De cijfers van een dag (of een andere periode). Bewust een eigen vraag en
   niet optellen in het scherm: de lijst is afgekapt, deze telling niet. */
function verkoopTotalen({ van, tot } = {}){
  const { waar, waarden } = verkoopVoorwaarden(van, tot);
  const t = db.prepare(
    `SELECT count(*) bonnen,
            coalesce(sum(v.totaal),0) omzet,
            coalesce(sum(v.btw),0) btw,
            coalesce(sum(v.korting),0) korting,
            coalesce(sum(CASE WHEN v.betaalwijze = 'contant' THEN v.totaal ELSE 0 END),0) contant,
            coalesce(sum(CASE WHEN v.betaalwijze = 'pin'     THEN v.totaal ELSE 0 END),0) pin,
            coalesce(sum(CASE WHEN v.betaalwijze = 'op_rekening' THEN v.totaal ELSE 0 END),0) opRekening,
            coalesce(sum(CASE WHEN v.betaalwijze = 'op_rekening' AND v.betaald = 0 THEN v.totaal ELSE 0 END),0) openstaand,
            coalesce(sum(CASE WHEN v.soort = 'retour' THEN 1 ELSE 0 END),0) retouren
     FROM verkopen v ${waar}`).get(...waarden);
  const a = db.prepare(
    `SELECT coalesce(sum(g.aantal),0) stuks FROM verkoopregels g
     JOIN verkopen v ON v.id = g.verkoop_id ${waar}`).get(...waarden);
  return {
    bonnen: t.bonnen, retouren: t.retouren,
    omzet: cent(t.omzet), btw: cent(t.btw), korting: cent(t.korting),
    contant: cent(t.contant), pin: cent(t.pin),
    opRekening: cent(t.opRekening), openstaand: cent(t.openstaand),
    stuks: a.stuks
  };
}

/* Een bonregel boeken. Draait binnen de transactie van de bon: alle regels
   samen lukken, of er verandert niets. Daarom niet via boek() — die opent
   zijn eigen transactie. */
function boekVoorBon(artikelRij, type, aantal, door, notitie){
  const van = artikelRij.aantal;
  const naar = type === "uit" ? van - aantal : van + aantal;
  db.prepare("UPDATE artikelen SET aantal = ? WHERE id = ?").run(naar, artikelRij.id);
  return schrijfMutatie({
    artikelId: artikelRij.id, sku: artikelRij.sku, naam: artikelRij.naam,
    type, aantal, van, naar, door: tekst(door) || "—", notitie
  });
}

/* Een korting geldt over de hele bon, inclusief btw. De btw schuift
   evenredig mee: geef je 10% korting, dan draag je ook over 10% minder af.
   Alles in centen; het antwoord komt er als bedragen uit. */
function verdeelKorting(brutoInclCent, brutoBtwCent, korting){
  const k = Math.min(Math.max(naarCent(korting), 0), brutoInclCent);
  const totaal = brutoInclCent - k;
  const btw = brutoInclCent > 0 ? rondAf(brutoBtwCent * totaal / brutoInclCent) : 0;
  return {
    korting: uitCent(k), totaal: uitCent(totaal),
    btw: uitCent(btw), subtotaal: uitCent(totaal - btw)
  };
}

function nieuweVerkoop({ regels, betaalwijze, korting, gegeven, klant, bedrijfId, notitie, door } = {}){
  const lijst = Array.isArray(regels) ? regels : [];
  if(!lijst.length) throw new Fout("Er staat niets op de bon.", 400);
  if(lijst.length > 300) throw new Fout("Een bon kan hoogstens 300 regels hebben.", 400);
  const wijze = betaalwijzeVan(betaalwijze);
  const kortingIn = bedragStrikt(korting, "korting", "De korting") || 0;
  const gegevenIn = bedragStrikt(gegeven, "gegeven", "Het ontvangen bedrag");
  const wieKlant = tekstStrikt(klant, "klant", "de klant", 80, false);
  const wat = tekstStrikt(notitie, "notitie", "de notitie", 300, false);

  /* Een bedrijf is optioneel bij contant/pin (dan komt er gewoon een nette
     factuur met de bedrijfsnaam erop), maar verplicht bij "op rekening" —
     zonder bedrijf is er niemand om later voor te betalen. */
  const bedrijfIdIn = tekst(bedrijfId).trim();
  let bedrijfGekozen = null;
  if(bedrijfIdIn){
    bedrijfGekozen = bedrijf(bedrijfIdIn);
    if(!bedrijfGekozen) throw new Fout("Dat bedrijf bestaat niet (meer).", 400, "bedrijf");
  }
  if(wijze === "op_rekening" && !bedrijfGekozen)
    throw new Fout("Op rekening kopen kan alleen met een bedrijf gekoppeld aan de bon.", 400, "bedrijf");

  return transactie(() => {
    /* Eerst alles narekenen en pas daarna wegschrijven: struikelt regel vier,
       dan zijn de eerste drie ook niet afgeboekt. */
    const klaar = [];
    const geteld = new Map();          // hetzelfde artikel mag meerdere regels hebben
    let brutoExclCent = 0, brutoBtwCent = 0;
    for(const r of lijst){
      const a = db.prepare(
        "SELECT id, sku, naam, aantal, eenheid, verkoop, btw, gearchiveerd FROM artikelen WHERE id = ?")
        .get(tekst(r && r.artikelId));
      if(!a) throw new Fout("Een artikel op de bon bestaat niet meer — haal die regel weg.", 404);
      if(a.gearchiveerd)
        throw new Fout(`"${a.naam}" is gearchiveerd en kan niet verkocht worden.`, 409);

      const n = geheelStrikt(r.aantal, "aantal", "Het aantal");
      if(n <= 0) throw new Fout(`Het aantal bij "${a.naam}" moet groter dan 0 zijn.`, 400, "aantal");

      const al = geteld.get(a.id) || 0;
      if(al + n > a.aantal)
        throw new Fout(`Er ${a.aantal === 1 ? "ligt" : "liggen"} maar ${a.aantal} ` +
                       `${a.eenheid || "stuks"} van "${a.naam}". Boek eerst in, of pas het aantal aan.`, 409);
      geteld.set(a.id, al + n);

      const prijs = Number(a.verkoop);
      if(!Number.isFinite(prijs) || prijs <= 0)
        throw new Fout(`Bij "${a.naam}" staat geen verkoopprijs. Vul die eerst in bij het artikel.`, 400);

      const tarief = btwVan(a.btw);
      const regelCent = naarCent(prijs) * n;
      brutoExclCent += regelCent;
      brutoBtwCent  += rondAf(regelCent * tarief / 100);
      klaar.push({ a, n, prijs: uitCent(naarCent(prijs)), tarief, regelExcl: uitCent(regelCent) });
    }

    const bedragen = verdeelKorting(brutoExclCent + brutoBtwCent, brutoBtwCent, kortingIn);
    if(wijze === "contant" && gegevenIn !== null && gegevenIn < bedragen.totaal)
      throw new Fout("Er is minder ontvangen dan het bonbedrag.", 400, "gegeven");
    const wissel = wijze === "contant" && gegevenIn !== null
      ? cent(gegevenIn - bedragen.totaal) : null;

    const id = uid(), nr = volgendVerkoopNr(), tijd = nu();
    const wie = tekst(door) || "—";
    /* Zonder eigen "klant"-tekst gebruiken we de bedrijfsnaam — zo blijft het
       veld ingevuld voor wie er nog naar kijkt zonder de bedrijfskoppeling
       te kennen (CSV, oude schermen). */
    const klantVeld = wieKlant || (bedrijfGekozen ? bedrijfGekozen.naam : "");
    const betaaldNu = wijze === "op_rekening" ? 0 : 1;
    db.prepare(`INSERT INTO verkopen
      (id,nr,tijd,door,betaalwijze,subtotaal,btw,korting,totaal,gegeven,wisselgeld,klant,notitie,soort,retour_van,
       bedrijf_id,bedrijf_naam,bedrijf_adres,bedrijf_kvk,bedrijf_btw,betaald,betaald_tijd,betaald_door)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,'verkoop',NULL,?,?,?,?,?,?,?,?)`)
      .run(id, nr, tijd, wie, wijze, bedragen.subtotaal, bedragen.btw, bedragen.korting,
           bedragen.totaal, wijze === "contant" ? gegevenIn : null, wissel, klantVeld, wat,
           bedrijfGekozen ? bedrijfGekozen.id : null,
           bedrijfGekozen ? bedrijfGekozen.naam : "",
           bedrijfGekozen ? bedrijfGekozen.adres : "",
           bedrijfGekozen ? bedrijfGekozen.kvkNummer : "",
           bedrijfGekozen ? bedrijfGekozen.btwNummer : "",
           betaaldNu, betaaldNu ? tijd : null, betaaldNu ? wie : null);

    const inRegel = db.prepare(`INSERT INTO verkoopregels
      (id,verkoop_id,artikel_id,sku,naam,aantal,eenheid,prijs,btw,regel) VALUES(?,?,?,?,?,?,?,?,?,?)`);
    const mutaties = [];
    for(const k of klaar){
      inRegel.run(uid(), id, k.a.id, k.a.sku, k.a.naam, k.n, k.a.eenheid || "",
                  k.prijs, k.tarief, k.regelExcl);
      /* de voorraad in dezelfde beweging bij; de rij is hierboven al gelezen,
         dus we pakken hem opnieuw voor de juiste beginstand */
      const vers = db.prepare("SELECT id, sku, naam, aantal FROM artikelen WHERE id = ?").get(k.a.id);
      mutaties.push(boekVoorBon(vers, "uit", k.n, wie, `Kassa — bon ${nr}`));
    }
    bumpVersie();
    /* De mutaties gaan mee terug zodat de server kan zien of er iets door het
       minimum heen zakte, en het scherm de historie kan bijwerken. */
    return { verkoop: verkoop(id), mutaties };
  });
}

/* Een bon terugdraaien. Er komt een retourbon bij die de spullen weer
   inboekt; de oorspronkelijke bon blijft staan, net als bij een mutatie. */
function retourneerVerkoop(id, { door, notitie } = {}){
  return transactie(() => {
    const bron = db.prepare("SELECT * FROM verkopen WHERE id = ?").get(tekst(id));
    if(!bron) throw new Fout("Deze bon bestaat niet meer.", 404);
    if(bron.soort === "retour")
      throw new Fout("Dit is zelf een retourbon; die kun je niet nog eens terugdraaien.", 409);
    const al = db.prepare("SELECT id FROM verkopen WHERE retour_van = ?").get(bron.id);
    if(al) throw new Fout("Deze bon is al geretourneerd.", 409);

    const regels = db.prepare("SELECT * FROM verkoopregels WHERE verkoop_id = ? ORDER BY rowid").all(bron.id);
    if(!regels.length) throw new Fout("Deze bon heeft geen regels.", 409);

    const id2 = uid(), nr = volgendVerkoopNr(), tijd = nu();
    const wie = tekst(door) || "—";
    const wat = tekstStrikt(notitie, "notitie", "de notitie", 300, false);
    db.prepare(`INSERT INTO verkopen
      (id,nr,tijd,door,betaalwijze,subtotaal,btw,korting,totaal,gegeven,wisselgeld,klant,notitie,soort,retour_van,
       bedrijf_id,bedrijf_naam,bedrijf_adres,bedrijf_kvk,bedrijf_btw)
      VALUES(?,?,?,?,?,?,?,?,?,NULL,NULL,?,?,'retour',?,?,?,?,?,?)`)
      .run(id2, nr, tijd, wie, bron.betaalwijze,
           cent(-bron.subtotaal), cent(-bron.btw), cent(-bron.korting), cent(-bron.totaal),
           bron.klant, wat || `Retour van bon ${bron.nr}`, bron.id,
           bron.bedrijf_id, bron.bedrijf_naam || "", bron.bedrijf_adres || "",
           bron.bedrijf_kvk || "", bron.bedrijf_btw || "");

    const inRegel = db.prepare(`INSERT INTO verkoopregels
      (id,verkoop_id,artikel_id,sku,naam,aantal,eenheid,prijs,btw,regel) VALUES(?,?,?,?,?,?,?,?,?,?)`);
    for(const r of regels){
      inRegel.run(uid(), id2, r.artikel_id, r.sku, r.naam, -r.aantal, r.eenheid,
                  r.prijs, r.btw, cent(-r.regel));
      /* Het artikel kan intussen verwijderd zijn; de bon blijft dan kloppen,
         alleen de voorraad valt niets meer op terug te boeken. */
      const a = r.artikel_id
        ? db.prepare("SELECT id, sku, naam, aantal FROM artikelen WHERE id = ?").get(r.artikel_id)
        : null;
      if(a) boekVoorBon(a, "in", r.aantal, wie, `Kassa — retour bon ${bron.nr}`);
    }
    bumpVersie();
    return { verkoop: verkoop(id2), origineel: verkoop(bron.id) };
  });
}

/* Een "op rekening"-bon later afvinken als betaald, of terugzetten als dat
   per ongeluk gebeurde. Alleen bij op_rekening: contant/pin is al bij het
   afrekenen betaald, daar valt niets aan te vinken. */
function zetVerkoopBetaald(id, betaald, door){
  return transactie(() => {
    const v = db.prepare("SELECT id, betaalwijze FROM verkopen WHERE id = ?").get(tekst(id));
    if(!v) throw new Fout("Deze bon bestaat niet (meer).", 404);
    if(v.betaalwijze !== "op_rekening")
      throw new Fout("Alleen een bon die op rekening ging kan als betaald worden afgevinkt.", 409);
    if(betaald){
      db.prepare("UPDATE verkopen SET betaald=1, betaald_tijd=?, betaald_door=? WHERE id=?")
        .run(nu(), tekst(door) || "—", v.id);
    }else{
      db.prepare("UPDATE verkopen SET betaald=0, betaald_tijd=NULL, betaald_door=NULL WHERE id=?")
        .run(v.id);
    }
    bumpVersie();
    return verkoop(v.id);
  });
}

/* ---------------- Gebruikers, pincodes en sessies ----------------
   Elke medewerker heeft een eigen pincode van 4 tot 6 cijfers. Die wordt
   nooit als leesbare tekst bewaard: er gaat een willekeurig "zoutje" bij en
   daarna door scrypt heen — een rekenmethode die expres traag is, zodat
   uitproberen niet loont. Uit de opgeslagen tekst is de pincode niet terug
   te rekenen. scrypt zit in Node zelf, dus er hoeft niets geïnstalleerd te
   worden; dat houdt de installatie op de magazijncomputer een dubbelklik. */

const SCRYPT = { N: 16384, r: 8, p: 1, len: 32 };

function hashPincode(pincode){
  const zout = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pincode), zout, SCRYPT.len,
    { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${zout.toString("base64")}$${h.toString("base64")}`;
}

/* Vergelijken gebeurt met timingSafeEqual: dan verraadt de tijd die het kost
   niet hoeveel cijfers er goed waren. */
function pincodeKlopt(pincode, opgeslagen){
  const d = String(opgeslagen || "").split("$");
  if(d.length !== 6 || d[0] !== "scrypt") return false;
  try{
    const zout = Buffer.from(d[4], "base64");
    const doel = Buffer.from(d[5], "base64");
    const h = crypto.scryptSync(String(pincode), zout, doel.length,
      { N: Number(d[1]), r: Number(d[2]), p: Number(d[3]), maxmem: 64 * 1024 * 1024 });
    return h.length === doel.length && crypto.timingSafeEqual(h, doel);
  }catch(e){ return false; }
}

function controleerPincode(pincode){
  const p = String(pincode == null ? "" : pincode).trim();
  if(!/^[0-9]{4,6}$/.test(p))
    throw new Fout("Een pincode bestaat uit 4 tot 6 cijfers.", 400, "pincode");
  return p;
}

function nieuwePincode(){
  /* Zes cijfers, echt willekeurig. Niet beginnend met 0, zodat hij nergens
     als getal een cijfer kwijtraakt. */
  return String(crypto.randomInt(100000, 999999));
}

/* Tijdelijke pincodes komen in meta te staan zodat het inlogscherm ze kan
   tonen. Zodra iemand zijn pincode wijzigt, verdwijnt hij daar weer uit. */
function tijdelijkePincodes(){
  try{
    const o = JSON.parse(meta("tijdelijkePincodes") || "{}");
    return o && typeof o === "object" ? o : {};
  }catch(e){ return {}; }
}
function zetTijdelijkePincode(naam, pincode){
  const o = tijdelijkePincodes();
  if(pincode) o[naam] = pincode; else delete o[naam];
  zetMeta("tijdelijkePincodes", JSON.stringify(o));
}
function vergeetTijdelijkePincode(naam){ zetTijdelijkePincode(naam, null); }

/* Iedereen zonder pincode er eentje geven (bij het bijwerken en na het
   terugzetten van een oude back-up). */
function gevenTijdelijkePincodes(){
  /* Deze functie bestond al vóór de kolom "zonder_pincode" (migratie 12) en
     wordt door de oudere migratie 3 aangeroepen, dus vóórdat die kolom er
     staat. Vandaar de controle: zonder de kolom is niemand "zonder pincode". */
  const heeftKolom = kolommen("gebruikers").includes("zonder_pincode");
  const zonder = db.prepare(
    heeftKolom
      ? "SELECT naam FROM gebruikers WHERE (pincode = '' OR pincode IS NULL) AND zonder_pincode = 0"
      : "SELECT naam FROM gebruikers WHERE pincode = '' OR pincode IS NULL"
  ).all();
  const o = tijdelijkePincodes();
  for(const r of zonder){
    const pin = nieuwePincode();
    db.prepare("UPDATE gebruikers SET pincode = ?, tijdelijk = 1 WHERE naam = ?")
      .run(hashPincode(pin), r.naam);
    o[r.naam] = pin;
  }
  if(zonder.length) zetMeta("tijdelijkePincodes", JSON.stringify(o));
  return zonder.map(r => r.naam);
}

/* ---------------- Rollen ----------------
   beheerder  — mag alles, ook de instellingen, gebruikers en back-ups
   medewerker — het gewone magazijnwerk: artikelen, boeken, leveranciers
   boeker     — "alleen boeken": voorraad bekijken en in- en uitboeken, verder
                niets, en ziet geen inkoop- of verkoopprijzen. Bedoeld voor
                uitzendkrachten of de avonddienst.
   Wat er precies wel en niet mag, bewaakt de server (zie server.js); de
   knoppen in het scherm volgen alleen maar. */
const ROLLEN = ["beheerder", "medewerker", "boeker"];
const ROL_LABEL = { beheerder: "Beheerder", medewerker: "Medewerker", boeker: "Alleen boeken" };

function rolVan(r){
  return ROLLEN.includes(String(r || "").trim()) ? String(r).trim() : "medewerker";
}

/* Ziet deze rol de inkoop- en verkoopprijzen? */
function magPrijzen(rol){ return rolVan(rol) !== "boeker"; }

/* De talen die het scherm kent. Staat ook in public/translations.json en in
   Stakkx.html; hier is het de bewaker van wat er de database in mag. */
const TALEN = ["nl", "en"];
const TAAL_STANDAARD = "nl";

/* Leeg (of onbekend) betekent: nog geen keuze gemaakt. Dan telt de
   standaardtaal, zodat er niets verandert voor wie er al mee werkt. */
function taalVan(t){
  const w = String(t || "").trim().toLowerCase();
  return TALEN.includes(w) ? w : TAAL_STANDAARD;
}

function rijNaarGebruiker(r){
  return {
    naam: r.naam,
    rol: rolVan(r.rol),
    tijdelijk: !!r.tijdelijk,
    taal: taalVan(r.taal),
    zonderPincode: !!r.zonder_pincode
  };
}

/* De lijst met namen zoals de app hem gebruikt. */
function gebruikers(){
  return db.prepare("SELECT naam, rol, tijdelijk, taal, zonder_pincode FROM gebruikers").all()
           .map(rijNaarGebruiker)
           .sort((a,b) => a.naam.localeCompare(b.naam,"nl"));
}
function gebruiker(naam){
  const r = db.prepare("SELECT * FROM gebruikers WHERE lower(naam) = lower(?)").get(tekst(naam));
  return r || null;
}
function aantalBeheerders(){
  return db.prepare("SELECT count(*) n FROM gebruikers WHERE rol = 'beheerder'").get().n;
}

function voegGebruikerToe(naam, pincode, rol, zonderPincode){
  const n = tekst(naam).trim();
  if(!n) throw new Fout("Vul een naam in.", 400, "naam");
  if(n.length > 40) throw new Fout("Die naam is wel erg lang — houd het onder de 40 tekens.", 400, "naam");
  const zp = !!zonderPincode;
  /* Zonder pincode hoeft er ook geen ingevuld te zijn — er komt dan gewoon
     niets te staan, want gecontroleerd wordt hij toch nooit. */
  const p = zp ? "" : controleerPincode(pincode);
  const r = rolVan(rol);
  return transactie(() => {
    const bestaat = db.prepare("SELECT naam FROM gebruikers WHERE lower(naam) = lower(?)").get(n);
    if(bestaat) throw new Fout(`${n} staat al in de lijst.`, 409, "naam");
    db.prepare("INSERT INTO gebruikers(naam,pincode,rol,tijdelijk,aangemaakt,zonder_pincode) VALUES(?,?,?,0,?,?)")
      .run(n, zp ? "" : hashPincode(p), r, nu(), zp ? 1 : 0);
    bumpVersie();
    return gebruikers();
  });
}

function hernoemGebruiker(oud, nieuw){
  const n = tekst(nieuw).trim();
  if(!n) throw new Fout("De naam mag niet leeg zijn.", 400, "naam");
  if(n.length > 40) throw new Fout("Die naam is wel erg lang — houd het onder de 40 tekens.", 400, "naam");
  return transactie(() => {
    const bestaat = db.prepare("SELECT naam FROM gebruikers WHERE naam = ?").get(oud);
    if(!bestaat) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
    const dubbel = db.prepare("SELECT naam FROM gebruikers WHERE lower(naam) = lower(?) AND naam <> ?").get(n, oud);
    if(dubbel) throw new Fout(`${n} staat al in de lijst.`, 409, "naam");
    db.prepare("UPDATE gebruikers SET naam = ? WHERE naam = ?").run(n, oud);
    // historie meenemen zodat oude mutaties bij dezelfde persoon blijven horen
    db.prepare("UPDATE mutaties SET door = ? WHERE trim(door) = ?").run(n, oud);
    const aangepast = db.prepare("SELECT changes() c").get().c;
    db.prepare("UPDATE artikelen SET besteld_door = ? WHERE besteld_door = ?").run(n, oud);
    db.prepare("UPDATE sessies SET gebruiker = ? WHERE gebruiker = ?").run(n, oud);
    const tp = tijdelijkePincodes();
    if(tp[oud]){ tp[n] = tp[oud]; delete tp[oud]; zetMeta("tijdelijkePincodes", JSON.stringify(tp)); }
    bumpVersie();
    return { gebruikers: gebruikers(), aangepast };
  });
}

/* Rol wisselen. De laatste beheerder mag niet verdwijnen, anders komt er
   niemand meer bij de instellingen. */
function zetRol(naam, rol){
  const r = rolVan(rol);
  return transactie(() => {
    const g = gebruiker(naam);
    if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
    if(g.rol === "beheerder" && r !== "beheerder" && aantalBeheerders() <= 1)
      throw new Fout("Er moet minstens één beheerder blijven.", 409);
    db.prepare("UPDATE gebruikers SET rol = ? WHERE naam = ?").run(r, g.naam);
    bumpVersie();
    return gebruikers();
  });
}

/* De taal van één persoon. Bewust géén bumpVersie(): de keuze raakt alleen
   het scherm van deze gebruiker, en alle andere schermen hoeven daar niet
   voor opnieuw te laden. */
function zetEigenTaal(naam, taal){
  const t = taalVan(taal);
  const g = gebruiker(naam);
  if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
  db.prepare("UPDATE gebruikers SET taal = ? WHERE naam = ?").run(t, g.naam);
  return t;
}

/* Pincode zetten. tijdelijk = true betekent: bij de eerste keer inloggen
   moet hij gewijzigd worden. */
function zetPincode(naam, pincode, { tijdelijk = false } = {}){
  const p = controleerPincode(pincode);
  return transactie(() => {
    const g = gebruiker(naam);
    if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
    db.prepare("UPDATE gebruikers SET pincode = ?, tijdelijk = ?, mislukt = 0, wacht_tot = NULL WHERE naam = ?")
      .run(hashPincode(p), tijdelijk ? 1 : 0, g.naam);
    if(tijdelijk) zetTijdelijkePincode(g.naam, p);
    else vergeetTijdelijkePincode(g.naam);
    bumpVersie();
    return gebruikers();
  });
}

/* Iemand een nieuwe tijdelijke pincode geven (beheerder helpt een collega
   die de zijne kwijt is). De code komt terug zodat hij te lezen is. */
function resetPincode(naam){
  const pin = nieuwePincode();
  zetPincode(naam, pin, { tijdelijk: true });
  return pin;
}

/* Een beheerder zet dit per collega aan of uit. Aanzetten maakt de pincode
   overbodig (inloggen kan dan met alleen de naam); uitzetten geeft meteen een
   nieuwe tijdelijke pincode terug, want er stond nooit een bruikbare klaar.
   Het uitzetten leunt op zetPincode(), die zelf al een transactie opent —
   daarom hier geen tweede transactie eromheen (SQLite kent geen geneste). */
function zetZonderPincode(naam, aan){
  const g = gebruiker(naam);
  if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
  if(!aan){
    db.prepare("UPDATE gebruikers SET zonder_pincode = 0 WHERE naam = ?").run(g.naam);
    const pin = nieuwePincode();
    zetPincode(g.naam, pin, { tijdelijk: true });
    return { gebruikers: gebruikers(), pincode: pin };
  }
  return transactie(() => {
    db.prepare(`UPDATE gebruikers SET zonder_pincode = 1, pincode = '', tijdelijk = 0,
                mislukt = 0, wacht_tot = NULL WHERE naam = ?`).run(g.naam);
    vergeetTijdelijkePincode(g.naam);
    bumpVersie();
    return { gebruikers: gebruikers(), pincode: null };
  });
}

function verwijderGebruiker(naam){
  return transactie(() => {
    const g = gebruiker(naam);
    if(!g) return gebruikers();
    if(g.rol === "beheerder" && aantalBeheerders() <= 1)
      throw new Fout("Dit is de laatste beheerder — maak eerst iemand anders beheerder.", 409);
    db.prepare("DELETE FROM gebruikers WHERE naam = ?").run(g.naam);
    db.prepare("DELETE FROM sessies WHERE gebruiker = ?").run(g.naam);
    vergeetTijdelijkePincode(g.naam);
    bumpVersie();
    return gebruikers();
  });
}

function mutatiesPerGebruiker(){
  const uit = {};
  db.prepare("SELECT trim(door) d, count(*) n FROM mutaties GROUP BY trim(door)")
    .all().forEach(r => { uit[r.d] = r.n; });
  return uit;
}

/* ---------------- Inloggen en sessies ----------------
   Na het inloggen krijgt de browser een sleutel in een cookie. Die sleutel
   staat ook in de database, met een vervalmoment. Bij elke handeling schuift
   dat moment op; blijft het scherm een tijd onaangeroerd, dan verloopt de
   sessie en moet er opnieuw ingelogd worden. */

const MAX_MISLUKT = 5;          // zoveel misgeklikte pincodes achter elkaar
const WACHT_MIN   = 1;          // en dan een minuut wachten

function sessieUren(){
  const u = Number(inst().sessieUren);
  return Number.isFinite(u) && u > 0 ? Math.min(u, 24 * 30) : STD_INST.sessieUren;
}
function overUren(uren){
  return new Date(Date.now() + uren * 3600 * 1000).toISOString();
}

function ruimSessiesOp(){
  db.prepare("DELETE FROM sessies WHERE verloopt < ?").run(nu());
}

/* De sessie aanmaken zodra iemand — met of zonder pincode — bewezen heeft
   wie hij is. */
function afronden(g){
  return transactie(() => {
    db.prepare("UPDATE gebruikers SET mislukt = 0, wacht_tot = NULL WHERE naam = ?").run(g.naam);
    ruimSessiesOp();
    const token = crypto.randomBytes(24).toString("base64url");
    const t = nu();
    db.prepare("INSERT INTO sessies(token,gebruiker,gemaakt,gezien,verloopt) VALUES(?,?,?,?,?)")
      .run(token, g.naam, t, t, overUren(sessieUren()));
    return { token, gebruiker: rijNaarGebruiker(g), uren: sessieUren() };
  });
}

function inloggen(naam, pincode){
  const g = gebruiker(naam);
  const straf = () => { throw new Fout("Die pincode klopt niet.", 401, "pincode"); };
  if(!g){
    /* Even lang wachten als bij een bestaande naam, zodat niet te merken is
       welke namen bestaan. */
    hashPincode(String(pincode || ""));
    straf();
  }
  /* Deze collega logt in zonder pincode — een beheerder heeft dat voor hem
     aangezet. Wat er ook is meegestuurd, wordt genegeerd; er is ook niets
     om te verifiëren, dus de "te vaak mis geklikt"-straf slaat hier niet op. */
  if(g.zonder_pincode) return afronden(g);
  if(g.wacht_tot && g.wacht_tot > nu()){
    const sec = Math.max(1, Math.ceil((new Date(g.wacht_tot) - new Date()) / 1000));
    throw new Fout(`Te vaak mis geklikt. Probeer het over ${sec} seconden nog eens.`, 429, "pincode");
  }
  if(!pincodeKlopt(pincode, g.pincode)){
    const n = (Number(g.mislukt) || 0) + 1;
    const wacht = n >= MAX_MISLUKT ? overUren(WACHT_MIN / 60) : null;
    db.prepare("UPDATE gebruikers SET mislukt = ?, wacht_tot = ? WHERE naam = ?")
      .run(n >= MAX_MISLUKT ? 0 : n, wacht, g.naam);
    if(wacht) throw new Fout(`Te vaak mis geklikt. Probeer het over ${WACHT_MIN * 60} seconden nog eens.`, 429, "pincode");
    straf();
  }
  return afronden(g);
}

/* Hoort deze sleutel bij een geldige sessie? Zo ja, schuift het vervalmoment op. */
function sessie(token){
  const t = tekst(token);
  if(!t) return null;
  const r = db.prepare("SELECT * FROM sessies WHERE token = ?").get(t);
  if(!r) return null;
  if(r.verloopt <= nu()){
    db.prepare("DELETE FROM sessies WHERE token = ?").run(t);
    return null;
  }
  const g = gebruiker(r.gebruiker);
  if(!g){
    db.prepare("DELETE FROM sessies WHERE token = ?").run(t);
    return null;
  }
  db.prepare("UPDATE sessies SET gezien = ?, verloopt = ? WHERE token = ?")
    .run(nu(), overUren(sessieUren()), t);
  return rijNaarGebruiker(g);
}

function uitloggen(token){
  db.prepare("DELETE FROM sessies WHERE token = ?").run(tekst(token));
  return true;
}

/* Eigen pincode wijzigen: de oude moet erbij, behalve als hij tijdelijk was
   (dan is die code net op het scherm getoond en dwingen we de wijziging af). */
function wijzigEigenPincode(naam, oud, nieuw){
  const g = gebruiker(naam);
  if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
  if(!g.tijdelijk && !pincodeKlopt(oud, g.pincode))
    throw new Fout("Je huidige pincode klopt niet.", 401, "oud");
  const p = controleerPincode(nieuw);
  if(pincodeKlopt(p, g.pincode) && !g.tijdelijk)
    throw new Fout("Kies een andere pincode dan je huidige.", 400, "nieuw");
  zetPincode(g.naam, p, { tijdelijk: false });
  return gebruikers();
}

/* ---------------- API-sleutels voor derde partijen ----------------
   Een sleutel heeft — anders dan een pincode — al genoeg willekeur in
   zichzelf. Er hoeft dus geen zout en geen trage scrypt bij: een gewone
   sha256 is snel genoeg om op te zoeken, en nog steeds onmogelijk terug te
   rekenen naar de sleutel zelf. */

function apiSleutelHash(ruw){
  return crypto.createHash("sha256").update(String(ruw)).digest("hex");
}

const API_KOLOMMEN = "id, naam, voorvoegsel, schrijven, aangemaakt, aangemaakt_door, laatst_gebruikt";

function rijNaarApiSleutel(r){
  return {
    id: r.id, naam: r.naam, voorvoegsel: r.voorvoegsel,
    schrijven: !!r.schrijven, aangemaakt: r.aangemaakt,
    aangemaaktDoor: r.aangemaakt_door, laatstGebruikt: r.laatst_gebruikt
  };
}

/* De lijst voor het scherm: nooit de hash, en de ruwe sleutel is na het
   aanmaken sowieso nergens meer te vinden. */
function apiSleutels(){
  return db.prepare(`SELECT ${API_KOLOMMEN} FROM api_sleutels ORDER BY aangemaakt DESC`).all()
    .map(rijNaarApiSleutel);
}

function nieuweApiSleutel(naam, schrijven, door){
  const n = tekstStrikt(naam, "naam", "een naam voor de sleutel", 80, true);
  const ruw = "sk_" + crypto.randomBytes(24).toString("base64url");
  const id = uid();
  db.prepare(`INSERT INTO api_sleutels(id, naam, sleutel_hash, voorvoegsel, schrijven, aangemaakt, aangemaakt_door)
              VALUES(?,?,?,?,?,?,?)`)
    .run(id, n, apiSleutelHash(ruw), ruw.slice(0, 10), schrijven ? 1 : 0, nu(), tekst(door));
  const r = db.prepare(`SELECT ${API_KOLOMMEN} FROM api_sleutels WHERE id = ?`).get(id);
  /* De ruwe sleutel gaat één keer mee terug — dit is de enige gelegenheid
     dat hij ergens buiten de hash bestaat. */
  return { sleutel: ruw, record: rijNaarApiSleutel(r) };
}

function verwijderApiSleutel(id){
  db.prepare("DELETE FROM api_sleutels WHERE id = ?").run(tekst(id));
  return apiSleutels();
}

/* Hoort deze sleutel bij een geldige, niet-ingetrokken API-toegang?
   Anders dan een sessie verloopt hij niet vanzelf — intrekken doet dat. */
function apiWie(ruweSleutel){
  const s = tekst(ruweSleutel).trim();
  if(!s) return null;
  const r = db.prepare("SELECT id, naam, schrijven FROM api_sleutels WHERE sleutel_hash = ?")
    .get(apiSleutelHash(s));
  if(!r) return null;
  db.prepare("UPDATE api_sleutels SET laatst_gebruikt = ? WHERE id = ?").run(nu(), r.id);
  return { id: r.id, naam: r.naam, schrijven: !!r.schrijven };
}

/* ---------------- Instellingen ---------------- */

function inst(){
  let opgeslagen = {};
  try{ opgeslagen = JSON.parse(meta("inst") || "{}"); }catch(e){ opgeslagen = {}; }
  return Object.assign({}, STD_INST, opgeslagen && typeof opgeslagen === "object" ? opgeslagen : {});
}

/* Een webhook-adres moet http of https zijn; leeg betekent uit. Liever hier
   een duidelijke melding dan later een stille fout op de server. */
function webhookAdres(waarde){
  const s = tekst(waarde).trim();
  if(!s) return "";
  if(s.length > 500) throw new Fout("Dat webhook-adres is wel erg lang (max 500 tekens).", 400, "webhook");
  let u;
  try{ u = new URL(s); }
  catch(e){ throw new Fout("Dat is geen geldig webadres. Begin met https:// of http://.", 400, "webhook"); }
  if(u.protocol !== "https:" && u.protocol !== "http:")
    throw new Fout("Een webhook-adres moet met https:// of http:// beginnen.", 400, "webhook");
  return s;
}

function zetInst(v){
  const huidig = inst();
  const w = {
    bedrijf:    tekst(v.bedrijf).trim()    || STD_INST.bedrijf,
    ondertitel: v.ondertitel === undefined ? huidig.ondertitel : tekst(v.ondertitel).trim(),
    thema:      v.thema === "licht" ? "licht" : "donker",
    accent:     /^#[0-9a-fA-F]{6}$/.test(tekst(v.accent)) ? tekst(v.accent) : STD_INST.accent,
    skuPrefix:  tekst(v.skuPrefix).trim()  || STD_INST.skuPrefix,
    skuStart:   Number(v.skuStart) > 0 ? Math.floor(Number(v.skuStart)) : huidig.skuStart,
    lbMagazijn: tekst(v.lbMagazijn).trim() || STD_INST.lbMagazijn,
    lbStelling: tekst(v.lbStelling).trim() || STD_INST.lbStelling,
    lbVak:      tekst(v.lbVak).trim()      || STD_INST.lbVak,
    sessieUren: Number(v.sessieUren) > 0 ? Math.min(Math.floor(Number(v.sessieUren)), 720) : huidig.sessieUren,
    bestelExport: v.bestelExport === undefined ? huidig.bestelExport : !!v.bestelExport,
    bestelExportTijd: /^([01][0-9]|2[0-3]):[0-5][0-9]$/.test(tekst(v.bestelExportTijd))
      ? tekst(v.bestelExportTijd) : huidig.bestelExportTijd,
    webhook: v.webhook === undefined ? (huidig.webhook || "") : webhookAdres(v.webhook),
    bonKop:             tekst(v.bonKop).trim().slice(0, 200),
    bonVoet:            tekst(v.bonVoet).trim().slice(0, 120),
    bonBtwLabel:        tekst(v.bonBtwLabel).trim().slice(0, 30) || STD_INST.bonBtwLabel,
    bonSubtotaalLabel:  tekst(v.bonSubtotaalLabel).trim().slice(0, 60) || STD_INST.bonSubtotaalLabel,
    bonTotaalLabel:     tekst(v.bonTotaalLabel).trim().slice(0, 30) || STD_INST.bonTotaalLabel,
    bonKortingLabel:    tekst(v.bonKortingLabel).trim().slice(0, 30) || STD_INST.bonKortingLabel,
    bonBetaaldLabel:    tekst(v.bonBetaaldLabel).trim().slice(0, 30) || STD_INST.bonBetaaldLabel,
    bonOntvangenLabel:  tekst(v.bonOntvangenLabel).trim().slice(0, 30) || STD_INST.bonOntvangenLabel,
    bonWisselgeldLabel: tekst(v.bonWisselgeldLabel).trim().slice(0, 30) || STD_INST.bonWisselgeldLabel,
    bonAangeslagenLabel:  tekst(v.bonAangeslagenLabel).trim().slice(0, 30) || STD_INST.bonAangeslagenLabel,
    bedrijfAdres: v.bedrijfAdres === undefined ? huidig.bedrijfAdres : tekst(v.bedrijfAdres).trim().slice(0, 200),
    bedrijfKvk:   v.bedrijfKvk   === undefined ? huidig.bedrijfKvk   : tekst(v.bedrijfKvk).trim().slice(0, 40),
    bedrijfBtw:   v.bedrijfBtw   === undefined ? huidig.bedrijfBtw   : tekst(v.bedrijfBtw).trim().slice(0, 40)
  };
  return transactie(() => { zetMeta("inst", JSON.stringify(w)); bumpVersie(); return w; });
}

/* ---------------- Alles ophalen ---------------- */

function state(){
  return {
    versie: versie(),
    artikelen: artikelen(),
    mutaties: mutaties(MUT_VENSTER, 0),
    mutatiesTotaal: mutatiesTotaal(),
    mutatieVenster: MUT_VENSTER,
    gebruikers: gebruikers(),
    leveranciers: leveranciers(),
    bedrijven: bedrijven(),
    verbruikPerDag: verbruikPerDag(90),
    leveranciersSamengevoegd: (() => {
      try{ return JSON.parse(meta("leveranciersSamengevoegd") || "[]"); }catch(e){ return []; }
    })(),
    kassaTop: kassaTop(),
    volgnr: Number(meta("volgnr")) || 1,
    inst: inst(),
    schemaversie: schemaVersie()
  };
}

/* Wat er de laatste maand het vaakst over de toonbank ging. De kassa zet die
   artikelen als tegel klaar, zodat de meeste verkopen één tik zijn. */
function kassaTop(dagen){
  const d = Math.min(Math.max(geheel(dagen) || 30, 1), 365);
  const vanaf = new Date(Date.now() - d * 86400000).toISOString();
  return db.prepare(
    `SELECT g.artikel_id id, sum(g.aantal) aantal
     FROM verkoopregels g JOIN verkopen v ON v.id = g.verkoop_id
     WHERE v.tijd >= ? AND g.artikel_id IS NOT NULL
     GROUP BY g.artikel_id HAVING sum(g.aantal) > 0
     ORDER BY aantal DESC LIMIT 24`).all(vanaf);
}

/* Volledige back-up, in hetzelfde formaat als de losse-bestandsversie,
   zodat oude en nieuwe back-ups uitwisselbaar blijven. */
function backupJson({ metFotos = true } = {}){
  const arts = artikelen().map(a => {
    const kopie = Object.assign({}, a);
    if(metFotos && a.foto){
      const f = foto(a.id);
      kopie.foto = f ? `data:${f.mime};base64,${f.data.toString("base64")}` : "";
    }else{
      kopie.foto = "";
    }
    return kopie;
  });
  return {
    formaat: "stakkx-backup",
    gemaakt: nu(),
    artikelen: arts,
    mutaties: mutaties(1000000, 0),
    /* Rol en (versleutelde) pincode gaan mee, anders staat iedereen na het
       terugzetten van een back-up buiten. */
    gebruikers: db.prepare("SELECT naam, rol, tijdelijk, pincode, taal, zonder_pincode FROM gebruikers").all()
                  .map(r => ({ naam: r.naam, rol: r.rol, tijdelijk: !!r.tijdelijk,
                               pincode: r.pincode, taal: taalVan(r.taal),
                               zonderPincode: !!r.zonder_pincode })),
    leveranciers: leveranciers(),
    bedrijven: bedrijven(),
    /* De bonnen gaan mee. Een back-up terugzetten mag geen dag omzet kosten. */
    verkopen: verkopen({ limiet: 100000 }),
    volgnr: Number(meta("volgnr")) || 1,
    verkoopnr: Number(meta("verkoopnr")) || 0,
    inst: inst()
  };
}

/* ---------------- Importeren ---------------- */

/* Back-up terugzetten: alles wat er staat gaat eruit, de back-up komt ervoor
   in de plaats. In één transactie, dus een half gelukte import bestaat niet. */
function importeerBackup(p){
  if(!p || !Array.isArray(p.artikelen)) throw new Fout("Dit bestand is geen Stakkx-back-up.");
  return transactie(() => {
    /* Artikelen, foto's en historie gaan eruit en komen uit de back-up terug.
       De gebruikerslijst blijft staan: pincodes en rollen zijn geen
       magazijngegevens, en wie ze weggooit sluit iedereen buiten. Namen uit
       de back-up die hier nog niet bestaan komen er hieronder bij. */
    db.exec("DELETE FROM verkopen; DELETE FROM fotos; DELETE FROM mutaties; DELETE FROM artikelen;");
    /* Leveranciers blijven staan; artikelen uit de back-up koppelen zichzelf
       er weer aan op naam. */

    const inA = db.prepare(`INSERT INTO artikelen
      (id,sku,naam,barcode,magazijn,stelling,vak,aantal,"min",eenheid,leverancier,leverancier_id,
       bestelaantal,verpakking,notitie,inkoop,verkoop,btw,aangemaakt,besteld_tijd,besteld_door,
       besteld_notitie,gearchiveerd,gearchiveerd_tijd)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

    const gezien = new Set();
    const idKaart = new Map();
    let n = 0;
    for(const a of p.artikelen){
      const w = velden(a);
      if(!w.sku) continue;
      // dubbele SKU's in een oude back-up: de laatste krijgt een achtervoegsel
      let sku = w.sku;
      if(gezien.has(sku.toLowerCase())){
        let k = 2;
        while(gezien.has((sku + "-" + k).toLowerCase())) k++;
        sku = sku + "-" + k;
      }
      gezien.add(sku.toLowerCase());
      const id = tekst(a.id) || uid();
      idKaart.set(tekst(a.id), id);
      const b = a.besteld && typeof a.besteld === "object" ? a.besteld : null;
      const lev = bepaalLeverancier(a);
      inA.run(id, sku, w.naam || sku, w.barcode, w.magazijn, w.stelling, w.vak,
              nietNeg(a.aantal), w.min, w.eenheid, lev.naam, lev.id, w.bestelaantal, w.verpakking,
              w.notitie, w.inkoop, w.verkoop, w.btw, tekst(a.aangemaakt) || nu(),
              b ? (tekst(b.tijd) || nu()) : null,
              b ? tekst(b.door) : null,
              b ? tekst(b.notitie) : null,
              a.gearchiveerd ? 1 : 0,
              a.gearchiveerd ? (tekst(a.gearchiveerdTijd) || nu()) : null);
      if(a.foto && /^data:image\//.test(String(a.foto))) zetFoto(id, a.foto);
      n++;
    }

    const inM = db.prepare("INSERT OR IGNORE INTO mutaties" +
      "(id,nr,artikel_id,sku,naam,type,aantal,van,naar,door,notitie,tijd,terugdraaiing_van,teruggedraaid_door," +
      "van_locatie,naar_locatie) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    /* Oude back-ups kennen nog geen mutatienummers; die delen we hier alsnog
       uit, op volgorde van de lijst. */
    const mutLijst = Array.isArray(p.mutaties) ? p.mutaties : [];
    let teller = mutLijst.reduce((h, m) => Math.max(h, Number(m.nr) || 0), 0);
    let hoogsteNr = teller;
    for(const m of mutLijst){
      const nr = Number(m.nr) || ++teller;
      hoogsteNr = Math.max(hoogsteNr, nr);
      inM.run(tekst(m.id) || uid(), nr, idKaart.get(tekst(m.artikelId)) || null,
              tekst(m.sku), tekst(m.naam),
              BOEK_TYPES.includes(m.type) ? m.type : "in",
              geheel(m.aantal), geheel(m.van), geheel(m.naar),
              tekst(m.door) || "—", tekst(m.notitie), tekst(m.tijd) || nu(),
              tekst(m.terugdraaiingVan) || null, tekst(m.teruggedraaidDoor) || null,
              tekst(m.vanLocatie) || null, tekst(m.naarLocatie) || null);
    }
    zetMeta("mutnr", hoogsteNr);

    /* Leveranciers uit de back-up: de gegevens (contactpersoon, levertijd)
       aanvullen bij de leveranciers die hierboven al op naam zijn aangemaakt. */
    for(const l of (Array.isArray(p.leveranciers) ? p.leveranciers : [])){
      const naam = tekst(l && l.naam).trim();
      if(!naam) continue;
      const bestaand = db.prepare(
        "SELECT id FROM leveranciers WHERE lower(trim(naam)) = lower(trim(?))").get(naam);
      const id = bestaand ? bestaand.id : uid();
      if(!bestaand) db.prepare("INSERT INTO leveranciers(id,naam,aangemaakt) VALUES(?,?,?)")
                      .run(id, naam, tekst(l.aangemaakt) || nu());
      db.prepare(`UPDATE leveranciers SET contact=?, email=?, telefoon=?, klantnummer=?,
                  levertijd=?, notitie=? WHERE id=?`)
        .run(tekst(l.contact), tekst(l.email), tekst(l.telefoon), tekst(l.klantnummer),
             nietNeg(l.levertijd), tekst(l.notitie), id);
    }

    /* Gebruikers. Oude back-ups bevatten alleen namen; nieuwere ook de rol en
       de versleutelde pincode. Wat we niet weten, vullen we aan met een
       tijdelijke pincode die op het inlogscherm te zien is — zo sluit het
       terugzetten van een back-up nooit iedereen buiten. */
    const inG = db.prepare(
      "INSERT OR IGNORE INTO gebruikers(naam,pincode,rol,tijdelijk,aangemaakt,taal,zonder_pincode) VALUES(?,?,?,?,?,?,?)");
    const namen = new Map();
    const onthoud = (naam, extra) => {
      const n = tekst(naam).trim();
      if(!n) return;
      const b = namen.get(n.toLowerCase());
      namen.set(n.toLowerCase(), Object.assign({ naam: n }, b, extra || {}));
    };
    (Array.isArray(p.gebruikers) ? p.gebruikers : []).forEach(g => {
      if(typeof g === "string") onthoud(g);
      else if(g && typeof g === "object")
        onthoud(g.naam, {
          rol: rolVan(g.rol),
          pincode: /^scrypt\$/.test(String(g.pincode||"")) ? g.pincode : "",
          tijdelijk: g.tijdelijk ? 1 : 0,
          taal: TALEN.includes(String(g.taal || "")) ? String(g.taal) : "",
          zonderPincode: g.zonderPincode ? 1 : 0
        });
    });
    if(typeof p.gebruiker === "string") onthoud(p.gebruiker);
    // namen die alleen in de historie voorkomen halen we er ook bij
    db.prepare("SELECT DISTINCT trim(door) d FROM mutaties").all().forEach(r => {
      if(r.d && r.d !== "—") onthoud(r.d);
    });
    namen.forEach(g => inG.run(g.naam, g.pincode || "", g.rol || "medewerker",
                               g.pincode ? (g.tijdelijk || 0) : 1, nu(), g.taal || "",
                               g.zonderPincode || 0));
    gevenTijdelijkePincodes();
    if(!aantalBeheerders()){
      const eerste = db.prepare("SELECT naam FROM gebruikers ORDER BY naam").get();
      if(eerste) db.prepare("UPDATE gebruikers SET rol = 'beheerder' WHERE naam = ?").run(eerste.naam);
    }

    /* Kassabonnen. Ze staan alleen in back-ups van deze versie en nieuwer;
       een oudere back-up heeft ze niet en dan blijft de kassa gewoon leeg. */
    const inV = db.prepare(`INSERT OR IGNORE INTO verkopen
      (id,nr,tijd,door,betaalwijze,subtotaal,btw,korting,totaal,gegeven,wisselgeld,klant,notitie,soort,retour_van,
       bedrijf_id,bedrijf_naam,bedrijf_adres,bedrijf_kvk,bedrijf_btw,betaald,betaald_tijd,betaald_door)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
    const inVR = db.prepare(`INSERT INTO verkoopregels
      (id,verkoop_id,artikel_id,sku,naam,aantal,eenheid,prijs,btw,regel) VALUES(?,?,?,?,?,?,?,?,?,?)`);
    const bonLijst = Array.isArray(p.verkopen) ? p.verkopen : [];
    let hoogsteBon = 0;
    for(const v of bonLijst){
      const bonId = tekst(v && v.id) || uid();
      const bonNr = Number(v && v.nr) || 0;
      hoogsteBon = Math.max(hoogsteBon, bonNr);
      /* Oudere back-ups kennen geen bedrijf/betaald-status; dan is de bon
         gewoon (al) betaald, net als voor deze functie bestond. */
      const betaaldIn = v.betaald === undefined || v.betaald === null ? true : !!v.betaald;
      inV.run(bonId, bonNr, tekst(v.tijd) || nu(), tekst(v.door) || "—",
              betaalwijzeVan(v.betaalwijze),
              cent(v.subtotaal), cent(v.btw), cent(v.korting), cent(v.totaal),
              v.gegeven === null || v.gegeven === undefined ? null : cent(v.gegeven),
              v.wisselgeld === null || v.wisselgeld === undefined ? null : cent(v.wisselgeld),
              tekst(v.klant), tekst(v.notitie),
              v.soort === "retour" ? "retour" : "verkoop",
              tekst(v.retourVan) || null,
              tekst(v.bedrijfId) || null, tekst(v.bedrijfNaam), tekst(v.bedrijfAdres),
              tekst(v.bedrijfKvk), tekst(v.bedrijfBtw),
              betaaldIn ? 1 : 0, tekst(v.betaaldTijd) || null, tekst(v.betaaldDoor) || null);
      for(const r of (Array.isArray(v.regels) ? v.regels : [])){
        inVR.run(tekst(r.id) || uid(), bonId,
                 idKaart.get(tekst(r.artikelId)) || tekst(r.artikelId) || null,
                 tekst(r.sku), tekst(r.naam), geheel(r.aantal), tekst(r.eenheid),
                 cent(r.prijs), btwVan(r.btw), cent(r.regel));
      }
    }
    zetMeta("verkoopnr", Number(p.verkoopnr) > 0 ? Math.floor(Number(p.verkoopnr)) : hoogsteBon);

    zetMeta("volgnr", Number(p.volgnr) > 0 ? Math.floor(Number(p.volgnr)) : n + 1);
    if(p.inst && typeof p.inst === "object")
      zetMeta("inst", JSON.stringify(Object.assign({}, STD_INST, p.inst)));
    bumpVersie();
    return { artikelen: n, mutaties: mutatiesTotaal(), verkopen: bonLijst.length };
  });
}

/* CSV-import: bestaande SKU's worden bijgewerkt, nieuwe erbij. */
function importeerRijen(rijen){
  if(!Array.isArray(rijen)) throw new Fout("Geen rijen ontvangen.");
  return transactie(() => {
    let nieuw = 0, bij = 0;
    for(const r of rijen){
      const w = velden(r);
      if(!w.sku) continue;
      const best = db.prepare("SELECT id FROM artikelen WHERE lower(sku) = lower(?)").get(w.sku);
      if(best){
        const lev = bepaalLeverancier(r);
        db.prepare(`UPDATE artikelen SET sku=?, naam=?, barcode=?, magazijn=?, stelling=?, vak=?,
          aantal=?, "min"=?, eenheid=?, leverancier=?, leverancier_id=?, bestelaantal=?, verpakking=?,
          notitie=?, inkoop=?, verkoop=?, btw=? WHERE id=?`)
          .run(w.sku, w.naam || w.sku, w.barcode, w.magazijn, w.stelling, w.vak,
               nietNeg(r.aantal), w.min, w.eenheid, lev.naam, lev.id, w.bestelaantal, w.verpakking,
               w.notitie, w.inkoop, w.verkoop, w.btw, best.id);
        bij++;
      }else{
        const id = uid();
        const lev = bepaalLeverancier(r);
        db.prepare(`INSERT INTO artikelen
          (id,sku,naam,barcode,magazijn,stelling,vak,aantal,"min",eenheid,leverancier,leverancier_id,
           bestelaantal,verpakking,notitie,inkoop,verkoop,btw,aangemaakt)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(id, w.sku, w.naam || w.sku, w.barcode, w.magazijn, w.stelling, w.vak,
               nietNeg(r.aantal), w.min, w.eenheid, lev.naam, lev.id, w.bestelaantal, w.verpakking,
               w.notitie, w.inkoop, w.verkoop, w.btw, nu());
        zetMeta("volgnr", (Number(meta("volgnr")) || 1) + 1);
        nieuw++;
      }
    }
    bumpVersie();
    return { nieuw, bij };
  });
}

/* ---------------- Wissen ---------------- */

function wis(wat){
  return transactie(() => {
    if(wat === "historie"){
      db.exec("DELETE FROM mutaties");
      zetMeta("mutnr", 0);
    }else if(wat === "kassa"){
      /* Alleen de bonnen. De voorraad blijft staan zoals hij nu is: wat
         verkocht is, is verkocht — dat draai je terug met een retourbon en
         niet door de kassahistorie weg te gooien. */
      db.exec("DELETE FROM verkopen");
      zetMeta("verkoopnr", 0);
    }else if(wat === "alles"){
      db.exec("DELETE FROM verkopen; DELETE FROM fotos; DELETE FROM mutaties; DELETE FROM artikelen;");
      zetMeta("volgnr", 1);
      zetMeta("mutnr", 0);
      zetMeta("verkoopnr", 0);
      /* de leverancierslijst is een adresboek, geen voorraad: die blijft */
    }else{
      throw new Fout("Onbekende opdracht.");
    }
    bumpVersie();
    return true;
  });
}

module.exports = {
  open, sluit, handle, STD_INST, MUT_VENSTER, BOEK_TYPES, Fout,
  SCHEMA_VERSIE, schemaVersie, migreer, kolommen, kolomErbij, tabelBestaat,
  versie, transactie, uid,
  artikelen, artikel, nieuwArtikel, wijzigArtikel, verwijderArtikelen, zetArchief, bulkWijzig,
  leveranciers, leverancier, nieuweLeverancier, wijzigLeverancier, verwijderLeverancier,
  bedrijven, bedrijf, nieuwBedrijf, wijzigBedrijf, verwijderBedrijf,
  volgendeSku, zetVolgendNummer, foto,
  boek, boekEen, zetBesteld,
  BETAALWIJZEN, verkopen, verkoop, verkoopTotalen, nieuweVerkoop, retourneerVerkoop, zetVerkoopBetaald, kassaTop,
  mutaties, mutatie, mutatiesVanArtikel, mutatiesTotaal, zoekMutaties, draaiTerug, mutatiesPerGebruiker,
  waardeVerloop, verbruik, verbruikPerDag, bestellijst,
  ROLLEN, ROL_LABEL, rolVan, magPrijzen,
  TALEN, TAAL_STANDAARD, taalVan, zetEigenTaal,
  gebruikers, gebruiker, voegGebruikerToe, hernoemGebruiker, verwijderGebruiker,
  zetRol, zetPincode, resetPincode, zetZonderPincode, wijzigEigenPincode, aantalBeheerders,
  inloggen, uitloggen, sessie, sessieUren, ruimSessiesOp,
  tijdelijkePincodes, gevenTijdelijkePincodes, hashPincode, pincodeKlopt,
  apiSleutels, nieuweApiSleutel, verwijderApiSleutel, apiWie,
  inst, zetInst, state, backupJson,
  importeerBackup, importeerRijen, wis
};
