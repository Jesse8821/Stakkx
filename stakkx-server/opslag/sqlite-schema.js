"use strict";
/* =====================================================================
   Stakkx — opslag/sqlite-schema.js
   Verplaatst uit db.js, ongewijzigd in gedrag: het SQLite-schema, alle
   migraties (v2 t/m v13) en de kleine PRAGMA-gebaseerde hulpjes eromheen.
   Alles hier neemt de databasehandle (`db`) als expliciet argument in
   plaats van hem uit een module-brede variabele te lezen — dat is de
   enige structurele wijziging, zodat dit bestand straks ook door een
   Postgres-schema (opslag/postgres-schema.js) naast zich kan hebben
   zonder dat db.js zelf hoeft te weten welke van de twee actief is.

   Wijzigt het datamodel ooit, dan komt er hier een migratie bij — en straks
   ook, met hetzelfde versienummer en dezelfde naam, in postgres-schema.js.

   BELANGRIJK — sinds opslag/postgres-schema.js bestaat, moet een wijziging
   hier ALTIJD ook daar doorgevoerd worden (zelfde v, zelfde naam). Vergeet
   je dat, dan lopen de twee backends structureel uit elkaar. */

/* ---------------- Kleine hulpjes, lokaal voor dit bestand ----------------
   meta/zetMeta/uid/nu/transactie bestaan ook in db.js (en worden daar door
   veel meer functies gebruikt, dus die blijven daar staan) — hier zijn het
   simpele, letterlijk gelijke stand-alone versies die rechtstreeks tegen de
   meegegeven driver werken, zodat dit bestand op zichzelf kan draaien. */

function meta(db, sleutel){
  const r = db.prepare("SELECT waarde FROM meta WHERE sleutel = ?").get(sleutel);
  return r ? r.waarde : null;
}
function zetMeta(db, sleutel, waarde){
  db.prepare("INSERT INTO meta(sleutel,waarde) VALUES(?,?) " +
             "ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde")
    .run(sleutel, String(waarde));
}

let teller = 0;
function uid(){
  teller = (teller + 1) % 46656;
  return Date.now().toString(36) + teller.toString(36).padStart(3,"0") +
         Math.random().toString(36).slice(2,6);
}
const nu = () => new Date().toISOString();

/* Alles-of-niets, net als db.js's eigen transactie(): bij een fout wordt
   niets weggeschreven. Async omdat fn() hier soms een callback uit db.js
   (gevenTijdelijkePincodes) aanroept die zelf async is — voor SQLite zelf
   verandert er feitelijk niets, alles blijft synchroon onder de motorkap. */
async function transactie(db, fn){
  db.begin();
  try{
    const uit = await fn();
    db.commit();
    return uit;
  }catch(e){
    try{ db.rollback(); }catch(_){}
    throw e;
  }
}

/* ---------------- Schema ---------------- */

async function schema(db, stdInst, ctx){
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
  if(meta(db, "versie") === null) zetMeta(db, "versie", "1");
  if(meta(db, "volgnr") === null) zetMeta(db, "volgnr", "1");
  if(meta(db, "inst")   === null) zetMeta(db, "inst", JSON.stringify(stdInst));
  /* Een database die nog geen schemaversie kent, is de allereerste opzet.
     Ook een gloednieuwe database begint op 1 en loopt daarna alle migraties
     langs, zodat een verse installatie er precies zo uitziet als een
     bijgewerkte. */
  if(meta(db, "schemaversie") === null) zetMeta(db, "schemaversie", "1");
  await migreer(db, undefined, ctx);
}

/* ---------------- Migraties ----------------
   Verandert het datamodel, dan komt er hieronder een stap bij met een hoger
   nummer. Elke stap draait één keer, in een eigen transactie: gaat er iets
   mis, dan blijft de database staan zoals hij was. Zo kan een bestaande
   installatie altijd bijwerken zonder dat er gegevens verloren gaan. */

function kolommen(db, tabel){
  return db.prepare(`PRAGMA table_info(${tabel})`).all().map(r => r.name);
}
/* Kolom erbij zetten als hij er nog niet is (een tweede keer draaien mag). */
function kolomErbij(db, tabel, naam, definitie){
  if(kolommen(db, tabel).includes(naam)) return false;
  db.exec(`ALTER TABLE ${tabel} ADD COLUMN ${definitie}`);
  return true;
}
function tabelBestaat(db, naam){
  return !!db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(naam);
}

const MIGRATIES = [
  {
    v: 2,
    naam: "sneller zoeken in de historie van één artikel",
    doe(db){
      db.exec("CREATE INDEX IF NOT EXISTS ix_mut_art_tijd ON mutaties(artikel_id, tijd DESC)");
    }
  },
  {
    v: 3,
    naam: "inloggen met een pincode",
    async doe(db, ctx){
      kolomErbij(db, "gebruikers", "pincode",    "pincode TEXT NOT NULL DEFAULT ''");
      kolomErbij(db, "gebruikers", "rol",        "rol TEXT NOT NULL DEFAULT 'medewerker'");
      kolomErbij(db, "gebruikers", "tijdelijk",  "tijdelijk INTEGER NOT NULL DEFAULT 0");
      kolomErbij(db, "gebruikers", "aangemaakt", "aangemaakt TEXT NOT NULL DEFAULT ''");
      kolomErbij(db, "gebruikers", "mislukt",    "mislukt INTEGER NOT NULL DEFAULT 0");
      kolomErbij(db, "gebruikers", "wacht_tot",  "wacht_tot TEXT");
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
         Bij de eerste keer inloggen moet hij gewijzigd worden. Deze functie moet
         in db.js blijven staan (ook een publieke export daar), dus komt hij hier
         als callback binnen. */
      await ctx.gevenTijdelijkePincodes();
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
    doe(db){
      kolomErbij(db, "mutaties", "nr",                "nr INTEGER");
      kolomErbij(db, "mutaties", "terugdraaiing_van",  "terugdraaiing_van TEXT");
      kolomErbij(db, "mutaties", "teruggedraaid_door", "teruggedraaid_door TEXT");
      /* Bestaande regels krijgen op volgorde van tijd een nummer, zodat de
         historie ook met terugwerkende kracht te benoemen is: "mutatie #12". */
      const rijen = db.prepare("SELECT id FROM mutaties ORDER BY tijd ASC, rowid ASC").all();
      const zet = db.prepare("UPDATE mutaties SET nr = ? WHERE id = ?");
      rijen.forEach((r, i) => zet.run(i + 1, r.id));
      zetMeta(db, "mutnr", rijen.length);
      db.exec("CREATE INDEX IF NOT EXISTS ix_mut_nr ON mutaties(nr)");
    }
  },
  {
    v: 5,
    naam: "artikelen kunnen gearchiveerd worden",
    doe(db){
      kolomErbij(db, "artikelen", "gearchiveerd",      "gearchiveerd INTEGER NOT NULL DEFAULT 0");
      kolomErbij(db, "artikelen", "gearchiveerd_tijd", "gearchiveerd_tijd TEXT");
      db.exec("CREATE INDEX IF NOT EXISTS ix_art_archief ON artikelen(gearchiveerd)");
    }
  },
  {
    v: 6,
    naam: "leveranciers worden een eigen lijst",
    doe(db){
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
      kolomErbij(db, "artikelen", "leverancier_id", "leverancier_id TEXT");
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
      if(verslag.length) zetMeta(db, "leveranciersSamengevoegd", JSON.stringify(verslag));
    }
  },
  {
    v: 7,
    naam: "verplaatsen tussen locaties en aantal per verpakking",
    doe(db){
      kolomErbij(db, "mutaties", "van_locatie",  "van_locatie TEXT");
      kolomErbij(db, "mutaties", "naar_locatie", "naar_locatie TEXT");
      kolomErbij(db, "artikelen", "verpakking",  "verpakking INTEGER NOT NULL DEFAULT 0");
    }
  },
  {
    v: 8,
    naam: "een vrij notitieveld bij het artikel",
    doe(db){
      /* Ruimte voor wat niet in een vakje past: hoe je het bestelt, waar het
         voor gebruikt wordt, welke maat de vervanger heeft. Los van de
         "besteld"-notitie, want die hoort bij één bestelling. */
      kolomErbij(db, "artikelen", "notitie", "notitie TEXT NOT NULL DEFAULT ''");
    }
  },
  {
    v: 9,
    naam: "iedere gebruiker zijn eigen taal",
    doe(db){
      /* De taal hoort bij de persoon, niet bij de computer: in een magazijn
         staat één scherm waar meerdere mensen achter elkaar op inloggen.
         Leeg betekent "nog niet gekozen" en valt terug op het Nederlands —
         zo verandert er niets voor wie er al mee werkte. */
      kolomErbij(db, "gebruikers", "taal", "taal TEXT NOT NULL DEFAULT ''");
    }
  },
  {
    v: 10,
    naam: "kassa: bonnen en bonregels",
    doe(db){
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
      if(meta(db, "verkoopnr") === null) zetMeta(db, "verkoopnr", "0");
    }
  },
  {
    v: 11,
    naam: "bedrijven en zakelijke aankopen (ook op rekening)",
    doe(db){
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
      kolomErbij(db, "verkopen", "bedrijf_id",     "bedrijf_id TEXT");
      kolomErbij(db, "verkopen", "bedrijf_naam",   "bedrijf_naam TEXT NOT NULL DEFAULT ''");
      kolomErbij(db, "verkopen", "bedrijf_adres",  "bedrijf_adres TEXT NOT NULL DEFAULT ''");
      kolomErbij(db, "verkopen", "bedrijf_kvk",    "bedrijf_kvk TEXT NOT NULL DEFAULT ''");
      kolomErbij(db, "verkopen", "bedrijf_btw",    "bedrijf_btw TEXT NOT NULL DEFAULT ''");
      kolomErbij(db, "verkopen", "betaald",        "betaald INTEGER NOT NULL DEFAULT 1");
      kolomErbij(db, "verkopen", "betaald_tijd",   "betaald_tijd TEXT");
      kolomErbij(db, "verkopen", "betaald_door",   "betaald_door TEXT");
      db.exec("CREATE INDEX IF NOT EXISTS ix_verk_bedrijf ON verkopen(bedrijf_id)");
      db.exec("CREATE INDEX IF NOT EXISTS ix_verk_openstaand ON verkopen(betaalwijze, betaald)");
    }
  },
  {
    v: 12,
    naam: "inloggen zonder pincode (per gebruiker)",
    doe(db){
      /* Een beheerder kan dit per collega aanzetten: die logt dan in door
         gewoon zijn naam aan te klikken, zonder pincode. Handig voor een
         gedeeld toestel op de vloer; het blijft per persoon een bewuste keuze. */
      kolomErbij(db, "gebruikers", "zonder_pincode", "zonder_pincode INTEGER NOT NULL DEFAULT 0");
    }
  },
  {
    v: 13,
    naam: "API-sleutels voor derde partijen",
    doe(db){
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
  },
  {
    v: 14,
    naam: "eigen AI-assistent per gebruiker",
    doe(db){
      /* Elke collega kan zijn eigen AI-API koppelen (bring-your-own-key) om
         de chat-assistent te gebruiken. Anders dan de pincode moet deze
         sleutel omkeerbaar blijven — de server stuurt hem bij elke vraag
         door naar de AI-dienst — dus staat hij als platte tekst in de
         database, nooit als hash. Hij verlaat de server verder nooit: niet
         via een API-antwoord (alleen gemaskeerd) en niet via een back-up. */
      kolomErbij(db, "gebruikers", "ai_eindpunt", "ai_eindpunt TEXT NOT NULL DEFAULT ''");
      kolomErbij(db, "gebruikers", "ai_model",    "ai_model TEXT NOT NULL DEFAULT ''");
      kolomErbij(db, "gebruikers", "ai_sleutel",  "ai_sleutel TEXT NOT NULL DEFAULT ''");
    }
  },
  {
    v: 15,
    naam: "offertes en facturen",
    doe(db){
      /* Offertes, facturen en creditnota's staan samen in één tabel: ze hebben
         dezelfde vorm (klant, regels, bedragen) en een offerte wordt met één
         klik een factuur. De klantgegevens zijn een momentopname, net als op
         een kassabon — verandert het adres van een bedrijf, dan blijft een
         verstuurde factuur kloppen.

         nr is leeg zolang een factuur concept is. Een factuurnummer moet
         doorlopend zijn zonder gaten; daarom krijgt een factuur pas een
         nummer op het moment dat hij definitief wordt, en kan een concept
         wél weggegooid worden. */
      db.exec(`
        CREATE TABLE IF NOT EXISTS documenten (
          id                TEXT PRIMARY KEY,
          soort             TEXT NOT NULL DEFAULT 'factuur',  -- offerte | factuur | creditnota
          nr                TEXT NOT NULL DEFAULT '',
          status            TEXT NOT NULL DEFAULT 'concept',
          datum             TEXT NOT NULL DEFAULT '',          -- JJJJ-MM-DD
          vervaldatum       TEXT NOT NULL DEFAULT '',          -- factuur: betalen voor · offerte: geldig tot
          referentie        TEXT NOT NULL DEFAULT '',
          bedrijf_id        TEXT,
          bedrijf_naam      TEXT NOT NULL DEFAULT '',
          bedrijf_contact   TEXT NOT NULL DEFAULT '',
          bedrijf_adres     TEXT NOT NULL DEFAULT '',
          bedrijf_email     TEXT NOT NULL DEFAULT '',
          bedrijf_kvk       TEXT NOT NULL DEFAULT '',
          bedrijf_btw       TEXT NOT NULL DEFAULT '',
          voorraad_afboeken INTEGER NOT NULL DEFAULT 0,
          afgeboekt         INTEGER NOT NULL DEFAULT 0,
          subtotaal         REAL NOT NULL DEFAULT 0,
          btw               REAL NOT NULL DEFAULT 0,
          totaal            REAL NOT NULL DEFAULT 0,
          opmerking         TEXT NOT NULL DEFAULT '',
          van_offerte       TEXT,
          factuur_id        TEXT,
          credit_van        TEXT,
          aangemaakt        TEXT NOT NULL DEFAULT '',
          aangemaakt_door   TEXT NOT NULL DEFAULT '',
          gewijzigd         TEXT NOT NULL DEFAULT '',
          definitief_tijd   TEXT,
          verzonden_tijd    TEXT,
          betaald_tijd      TEXT,
          betaald_door      TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_doc_soort   ON documenten(soort, status);
        CREATE INDEX IF NOT EXISTS ix_doc_bedrijf ON documenten(bedrijf_id);
        CREATE UNIQUE INDEX IF NOT EXISTS ux_doc_nr ON documenten(nr) WHERE nr <> '';

        CREATE TABLE IF NOT EXISTS documentregels (
          id           TEXT PRIMARY KEY,
          document_id  TEXT NOT NULL REFERENCES documenten(id) ON DELETE CASCADE,
          positie      INTEGER NOT NULL DEFAULT 0,
          artikel_id   TEXT,
          sku          TEXT NOT NULL DEFAULT '',
          omschrijving TEXT NOT NULL DEFAULT '',
          aantal       REAL NOT NULL DEFAULT 0,
          eenheid      TEXT NOT NULL DEFAULT '',
          prijs        REAL NOT NULL DEFAULT 0,    -- stuksprijs exclusief btw
          korting      REAL NOT NULL DEFAULT 0,    -- procent op deze regel
          btw          INTEGER NOT NULL DEFAULT 21,
          regel        REAL NOT NULL DEFAULT 0     -- na korting, exclusief btw
        );
        CREATE INDEX IF NOT EXISTS ix_docregel_doc ON documentregels(document_id);
        CREATE INDEX IF NOT EXISTS ix_docregel_art ON documentregels(artikel_id);
      `);
    }
  },
  {
    v: 16,
    naam: "klanten: particulier of zakelijk",
    doe(db){
      /* De lijst met bedrijven wordt een klantenlijst: er komen ook
         particulieren in. Bestaande klanten zijn zakelijk. Twee particulieren
         mogen dezelfde naam hebben (er zijn veel Jansens); de unieke naam
         geldt daarom alleen nog voor zakelijke klanten. */
      kolomErbij(db, "bedrijven", "soort", "soort TEXT NOT NULL DEFAULT 'zakelijk'");
      db.exec(`
        DROP INDEX IF EXISTS ux_bedr_naam;
        CREATE UNIQUE INDEX IF NOT EXISTS ux_bedr_naam_zakelijk ON bedrijven(lower(trim(naam))) WHERE soort = 'zakelijk';
      `);
      /* Op het document komt ook de soort en het telefoonnummer mee in de
         momentopname: een particulier heeft vaak geen e-mail. */
      kolomErbij(db, "documenten", "bedrijf_soort",    "bedrijf_soort TEXT NOT NULL DEFAULT 'zakelijk'");
      kolomErbij(db, "documenten", "bedrijf_telefoon", "bedrijf_telefoon TEXT NOT NULL DEFAULT ''");
    }
  },
  {
    v: 17,
    naam: "offertes: KOR, soort werk en budget",
    doe(db){
      /* kor: stond de kleineondernemersregeling aan toen het document
         gemaakt werd? Een momentopname, zodat een oude factuur nooit
         verandert als de instelling later omgaat.
         werksoort: "build" of "dienst" (leeg = niet gekozen).
         budget: wat de klant wil uitgeven. Alleen voor jezelf; het komt nooit
         op de offerte, de PDF of in de mail. */
      kolomErbij(db, "documenten", "kor",       "kor INTEGER NOT NULL DEFAULT 0");
      kolomErbij(db, "documenten", "werksoort", "werksoort TEXT NOT NULL DEFAULT ''");
      kolomErbij(db, "documenten", "budget",    "budget REAL");
    }
  },
  {
    v: 18,
    naam: "artikelen zonder voorraad (diensten, arbeid)",
    doe(db){
      /* geen_voorraad = 1: van dit artikel wordt geen aantal bijgehouden.
         Het is altijd te verkopen en komt nooit op de bestellijst. */
      kolomErbij(db, "artikelen", "geen_voorraad", "geen_voorraad INTEGER NOT NULL DEFAULT 0");
    }
  },
  {
    v: 19,
    naam: "link bij een artikel",
    doe(db){
      /* link: een webadres bij het artikel, bijvoorbeeld de productpagina
         bij de leverancier. Leeg = geen link. */
      kolomErbij(db, "artikelen", "link", "link TEXT NOT NULL DEFAULT ''");
    }
  },
  {
    v: 20,
    naam: "weergave per gebruiker (thema en menu)",
    doe(db){
      /* voorkeuren: een klein JSON-object met wat iemand voor zijn eigen
         scherm kiest — licht of donker thema en hoe het menu zich gedraagt.
         Leeg = nog niets gekozen; dan geldt wat het bedrijf heeft ingesteld. */
      kolomErbij(db, "gebruikers", "voorkeuren", "voorkeuren TEXT NOT NULL DEFAULT ''");
    }
  },
  {
    v: 21,
    naam: "besteld aantal bij de Besteld-tag",
    doe(db){
      /* besteld_aantal: hoeveel er besteld is toen de tag gezet werd. Bij
         inboeken gaat het binnengekomen aantal eraf; is alles binnen, dan
         verdwijnt de tag vanzelf. 0 = onbekend: dan haalt de eerste
         inboeking de tag weg. */
      kolomErbij(db, "artikelen", "besteld_aantal", "besteld_aantal INTEGER NOT NULL DEFAULT 0");
    }
  },
  {
    v: 22,
    naam: "logboek van beheeracties",
    doe(db){
      /* Wie heeft een pincode gereset, een rol gewijzigd, een prijs aangepast
         of een instelling veranderd? Alleen-lezen voor de beheerder. */
      db.exec(`
        CREATE TABLE IF NOT EXISTS beheerlog (
          id        TEXT PRIMARY KEY,
          tijd      TEXT NOT NULL DEFAULT '',
          door      TEXT NOT NULL DEFAULT '',
          actie     TEXT NOT NULL DEFAULT '',
          onderwerp TEXT NOT NULL DEFAULT '',
          details   TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS ix_beheerlog_tijd ON beheerlog(tijd DESC);
      `);
    }
  },
  {
    v: 23,
    naam: "telrondes (inventarisatie)",
    doe(db){
      /* Een telronde: per locatie tellen. verwacht is wat er volgens Stakkx
         lag toen de ronde begon; die zien alleen beheerders. Bij afronden
         wordt het verschil als correctie geboekt, met de boekingen tijdens
         het tellen meegerekend. */
      db.exec(`
        CREATE TABLE IF NOT EXISTS telrondes (
          id             TEXT PRIMARY KEY,
          nr             INTEGER NOT NULL DEFAULT 0,
          naam           TEXT NOT NULL DEFAULT '',
          magazijn       TEXT NOT NULL DEFAULT '',
          stelling       TEXT NOT NULL DEFAULT '',
          status         TEXT NOT NULL DEFAULT 'open',
          aangemaakt     TEXT NOT NULL DEFAULT '',
          door           TEXT NOT NULL DEFAULT '',
          afgerond_tijd  TEXT,
          afgerond_door  TEXT
        );
        CREATE TABLE IF NOT EXISTS telregels (
          id          TEXT PRIMARY KEY,
          telronde_id TEXT NOT NULL REFERENCES telrondes(id) ON DELETE CASCADE,
          artikel_id  TEXT NOT NULL,
          verwacht    INTEGER NOT NULL DEFAULT 0,
          geteld      INTEGER,
          door        TEXT NOT NULL DEFAULT '',
          tijd        TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_telregel_ronde ON telregels(telronde_id);
      `);
    }
  },
  {
    v: 24,
    naam: "inkooporders",
    doe(db){
      /* Een echte bestelling bij een leverancier: nummer, verwachte
         leverdatum en per regel hoeveel er al binnen is. */
      db.exec(`
        CREATE TABLE IF NOT EXISTS inkooporders (
          id               TEXT PRIMARY KEY,
          nr               TEXT NOT NULL DEFAULT '',
          leverancier_id   TEXT,
          leverancier_naam TEXT NOT NULL DEFAULT '',
          leverancier_email TEXT NOT NULL DEFAULT '',
          status           TEXT NOT NULL DEFAULT 'concept',
          datum            TEXT NOT NULL DEFAULT '',
          verwacht         TEXT NOT NULL DEFAULT '',
          notitie          TEXT NOT NULL DEFAULT '',
          aangemaakt       TEXT NOT NULL DEFAULT '',
          door             TEXT NOT NULL DEFAULT '',
          besteld_tijd     TEXT,
          ontvangen_tijd   TEXT
        );
        CREATE TABLE IF NOT EXISTS inkoopregels (
          id         TEXT PRIMARY KEY,
          order_id   TEXT NOT NULL REFERENCES inkooporders(id) ON DELETE CASCADE,
          positie    INTEGER NOT NULL DEFAULT 0,
          artikel_id TEXT,
          sku        TEXT NOT NULL DEFAULT '',
          naam       TEXT NOT NULL DEFAULT '',
          eenheid    TEXT NOT NULL DEFAULT '',
          aantal     INTEGER NOT NULL DEFAULT 0,
          ontvangen  INTEGER NOT NULL DEFAULT 0,
          prijs      REAL
        );
        CREATE INDEX IF NOT EXISTS ix_inkoopregel_order ON inkoopregels(order_id);
      `);
    }
  },
  {
    v: 25,
    naam: "serienummers",
    doe(db){
      /* serienummer_verplicht: bij verkoop en op de factuur moet per stuk een
         serienummer ingevuld worden (handig voor garantie op onderdelen).
         De serienummers zelf staan als tekst bij de regel, één per regel. */
      kolomErbij(db, "artikelen", "serienummer_verplicht", "serienummer_verplicht INTEGER NOT NULL DEFAULT 0");
      kolomErbij(db, "verkoopregels", "serienummers", "serienummers TEXT NOT NULL DEFAULT ''");
      kolomErbij(db, "documentregels", "serienummers", "serienummers TEXT NOT NULL DEFAULT ''");
    }
  },
  {
    v: 26,
    naam: "prijshistorie",
    doe(db){
      /* Elke keer dat de inkoop- of verkoopprijs verandert een regel erbij.
         De waardegrafiek rekent daarmee met de prijs van toen, en de marge
         op een verkoop met de inkoopprijs van dat moment. De huidige prijzen
         gaan er meteen in als beginstand. */
      db.exec(`
        CREATE TABLE IF NOT EXISTS prijshistorie (
          id         TEXT PRIMARY KEY,
          artikel_id TEXT NOT NULL,
          tijd       TEXT NOT NULL DEFAULT '',
          inkoop     REAL,
          verkoop    REAL,
          door       TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS ix_prijs_art ON prijshistorie(artikel_id, tijd);
      `);
      const rijen = db.prepare("SELECT id, inkoop, verkoop, aangemaakt FROM artikelen").all();
      const inP = db.prepare("INSERT INTO prijshistorie(id,artikel_id,tijd,inkoop,verkoop,door) VALUES(?,?,?,?,?,?)");
      for(const r of rijen) inP.run(uid(), r.id, r.aangemaakt || new Date().toISOString(), r.inkoop, r.verkoop, "—");
    }
  },
  {
    v: 27,
    naam: "meerdere foto's per artikel",
    doe(db){
      /* De eerste foto blijft in "fotos" staan (de hoofdfoto, zoals altijd).
         Extra foto's komen hier, met een volgorde. */
      db.exec(`
        CREATE TABLE IF NOT EXISTS extrafotos (
          id         TEXT PRIMARY KEY,
          artikel_id TEXT NOT NULL REFERENCES artikelen(id) ON DELETE CASCADE,
          positie    INTEGER NOT NULL DEFAULT 0,
          mime       TEXT NOT NULL DEFAULT 'image/jpeg',
          data       BLOB NOT NULL,
          tijd       TEXT NOT NULL DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS ix_extrafoto_art ON extrafotos(artikel_id, positie);
      `);
    }
  },
  {
    v: 28,
    naam: "betaalherinneringen",
    doe(db){
      /* Hoe vaak en wanneer er een herinnering is gestuurd voor een factuur
         die over de vervaldatum is. */
      kolomErbij(db, "documenten", "herinneringen", "herinneringen INTEGER NOT NULL DEFAULT 0");
      kolomErbij(db, "documenten", "herinnering_tijd", "herinnering_tijd TEXT");
    }
  }
];

/* Hoogste versienummer dat deze uitvoering van Stakkx kent. */
const SCHEMA_VERSIE = MIGRATIES.reduce((h, m) => Math.max(h, m.v), 1);

function schemaVersie(db){ return Number(meta(db, "schemaversie")) || 1; }

/* ctx = { gevenTijdelijkePincodes } — een callback die in db.js blijft staan
   (zie migratie v3 hierboven) en hier alleen wordt doorgegeven. */
async function migreer(db, stil, ctx){
  const context = ctx || { gevenTijdelijkePincodes: async () => {} };
  let huidig = schemaVersie(db);
  if(huidig > SCHEMA_VERSIE)
    throw new Error(
      `De gegevens zijn gemaakt met een nieuwere versie van Stakkx (databaseversie ${huidig}, ` +
      `dit programma kent ${SCHEMA_VERSIE}). Werk Stakkx bij op deze computer.`);
  const gedaan = [];
  for(const m of MIGRATIES){
    if(m.v <= huidig) continue;
    await transactie(db, async () => {
      await m.doe(db, context);
      zetMeta(db, "schemaversie", m.v);
    });
    huidig = m.v;
    gedaan.push(m);
    if(!stil) console.log(`  Database bijgewerkt naar versie ${m.v} — ${m.naam}`);
  }
  return gedaan;
}

module.exports = {
  schema, migreer, kolommen, kolomErbij, tabelBestaat, SCHEMA_VERSIE, schemaVersie
};
