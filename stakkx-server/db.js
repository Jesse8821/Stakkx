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
const path = require("node:path");
const fs   = require("node:fs");

const STD_INST = {
  bedrijf: "Stakkx",
  ondertitel: "MAGAZIJNBEHEER",
  thema: "donker",
  accent: "#3b9eff",
  skuPrefix: "SF-",
  skuStart: 1001,
  lbMagazijn: "Magazijn",
  lbStelling: "Stelling",
  lbVak: "Vak"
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

class Fout extends Error {
  constructor(melding, code){ super(melding); this.code = code || 400; }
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

let teller = 0;
function uid(){
  teller = (teller + 1) % 46656;
  return Date.now().toString(36) + teller.toString(36).padStart(3,"0") +
         Math.random().toString(36).slice(2,6);
}

/* ---------------- Artikelen ---------------- */

const ART_KOLOMMEN = `id, sku, naam, barcode, magazijn, stelling, vak, aantal, "min", eenheid,
  leverancier, bestelaantal, inkoop, verkoop, btw, aangemaakt,
  besteld_tijd, besteld_door, besteld_notitie, foto_versie`;

/* Databaserij -> het artikelobject dat de app kent. */
function rijNaarArtikel(r){
  const a = {
    id: r.id, sku: r.sku, naam: r.naam, barcode: r.barcode,
    magazijn: r.magazijn, stelling: r.stelling, vak: r.vak,
    aantal: r.aantal, min: r.min, eenheid: r.eenheid,
    leverancier: r.leverancier, bestelaantal: r.bestelaantal,
    inkoop:  r.inkoop  === null ? "" : r.inkoop,
    verkoop: r.verkoop === null ? "" : r.verkoop,
    btw: r.btw,
    aangemaakt: r.aangemaakt,
    /* De foto is een adres, geen berg tekst. Het versienummer erachter zorgt
       dat de browser een nieuwe foto meteen ziet en de oude niet blijft tonen. */
    foto: r.foto_versie > 0 ? `api/foto/${r.id}?v=${r.foto_versie}` : ""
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

function velden(v){
  return {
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
    inkoop:       bedrag(v.inkoop),
    verkoop:      bedrag(v.verkoop),
    btw:          btwVan(v.btw)
  };
}

function controleer(v, id){
  if(!v.sku)  throw new Fout("Vul een SKU / artikelnummer in.");
  if(!v.naam) throw new Fout("Vul een omschrijving in.");
  if(!skuVrij(v.sku, id))         throw new Fout(`Er bestaat al een artikel met SKU ${v.sku}.`, 409);
  if(!barcodeVrij(v.barcode, id)) throw new Fout("Deze barcode is al gekoppeld aan een ander artikel.", 409);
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
    const w = velden(v);
    controleer(w, null);
    const id = uid();
    const aantal = nietNeg(v.aantal);
    db.prepare(`INSERT INTO artikelen
      (id,sku,naam,barcode,magazijn,stelling,vak,aantal,"min",eenheid,leverancier,
       bestelaantal,inkoop,verkoop,btw,aangemaakt)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, w.sku, w.naam, w.barcode, w.magazijn, w.stelling, w.vak, aantal, w.min,
           w.eenheid, w.leverancier, w.bestelaantal, w.inkoop, w.verkoop, w.btw, nu());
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
    const w = velden(v);
    controleer(w, id);
    db.prepare(`UPDATE artikelen SET sku=?, naam=?, barcode=?, magazijn=?, stelling=?, vak=?,
      "min"=?, eenheid=?, leverancier=?, bestelaantal=?, inkoop=?, verkoop=?, btw=? WHERE id=?`)
      .run(w.sku, w.naam, w.barcode, w.magazijn, w.stelling, w.vak, w.min, w.eenheid,
           w.leverancier, w.bestelaantal, w.inkoop, w.verkoop, w.btw, id);
    zetFoto(id, v.foto);
    bumpVersie();
    return artikel(id);
  });
}

function verwijderArtikelen(ids){
  const lijst = (Array.isArray(ids) ? ids : [ids]).map(tekst).filter(Boolean);
  if(!lijst.length) return 0;
  return transactie(() => {
    const st = db.prepare("DELETE FROM artikelen WHERE id = ?");
    let n = 0;
    for(const id of lijst){ st.run(id); n += db.prepare("SELECT changes() c").get().c; }
    bumpVersie();
    return n;
  });
}

/* ---------------- Boeken ---------------- */
/* Het hart van de meergebruikersversie: het nieuwe aantal wordt hier
   uitgerekend, niet in de browser. Boeken twee mensen tegelijk, dan tellen
   beide boekingen mee in plaats van dat de laatste de eerste overschrijft. */

function boek({ artikelId, type, aantal, door, notitie }){
  const t = ["in","uit","correctie"].includes(type) ? type : "in";
  const n = geheel(aantal);
  if(!Number.isFinite(n) || n < 0) throw new Fout("Vul een geldig aantal in.");
  if(t !== "correctie" && n === 0) throw new Fout("Het aantal moet groter dan 0 zijn.");

  return transactie(() => {
    const r = db.prepare('SELECT id, sku, naam, aantal, eenheid FROM artikelen WHERE id = ?').get(artikelId);
    if(!r) throw new Fout("Dit artikel bestaat niet meer — iemand anders heeft het verwijderd.", 404);

    const van = r.aantal;
    if(t === "uit" && n > van)
      throw new Fout(`Er liggen maar ${van} ${r.eenheid || "stuks"} van dit artikel. ` +
                     `Gebruik een correctie als de telling niet klopt.`, 409);

    const naar = t === "in" ? van + n : t === "uit" ? van - n : n;
    db.prepare("UPDATE artikelen SET aantal = ? WHERE id = ?").run(naar, artikelId);

    const mutatie = schrijfMutatie({
      artikelId, sku: r.sku, naam: r.naam, type: t,
      aantal: t === "correctie" ? Math.abs(naar - van) : n,
      van, naar, door: tekst(door) || "—", notitie: tekst(notitie).trim()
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

function schrijfMutatie(m){
  const rij = {
    id: uid(), artikelId: m.artikelId || null, sku: tekst(m.sku), naam: tekst(m.naam),
    type: m.type, aantal: geheel(m.aantal), van: geheel(m.van), naar: geheel(m.naar),
    door: tekst(m.door) || "—", notitie: tekst(m.notitie), tijd: m.tijd || nu()
  };
  db.prepare("INSERT INTO mutaties(id,artikel_id,sku,naam,type,aantal,van,naar,door,notitie,tijd) " +
             "VALUES(?,?,?,?,?,?,?,?,?,?,?)")
    .run(rij.id, rij.artikelId, rij.sku, rij.naam, rij.type, rij.aantal,
         rij.van, rij.naar, rij.door, rij.notitie, rij.tijd);
  return rij;
}

function rijNaarMutatie(r){
  return { id: r.id, artikelId: r.artikel_id, sku: r.sku, naam: r.naam, type: r.type,
           aantal: r.aantal, van: r.van, naar: r.naar, door: r.door,
           notitie: r.notitie, tijd: r.tijd };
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

function mutatiesTotaal(){
  return db.prepare("SELECT count(*) n FROM mutaties").get().n;
}

function verwijderMutaties(ids){
  const lijst = (Array.isArray(ids) ? ids : [ids]).map(tekst).filter(Boolean);
  if(!lijst.length) return 0;
  return transactie(() => {
    const st = db.prepare("DELETE FROM mutaties WHERE id = ?");
    let n = 0;
    for(const id of lijst){ st.run(id); n += db.prepare("SELECT changes() c").get().c; }
    bumpVersie();
    return n;
  });
}

/* ---------------- Gebruikers ---------------- */

function gebruikers(){
  return db.prepare("SELECT naam FROM gebruikers").all()
           .map(r => r.naam)
           .sort((a,b) => a.localeCompare(b,"nl"));
}

function voegGebruikerToe(naam){
  const n = tekst(naam).trim();
  if(!n) throw new Fout("Vul een naam in.");
  if(n.length > 40) throw new Fout("Die naam is wel erg lang — houd het onder de 40 tekens.");
  return transactie(() => {
    const bestaat = db.prepare("SELECT naam FROM gebruikers WHERE lower(naam) = lower(?)").get(n);
    if(bestaat) throw new Fout(`${n} staat al in de lijst.`, 409);
    db.prepare("INSERT INTO gebruikers(naam) VALUES(?)").run(n);
    bumpVersie();
    return gebruikers();
  });
}

function hernoemGebruiker(oud, nieuw){
  const n = tekst(nieuw).trim();
  if(!n) throw new Fout("De naam mag niet leeg zijn.");
  return transactie(() => {
    const bestaat = db.prepare("SELECT naam FROM gebruikers WHERE naam = ?").get(oud);
    if(!bestaat) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
    const dubbel = db.prepare("SELECT naam FROM gebruikers WHERE lower(naam) = lower(?) AND naam <> ?").get(n, oud);
    if(dubbel) throw new Fout(`${n} staat al in de lijst.`, 409);
    db.prepare("UPDATE gebruikers SET naam = ? WHERE naam = ?").run(n, oud);
    // historie meenemen zodat oude mutaties bij dezelfde persoon blijven horen
    db.prepare("UPDATE mutaties SET door = ? WHERE trim(door) = ?").run(n, oud);
    const aangepast = db.prepare("SELECT changes() c").get().c;
    db.prepare("UPDATE artikelen SET besteld_door = ? WHERE besteld_door = ?").run(n, oud);
    bumpVersie();
    return { gebruikers: gebruikers(), aangepast };
  });
}

function verwijderGebruiker(naam){
  return transactie(() => {
    db.prepare("DELETE FROM gebruikers WHERE naam = ?").run(tekst(naam));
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

/* ---------------- Instellingen ---------------- */

function inst(){
  let opgeslagen = {};
  try{ opgeslagen = JSON.parse(meta("inst") || "{}"); }catch(e){ opgeslagen = {}; }
  return Object.assign({}, STD_INST, opgeslagen && typeof opgeslagen === "object" ? opgeslagen : {});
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
    lbVak:      tekst(v.lbVak).trim()      || STD_INST.lbVak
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
    volgnr: Number(meta("volgnr")) || 1,
    inst: inst()
  };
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
    gebruikers: gebruikers(),
    volgnr: Number(meta("volgnr")) || 1,
    inst: inst()
  };
}

/* ---------------- Importeren ---------------- */

/* Back-up terugzetten: alles wat er staat gaat eruit, de back-up komt ervoor
   in de plaats. In één transactie, dus een half gelukte import bestaat niet. */
function importeerBackup(p){
  if(!p || !Array.isArray(p.artikelen)) throw new Fout("Dit bestand is geen Stakkx-back-up.");
  return transactie(() => {
    db.exec("DELETE FROM fotos; DELETE FROM mutaties; DELETE FROM artikelen; DELETE FROM gebruikers;");

    const inA = db.prepare(`INSERT INTO artikelen
      (id,sku,naam,barcode,magazijn,stelling,vak,aantal,"min",eenheid,leverancier,
       bestelaantal,inkoop,verkoop,btw,aangemaakt,besteld_tijd,besteld_door,besteld_notitie)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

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
      inA.run(id, sku, w.naam || sku, w.barcode, w.magazijn, w.stelling, w.vak,
              nietNeg(a.aantal), w.min, w.eenheid, w.leverancier, w.bestelaantal,
              w.inkoop, w.verkoop, w.btw, tekst(a.aangemaakt) || nu(),
              b ? (tekst(b.tijd) || nu()) : null,
              b ? tekst(b.door) : null,
              b ? tekst(b.notitie) : null);
      if(a.foto && /^data:image\//.test(String(a.foto))) zetFoto(id, a.foto);
      n++;
    }

    const inM = db.prepare("INSERT OR IGNORE INTO mutaties" +
      "(id,artikel_id,sku,naam,type,aantal,van,naar,door,notitie,tijd) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
    for(const m of (Array.isArray(p.mutaties) ? p.mutaties : [])){
      inM.run(tekst(m.id) || uid(), idKaart.get(tekst(m.artikelId)) || null,
              tekst(m.sku), tekst(m.naam),
              ["in","uit","correctie"].includes(m.type) ? m.type : "in",
              geheel(m.aantal), geheel(m.van), geheel(m.naar),
              tekst(m.door) || "—", tekst(m.notitie), tekst(m.tijd) || nu());
    }

    const inG = db.prepare("INSERT OR IGNORE INTO gebruikers(naam) VALUES(?)");
    const namen = new Set();
    (Array.isArray(p.gebruikers) ? p.gebruikers : []).forEach(g => {
      if(typeof g === "string" && g.trim()) namen.add(g.trim());
    });
    if(typeof p.gebruiker === "string" && p.gebruiker.trim()) namen.add(p.gebruiker.trim());
    // namen die alleen in de historie voorkomen halen we er ook bij
    db.prepare("SELECT DISTINCT trim(door) d FROM mutaties").all().forEach(r => {
      if(r.d && r.d !== "—") namen.add(r.d);
    });
    namen.forEach(g => inG.run(g));

    zetMeta("volgnr", Number(p.volgnr) > 0 ? Math.floor(Number(p.volgnr)) : n + 1);
    if(p.inst && typeof p.inst === "object")
      zetMeta("inst", JSON.stringify(Object.assign({}, STD_INST, p.inst)));
    bumpVersie();
    return { artikelen: n, mutaties: mutatiesTotaal() };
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
        db.prepare(`UPDATE artikelen SET sku=?, naam=?, barcode=?, magazijn=?, stelling=?, vak=?,
          aantal=?, "min"=?, eenheid=?, leverancier=?, bestelaantal=?, inkoop=?, verkoop=?, btw=?
          WHERE id=?`)
          .run(w.sku, w.naam || w.sku, w.barcode, w.magazijn, w.stelling, w.vak,
               nietNeg(r.aantal), w.min, w.eenheid, w.leverancier, w.bestelaantal,
               w.inkoop, w.verkoop, w.btw, best.id);
        bij++;
      }else{
        const id = uid();
        db.prepare(`INSERT INTO artikelen
          (id,sku,naam,barcode,magazijn,stelling,vak,aantal,"min",eenheid,leverancier,
           bestelaantal,inkoop,verkoop,btw,aangemaakt)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(id, w.sku, w.naam || w.sku, w.barcode, w.magazijn, w.stelling, w.vak,
               nietNeg(r.aantal), w.min, w.eenheid, w.leverancier, w.bestelaantal,
               w.inkoop, w.verkoop, w.btw, nu());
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
    }else if(wat === "alles"){
      db.exec("DELETE FROM fotos; DELETE FROM mutaties; DELETE FROM artikelen;");
      zetMeta("volgnr", 1);
    }else{
      throw new Fout("Onbekende opdracht.");
    }
    bumpVersie();
    return true;
  });
}

module.exports = {
  open, sluit, handle, STD_INST, MUT_VENSTER, Fout,
  SCHEMA_VERSIE, schemaVersie, migreer, kolommen, kolomErbij, tabelBestaat,
  versie, transactie, uid,
  artikelen, artikel, nieuwArtikel, wijzigArtikel, verwijderArtikelen,
  volgendeSku, foto,
  boek, boekEen, zetBesteld,
  mutaties, mutatiesVanArtikel, mutatiesTotaal, verwijderMutaties, mutatiesPerGebruiker,
  gebruikers, voegGebruikerToe, hernoemGebruiker, verwijderGebruiker,
  inst, zetInst, state, backupJson,
  importeerBackup, importeerRijen, wis
};
