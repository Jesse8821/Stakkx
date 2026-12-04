"use strict";
/* =====================================================================
   Migraties — draait een oude database (versie 1) bij naar de nieuwste
   vorm en controleert dat er onderweg niets verdwijnt.

   De SQL hieronder is het schema zoals het er bij de allereerste versie
   uitzag. Dat blijft expres staan: elke nieuwe migratie wordt zo altijd
   getest vanaf het echte beginpunt.
   ===================================================================== */

const fs   = require("node:fs");
const os   = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { test, eis, eisGelijk, eisFout, rapport } = require("./hulp.js");
const db = require("../db.js");

const map = fs.mkdtempSync(path.join(os.tmpdir(), "stakkx-mig-"));
const pad = n => path.join(map, n);

const SCHEMA_V1 = `
  CREATE TABLE artikelen (
    id TEXT PRIMARY KEY, sku TEXT NOT NULL, naam TEXT NOT NULL DEFAULT '',
    barcode TEXT NOT NULL DEFAULT '', magazijn TEXT NOT NULL DEFAULT '',
    stelling TEXT NOT NULL DEFAULT '', vak TEXT NOT NULL DEFAULT '',
    aantal INTEGER NOT NULL DEFAULT 0, "min" INTEGER NOT NULL DEFAULT 0,
    eenheid TEXT NOT NULL DEFAULT 'stuks', leverancier TEXT NOT NULL DEFAULT '',
    bestelaantal INTEGER NOT NULL DEFAULT 0, inkoop REAL, verkoop REAL,
    btw INTEGER NOT NULL DEFAULT 21, aangemaakt TEXT NOT NULL DEFAULT '',
    besteld_tijd TEXT, besteld_door TEXT, besteld_notitie TEXT,
    foto_versie INTEGER NOT NULL DEFAULT 0);
  CREATE UNIQUE INDEX ux_art_sku ON artikelen(lower(sku));
  CREATE INDEX ix_art_barcode ON artikelen(barcode);
  CREATE INDEX ix_art_magazijn ON artikelen(magazijn);
  CREATE TABLE fotos (
    artikel_id TEXT PRIMARY KEY REFERENCES artikelen(id) ON DELETE CASCADE,
    mime TEXT NOT NULL DEFAULT 'image/jpeg', data BLOB NOT NULL);
  CREATE TABLE mutaties (
    id TEXT PRIMARY KEY, artikel_id TEXT, sku TEXT NOT NULL DEFAULT '',
    naam TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'in',
    aantal INTEGER NOT NULL DEFAULT 0, van INTEGER NOT NULL DEFAULT 0,
    naar INTEGER NOT NULL DEFAULT 0, door TEXT NOT NULL DEFAULT '',
    notitie TEXT NOT NULL DEFAULT '', tijd TEXT NOT NULL DEFAULT '');
  CREATE INDEX ix_mut_tijd ON mutaties(tijd DESC);
  CREATE INDEX ix_mut_art ON mutaties(artikel_id);
  CREATE INDEX ix_mut_door ON mutaties(door);
  CREATE TABLE gebruikers (naam TEXT PRIMARY KEY);
  CREATE TABLE meta (sleutel TEXT PRIMARY KEY, waarde TEXT NOT NULL);
`;

/* Een database zoals hij op de magazijncomputer stond voor de verbouwing. */
function maakOudeDatabase(bestand){
  const d = new DatabaseSync(bestand);
  d.exec(SCHEMA_V1);
  d.exec(`
    INSERT INTO artikelen (id,sku,naam,barcode,magazijn,stelling,vak,aantal,"min",eenheid,
      leverancier,bestelaantal,inkoop,verkoop,btw,aangemaakt)
    VALUES ('a1','SF-1001','Kartonnen doos 40x30x30','8712345678906','A','12','3',250,50,'stuks',
            'Verpakking BV',500,0.85,1.95,21,'2026-08-17T09:00:00.000Z'),
           ('a2','SF-1002','Tape transparant 50mm','8712345678913','A','12','4',69,24,'rollen',
            'Verpakking BV',72,1.2,2.75,21,'2026-08-17T09:01:00.000Z'),
           ('a3','SF-1003','Pallet europallet','','B','1','1',64,20,'stuks',
            'Houthandel Jansen',40,12.5,24.95,21,'2026-08-17T09:02:00.000Z');
    INSERT INTO mutaties (id,artikel_id,sku,naam,type,aantal,van,naar,door,notitie,tijd)
    VALUES ('m1','a1','SF-1001','Kartonnen doos 40x30x30','in',250,0,250,'jesse','Beginvoorraad','2026-08-17T09:00:00.000Z'),
           ('m2','a2','SF-1002','Tape transparant 50mm','in',69,0,69,'jesse','Beginvoorraad','2026-08-17T09:01:00.000Z');
    INSERT INTO artikelen (id,sku,naam,leverancier,aangemaakt)
    VALUES ('a4','SF-1004','Tape breed',' verpakking  bv ','2026-08-17T09:03:00.000Z'),
           ('a5','SF-1005','Krimpfolie','VERPAKKING BV','2026-08-17T09:04:00.000Z');
    INSERT INTO gebruikers (naam) VALUES ('jesse'),('anke'),('ingo');
    INSERT INTO meta (sleutel,waarde) VALUES ('versie','30'),('volgnr','7'),
      ('inst','{"bedrijf":"Stakkx","thema":"donker","accent":"#3b9eff","skuPrefix":"SF-","skuStart":1001}');
  `);
  d.close();
}

async function draai(){
  await test("een verse database staat meteen op de nieuwste schemaversie", async () => {
    await db.open(pad("vers.db"));
    eisGelijk(await db.schemaVersie(), db.SCHEMA_VERSIE, "schemaversie van een nieuwe database");
    await db.sluit();
  });

  await test("een oude database (versie 1) wordt bijgewerkt", async () => {
    maakOudeDatabase(pad("oud.db"));
    await db.open(pad("oud.db"));
    eisGelijk(await db.schemaVersie(), db.SCHEMA_VERSIE, "schemaversie na bijwerken");
    await db.sluit();
  });

  await test("bij het bijwerken gaan er geen gegevens verloren", async () => {
    await db.open(pad("oud.db"));
    const arts = await db.artikelen();
    eisGelijk(arts.length, 5, "aantal artikelen");
    const doos = arts.find(a => a.sku === "SF-1001");
    eisGelijk(doos.aantal, 250, "voorraad van de doos");
    eisGelijk(doos.naam, "Kartonnen doos 40x30x30", "naam van de doos");
    eisGelijk(doos.leverancier, "Verpakking BV", "leverancier");
    eisGelijk(await db.mutatiesTotaal(), 2, "aantal mutaties");
    eisGelijk((await db.gebruikers()).length, 3, "aantal gebruikers");
    eisGelijk((await db.inst()).skuPrefix, "SF-", "instellingen blijven staan");
    await db.sluit();
  });

  await test("bijwerken geeft iedereen een taalveld, zonder iets te veranderen", async () => {
    await db.open(pad("oud.db"));
    eis(db.SCHEMA_VERSIE >= 9, "de taalkolom hoort bij versie 9 of hoger");
    for(const g of await db.gebruikers()){
      /* leeg in de database = nog niet gekozen, en dat leest als Nederlands.
         Zo verandert er niets voor wie er al mee werkte. */
      eisGelijk((await db.gebruiker(g.naam)).taal, "", "nog geen keuze voor " + g.naam);
      eisGelijk(g.taal, "nl", "en dus het Nederlands voor " + g.naam);
    }
    await db.sluit();
  });

  await test("een bijgewerkte database kan meteen afrekenen", async () => {
    await db.open(pad("oud.db"));
    eis(db.SCHEMA_VERSIE >= 10, "de kassa hoort bij versie 10 of hoger");
    eis((await db.tabelBestaat("verkopen")) && (await db.tabelBestaat("verkoopregels")), "de kassatabellen staan er");
    eisGelijk(await db.verkopen({}), [], "en er zijn nog geen bonnen");
    /* een bestaand artikel een verkoopprijs geven en verkopen: de kassa werkt
       dus ook op gegevens die al jaren in de database staan */
    const doos = (await db.artikelen()).find(a => a.sku === "SF-1001");
    await db.wijzigArtikel(doos.id, Object.assign({}, doos, { verkoop: "2,50", btw: 21 }));
    const v = (await db.nieuweVerkoop({ regels:[{ artikelId: doos.id, aantal: 2 }], door:"Jesse" })).verkoop;
    eisGelijk(v.totaal, 6.05, "2 x 2,50 met 21% btw");
    eisGelijk((await db.artikel(doos.id)).aantal, 248, "en de oude voorraad is bijgewerkt");
    await db.wis("kassa");
    await db.sluit();
  });

  await test("een bijgewerkte database kan meteen zakelijk verkopen, ook op rekening", async () => {
    await db.open(pad("oud.db"));
    eis(db.SCHEMA_VERSIE >= 11, "bedrijven horen bij versie 11 of hoger");
    eis(await db.tabelBestaat("bedrijven"), "de bedrijventabel staat er");
    const b = await db.nieuwBedrijf({ naam: "Testbedrijf BV", btwNummer: "NL123456789B01" });
    const doos = (await db.artikelen()).find(a => a.sku === "SF-1001");
    const v = (await db.nieuweVerkoop({
      regels: [{ artikelId: doos.id, aantal: 1 }],
      betaalwijze: "op_rekening", bedrijfId: b.id, door: "Jesse"
    })).verkoop;
    eisGelijk(v.betaald, false, "op rekening is nog niet betaald");
    eisGelijk(v.bedrijfNaam, "Testbedrijf BV", "bedrijfsnaam staat op de bon");
    await db.zetVerkoopBetaald(v.id, true, "Jesse");
    eisGelijk((await db.verkoop(v.id)).betaald, true, "en kan als betaald worden afgevinkt");
    await db.wis("kassa");
    await db.sluit();
  });

  await test("een bijgewerkte database krijgt de kolommen voor de eigen AI-assistent (versie 14)", async () => {
    await db.open(pad("oud.db"));
    eis(db.SCHEMA_VERSIE >= 14, "de AI-kolommen horen bij versie 14 of hoger");
    const kolommen = await db.kolommen("gebruikers");
    for(const k of ["ai_eindpunt", "ai_model", "ai_sleutel"]) eis(kolommen.includes(k), `kolom ${k} ontbreekt`);
    /* een bestaande gebruiker uit de oude database heeft nog niets ingesteld */
    const iemand = (await db.gebruikers())[0];
    const a = await db.mijnAi(iemand.naam);
    eis(a.heeftSleutel === false, "geen sleutel voor wie er al was, niets is stiekem ingevuld");
    await db.sluit();
  });

  await test("losse leverancierteksten worden één leverancier", async () => {
    await db.open(pad("oud.db"));
    const lijst = await db.leveranciers();
    const namen = lijst.map(l => l.naam).sort();
    eisGelijk(namen, ["Houthandel Jansen","Verpakking BV"], "ontdubbeld op naam");

    /* "Verpakking BV", " verpakking  bv " en "VERPAKKING BV" zijn dezelfde
       partij; de meest gebruikte schrijfwijze wint. */
    const verpakking = lijst.find(l => l.naam === "Verpakking BV");
    eisGelijk(verpakking.artikelen, 4, "vier artikelen aan Verpakking BV");
    const arts = (await db.artikelen()).filter(a => a.leverancierId === verpakking.id);
    eisGelijk(arts.length, 4, "de artikelen wijzen naar de leverancier");
    eis(arts.every(a => a.leverancier === "Verpakking BV"), "en dragen allemaal dezelfde schrijfwijze");
    await db.sluit();
  });

  await test("de app kan laten zien wat er is samengevoegd", async () => {
    await db.open(pad("oud.db"));
    const verslag = (await db.state()).leveranciersSamengevoegd;
    eis(Array.isArray(verslag) && verslag.length === 1, "één samenvoeging gemeld");
    eisGelijk(verslag[0].naam, "Verpakking BV");
    eisGelijk(verslag[0].varianten.length, 3, "drie schrijfwijzen: " + verslag[0].varianten.join(" / "));
    await db.sluit();
  });

  await test("nog een keer openen verandert niets meer", async () => {
    await db.open(pad("oud.db"));
    const gedaan = await db.migreer(true);
    eisGelijk(gedaan.length, 0, "aantal migraties bij de tweede keer");
    eisGelijk(await db.schemaVersie(), db.SCHEMA_VERSIE, "schemaversie blijft gelijk");
    await db.sluit();
  });

  await test("een verse en een bijgewerkte database hebben dezelfde vorm", () => {
    /* Kolommen en indexen vergelijken, niet de letterlijke SQL-tekst: die
       verschilt in spaties zonder dat de vorm anders is. */
    const vorm = bestand => {
      const d = new DatabaseSync(bestand);
      const tabellen = d.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      ).all().map(r => r.name);
      const uit = {};
      for(const t of tabellen){
        uit[t] = d.prepare(`PRAGMA table_info(${t})`).all()
          .map(k => `${k.name} ${k.type} ${k.notnull} ${k.dflt_value === null ? "" : k.dflt_value}`)
          .sort();
      }
      uit["(indexen)"] = d.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      ).all().map(r => r.name);
      d.close();
      return uit;
    };
    eisGelijk(vorm(pad("oud.db")), vorm(pad("vers.db")), "vorm van de database");
  });

  await test("een database van versie 15 met klant en factuur migreert netjes (klanten, KOR)", async () => {
    /* Eerst een gewone database met een klant, een definitieve factuur en
       een offerte; daarna de kolommen van 16 en 17 eraf halen, zodat het
       precies een database van versie 15 is. */
    await db.open(pad("v15.db"));
    const k = await db.nieuwBedrijf({ naam: "Testbedrijf BV", kvkNummer: "00000000" });
    const f = await db.nieuwDocument({ soort: "factuur", bedrijfId: k.id,
      regels: [{ omschrijving: "Test", aantal: 1, prijs: 10, btw: 21 }] }, "Jesse");
    const nr = (await db.maakDefinitief(f.id, "Jesse")).document.nr;
    await db.sluit();
    const d = new DatabaseSync(pad("v15.db"));
    d.exec(`
      DROP INDEX ux_bedr_naam_zakelijk;
      ALTER TABLE bedrijven DROP COLUMN soort;
      CREATE UNIQUE INDEX ux_bedr_naam ON bedrijven(lower(trim(naam)));
      ALTER TABLE documenten DROP COLUMN bedrijf_soort;
      ALTER TABLE documenten DROP COLUMN bedrijf_telefoon;
      ALTER TABLE documenten DROP COLUMN kor;
      ALTER TABLE documenten DROP COLUMN werksoort;
      ALTER TABLE documenten DROP COLUMN budget;
      UPDATE meta SET waarde = '15' WHERE sleutel = 'schemaversie';
    `);
    d.close();

    await db.open(pad("v15.db"));
    eisGelijk(await db.schemaVersie(), db.SCHEMA_VERSIE, "bijgewerkt naar de nieuwste versie");
    const kNa = await db.bedrijf(k.id);
    eisGelijk(kNa.soort, "zakelijk", "een bestaande klant wordt zakelijk");
    eisGelijk(kNa.kvkNummer, "00000000", "en houdt zijn KVK-nummer");
    const fNa = await db.document(f.id);
    eisGelijk(fNa.nr, nr, "de factuur houdt zijn nummer");
    eisGelijk(fNa.kor, false, "een oude factuur is geen KOR-factuur");
    eisGelijk(fNa.bedrijfSoort, "zakelijk");
    eisGelijk(fNa.totaal, 12.1);
    /* na de migratie mogen twee particulieren dezelfde naam hebben */
    await db.nieuwBedrijf({ soort: "particulier", naam: "Test Klant" });
    await db.nieuwBedrijf({ soort: "particulier", naam: "Test Klant" });
    await eisFout(() => db.nieuwBedrijf({ naam: "Testbedrijf BV" }), "staat al");
    await db.sluit();
  });

  await test("gegevens van een nieuwere Stakkx geven een duidelijke melding", async () => {
    const d = new DatabaseSync(pad("toekomst.db"));
    d.exec(SCHEMA_V1);
    d.exec(`INSERT INTO meta (sleutel,waarde) VALUES ('schemaversie','9999'),('versie','1'),('volgnr','1')`);
    d.close();
    await eisFout(() => db.open(pad("toekomst.db")), "nieuwere versie");
    try{ await db.sluit(); }catch(e){}
  });

  const goed = await rapport("Migraties");
  fs.rmSync(map, { recursive: true, force: true });
  return goed;
}

draai();
