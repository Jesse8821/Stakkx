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
const sqliteSchema = require("./opslag/sqlite-schema.js");
const { wrapSqlite } = require("./opslag/sqlite-driver.js");
/* opslag/postgres-schema.js bevat zelf geen "pg"-aanroepen (alleen gewone
   SQL via de driver), dus mag hier gewoon boven aan staan — in
   tegenstelling tot opslag/postgres-driver.js, die pas lazy binnen open()
   hierboven wordt gerequired. */
const postgresSchema = require("./opslag/postgres-schema.js");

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
  schermslotMinuten: 10,   // na hoeveel minuten zonder aanraken het scherm teruggaat naar de pincode (0 = uit)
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
  bonAangeslagenLabel: "Aangeslagen door {naam}",
  bonLogo: "",             // eigen logo bovenaan de bon (data-URI), leeg = geen logo
  bonToonAangeslagen: true,
  bonToonBtw: true,
  bonToonNummer: true,
  bonLettergrootte: "normaal",   // klein | normaal | groot
  bonBreedte: "80",              // 58 | 80 (mm, papierbreedte)
  /* Eigen gegevens voor op de factuur bij een zakelijke aankoop. */
  bedrijfAdres: "",
  bedrijfKvk: "",
  bedrijfBtw: "",
  /* Voor offertes en facturen (A4). */
  bedrijfIban: "",
  bedrijfEmail: "",
  bedrijfTelefoon: "",
  factuurTermijn: 14,      // dagen tot de vervaldatum
  offerteGeldig: 30,       // dagen dat een offerte geldig is
  factuurVoet: "",         // tekst onderaan elke factuur, bv. betaalinstructie
  offerteVoet: "",         // tekst onderaan elke offerte, bv. voorwaarden
  /* Kleineondernemersregeling: geen btw op nieuwe documenten, en de
     vrijstellingstekst op elke factuur en creditnota. */
  btwKor: false,
  /* Soorten werk die je zelf instelt (bv. Build, Dienst, Reparatie). Op een
     offerte kies je er één; per soort kies je of er een budgetvak bij hoort.
     { id, naam, budget } */
  werksoorten: [],
  /* Vaste regels die je met één tik op een offerte zet:
     { omschrijving, prijs, btw, voor: "" (alle soorten) of het id van een soort } */
  vasteRegels: [],
  pdfDelen: true,          // knop "PDF delen" bij een document
  pcppPlakken: false,      // vak om een PCPartPicker-lijst te plakken
  logoZwarteBalk: false,   // logo op een donkere balk bovenaan de PDF
  /* Productinfo opzoeken bij een barcode (Open Food Facts e.d.) */
  autofillAan: true,
  /* Welke velden in "Productinfo gevonden" standaard aangevinkt staan */
  autofillVelden: { naam: true, sku: true, link: true, notitie: true, leverancier: true, eenheid: true,
                    btw: true, inkoop: false, min: true, bestelaantal: true, foto: true }
};

/* Alleen bekende velden, alleen ja/nee; wat ontbreekt houdt de huidige keuze. */
function autofillVeldenVan(v, huidig){
  const basis = Object.assign({}, STD_INST.autofillVelden, huidig && typeof huidig === "object" ? huidig : {});
  if(!v || typeof v !== "object" || Array.isArray(v)) return basis;
  const uit = {};
  for(const k of Object.keys(STD_INST.autofillVelden))
    uit[k] = v[k] === undefined ? !!basis[k] : !!v[k];
  return uit;
}

/* Hoeveel mutaties het scherm meekrijgt. De database bewaart ze allemaal;
   dit is puur om de browser niet te overladen. */
const MUT_VENSTER = 2000;

let db = null;

/* Welke backend er nu actief is ("sqlite" of "postgres"). Bepaalt waar de
   schema()/migreer()/kolommen()/kolomErbij()/tabelBestaat()/schemaVersie()-
   dispatchers hieronder naartoe wijzen, en wordt buiten dit bestand alleen
   uitgelezen via actieveDriver() (nooit de postgres-instellingen zelf —
   die staan sowieso niet in dit bestand). */
let backendType = "sqlite";

/* ---------------- Openen en schema ---------------- */

/* config is ofwel een kaal stringpad (oud gedrag, "sqlite" met dat bestand)
   ofwel een object { type: "sqlite", bestand } / { type: "postgres", host,
   port, database, user, password, ssl }. opslag/postgres-driver.js wordt
   bewust pas hier, lazy, gerequired — een SQLite-only opstart laadt dat
   bestand (en dus ook nooit het "pg"-pakket) helemaal niet. */
async function open(config){
  const cfg = typeof config === "string" ? { type: "sqlite", bestand: config } : (config || {});
  const type = cfg.type || "sqlite";
  if(type === "sqlite"){
    const bestand = cfg.bestand;
    fs.mkdirSync(path.dirname(bestand), { recursive: true });
    const ruw = new DatabaseSync(bestand);
    ruw.exec("PRAGMA journal_mode = WAL");     // meerdere lezers naast één schrijver
    ruw.exec("PRAGMA foreign_keys = ON");
    ruw.exec("PRAGMA busy_timeout = 5000");
    db = wrapSqlite(ruw);
    backendType = "sqlite";
  }else if(type === "postgres"){
    const { openPostgres } = require("./opslag/postgres-driver.js");
    db = await openPostgres({
      host: cfg.host, port: cfg.port, database: cfg.database,
      user: cfg.user, password: cfg.password, ssl: cfg.ssl
    });
    backendType = "postgres";
  }else{
    throw new Error("Onbekend databasetype: " + type);
  }
  await schema();
  return db;
}

/* Welke backend er nu actief is — geen geheimen (geen wachtwoord/host), dit
   is bedoeld voor een banner in de UI ("Actief: PostgreSQL") en voor
   backup.js om straks op VACUUM-INTO-vs-pg_dump te kunnen kiezen. */
function actieveDriver(){ return { type: backendType }; }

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

/* Schema, migraties en de PRAGMA-hulpjes eromheen staan (voor SQLite) in
   opslag/sqlite-schema.js — hier alleen nog dunne dispatchers naar dat
   bestand, zodat db.js zelf niet meer hoeft te weten hóe een backend zijn
   schema bijhoudt. gevenTijdelijkePincodes() moet in dít bestand blijven
   staan (ook een eigen, publieke export, zie verderop) en wordt daarom als
   callback doorgegeven aan de migratiestap die hem nodig heeft (v3). */
/* Welk schema-bestand (sqlite-schema.js of postgres-schema.js) bij de nu
   actieve backend hoort — beide bieden exact dezelfde vorm (zie opslag/
   postgres-schema.js's kopcommentaar), dus dit is de enige plek die hoeft
   te weten dát er twee zijn. */
function actiefSchema(){ return backendType === "postgres" ? postgresSchema : sqliteSchema; }

async function schema(){
  return actiefSchema().schema(db, STD_INST, { gevenTijdelijkePincodes });
}
async function migreer(stil){
  return actiefSchema().migreer(db, stil, { gevenTijdelijkePincodes });
}
async function kolommen(tabel){
  return actiefSchema().kolommen(db, tabel);
}
async function kolomErbij(tabel, naam, definitie){
  return actiefSchema().kolomErbij(db, tabel, naam, definitie);
}
async function tabelBestaat(naam){
  return actiefSchema().tabelBestaat(db, naam);
}
/* Beide schema-bestanden zijn met de hand op gelijke v/naam gehouden (zie
   hun kopcommentaar), dus is er hoogstens één zinnig "hoogste versienummer"
   — SCHEMA_VERSIE blijft daarom een simpele constante, niet iets dat met de
   actieve backend meewisselt. */
const SCHEMA_VERSIE = sqliteSchema.SCHEMA_VERSIE;
async function schemaVersie(){
  return actiefSchema().schemaVersie(db);
}

/* sluit() doet bij SQLite vandaag nog synchroon werk, maar blijft async: een
   toekomstige Postgres-driver moet zijn verbinding wel degelijk afwachten
   (pg.Client#end() is een promise). handle() blijft bewust synchroon — het
   geeft alleen de al-bestaande driver terug, zonder zelf iets te doen, en
   dat verandert ook bij Postgres niet. */
async function sluit(){ if(db){ db.close(); db = null; } }
function handle(){ return db; }

/* ---------------- Kleine hulpjes ---------------- */

/* meta/zetMeta doen rechtstreeks SQL en blijven daarom bewust synchroon: ze
   worden overal — soms tientallen keren per functie — gebruikt, en SQLite
   zelf is toch al volledig synchroon. Ze zijn geen eigen export, dus dit is
   een interne implementatiedetail; wat telt is dat élke exported functie die
   ze gebruikt zelf async is en op de juiste plek await gebruikt voor haar
   éigen databasewerk. */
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
async function versie(){ return Number(meta("versie")) || 1; }
function bumpVersie(){
  const v = (Number(meta("versie")) || 1) + 1;
  zetMeta("versie", v);
  return v;
}

/* Alles-of-niets. Bij een fout wordt niets weggeschreven. db.begin()/commit()/
   rollback() komen van de driver (zie opslag/driver.js) in plaats van
   letterlijke SQL-strings, zodat een Postgres-driver hier straks zijn eigen
   "BEGIN" (zonder IMMEDIATE) kan leveren. */
/* Mag genest worden: boekMeerdere() roept boek() aan voor elke regel, en
   die zijn dan samen één transactie. Alleen de buitenste begint en sluit
   af; gaat er binnenin iets mis, dan rolt de buitenste alles terug. */
let transactieDiepte = 0;
async function transactie(fn){
  if(transactieDiepte > 0){
    transactieDiepte++;
    try{ return await fn(); }
    finally{ transactieDiepte--; }
  }
  db.begin();
  transactieDiepte = 1;
  try{
    const uit = await fn();
    transactieDiepte = 0;
    db.commit();
    return uit;
  }catch(e){
    transactieDiepte = 0;
    try{ db.rollback(); }catch(_){}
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

/* Een link bij een artikel. Alleen http(s), zodat er nooit een
   javascript:-adres in de pagina belandt. Staat er geen http(s):// voor,
   dan zetten we er https:// voor: "www.voorbeeld.nl" werkt dan gewoon. */
function linkNorm(waarde){
  const t = tekst(waarde).trim();
  if(!t) return "";
  return /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t) ? t : "https://" + t;
}
function linkGeldig(t){
  try{
    const u = new URL(t);
    return (u.protocol === "http:" || u.protocol === "https:") && !!u.hostname;
  }catch(e){ return false; }
}
function linkStrikt(waarde){
  const t = linkNorm(waarde);
  if(!t) return "";
  if(t.length > 500)
    throw new Fout(`De link mag hoogstens 500 tekens lang zijn (nu ${t.length}).`, 400, "link");
  if(!linkGeldig(t))
    throw new Fout("Vul een geldige link in, bijvoorbeeld https://www.voorbeeld.nl/product.", 400, "link");
  return t;
}
/* Back-up en CSV-import: een rare link houdt geen heel bestand tegen. */
function linkLos(waarde){
  const t = linkNorm(waarde);
  return t && t.length <= 500 && linkGeldig(t) ? t : "";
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
  besteld_tijd, besteld_door, besteld_notitie, besteld_aantal, foto_versie,
  gearchiveerd, gearchiveerd_tijd, leverancier_id, verpakking, notitie, geen_voorraad, link,
  serienummer_verplicht`;

/* Databaserij -> het artikelobject dat de app kent. */
function rijNaarArtikel(r){
  const a = {
    id: r.id, sku: r.sku, naam: r.naam, barcode: r.barcode,
    magazijn: r.magazijn, stelling: r.stelling, vak: r.vak,
    aantal: r.aantal, min: r.min, eenheid: r.eenheid,
    verpakking: Number(r.verpakking) || 0,
    notitie: r.notitie || "",
    /* Een webadres bij het artikel, bv. de productpagina bij de leverancier. */
    link: r.link || "",
    /* Hoeft niet op voorraad te zijn (ook diensten, arbeid): geen melding,
       niet op de bestellijst en ook bij 0 te verkopen. */
    geenVoorraad: !!r.geen_voorraad,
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
    gearchiveerdTijd: r.gearchiveerd_tijd || "",
    /* Bij verkoop en op de factuur per stuk een serienummer invullen. */
    serienummerVerplicht: !!r.serienummer_verplicht,
    /* Voorraad die vastligt voor een geaccepteerde offerte (zie reserveringen). */
    gereserveerd: 0,
    fotos: []
  };
  if(r.besteld_tijd){
    a.besteld = { tijd: r.besteld_tijd, door: r.besteld_door || "", notitie: r.besteld_notitie || "",
                  aantal: Number(r.besteld_aantal) || 0 };
  }
  return a;
}

async function artikelen(){
  const res = gereserveerdKaart();
  const fotoKaart = extraFotoKaart();
  return db.prepare(`SELECT ${ART_KOLOMMEN} FROM artikelen`).all().map(r => {
    const a = rijNaarArtikel(r);
    a.gereserveerd = res.get(a.id) || 0;
    a.fotos = fotoKaart.get(a.id) || [];
    return a;
  });
}
async function artikel(id){
  const r = db.prepare(`SELECT ${ART_KOLOMMEN} FROM artikelen WHERE id = ?`).get(id);
  if(!r) return null;
  const a = rijNaarArtikel(r);
  a.gereserveerd = gereserveerdKaart(id).get(id) || 0;
  a.fotos = extraFotoKaart(id).get(id) || [];
  return a;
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
async function volgendeSku(prefixOverride){
  const i = await inst();
  const pre = tekst(prefixOverride !== undefined && prefixOverride !== null && prefixOverride !== ""
    ? prefixOverride : (i.skuPrefix == null ? STD_INST.skuPrefix : i.skuPrefix));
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
async function zetVolgendNummer(nummer){
  const n = geheelStrikt(nummer, "volgend", "Het volgende nummer");
  if(n < 1) throw new Fout("Het volgende nummer moet 1 of hoger zijn.", 400, "volgend");
  const start = Math.max(1, Number((await inst()).skuStart) || STD_INST.skuStart);
  const volg = Math.max(1, n - start + 1);
  return transactie(async () => {
    zetMeta("volgnr", volg);
    bumpVersie();
    return { volgnr: volg, sku: await volgendeSku() };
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
    link:         linkLos(v.link),
    geenVoorraad: !!v.geenVoorraad,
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
    link:         linkStrikt(v.link),
    geenVoorraad: !!v.geenVoorraad,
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

async function foto(id){
  const r = db.prepare("SELECT f.mime, f.data, a.foto_versie FROM fotos f " +
                       "JOIN artikelen a ON a.id = f.artikel_id WHERE f.artikel_id = ?").get(id);
  return r ? { mime: r.mime, data: Buffer.from(r.data), versie: r.foto_versie } : null;
}

async function nieuwArtikel(v, door){
  return transactie(async () => {
    const w = velden(v, true);
    controleer(w, null);
    const id = uid();
    const aantal = geheelStrikt(v.aantal, "aantal", "De beginvoorraad");
    const lev = bepaalLeverancier(v);
    db.prepare(`INSERT INTO artikelen
      (id,sku,naam,barcode,magazijn,stelling,vak,aantal,"min",eenheid,leverancier,leverancier_id,
       bestelaantal,verpakking,notitie,inkoop,verkoop,btw,aangemaakt,geen_voorraad,link)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, w.sku, w.naam, w.barcode, w.magazijn, w.stelling, w.vak, aantal, w.geenVoorraad ? 0 : w.min,
           w.eenheid, lev.naam, lev.id, w.bestelaantal, w.verpakking, w.notitie,
           w.inkoop, w.verkoop, w.btw, nu(), w.geenVoorraad ? 1 : 0, w.link);
    zetFoto(id, v.foto);
    if(v.serienummerVerplicht)
      db.prepare("UPDATE artikelen SET serienummer_verplicht = 1 WHERE id = ?").run(id);
    logPrijs(id, w.inkoop, w.verkoop, door);
    zetMeta("volgnr", (Number(meta("volgnr")) || 1) + 1);
    let mutatie = null;
    if(aantal > 0){
      mutatie = schrijfMutatie({ artikelId: id, sku: w.sku, naam: w.naam, type: "in",
        aantal, van: 0, naar: aantal, door: tekst(door) || "—", notitie: "Beginvoorraad" });
    }
    bumpVersie();
    return { artikel: await artikel(id), mutatie };
  });
}

async function wijzigArtikel(id, v, door){
  return transactie(async () => {
    const bestaat = db.prepare("SELECT id, naam, inkoop, verkoop FROM artikelen WHERE id = ?").get(id);
    if(!bestaat) throw new Fout("Dit artikel bestaat niet meer — iemand anders heeft het verwijderd.", 404);
    const w = velden(v, true);
    controleer(w, id);
    const lev = bepaalLeverancier(v);
    db.prepare(`UPDATE artikelen SET sku=?, naam=?, barcode=?, magazijn=?, stelling=?, vak=?,
      "min"=?, eenheid=?, leverancier=?, leverancier_id=?, bestelaantal=?, verpakking=?,
      notitie=?, inkoop=?, verkoop=?, btw=?, geen_voorraad=?, link=? WHERE id=?`)
      .run(w.sku, w.naam, w.barcode, w.magazijn, w.stelling, w.vak, w.geenVoorraad ? 0 : w.min, w.eenheid,
           lev.naam, lev.id, w.bestelaantal, w.verpakking, w.notitie, w.inkoop, w.verkoop, w.btw,
           w.geenVoorraad ? 1 : 0, w.link, id);
    zetFoto(id, v.foto);
    if(v.serienummerVerplicht !== undefined)
      db.prepare("UPDATE artikelen SET serienummer_verplicht = ? WHERE id = ?").run(v.serienummerVerplicht ? 1 : 0, id);
    if(logPrijs(id, w.inkoop, w.verkoop, door))
      logBeheer(door, "prijs", w.naam || bestaat.naam,
        `inkoop ${prijsTekst(bestaat.inkoop)} → ${prijsTekst(w.inkoop)}, verkoop ${prijsTekst(bestaat.verkoop)} → ${prijsTekst(w.verkoop)}`);
    bumpVersie();
    return await artikel(id);
  });
}

/* Archiveren: het artikel verdwijnt uit de voorraadlijst, de bestellijst en
   de tellers, maar de historie blijft compleet. Terugzetten kan altijd. */
async function zetArchief(ids, aan){
  const lijst = (Array.isArray(ids) ? ids : [ids]).map(tekst).filter(Boolean);
  if(!lijst.length) return { aangepast: 0, artikelen: [] };
  return transactie(async () => {
    const st = db.prepare("UPDATE artikelen SET gearchiveerd = ?, gearchiveerd_tijd = ? WHERE id = ?");
    let n = 0;
    for(const id of lijst){
      n += st.run(aan ? 1 : 0, aan ? nu() : null, id).changes;
    }
    bumpVersie();
    const artikelen = [];
    for(const id of lijst){ const a = await artikel(id); if(a) artikelen.push(a); }
    return { aangepast: n, artikelen };
  });
}

/* Echt verwijderen mag alleen als er geen historie aan hangt — anders zou de
   historie naar een artikel wijzen dat niemand meer kan opzoeken. Archiveren
   is in alle andere gevallen de bedoelde weg. */
async function verwijderArtikelen(ids){
  const lijst = (Array.isArray(ids) ? ids : [ids]).map(tekst).filter(Boolean);
  if(!lijst.length) return 0;
  return transactie(async () => {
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
    /* Staat het artikel op een offerte of factuur, dan blijft die regel staan
       als losse tekstregel — de omschrijving en prijs zitten er al in. */
    const los = db.prepare("UPDATE documentregels SET artikel_id = NULL WHERE artikel_id = ?");
    let n = 0;
    for(const id of lijst){ los.run(id); n += st.run(id).changes; }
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

async function leveranciers(){
  return db.prepare(
    `SELECT l.*, (SELECT count(*) FROM artikelen a
                  WHERE a.leverancier_id = l.id AND a.gearchiveerd = 0) n
     FROM leveranciers l ORDER BY lower(l.naam)`).all().map(rijNaarLeverancier);
}

async function leverancier(id){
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

async function nieuweLeverancier(v){
  return transactie(async () => {
    const w = leverancierVelden(v, null);
    const id = uid();
    db.prepare(`INSERT INTO leveranciers(id,naam,contact,email,telefoon,klantnummer,levertijd,notitie,aangemaakt)
                VALUES(?,?,?,?,?,?,?,?,?)`)
      .run(id, w.naam, w.contact, w.email, w.telefoon, w.klantnummer, w.levertijd, w.notitie, nu());
    bumpVersie();
    return await leverancier(id);
  });
}

async function wijzigLeverancier(id, v){
  return transactie(async () => {
    const bestaat = await leverancier(id);
    if(!bestaat) throw new Fout("Deze leverancier bestaat niet (meer).", 404);
    const w = leverancierVelden(v, bestaat.id);
    db.prepare(`UPDATE leveranciers SET naam=?, contact=?, email=?, telefoon=?, klantnummer=?,
                levertijd=?, notitie=? WHERE id=?`)
      .run(w.naam, w.contact, w.email, w.telefoon, w.klantnummer, w.levertijd, w.notitie, bestaat.id);
    /* de naam staat ook bij de artikelen, voor de CSV en oude back-ups */
    db.prepare("UPDATE artikelen SET leverancier = ? WHERE leverancier_id = ?").run(w.naam, bestaat.id);
    bumpVersie();
    return await leverancier(bestaat.id);
  });
}

/* Verwijderen kan alleen als er geen artikelen aan hangen — anders zou je
   stilletjes de leverancier van een artikel kwijtraken. */
async function verwijderLeverancier(id){
  return transactie(async () => {
    const l = await leverancier(id);
    if(!l) return await leveranciers();
    const n = db.prepare("SELECT count(*) n FROM artikelen WHERE leverancier_id = ?").get(l.id).n;
    if(n > 0)
      throw new Fout(`Er ${n === 1 ? "hangt 1 artikel" : `hangen ${n} artikelen`} aan ${l.naam}. ` +
                     `Zet die eerst op een andere leverancier.`, 409);
    db.prepare("DELETE FROM leveranciers WHERE id = ?").run(l.id);
    bumpVersie();
    return await leveranciers();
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

/* ---------------- Klanten (tabel "bedrijven") ----------------
   Een klant is een adresboek, net als een leverancier — alleen aan de
   verkoopkant. Bij het afrekenen kies je een klant uit deze lijst; de
   naam/adres/KVK/btw van dat moment gaan als momentopname op de bon mee.

   Een klant is zakelijk of particulier. De tabel en de API heten nog
   "bedrijven" (zo blijven back-ups en koppelingen werken); alleen het scherm
   zegt "Klanten". Een particulier heeft geen KVK- of btw-nummer, en twee
   particulieren mogen dezelfde naam hebben. */

const KLANT_SOORTEN = ["zakelijk", "particulier"];
function klantSoort(s){ return s === "particulier" ? "particulier" : "zakelijk"; }

function rijNaarBedrijf(r){
  return {
    id: r.id, soort: klantSoort(r.soort), naam: r.naam, contactpersoon: r.contactpersoon || "",
    email: r.email || "", telefoon: r.telefoon || "", adres: r.adres || "",
    kvkNummer: r.kvkNummer || "", btwNummer: r.btwNummer || "", notitie: r.notitie || "",
    aangemaakt: r.aangemaakt || "",
    verkopen: r.n === undefined ? undefined : Number(r.n) || 0,
    documenten: r.nd === undefined ? undefined : Number(r.nd) || 0
  };
}

async function bedrijven(){
  return db.prepare(
    `SELECT b.*, (SELECT count(*) FROM verkopen v WHERE v.bedrijf_id = b.id) n,
            (SELECT count(*) FROM documenten d WHERE d.bedrijf_id = b.id) nd
     FROM bedrijven b ORDER BY lower(b.naam)`).all().map(rijNaarBedrijf);
}

async function bedrijf(id){
  const r = db.prepare("SELECT * FROM bedrijven WHERE id = ?").get(tekst(id));
  return r ? rijNaarBedrijf(r) : null;
}

function bedrijfVelden(v, huidigeId, huidigeSoort){
  const soort = v.soort === undefined ? (huidigeSoort || "zakelijk") : klantSoort(v.soort);
  const naam = tekstStrikt(v.naam, "naam", "een naam", 80, true);
  /* Alleen een zakelijke naam moet uniek zijn; "Jan de Vries" kan twee
     verschillende mensen zijn. */
  if(soort === "zakelijk"){
    const dubbel = db.prepare(
      "SELECT id FROM bedrijven WHERE soort = 'zakelijk' AND lower(trim(naam)) = lower(trim(?))").get(naam);
    if(dubbel && dubbel.id !== huidigeId)
      throw new Fout(`${naam} staat al in de klantenlijst.`, 409, "naam");
  }
  const email = tekstStrikt(v.email, "email", "het e-mailadres", 120, false);
  if(email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email))
    throw new Fout("Dat e-mailadres klopt niet — er moet een @ en een punt in staan.", 400, "email");
  const zakelijk = soort === "zakelijk";
  return {
    soort, naam,
    contactpersoon: zakelijk ? tekstStrikt(v.contactpersoon, "contactpersoon", "de contactpersoon", 80, false) : "",
    email,
    telefoon:  tekstStrikt(v.telefoon, "telefoon", "het telefoonnummer", 40, false),
    adres:     tekstStrikt(v.adres, "adres", "het adres", 200, false),
    kvkNummer: zakelijk ? tekstStrikt(v.kvkNummer, "kvkNummer", "het KVK-nummer", 40, false) : "",
    btwNummer: zakelijk ? tekstStrikt(v.btwNummer, "btwNummer", "het btw-nummer", 40, false) : "",
    notitie:   tekstStrikt(v.notitie, "notitie", "de notitie", 400, false)
  };
}

async function nieuwBedrijf(v){
  return transactie(async () => {
    const w = bedrijfVelden(v, null);
    const id = uid();
    db.prepare(`INSERT INTO bedrijven(id,soort,naam,contactpersoon,email,telefoon,adres,kvkNummer,btwNummer,notitie,aangemaakt)
                VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, w.soort, w.naam, w.contactpersoon, w.email, w.telefoon, w.adres, w.kvkNummer, w.btwNummer, w.notitie, nu());
    bumpVersie();
    return await bedrijf(id);
  });
}

async function wijzigBedrijf(id, v){
  return transactie(async () => {
    const bestaat = await bedrijf(id);
    if(!bestaat) throw new Fout("Deze klant bestaat niet (meer).", 404);
    const w = bedrijfVelden(v, bestaat.id, bestaat.soort);
    db.prepare(`UPDATE bedrijven SET soort=?, naam=?, contactpersoon=?, email=?, telefoon=?, adres=?,
                kvkNummer=?, btwNummer=?, notitie=? WHERE id=?`)
      .run(w.soort, w.naam, w.contactpersoon, w.email, w.telefoon, w.adres, w.kvkNummer, w.btwNummer, w.notitie, bestaat.id);
    bumpVersie();
    return await bedrijf(bestaat.id);
  });
}

/* Verwijderen kan alleen als er geen verkopen aan het bedrijf hangen —
   anders zou je stilletjes de koppeling van een factuur kwijtraken. */
async function verwijderBedrijf(id){
  return transactie(async () => {
    const b = await bedrijf(id);
    if(!b) return await bedrijven();
    const n = db.prepare("SELECT count(*) n FROM verkopen WHERE bedrijf_id = ?").get(b.id).n;
    if(n > 0)
      throw new Fout(`Er ${n === 1 ? "hangt 1 verkoop" : `hangen ${n} verkopen`} aan ${b.naam}. ` +
                     `Dat bedrijf kan niet meer weg.`, 409);
    const nd = db.prepare("SELECT count(*) n FROM documenten WHERE bedrijf_id = ?").get(b.id).n;
    if(nd > 0)
      throw new Fout(`Er ${nd === 1 ? "staat 1 offerte of factuur" : `staan ${nd} offertes en facturen`} ` +
                     `op naam van ${b.naam}. Dat bedrijf kan niet meer weg.`, 409);
    db.prepare("DELETE FROM bedrijven WHERE id = ?").run(b.id);
    bumpVersie();
    return await bedrijven();
  });
}

/* ---------------- Meerdere artikelen tegelijk ----------------
   Alleen de velden die echt meegestuurd worden veranderen; de rest blijft
   staan. Zo overschrijft "leverancier toewijzen" niet per ongeluk de
   locatie van vijftig artikelen. */
async function bulkWijzig(ids, wijziging){
  const lijst = (Array.isArray(ids) ? ids : [ids]).map(tekst).filter(Boolean);
  if(!lijst.length) return { aangepast: 0, artikelen: [] };
  const w = wijziging && typeof wijziging === "object" ? wijziging : {};
  return transactie(async () => {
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
      n += st.run(...waarden, id).changes;
    }
    bumpVersie();
    const artikelen = [];
    for(const id of lijst){ const a = await artikel(id); if(a) artikelen.push(a); }
    return { aangepast: n, artikelen };
  });
}

/* ---------------- Boeken ---------------- */
/* Het hart van de meergebruikersversie: het nieuwe aantal wordt hier
   uitgerekend, niet in de browser. Boeken twee mensen tegelijk, dan tellen
   beide boekingen mee in plaats van dat de laatste de eerste overschrijft. */

const BOEK_TYPES = ["in","uit","correctie","verplaatsing"];

async function boek({ artikelId, type, aantal, verpakkingen, door, notitie, naarLocatie }){
  const t = BOEK_TYPES.includes(type) ? type : "in";

  return transactie(async () => {
    const r = db.prepare('SELECT id, sku, naam, aantal, eenheid, gearchiveerd, verpakking, ' +
                         'magazijn, stelling, vak, geen_voorraad, besteld_tijd, besteld_aantal FROM artikelen WHERE id = ?').get(artikelId);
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
      return { artikel: await artikel(artikelId), mutatie };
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

    /* De levering is binnen: wat er besteld was gaat eraf. Is alles binnen
       (of weten we niet hoeveel er besteld was), dan gaat de tag weg. Bij een
       deellevering blijft hij staan met wat er nog moet komen. */
    let besteld = null;
    if(t === "in" && r.besteld_tijd){
      const rest = (Number(r.besteld_aantal) || 0) - n;
      if(rest > 0){
        db.prepare("UPDATE artikelen SET besteld_aantal = ? WHERE id = ?").run(rest, artikelId);
        besteld = { rest };
      }else{
        db.prepare("UPDATE artikelen SET besteld_tijd=NULL, besteld_door=NULL, besteld_notitie=NULL, " +
                   "besteld_aantal=0 WHERE id=?").run(artikelId);
        besteld = { rest: 0 };
      }
    }

    const eigen = tekst(notitie).trim();
    const mutatie = schrijfMutatie({
      artikelId, sku: r.sku, naam: r.naam, type: t,
      aantal: t === "correctie" ? Math.abs(naar - van) : n,
      van, naar, door: tekst(door) || "—",
      notitie: uitleg ? (eigen ? `${uitleg} — ${eigen}` : uitleg) : eigen
    });
    bumpVersie();
    return { artikel: await artikel(artikelId), mutatie, besteld };
  });
}

/* Een hele pakbon (of een rij uitgiftes) in één keer: alles of niets. Gaat
   er één regel mis, dan wordt er niets geboekt en zegt de fout welke regel
   het was. */
async function boekMeerdere({ type, regels, door, notitie }){
  const t = ["in","uit"].includes(type) ? type : "in";
  const lijst = Array.isArray(regels) ? regels : [];
  if(!lijst.length) throw new Fout("Er staan nog geen regels op de lijst.", 400);
  if(lijst.length > 200) throw new Fout("Hoogstens 200 regels tegelijk.", 400);
  return transactie(async () => {
    const uit = [];
    for(let i = 0; i < lijst.length; i++){
      const r = lijst[i] || {};
      try{
        uit.push(await boek({ artikelId: tekst(r.artikelId), type: t, aantal: r.aantal,
                              verpakkingen: r.verpakkingen, door, notitie }));
      }catch(e){
        const naam = (db.prepare("SELECT naam FROM artikelen WHERE id = ?").get(tekst(r.artikelId)) || {}).naam;
        throw new Fout(`Regel ${i + 1}${naam ? ` (${naam})` : ""}: ${e.message}`, e.code || 400);
      }
    }
    return { boekingen: uit };
  });
}

/* Eén stuk erbij of eraf, zonder formulier. Zelfde weg, dus ook veilig. */
async function boekEen(artikelId, type, door){
  return boek({ artikelId, type, aantal: 1, door, notitie: "Snel geboekt" });
}

/* ---------------- Overal zoeken (zijbalk) ----------------
   De zoekbalk in de zijbalk vindt artikelen al in de browser. Klanten,
   leveranciers, offertes, facturen en bonnen staan niet allemaal in het
   geheugen van het scherm, dus die zoekt de server. Een boeker krijgt alleen
   leveranciers: klanten, documenten en bonnen gaan over geld. */
async function zoekOveral(zoek, { alles = true } = {}){
  const q = tekst(zoek).trim().toLowerCase();
  const leeg = { klanten: [], leveranciers: [], documenten: [], bonnen: [] };
  if(q.length < 2) return leeg;
  const p = "%" + q.replace(/[\\%_]/g, m => "\\" + m) + "%";
  const L = kolom => `lower(${kolom}) LIKE ? ESCAPE '\\'`;

  const uit = Object.assign({}, leeg);
  uit.leveranciers = db.prepare(
    `SELECT id, naam, contact, email FROM leveranciers
     WHERE ${L("naam")} OR ${L("contact")} OR ${L("email")} OR ${L("klantnummer")}
     ORDER BY lower(naam) LIMIT 5`).all(p, p, p, p)
    .map(r => ({ id: r.id, naam: r.naam, contact: r.contact || "", email: r.email || "" }));
  if(!alles) return uit;

  uit.klanten = db.prepare(
    `SELECT id, naam, contactpersoon, email, telefoon FROM bedrijven
     WHERE ${L("naam")} OR ${L("contactpersoon")} OR ${L("email")} OR ${L("telefoon")}
     ORDER BY lower(naam) LIMIT 5`).all(p, p, p, p)
    .map(r => ({ id: r.id, naam: r.naam, contact: r.contactpersoon || "", email: r.email || "",
                 telefoon: r.telefoon || "" }));

  uit.documenten = db.prepare(
    `SELECT id, soort, nr, status, datum, bedrijf_naam, totaal FROM documenten
     WHERE ${L("nr")} OR ${L("bedrijf_naam")} OR ${L("referentie")}
     ORDER BY datum DESC, aangemaakt DESC LIMIT 6`).all(p, p, p)
    .map(r => ({ id: r.id, soort: r.soort, nr: r.nr || "", status: r.status, datum: r.datum || "",
                 klant: r.bedrijf_naam || "", totaal: Number(r.totaal) || 0 }));

  /* Een bon zoek je op nummer ("123", "#123", "bon 123") of op klantnaam. */
  const nr = Number(q.replace(/^(bon|#)\s*/, ""));
  const bonRijen = Number.isInteger(nr) && nr > 0
    ? db.prepare("SELECT id FROM verkopen WHERE nr = ? OR " + L("klant") + " ORDER BY tijd DESC LIMIT 5").all(nr, p)
    : db.prepare("SELECT id FROM verkopen WHERE " + L("klant") + " ORDER BY tijd DESC LIMIT 5").all(p);
  /* Een serienummer (garantie!) vindt de bon of factuur waarop het staat. */
  const serieBonnen = db.prepare(`SELECT DISTINCT verkoop_id id FROM verkoopregels WHERE ${L("serienummers")} LIMIT 5`).all(p);
  const ids = [...new Set([...bonRijen, ...serieBonnen].map(r => r.id))].slice(0, 6);
  uit.bonnen = (await Promise.all(ids.map(id => verkoop(id)))).filter(Boolean);
  const serieDocs = db.prepare(
    `SELECT DISTINCT d.id, d.soort, d.nr, d.status, d.datum, d.bedrijf_naam, d.totaal
     FROM documentregels r JOIN documenten d ON d.id = r.document_id WHERE ${L("r.serienummers")} LIMIT 5`).all(p);
  for(const r of serieDocs) if(!uit.documenten.some(d => d.id === r.id))
    uit.documenten.push({ id: r.id, soort: r.soort, nr: r.nr || "", status: r.status, datum: r.datum || "",
                          klant: r.bedrijf_naam || "", totaal: Number(r.totaal) || 0 });
  return uit;
}

/* ---------------- Besteld-tag ---------------- */

async function zetBesteld(id, aan, gegevens){
  return transactie(async () => {
    const r = db.prepare("SELECT id, bestelaantal FROM artikelen WHERE id = ?").get(id);
    if(!r) throw new Fout("Dit artikel bestaat niet meer.", 404);
    if(aan){
      /* Hoeveel er besteld is: wat er meegegeven wordt, anders het vaste
         bestelaantal van het artikel. */
      const g = gegevens || {};
      const opgegeven = g.aantal === undefined || g.aantal === null || g.aantal === ""
        ? null : geheelStrikt(g.aantal, "aantal", "Het bestelde aantal");
      const aantal = opgegeven !== null ? opgegeven : (Number(r.bestelaantal) || 0);
      db.prepare("UPDATE artikelen SET besteld_tijd=?, besteld_door=?, besteld_notitie=?, besteld_aantal=? WHERE id=?")
        .run(nu(), tekst(g.door) || "—", tekst(g.notitie).trim(), aantal, id);
    }else{
      db.prepare("UPDATE artikelen SET besteld_tijd=NULL, besteld_door=NULL, besteld_notitie=NULL, besteld_aantal=0 WHERE id=?")
        .run(id);
    }
    bumpVersie();
    return await artikel(id);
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

async function mutaties(limiet, offset){
  const l = Math.min(Math.max(geheel(limiet) || MUT_VENSTER, 1), 100000);
  const o = Math.max(0, geheel(offset));
  /* "id" (niet "rowid") als tweede sorteersleutel: rowid is SQLite-only en
     bestaat niet in Postgres. id begint met Date.now().toString(36), dus
     sorteert bij een gelijke tijd nog steeds vrijwel op invoegvolgorde — op
     beide backends identiek, want id is een gewone, geïndexeerde kolom. */
  return db.prepare("SELECT * FROM mutaties ORDER BY tijd DESC, id DESC LIMIT ? OFFSET ?")
           .all(l, o).map(rijNaarMutatie);
}
/* Alleen de mutaties van één artikel — voor het detailscherm. */
async function mutatiesVanArtikel(artikelId, limiet){
  const l = Math.min(Math.max(geheel(limiet) || 12, 1), 1000);
  return {
    mutaties: db.prepare("SELECT * FROM mutaties WHERE artikel_id = ? ORDER BY tijd DESC, id DESC LIMIT ?")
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

async function zoekMutaties({ zoek, type, door, sorteer, aflopend, limiet, offset } = {}){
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
    `SELECT * FROM mutaties ${where} ORDER BY ${kolom} ${richting}, id ${richting} LIMIT ? OFFSET ?`
  ).all(...waarden, l, o).map(rijNaarMutatie);
  const gefilterd = db.prepare(`SELECT count(*) n FROM mutaties ${where}`).get(...waarden).n;
  return { mutaties: rijen, gefilterd, totaal: await mutatiesTotaal() };
}

async function mutatiesTotaal(){
  return db.prepare("SELECT count(*) n FROM mutaties").get().n;
}

/* ---------------- Terugdraaien ----------------
   Een regel uit de historie halen kan niet meer: dan klopt het logboek niet
   meer met de voorraad. In plaats daarvan komt er een tegengestelde regel
   bij. Allebei blijven ze staan en ze verwijzen naar elkaar. */

async function mutatie(id){
  const r = db.prepare("SELECT * FROM mutaties WHERE id = ?").get(tekst(id));
  return r ? rijNaarMutatie(r) : null;
}

async function draaiTerug(id, { door, notitie } = {}){
  return transactie(async () => {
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
      return { artikel: await artikel(a.id), mutatie: nieuwV, origineel: await mutatie(r.id) };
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
    return { artikel: await artikel(a.id), mutatie: nieuw, origineel: await mutatie(r.id) };
  });
}

/* Hoeveel gaat er per dag van elk artikel af? Eén vraag aan de database voor
   alle artikelen tegelijk, gemeten over de laatste 90 dagen. Daarmee kan het
   scherm laten zien hoeveel dagen je nog vooruit kunt. */
async function verbruikPerDag(dagen){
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
async function bestellijst(){
  const arts = (await artikelen()).filter(a => !a.gearchiveerd && !a.geenVoorraad);
  const levs = new Map((await leveranciers()).map(l => [l.id, l]));
  const perDag = await verbruikPerDag(90);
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

async function waardeVerloop(maanden){
  const m = Math.min(Math.max(geheel(maanden) || 6, 1), 24);
  const nuMs = Date.now();
  const startMs = nuMs - m * 30.44 * 24 * 3600 * 1000;

  /* Sinds 1.2.0 met de prijs van toen: de prijshistorie zegt wat de
     inkoopprijs op elk moment was. Zonder historie geldt de huidige prijs. */
  const arts = db.prepare('SELECT id, aantal, inkoop FROM artikelen').all();
  const prijzen = prijsKaart();
  const aantal = new Map();
  let stuks = 0;
  for(const a of arts){ aantal.set(a.id, a.aantal); stuks += a.aantal; }

  /* Mutaties van nieuw naar oud. Een verplaatsing verandert het aantal niet,
     dus die valt vanzelf weg (van en naar zijn gelijk). */
  const muts = db.prepare(
    "SELECT artikel_id, van, naar, tijd FROM mutaties WHERE artikel_id IS NOT NULL " +
    "AND tijd >= ? ORDER BY tijd DESC, id DESC").all(new Date(startMs).toISOString());

  const dagen = Math.ceil((nuMs - startMs) / (24 * 3600 * 1000));
  const stap = Math.max(1, Math.ceil(dagen / 90));      // hoogstens ~90 punten
  const punten = [];
  let i = 0;
  for(let d = 0; d <= dagen; d += stap){
    const eind = new Date(nuMs - d * 24 * 3600 * 1000);
    eind.setHours(23, 59, 59, 999);
    const grens = eind.toISOString();
    while(i < muts.length && muts[i].tijd > grens){
      const id = muts[i].artikel_id;
      const verschil = muts[i].naar - muts[i].van;
      if(aantal.has(id)) aantal.set(id, aantal.get(id) - verschil);
      stuks -= verschil;
      i++;
    }
    let totaal = 0;
    for(const a of arts){
      const n = aantal.get(a.id);
      if(n) totaal += n * inkoopOp(prijzen, a.id, grens, a.inkoop);
    }
    punten.push({ dag: dagSleutel(eind.toISOString()), waarde: Math.round(totaal * 100) / 100, stuks });
  }
  punten.reverse();
  return { maanden: m, punten };
}

/* Verbruik van één artikel: hoeveel er per week (of per maand) is uitgeboekt,
   plus het gemiddelde per dag. Daarmee kan de app een minimumvoorraad
   voorstellen die op je eigen cijfers gebaseerd is. */
async function verbruik(artikelId, maanden){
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
           regel: r.regel, serienummers: serieLijst(r.serienummers) };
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
    db.prepare(`SELECT * FROM verkoopregels WHERE verkoop_id IN (${gaten}) ORDER BY id`)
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

async function verkopen({ van, tot, limiet, openstaand } = {}){
  const l = Math.min(Math.max(geheel(limiet) || 500, 1), 100000);
  /* Een onbetaalde factuur van vorige week hoort niet te verdwijnen zodra je
     "vandaag" kiest — dus negeert deze weergave de datumgrenzen bewust. */
  const { waar, waarden } = openstaand
    ? { waar: "WHERE v.betaalwijze = 'op_rekening' AND v.betaald = 0", waarden: [] }
    : verkoopVoorwaarden(van, tot);
  const rijen = db.prepare(
    `SELECT v.*, EXISTS(SELECT 1 FROM verkopen r WHERE r.retour_van = v.id) geretourneerd
     FROM verkopen v ${waar} ORDER BY v.tijd DESC, v.id DESC LIMIT ?`).all(...waarden, l);
  const kaart = regelsBij(rijen.map(r => r.id));
  return rijen.map(r => rijNaarVerkoop(r, kaart.get(r.id) || []));
}

async function verkoop(id){
  const r = db.prepare(
    `SELECT v.*, EXISTS(SELECT 1 FROM verkopen x WHERE x.retour_van = v.id) geretourneerd
     FROM verkopen v WHERE v.id = ?`).get(tekst(id));
  if(!r) return null;
  return rijNaarVerkoop(r, regelsBij([r.id]).get(r.id) || []);
}

/* De cijfers van een dag (of een andere periode). Bewust een eigen vraag en
   niet optellen in het scherm: de lijst is afgekapt, deze telling niet. */
async function verkoopTotalen({ van, tot } = {}){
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
function boekVoorBon(artikelRij, type, aantal, door, notitie, bron){
  /* Een artikel dat niet op voorraad hoeft te zijn gaat niet onder nul: er
     wordt afgeboekt wat er ligt. Bij een retour of creditnota komt alleen
     terug wat er bij de verkoop echt af ging (`bron`). */
  const gv = db.prepare("SELECT geen_voorraad FROM artikelen WHERE id = ?").get(artikelRij.id);
  if(gv && gv.geen_voorraad){
    if(type === "uit") aantal = Math.min(aantal, Math.max(0, artikelRij.aantal));
    else if(bron){
      const som = (soort, wat) => Number(db.prepare(
        "SELECT sum(aantal) s FROM mutaties WHERE artikel_id = ? AND type = ? AND notitie = ?")
        .get(artikelRij.id, soort, wat).s) || 0;
      aantal = Math.min(aantal, Math.max(0, som("uit", bron) - som("in", notitie)));
    }
    if(aantal <= 0) return null;
  }
  const van = artikelRij.aantal;
  const naar = type === "uit" ? van - aantal : van + aantal;
  db.prepare("UPDATE artikelen SET aantal = ? WHERE id = ?").run(naar, artikelRij.id);
  return schrijfMutatie({
    artikelId: artikelRij.id, sku: artikelRij.sku, naam: artikelRij.naam,
    type, aantal, van, naar, door: tekst(door) || "—", notitie
  });
}

function voegMutatieToe(lijst, m){ if(m) lijst.push(m); }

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

async function nieuweVerkoop({ regels, betaalwijze, korting, gegeven, klant, bedrijfId, notitie, door,
                               reserveringNegeren } = {}){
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
    bedrijfGekozen = await bedrijf(bedrijfIdIn);
    if(!bedrijfGekozen) throw new Fout("Dat bedrijf bestaat niet (meer).", 400, "bedrijf");
  }
  if(wijze === "op_rekening" && !bedrijfGekozen)
    throw new Fout("Op rekening kopen kan alleen met een bedrijf gekoppeld aan de bon.", 400, "bedrijf");

  return transactie(async () => {
    /* Eerst alles narekenen en pas daarna wegschrijven: struikelt regel vier,
       dan zijn de eerste drie ook niet afgeboekt. */
    const klaar = [];
    const geteld = new Map();          // hetzelfde artikel mag meerdere regels hebben
    let brutoExclCent = 0, brutoBtwCent = 0;
    for(const r of lijst){
      const a = db.prepare(
        "SELECT id, sku, naam, aantal, eenheid, verkoop, btw, gearchiveerd, geen_voorraad, serienummer_verplicht FROM artikelen WHERE id = ?")
        .get(tekst(r && r.artikelId));
      if(!a) throw new Fout("Een artikel op de bon bestaat niet meer — haal die regel weg.", 404);
      if(a.gearchiveerd)
        throw new Fout(`"${a.naam}" is gearchiveerd en kan niet verkocht worden.`, 409);

      const n = geheelStrikt(r.aantal, "aantal", "Het aantal");
      if(n <= 0) throw new Fout(`Het aantal bij "${a.naam}" moet groter dan 0 zijn.`, 400, "aantal");

      const al = geteld.get(a.id) || 0;
      if(!a.geen_voorraad && al + n > a.aantal)
        throw new Fout(`Er ${a.aantal === 1 ? "ligt" : "liggen"} maar ${a.aantal} ` +
                       `${a.eenheid || "stuks"} van "${a.naam}". Boek eerst in, of pas het aantal aan.`, 409);
      /* Voorraad die vastligt voor een geaccepteerde offerte gaat niet zomaar
         over de toonbank. Een beheerder mag doorzetten (reserveringNegeren). */
      if(!a.geen_voorraad && !reserveringNegeren){
        const vast = reserveringenVan(a.id);
        const totaalVast = vast.reduce((t, x) => t + x.aantal, 0);
        if(totaalVast > 0 && al + n > a.aantal - totaalVast)
          throw new Fout(`Van "${a.naam}" ${totaalVast === 1 ? "ligt" : "liggen"} er ${totaalVast} vast voor ` +
            vast.map(x => `offerte ${x.nr}${x.klant ? " (" + x.klant + ")" : ""}`).join(", ") +
            `. Vrij te verkopen: ${Math.max(0, a.aantal - totaalVast - al)}.`, 409, "reservering");
      }
      geteld.set(a.id, al + n);

      /* Serienummers: bij een artikel waar dat verplicht is één per stuk. */
      const series = serieLijst(r.serienummers);
      if(a.serienummer_verplicht && series.length !== n)
        throw new Fout(`Vul bij "${a.naam}" ${n === 1 ? "het serienummer" : n + " serienummers"} in ` +
                       `(één per stuk).`, 400, "serienummers");
      if(new Set(series.map(x => x.toLowerCase())).size !== series.length)
        throw new Fout(`Bij "${a.naam}" staat een serienummer dubbel.`, 400, "serienummers");

      const prijs = Number(a.verkoop);
      if(!Number.isFinite(prijs) || prijs <= 0)
        throw new Fout(`Bij "${a.naam}" staat geen verkoopprijs. Vul die eerst in bij het artikel.`, 400);

      const tarief = btwVan(a.btw);
      const regelCent = naarCent(prijs) * n;
      brutoExclCent += regelCent;
      brutoBtwCent  += rondAf(regelCent * tarief / 100);
      klaar.push({ a, n, prijs: uitCent(naarCent(prijs)), tarief, regelExcl: uitCent(regelCent), series });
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
      (id,verkoop_id,artikel_id,sku,naam,aantal,eenheid,prijs,btw,regel,serienummers) VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
    const mutaties = [];
    for(const k of klaar){
      inRegel.run(uid(), id, k.a.id, k.a.sku, k.a.naam, k.n, k.a.eenheid || "",
                  k.prijs, k.tarief, k.regelExcl, k.series.join("\n"));
      /* de voorraad in dezelfde beweging bij; de rij is hierboven al gelezen,
         dus we pakken hem opnieuw voor de juiste beginstand */
      const vers = db.prepare("SELECT id, sku, naam, aantal FROM artikelen WHERE id = ?").get(k.a.id);
      voegMutatieToe(mutaties, boekVoorBon(vers, "uit", k.n, wie, `Kassa — bon ${nr}`));
    }
    bumpVersie();
    /* De mutaties gaan mee terug zodat de server kan zien of er iets door het
       minimum heen zakte, en het scherm de historie kan bijwerken. */
    return { verkoop: await verkoop(id), mutaties };
  });
}

/* Een bon terugdraaien. Er komt een retourbon bij die de spullen weer
   inboekt; de oorspronkelijke bon blijft staan, net als bij een mutatie. */
async function retourneerVerkoop(id, { door, notitie } = {}){
  return transactie(async () => {
    const bron = db.prepare("SELECT * FROM verkopen WHERE id = ?").get(tekst(id));
    if(!bron) throw new Fout("Deze bon bestaat niet meer.", 404);
    if(bron.soort === "retour")
      throw new Fout("Dit is zelf een retourbon; die kun je niet nog eens terugdraaien.", 409);
    const al = db.prepare("SELECT id FROM verkopen WHERE retour_van = ?").get(bron.id);
    if(al) throw new Fout("Deze bon is al geretourneerd.", 409);

    const regels = db.prepare("SELECT * FROM verkoopregels WHERE verkoop_id = ? ORDER BY id").all(bron.id);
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
      (id,verkoop_id,artikel_id,sku,naam,aantal,eenheid,prijs,btw,regel,serienummers) VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
    for(const r of regels){
      inRegel.run(uid(), id2, r.artikel_id, r.sku, r.naam, -r.aantal, r.eenheid,
                  r.prijs, r.btw, cent(-r.regel), r.serienummers || "");
      /* Het artikel kan intussen verwijderd zijn; de bon blijft dan kloppen,
         alleen de voorraad valt niets meer op terug te boeken. */
      const a = r.artikel_id
        ? db.prepare("SELECT id, sku, naam, aantal FROM artikelen WHERE id = ?").get(r.artikel_id)
        : null;
      if(a) boekVoorBon(a, "in", r.aantal, wie, `Kassa — retour bon ${bron.nr}`, `Kassa — bon ${bron.nr}`);
    }
    bumpVersie();
    return { verkoop: await verkoop(id2), origineel: await verkoop(bron.id) };
  });
}

/* Een "op rekening"-bon later afvinken als betaald, of terugzetten als dat
   per ongeluk gebeurde. Alleen bij op_rekening: contant/pin is al bij het
   afrekenen betaald, daar valt niets aan te vinken. */
async function zetVerkoopBetaald(id, betaald, door){
  return transactie(async () => {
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
    return await verkoop(v.id);
  });
}

/* ---------------- Offertes en facturen ----------------
   Eén tabel voor drie soorten: offerte, factuur en creditnota. Ze delen
   dezelfde vorm (klant, regels, bedragen) en een offerte wordt met één klik
   een factuur.

   Een paar keuzes die het gedrag verklaren:

   - **Een factuur krijgt pas een nummer als hij definitief wordt.** Een
     factuurnummer moet doorlopend zijn, zonder gaten. Zolang hij concept is
     mag je hem bewerken en weggooien; daarna niet meer. Een fout in een
     definitieve factuur herstel je met een creditnota, net als op papier.
   - **Een offerte krijgt meteen een nummer.** Daar is een gat geen probleem,
     en de klant kan er meteen naar verwijzen.
   - **Anders dan op de kassa mag je hier zelf de prijs invullen.** Een offerte
     gaat juist over een afgesproken prijs, en een regel hoeft geen artikel te
     zijn ("2 uur montage"). Het artikel vult alleen de prijs alvast in.
   - **Voorraad afboeken is een keuze per factuur.** Gebeurt alleen bij het
     definitief maken, en een creditnota boekt het dan ook weer terug.
   - **De klantgegevens zijn een momentopname**, net als de prijzen op een
     kassabon. Verandert het adres van het bedrijf, dan blijft een verstuurde
     factuur kloppen. Een concept volgt het bedrijf nog wel. */

const DOC_SOORTEN = ["offerte", "factuur", "creditnota"];
const DOC_STATUS = {
  offerte:    ["concept", "verzonden", "geaccepteerd", "afgewezen"],
  factuur:    ["concept", "open", "betaald", "gecrediteerd"],
  creditnota: ["open", "betaald"]
};
const DOC_STD = { factuurTermijn: 14, offerteGeldig: 30 };

/* Vandaag als JJJJ-MM-DD, in de tijd van de computer waar de server op
   draait — niet in UTC, anders is het tussen middernacht en twee uur 's
   nachts nog gisteren. */
function vandaag(d){
  const x = d || new Date();
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`;
}
function plusDagen(dag, n){
  const d = new Date(dag + "T12:00:00");
  d.setDate(d.getDate() + (Number(n) || 0));
  return vandaag(d);
}
function datumStrikt(waarde, veld, omschrijving){
  const s = tekst(waarde).trim();
  if(!s) return "";
  if(!/^\d{4}-\d{2}-\d{2}$/.test(s) || isNaN(new Date(s + "T12:00:00")))
    throw new Fout(`${omschrijving} is geen geldige datum.`, 400, veld);
  return s;
}

/* Een getal met hoogstens twee decimalen: aantallen mogen hier een komma
   hebben (1,5 uur werk), bedragen mogen negatief zijn (inruil, korting als
   aparte regel). */
function getalStrikt(waarde, veld, omschrijving, { min, max, leegIs } = {}){
  if(waarde === "" || waarde === null || waarde === undefined){
    if(leegIs !== undefined) return leegIs;
    throw new Fout(`Vul ${omschrijving.toLowerCase()} in.`, 400, veld);
  }
  const t = String(waarde).trim().replace(/[€\s]/g, "").replace(",", ".");
  const n = Number(t);
  if(t === "" || !Number.isFinite(n))
    throw new Fout(`${omschrijving} moet een getal zijn.`, 400, veld);
  if(min !== undefined && n < min)
    throw new Fout(`${omschrijving} moet minstens ${min} zijn.`, 400, veld);
  if(max !== undefined && n > max)
    throw new Fout(`${omschrijving} mag hoogstens ${max} zijn.`, 400, veld);
  return Math.round(n * 100) / 100;
}

/* Bedragen in hele centen, net als op de kassa. De btw wordt per tarief over
   het totaal van dat tarief berekend — zo staat het ook op de factuur, en zo
   rekent de Belastingdienst. Een regel kan negatief zijn (creditnota). */
function rekenDocument(regels){
  let exclCent = 0;
  const perTarief = new Map();
  for(const r of regels){
    const rc = naarCent(r.regel);
    exclCent += rc;
    perTarief.set(r.btw, (perTarief.get(r.btw) || 0) + rc);
  }
  let btwCent = 0;
  const btwRegels = [];
  for(const [tarief, grondslag] of [...perTarief.entries()].sort((a, b) => a[0] - b[0])){
    const b = rondAf(grondslag * tarief / 100);
    btwCent += b;
    btwRegels.push({ tarief, grondslag: uitCent(grondslag), btw: uitCent(b) });
  }
  return { subtotaal: uitCent(exclCent), btw: uitCent(btwCent),
           totaal: uitCent(exclCent + btwCent), btwRegels };
}

function regelBedrag(aantal, prijs, korting){
  return uitCent(rondAf(naarCent(prijs) * aantal * (100 - korting) / 100));
}

function rijNaarDocregel(r){
  return { id: r.id, artikelId: r.artikel_id || null, sku: r.sku || "",
           omschrijving: r.omschrijving, aantal: Number(r.aantal), eenheid: r.eenheid || "",
           prijs: Number(r.prijs), korting: Number(r.korting) || 0, btw: r.btw,
           regel: Number(r.regel), serienummers: serieLijst(r.serienummers) };
}

/* "Te laat" en "verlopen" zijn geen opgeslagen status maar volgen uit de
   datum: anders zou er elke nacht iets moeten draaien om ze bij te werken. */
function rijNaarDocument(r, regels){
  const dag = vandaag();
  const teLaat = (r.soort === "factuur" && r.status === "open" && r.vervaldatum && r.vervaldatum < dag);
  const verlopen = (r.soort === "offerte" && ["concept", "verzonden"].includes(r.status) &&
                    r.vervaldatum && r.vervaldatum < dag);
  const regelLijst = regels || [];
  return {
    id: r.id, soort: r.soort, nr: r.nr || "", status: r.status,
    datum: r.datum, vervaldatum: r.vervaldatum, referentie: r.referentie || "",
    bedrijfId: r.bedrijf_id || null, bedrijfNaam: r.bedrijf_naam || "",
    bedrijfContact: r.bedrijf_contact || "", bedrijfAdres: r.bedrijf_adres || "",
    bedrijfEmail: r.bedrijf_email || "", bedrijfKvk: r.bedrijf_kvk || "",
    bedrijfBtw: r.bedrijf_btw || "", bedrijfSoort: klantSoort(r.bedrijf_soort),
    bedrijfTelefoon: r.bedrijf_telefoon || "",
    voorraadAfboeken: !!r.voorraad_afboeken, afgeboekt: !!r.afgeboekt,
    subtotaal: Number(r.subtotaal), btw: Number(r.btw), totaal: Number(r.totaal),
    btwRegels: rekenDocument(regelLijst).btwRegels,
    opmerking: r.opmerking || "",
    vanOfferte: r.van_offerte || null, factuurId: r.factuur_id || null, creditVan: r.credit_van || null,
    aangemaakt: r.aangemaakt, aangemaaktDoor: r.aangemaakt_door, gewijzigd: r.gewijzigd || "",
    definitiefTijd: r.definitief_tijd || null, verzondenTijd: r.verzonden_tijd || null,
    betaaldTijd: r.betaald_tijd || null, betaaldDoor: r.betaald_door || null,
    teLaat: !!teLaat, verlopen: !!verlopen,
    herinneringen: Number(r.herinneringen) || 0, herinneringTijd: r.herinnering_tijd || null,
    kor: !!r.kor, werksoort: r.werksoort || "",
    budget: r.budget === null || r.budget === undefined ? null : Number(r.budget),
    regels: regelLijst
  };
}

function docRegelsBij(ids){
  const kaart = new Map();
  for(let i = 0; i < ids.length; i += 500){
    const deel = ids.slice(i, i + 500);
    db.prepare(`SELECT * FROM documentregels WHERE document_id IN (${deel.map(() => "?").join(",")})
                ORDER BY positie, id`).all(...deel)
      .forEach(r => {
        if(!kaart.has(r.document_id)) kaart.set(r.document_id, []);
        kaart.get(r.document_id).push(rijNaarDocregel(r));
      });
  }
  return kaart;
}

async function documenten({ soort, status, bedrijfId, limiet } = {}){
  const waar = [], waarden = [];
  if(soort){
    /* "factuur" in het overzicht laat ook de creditnota's zien: die horen in
       dezelfde nummerreeks en in hetzelfde rijtje openstaande bedragen. */
    if(soort === "facturen"){ waar.push("soort IN ('factuur','creditnota')"); }
    else { waar.push("soort = ?"); waarden.push(tekst(soort)); }
  }
  if(status){ waar.push("status = ?"); waarden.push(tekst(status)); }
  if(bedrijfId){ waar.push("bedrijf_id = ?"); waarden.push(tekst(bedrijfId)); }
  const l = Math.min(Math.max(geheel(limiet) || 1000, 1), 100000);
  const rijen = db.prepare(
    `SELECT * FROM documenten ${waar.length ? "WHERE " + waar.join(" AND ") : ""}
     ORDER BY datum DESC, aangemaakt DESC, id DESC LIMIT ?`).all(...waarden, l);
  const kaart = docRegelsBij(rijen.map(r => r.id));
  return rijen.map(r => rijNaarDocument(r, kaart.get(r.id) || []));
}

async function document_(id){
  const r = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
  if(!r) return null;
  return rijNaarDocument(r, docRegelsBij([r.id]).get(r.id) || []);
}

/* De tellers bovenaan het overzicht. Bewust in de database en niet in het
   scherm: de lijst kan afgekapt zijn, deze telling niet. */
async function documentTotalen(){
  const dag = vandaag();
  const t = db.prepare(
    `SELECT
       coalesce(sum(CASE WHEN soort IN ('factuur','creditnota') AND status = 'open' THEN totaal ELSE 0 END),0) openstaand,
       coalesce(sum(CASE WHEN soort IN ('factuur','creditnota') AND status = 'open' THEN 1 ELSE 0 END),0) nOpen,
       coalesce(sum(CASE WHEN soort = 'factuur' AND status = 'open' AND vervaldatum <> '' AND vervaldatum < ? THEN totaal ELSE 0 END),0) teLaat,
       coalesce(sum(CASE WHEN soort = 'factuur' AND status = 'open' AND vervaldatum <> '' AND vervaldatum < ? THEN 1 ELSE 0 END),0) nTeLaat,
       coalesce(sum(CASE WHEN soort = 'offerte' AND status IN ('concept','verzonden') THEN totaal ELSE 0 END),0) offertesOpen,
       coalesce(sum(CASE WHEN soort = 'offerte' AND status IN ('concept','verzonden') THEN 1 ELSE 0 END),0) nOffertes,
       coalesce(sum(CASE WHEN soort = 'factuur' AND status = 'concept' THEN 1 ELSE 0 END),0) nConcept
     FROM documenten`).get(dag, dag);
  return {
    openstaand: cent(t.openstaand), nOpen: Number(t.nOpen) || 0,
    teLaat: cent(t.teLaat), nTeLaat: Number(t.nTeLaat) || 0,
    offertesOpen: cent(t.offertesOpen), nOffertes: Number(t.nOffertes) || 0,
    nConcept: Number(t.nConcept) || 0
  };
}

/* ---------------- Dashboard: de geldkant ----------------
   Voor beheerder en medewerker: wat er vandaag binnenkwam, wat er nog
   openstaat en welke offertes bijna verlopen. van/tot (ISO) en dag
   (JJJJ-MM-DD) komen van het scherm, zodat "vandaag" de dag van de
   gebruiker is en niet die van de server. */
async function dashboardGeld({ van, tot, dag } = {}){
  const d = /^\d{4}-\d{2}-\d{2}$/.test(tekst(dag)) ? tekst(dag) : vandaag();
  const kassa = await verkoopTotalen({ van, tot });
  const f = db.prepare(
    `SELECT coalesce(sum(totaal),0) bedrag, count(*) n FROM documenten
     WHERE soort IN ('factuur','creditnota') AND nr <> '' AND datum = ?`).get(d);
  const tot7 = plusDagen(d, 7);
  const offertes = db.prepare(
    `SELECT id, nr, bedrijf_naam, totaal, vervaldatum, status FROM documenten
     WHERE soort = 'offerte' AND status IN ('concept','verzonden')
       AND vervaldatum <> '' AND vervaldatum >= ? AND vervaldatum <= ?
     ORDER BY vervaldatum, nr LIMIT 20`).all(d, tot7)
    .map(r => ({ id: r.id, nr: r.nr, klant: r.bedrijf_naam || "", totaal: cent(r.totaal),
                 vervaldatum: r.vervaldatum, status: r.status }));
  const teLaat = db.prepare(
    `SELECT id, nr, bedrijf_naam, totaal, vervaldatum FROM documenten
     WHERE soort = 'factuur' AND status = 'open' AND vervaldatum <> '' AND vervaldatum < ?
     ORDER BY vervaldatum LIMIT 20`).all(d)
    .map(r => ({ id: r.id, nr: r.nr, klant: r.bedrijf_naam || "", totaal: cent(r.totaal), vervaldatum: r.vervaldatum }));
  return {
    dag: d,
    kassa: { omzet: kassa.omzet, bonnen: kassa.bonnen },
    gefactureerd: { bedrag: cent(f.bedrag), n: Number(f.n) || 0 },
    documenten: await documentTotalen(),
    offertesBijnaVerlopen: offertes,
    facturenTeLaat: teLaat
  };
}

/* =====================================================================
   Nieuw in 1.2.0
   ===================================================================== */

/* ---------------- Serienummers ----------------
   Opgeslagen als tekst met één serienummer per regel; in en uit de API als
   lijst. Komma's en puntkomma's mogen ook als scheiding. */
function serieLijst(v){
  const delen = Array.isArray(v) ? v : tekst(v).split(/[\n,;]+/);
  const uit = delen.map(x => tekst(x).trim()).filter(Boolean);
  if(uit.length > 500) throw new Fout("Hoogstens 500 serienummers per regel.", 400, "serienummers");
  for(const x of uit) if(x.length > 80) throw new Fout(`Serienummer "${x.slice(0, 20)}…" is te lang (max 80 tekens).`, 400, "serienummers");
  return uit;
}

/* ---------------- Reserveringen ----------------
   Een geaccepteerde offerte houdt de voorraad van zijn artikelen vast, tot
   de factuur ervan definitief is (dan is het afgeboekt, of bewust niet). */
const RESERVERING_SQL = `
  FROM documentregels r
  JOIN documenten o ON o.id = r.document_id
  LEFT JOIN documenten f ON f.id = o.factuur_id
  WHERE o.soort = 'offerte' AND o.status = 'geaccepteerd'
    AND (o.factuur_id IS NULL OR f.status = 'concept')
    AND r.artikel_id IS NOT NULL`;
function gereserveerdKaart(artikelId){
  const kaart = new Map();
  const rijen = artikelId
    ? db.prepare(`SELECT r.artikel_id id, sum(r.aantal) n ${RESERVERING_SQL} AND r.artikel_id = ? GROUP BY r.artikel_id`).all(artikelId)
    : db.prepare(`SELECT r.artikel_id id, sum(r.aantal) n ${RESERVERING_SQL} GROUP BY r.artikel_id`).all();
  for(const r of rijen) kaart.set(r.id, Math.ceil(Number(r.n) || 0));
  return kaart;
}
function reserveringenVan(artikelId){
  return db.prepare(`SELECT o.id, o.nr, o.bedrijf_naam klant, sum(r.aantal) n ${RESERVERING_SQL}
                     AND r.artikel_id = ? GROUP BY o.id, o.nr, o.bedrijf_naam ORDER BY o.nr`).all(artikelId)
    .map(r => ({ id: r.id, nr: r.nr, klant: r.klant || "", aantal: Math.ceil(Number(r.n) || 0) }));
}
async function reserveringen(artikelId){ return reserveringenVan(tekst(artikelId)); }

/* ---------------- Prijshistorie ---------------- */
const prijsTekst = v => v === null || v === undefined || v === "" ? "—" : "€ " + Number(v).toFixed(2).replace(".", ",");
/* Schrijft een regel als de prijs anders is dan de laatst bekende. Geeft
   true terug als er iets veranderd is. */
function logPrijs(artikelId, inkoop, verkoop, door){
  const ink = inkoop === "" || inkoop === undefined ? null : inkoop;
  const ver = verkoop === "" || verkoop === undefined ? null : verkoop;
  const vorige = db.prepare("SELECT inkoop, verkoop FROM prijshistorie WHERE artikel_id = ? ORDER BY tijd DESC, id DESC LIMIT 1")
                   .get(artikelId);
  const gelijk = (a, b) => (a === null || a === undefined) ? (b === null || b === undefined) : Number(a) === Number(b);
  if(vorige && gelijk(vorige.inkoop, ink) && gelijk(vorige.verkoop, ver)) return false;
  db.prepare("INSERT INTO prijshistorie(id,artikel_id,tijd,inkoop,verkoop,door) VALUES(?,?,?,?,?,?)")
    .run(uid(), artikelId, nu(), ink, ver, tekst(door) || "—");
  return !!vorige;
}
async function prijsHistorie(artikelId){
  return db.prepare("SELECT tijd, inkoop, verkoop, door FROM prijshistorie WHERE artikel_id = ? ORDER BY tijd DESC, id DESC LIMIT 200")
    .all(tekst(artikelId))
    .map(r => ({ tijd: r.tijd, inkoop: r.inkoop === null ? null : Number(r.inkoop),
                 verkoop: r.verkoop === null ? null : Number(r.verkoop), door: r.door }));
}
/* Inkoopprijs van een artikel op een bepaald moment (voor marge en grafiek). */
function prijsKaart(){
  const kaart = new Map();
  for(const r of db.prepare("SELECT artikel_id, tijd, inkoop, verkoop FROM prijshistorie ORDER BY artikel_id, tijd, id").all()){
    if(!kaart.has(r.artikel_id)) kaart.set(r.artikel_id, []);
    kaart.get(r.artikel_id).push({ tijd: r.tijd, inkoop: r.inkoop === null ? null : Number(r.inkoop) });
  }
  return kaart;
}
function inkoopOp(kaart, artikelId, tijd, terugval){
  const lijst = kaart.get(artikelId);
  if(!lijst || !lijst.length) return Number(terugval) || 0;
  let p = null;
  for(const x of lijst){ if(x.tijd <= tijd) p = x.inkoop; else break; }
  if(p === null) p = lijst[0].inkoop;
  return p === null ? (Number(terugval) || 0) : p;
}

/* ---------------- Logboek van beheeracties ---------------- */
function logBeheer(door, actie, onderwerp, details){
  try{
    db.prepare("INSERT INTO beheerlog(id,tijd,door,actie,onderwerp,details) VALUES(?,?,?,?,?,?)")
      .run(uid(), nu(), tekst(door) || "—", tekst(actie).slice(0, 40), tekst(onderwerp).slice(0, 200),
           tekst(details).slice(0, 2000));
  }catch(e){ /* het logboek mag een actie nooit tegenhouden */ }
}
async function logboek({ limiet, offset, actie } = {}){
  const l = Math.min(Math.max(geheel(limiet) || 200, 1), 2000);
  const o = Math.max(0, geheel(offset));
  const a = tekst(actie).trim();
  const rijen = a
    ? db.prepare("SELECT * FROM beheerlog WHERE actie = ? ORDER BY tijd DESC, id DESC LIMIT ? OFFSET ?").all(a, l, o)
    : db.prepare("SELECT * FROM beheerlog ORDER BY tijd DESC, id DESC LIMIT ? OFFSET ?").all(l, o);
  const totaal = a ? db.prepare("SELECT count(*) n FROM beheerlog WHERE actie = ?").get(a).n
                   : db.prepare("SELECT count(*) n FROM beheerlog").get().n;
  return { regels: rijen.map(r => ({ id: r.id, tijd: r.tijd, door: r.door, actie: r.actie,
                                     onderwerp: r.onderwerp, details: r.details })), totaal: Number(totaal) || 0 };
}
/* Welke instellingen zijn er veranderd? Voor het logboek. */
function instVerschil(oud, nieuw){
  const geheim = new Set(["bonLogo"]);
  return Object.keys(nieuw).filter(k => JSON.stringify(oud[k]) !== JSON.stringify(nieuw[k]))
    .map(k => geheim.has(k) ? `${k} gewijzigd` : `${k}: ${kort(oud[k])} → ${kort(nieuw[k])}`).join("; ");
}
function kort(v){
  const t = typeof v === "string" ? v : JSON.stringify(v);
  return t === undefined ? "—" : (t.length > 60 ? t.slice(0, 57) + "…" : t);
}

/* ---------------- Telrondes (inventarisatie) ---------------- */
function rijNaarTelronde(r, regels, metVerwacht){
  const lijst = regels || [];
  const geteld = lijst.filter(x => x.geteld !== null).length;
  const uit = {
    id: r.id, nr: r.nr, naam: r.naam, magazijn: r.magazijn, stelling: r.stelling, status: r.status,
    aangemaakt: r.aangemaakt, door: r.door, afgerondTijd: r.afgerond_tijd || null, afgerondDoor: r.afgerond_door || null,
    aantalRegels: lijst.length, aantalGeteld: geteld
  };
  if(regels) uit.regels = lijst.map(x => {
    const regel = { artikelId: x.artikel_id, sku: x.sku || "", naam: x.naam || "(verwijderd)",
                    locatie: [x.magazijn, x.stelling, x.vak].filter(Boolean).join("-") || "—",
                    eenheid: x.eenheid || "", geteld: x.geteld === null ? null : Number(x.geteld),
                    door: x.tdoor || "", tijd: x.ttijd || null };
    if(metVerwacht){
      regel.verwacht = Number(x.verwacht);
      regel.verschil = regel.geteld === null ? null : regel.geteld - regel.verwacht;
    }
    return regel;
  });
  return uit;
}
async function telrondes(){
  const rondes = db.prepare("SELECT * FROM telrondes ORDER BY aangemaakt DESC LIMIT 100").all();
  return rondes.map(r => {
    const t = db.prepare("SELECT count(*) n, sum(CASE WHEN geteld IS NULL THEN 0 ELSE 1 END) g FROM telregels WHERE telronde_id = ?").get(r.id);
    const x = rijNaarTelronde(r, null);
    x.aantalRegels = Number(t.n) || 0; x.aantalGeteld = Number(t.g) || 0;
    return x;
  });
}
async function telronde(id, { metVerwacht = false } = {}){
  const r = db.prepare("SELECT * FROM telrondes WHERE id = ?").get(tekst(id));
  if(!r) throw new Fout("Deze telronde bestaat niet (meer).", 404);
  const regels = db.prepare(
    `SELECT t.artikel_id, t.verwacht, t.geteld, t.door tdoor, t.tijd ttijd,
            a.sku, a.naam, a.magazijn, a.stelling, a.vak, a.eenheid
     FROM telregels t LEFT JOIN artikelen a ON a.id = t.artikel_id
     WHERE t.telronde_id = ?`).all(r.id)
    .sort((x, y) => [x.magazijn, x.stelling, x.vak, x.naam].join("\u0001")
                      .localeCompare([y.magazijn, y.stelling, y.vak, y.naam].join("\u0001"), "nl", { numeric: true }));
  return rijNaarTelronde(r, regels, metVerwacht);
}
async function nieuweTelronde({ naam, magazijn, stelling } = {}, door){
  const mag = tekstStrikt(magazijn, "magazijn", "het magazijn", 24, false);
  const stel = tekstStrikt(stelling, "stelling", "de stelling", 24, false);
  const nm = tekstStrikt(naam, "naam", "de naam", 80, false);
  return transactie(async () => {
    const open = db.prepare("SELECT nr FROM telrondes WHERE status = 'open' AND magazijn = ? AND stelling = ?").get(mag, stel);
    if(open) throw new Fout(`Voor deze plek loopt al telronde #${open.nr}. Rond die eerst af.`, 409);
    const waar = ["gearchiveerd = 0", "(geen_voorraad = 0 OR aantal > 0)"], w = [];
    if(mag){ waar.push("magazijn = ?"); w.push(mag); }
    if(stel){ waar.push("stelling = ?"); w.push(stel); }
    const arts = db.prepare(`SELECT id, aantal FROM artikelen WHERE ${waar.join(" AND ")}`).all(...w);
    if(!arts.length) throw new Fout("Op deze plek liggen geen artikelen om te tellen.", 400, "magazijn");
    const id = uid();
    const nr = (Number(meta("telnr")) || 0) + 1;
    zetMeta("telnr", nr);
    const plek = [mag, stel].filter(Boolean).join("-");
    db.prepare("INSERT INTO telrondes(id,nr,naam,magazijn,stelling,status,aangemaakt,door) VALUES(?,?,?,?,?,'open',?,?)")
      .run(id, nr, nm || (plek ? `Telling ${plek}` : "Hele magazijn"), mag, stel, nu(), tekst(door) || "—");
    const inR = db.prepare("INSERT INTO telregels(id,telronde_id,artikel_id,verwacht) VALUES(?,?,?,?)");
    for(const a of arts) inR.run(uid(), id, a.id, a.aantal);
    bumpVersie();
    return await telronde(id, { metVerwacht: true });
  });
}
async function zetTelling(rondeId, artikelId, geteld, door){
  return transactie(async () => {
    const r = db.prepare("SELECT id, status FROM telrondes WHERE id = ?").get(tekst(rondeId));
    if(!r) throw new Fout("Deze telronde bestaat niet (meer).", 404);
    if(r.status !== "open") throw new Fout("Deze telronde is al afgerond.", 409);
    const leeg = geteld === null || geteld === "" || geteld === undefined;
    const n = leeg ? null : geheelStrikt(geteld, "geteld", "Het getelde aantal");
    const c = db.prepare("UPDATE telregels SET geteld = ?, door = ?, tijd = ? WHERE telronde_id = ? AND artikel_id = ?")
      .run(n, leeg ? "" : (tekst(door) || "—"), leeg ? null : nu(), r.id, tekst(artikelId)).changes;
    if(!c) throw new Fout("Dit artikel hoort niet bij deze telronde.", 404);
    bumpVersie();
    return true;
  });
}
/* Afronden: elk geteld verschil wordt een correctie. Is er tijdens het tellen
   geboekt, dan telt dat gewoon mee: nieuw = huidig + (geteld − verwacht). */
async function rondTelrondeAf(rondeId, door){
  return transactie(async () => {
    const r = db.prepare("SELECT * FROM telrondes WHERE id = ?").get(tekst(rondeId));
    if(!r) throw new Fout("Deze telronde bestaat niet (meer).", 404);
    if(r.status !== "open") throw new Fout("Deze telronde is al afgerond.", 409);
    const regels = db.prepare("SELECT artikel_id, verwacht, geteld FROM telregels WHERE telronde_id = ? AND geteld IS NOT NULL").all(r.id);
    const mutaties = [];
    for(const x of regels){
      const verschil = Number(x.geteld) - Number(x.verwacht);
      if(!verschil) continue;
      const a = db.prepare("SELECT aantal, gearchiveerd FROM artikelen WHERE id = ?").get(x.artikel_id);
      if(!a || a.gearchiveerd) continue;
      const naar = Math.max(0, a.aantal + verschil);
      if(naar === a.aantal) continue;
      const uit = await boek({ artikelId: x.artikel_id, type: "correctie", aantal: naar, door,
        notitie: `Telronde #${r.nr}: geteld ${x.geteld}, verwacht ${x.verwacht}` });
      mutaties.push(uit.mutatie);
    }
    db.prepare("UPDATE telrondes SET status = 'afgerond', afgerond_tijd = ?, afgerond_door = ? WHERE id = ?")
      .run(nu(), tekst(door) || "—", r.id);
    bumpVersie();
    return { telronde: await telronde(r.id, { metVerwacht: true }), mutaties };
  });
}
async function annuleerTelronde(rondeId, door){
  return transactie(async () => {
    const r = db.prepare("SELECT * FROM telrondes WHERE id = ?").get(tekst(rondeId));
    if(!r) throw new Fout("Deze telronde bestaat niet (meer).", 404);
    if(r.status !== "open") throw new Fout("Deze telronde is al afgerond.", 409);
    db.prepare("UPDATE telrondes SET status = 'geannuleerd', afgerond_tijd = ?, afgerond_door = ? WHERE id = ?")
      .run(nu(), tekst(door) || "—", r.id);
    bumpVersie();
    return await telronde(r.id, { metVerwacht: true });
  });
}

/* ---------------- Inkooporders ---------------- */
const INKOOP_STATUS = ["concept", "besteld", "deels", "ontvangen", "geannuleerd"];
function rijNaarInkooporder(r, regels){
  const lijst = (regels || []).map(x => ({
    id: x.id, artikelId: x.artikel_id || null, sku: x.sku, naam: x.naam, eenheid: x.eenheid || "",
    aantal: Number(x.aantal), ontvangen: Number(x.ontvangen), open: Math.max(0, Number(x.aantal) - Number(x.ontvangen)),
    prijs: x.prijs === null || x.prijs === undefined ? null : Number(x.prijs)
  }));
  return {
    id: r.id, nr: r.nr, status: r.status, leverancierId: r.leverancier_id || null,
    leverancierNaam: r.leverancier_naam, leverancierEmail: r.leverancier_email || "",
    datum: r.datum, verwacht: r.verwacht || "", notitie: r.notitie || "",
    aangemaakt: r.aangemaakt, door: r.door, bestelTijd: r.besteld_tijd || null, ontvangenTijd: r.ontvangen_tijd || null,
    teLaat: ["besteld", "deels"].includes(r.status) && !!r.verwacht && r.verwacht < vandaag(),
    regels: lijst,
    totaal: cent(lijst.reduce((t, x) => t + (x.prijs || 0) * x.aantal, 0))
  };
}
async function inkooporders({ status } = {}){
  const rijen = status
    ? db.prepare("SELECT * FROM inkooporders WHERE status = ? ORDER BY aangemaakt DESC").all(tekst(status))
    : db.prepare("SELECT * FROM inkooporders ORDER BY aangemaakt DESC LIMIT 500").all();
  const kaart = new Map();
  if(rijen.length){
    const ids = rijen.map(r => r.id);
    for(let i = 0; i < ids.length; i += 500){
      const deel = ids.slice(i, i + 500);
      db.prepare(`SELECT * FROM inkoopregels WHERE order_id IN (${deel.map(() => "?").join(",")}) ORDER BY positie`)
        .all(...deel).forEach(x => { if(!kaart.has(x.order_id)) kaart.set(x.order_id, []); kaart.get(x.order_id).push(x); });
    }
  }
  return rijen.map(r => rijNaarInkooporder(r, kaart.get(r.id)));
}
async function inkooporder(id){
  const r = db.prepare("SELECT * FROM inkooporders WHERE id = ?").get(tekst(id));
  if(!r) throw new Fout("Deze inkooporder bestaat niet (meer).", 404);
  return rijNaarInkooporder(r, db.prepare("SELECT * FROM inkoopregels WHERE order_id = ? ORDER BY positie").all(r.id));
}
function inkoopRegels(lijst){
  const regels = Array.isArray(lijst) ? lijst : [];
  if(!regels.length) throw new Fout("Zet minstens één artikel op de inkooporder.", 400, "regels");
  if(regels.length > 300) throw new Fout("Een inkooporder kan hoogstens 300 regels hebben.", 400, "regels");
  return regels.map((r, i) => {
    const a = db.prepare("SELECT id, sku, naam, eenheid, inkoop FROM artikelen WHERE id = ?").get(tekst(r && r.artikelId));
    if(!a) throw new Fout(`Het artikel op regel ${i + 1} bestaat niet meer.`, 400, "regels");
    const aantal = geheelStrikt(r.aantal, "regels", `Het aantal op regel ${i + 1}`);
    if(aantal <= 0) throw new Fout(`Het aantal op regel ${i + 1} moet groter dan 0 zijn.`, 400, "regels");
    const prijs = r.prijs === undefined || r.prijs === null || r.prijs === "" ? a.inkoop
      : getalStrikt(r.prijs, "regels", `De prijs op regel ${i + 1}`, { min: 0, max: 10000000 });
    return { artikelId: a.id, sku: a.sku, naam: a.naam, eenheid: a.eenheid || "", aantal,
             prijs: prijs === null || prijs === undefined ? null : Number(prijs) };
  });
}
function schrijfInkoopRegels(orderId, regels){
  db.prepare("DELETE FROM inkoopregels WHERE order_id = ?").run(orderId);
  const inR = db.prepare("INSERT INTO inkoopregels(id,order_id,positie,artikel_id,sku,naam,eenheid,aantal,ontvangen,prijs) VALUES(?,?,?,?,?,?,?,?,0,?)");
  regels.forEach((r, i) => inR.run(uid(), orderId, i + 1, r.artikelId, r.sku, r.naam, r.eenheid, r.aantal, r.prijs));
}
function volgendInkoopNr(dag){
  const jaar = String(dag || vandaag()).slice(0, 4);
  const sleutel = `inkoopnr.${jaar}`;
  let n = (Number(meta(sleutel)) || 0) + 1;
  const bezet = db.prepare("SELECT 1 FROM inkooporders WHERE nr = ?");
  while(bezet.get(`I${jaar}-${String(n).padStart(4, "0")}`)) n++;
  zetMeta(sleutel, n);
  return `I${jaar}-${String(n).padStart(4, "0")}`;
}
async function nieuweInkooporder(v, door){
  const l = await leverancier(v && v.leverancierId);
  if(!l) throw new Fout("Kies een leverancier.", 400, "leverancier");
  const regels = inkoopRegels(v.regels);
  const verwacht = datumStrikt(v.verwacht, "verwacht", "De verwachte leverdatum") ||
                   (l.levertijd ? plusDagen(vandaag(), l.levertijd) : "");
  return transactie(async () => {
    const id = uid(), dag = vandaag();
    db.prepare(`INSERT INTO inkooporders(id,nr,leverancier_id,leverancier_naam,leverancier_email,status,datum,verwacht,notitie,aangemaakt,door)
                VALUES(?,?,?,?,?,'concept',?,?,?,?,?)`)
      .run(id, volgendInkoopNr(dag), l.id, l.naam, l.email || "", dag, verwacht,
           tekstStrikt(v.notitie, "notitie", "de notitie", 1000, false), nu(), tekst(door) || "—");
    schrijfInkoopRegels(id, regels);
    bumpVersie();
    return await inkooporder(id);
  });
}
async function wijzigInkooporder(id, v){
  const huidig = await inkooporder(id);
  if(huidig.status !== "concept") throw new Fout("Een verstuurde inkooporder kan niet meer bewerkt worden.", 409);
  const regels = inkoopRegels(v.regels);
  const verwacht = datumStrikt(v.verwacht, "verwacht", "De verwachte leverdatum");
  return transactie(async () => {
    db.prepare("UPDATE inkooporders SET verwacht = ?, notitie = ? WHERE id = ?")
      .run(verwacht || "", tekstStrikt(v.notitie, "notitie", "de notitie", 1000, false), huidig.id);
    schrijfInkoopRegels(huidig.id, regels);
    bumpVersie();
    return await inkooporder(huidig.id);
  });
}
async function verwijderInkooporder(id){
  const o = await inkooporder(id);
  if(o.status !== "concept") throw new Fout("Alleen een concept kan weg. Annuleer een verstuurde inkooporder.", 409);
  return transactie(async () => {
    db.prepare("DELETE FROM inkoopregels WHERE order_id = ?").run(o.id);
    db.prepare("DELETE FROM inkooporders WHERE id = ?").run(o.id);
    bumpVersie();
    return true;
  });
}
/* Versturen: de order gaat op "besteld" en elk artikel krijgt de
   Besteld-tag met het bestelde aantal erbij (zo werkt Ontvangen op de
   bestellijst ook voor deze order). */
async function bestelInkooporder(id, door){
  return transactie(async () => {
    const o = await inkooporder(id);
    if(o.status !== "concept") throw new Fout("Deze inkooporder is al verstuurd.", 409);
    for(const r of o.regels){
      if(!r.artikelId) continue;
      const a = db.prepare("SELECT besteld_tijd, besteld_aantal FROM artikelen WHERE id = ?").get(r.artikelId);
      if(!a) continue;
      const totaal = (a.besteld_tijd ? Number(a.besteld_aantal) || 0 : 0) + r.aantal;
      db.prepare("UPDATE artikelen SET besteld_tijd = ?, besteld_door = ?, besteld_notitie = ?, besteld_aantal = ? WHERE id = ?")
        .run(nu(), tekst(door) || "—", `Inkooporder ${o.nr}` + (o.verwacht ? `, verwacht ${o.verwacht}` : ""), totaal, r.artikelId);
    }
    db.prepare("UPDATE inkooporders SET status = 'besteld', besteld_tijd = ? WHERE id = ?").run(nu(), o.id);
    bumpVersie();
    return await inkooporder(o.id);
  });
}
/* Ontvangen: per regel wat er binnen is. Dat wordt meteen ingeboekt (en
   haalt zo de Besteld-tag weg of verlaagt hem). */
async function ontvangInkooporder(id, { regels, notitie } = {}, door){
  return transactie(async () => {
    const o = await inkooporder(id);
    if(!["besteld", "deels"].includes(o.status)) throw new Fout("Deze inkooporder staat niet open voor ontvangst.", 409);
    const lijst = Array.isArray(regels) ? regels : [];
    const mutaties = [];
    for(const x of lijst){
      const r = o.regels.find(y => y.id === tekst(x.regelId));
      if(!r) throw new Fout("Een regel hoort niet bij deze inkooporder.", 400, "regels");
      const n = geheelStrikt(x.aantal, "regels", `Het ontvangen aantal bij "${r.naam}"`);
      if(!n) continue;
      if(n < 0) throw new Fout(`Het ontvangen aantal bij "${r.naam}" kan niet negatief zijn.`, 400, "regels");
      if(r.artikelId){
        const uit = await boek({ artikelId: r.artikelId, type: "in", aantal: n, door,
          notitie: `Inkooporder ${o.nr}` + (tekst(notitie).trim() ? ` — ${tekst(notitie).trim()}` : "") });
        mutaties.push(uit.mutatie);
      }
      db.prepare("UPDATE inkoopregels SET ontvangen = ontvangen + ? WHERE id = ?").run(n, r.id);
    }
    if(!mutaties.length && !lijst.some(x => geheel(x.aantal) > 0))
      throw new Fout("Vul in hoeveel er binnen is.", 400, "regels");
    const nog = db.prepare("SELECT count(*) n FROM inkoopregels WHERE order_id = ? AND ontvangen < aantal").get(o.id).n;
    db.prepare("UPDATE inkooporders SET status = ?, ontvangen_tijd = CASE WHEN ? = 0 THEN ? ELSE ontvangen_tijd END WHERE id = ?")
      .run(Number(nog) ? "deels" : "ontvangen", Number(nog), nu(), o.id);
    bumpVersie();
    return { inkooporder: await inkooporder(o.id), mutaties };
  });
}
async function annuleerInkooporder(id, door){
  return transactie(async () => {
    const o = await inkooporder(id);
    if(!["besteld", "deels"].includes(o.status)) throw new Fout("Alleen een verstuurde, nog open inkooporder kan geannuleerd worden.", 409);
    /* Wat er nog openstond gaat van de Besteld-tag af. */
    for(const r of o.regels){
      if(!r.artikelId || !r.open) continue;
      const a = db.prepare("SELECT besteld_tijd, besteld_aantal FROM artikelen WHERE id = ?").get(r.artikelId);
      if(!a || !a.besteld_tijd) continue;
      const rest = (Number(a.besteld_aantal) || 0) - r.open;
      if(rest > 0) db.prepare("UPDATE artikelen SET besteld_aantal = ? WHERE id = ?").run(rest, r.artikelId);
      else db.prepare("UPDATE artikelen SET besteld_tijd=NULL, besteld_door=NULL, besteld_notitie=NULL, besteld_aantal=0 WHERE id=?").run(r.artikelId);
    }
    db.prepare("UPDATE inkooporders SET status = 'geannuleerd', notitie = trim(notitie || ?) WHERE id = ?")
      .run(` (geannuleerd door ${tekst(door) || "—"})`, o.id);
    bumpVersie();
    return await inkooporder(o.id);
  });
}

/* ---------------- Meerdere foto's per artikel ---------------- */
const MAX_EXTRA_FOTOS = 8;
function extraFotoKaart(artikelId){
  const kaart = new Map();
  const rijen = artikelId
    ? db.prepare("SELECT id, artikel_id, positie FROM extrafotos WHERE artikel_id = ? ORDER BY positie, id").all(artikelId)
    : db.prepare("SELECT id, artikel_id, positie FROM extrafotos ORDER BY artikel_id, positie, id").all();
  for(const r of rijen){
    if(!kaart.has(r.artikel_id)) kaart.set(r.artikel_id, []);
    kaart.get(r.artikel_id).push({ id: r.id, url: `api/extrafoto/${r.id}` });
  }
  return kaart;
}
async function voegExtraFotoToe(artikelId, dataUri){
  return transactie(async () => {
    const a = db.prepare("SELECT id FROM artikelen WHERE id = ?").get(tekst(artikelId));
    if(!a) throw new Fout("Dit artikel bestaat niet meer.", 404);
    const n = db.prepare("SELECT count(*) n FROM extrafotos WHERE artikel_id = ?").get(a.id).n;
    if(Number(n) >= MAX_EXTRA_FOTOS) throw new Fout(`Hoogstens ${MAX_EXTRA_FOTOS} extra foto's per artikel.`, 400, "foto");
    const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(tekst(dataUri));
    if(!m) throw new Fout("De foto kon niet worden gelezen.", 400, "foto");
    const data = Buffer.from(m[2], "base64");
    if(data.length > 5 * 1024 * 1024) throw new Fout("Die foto is te groot (max 5 MB).", 400, "foto");
    const pos = (db.prepare("SELECT max(positie) p FROM extrafotos WHERE artikel_id = ?").get(a.id).p || 0) + 1;
    db.prepare("INSERT INTO extrafotos(id,artikel_id,positie,mime,data,tijd) VALUES(?,?,?,?,?,?)")
      .run(uid(), a.id, pos, m[1], new Uint8Array(data), nu());
    bumpVersie();
    return await artikel(a.id);
  });
}
async function verwijderExtraFoto(artikelId, fotoId){
  return transactie(async () => {
    const c = db.prepare("DELETE FROM extrafotos WHERE id = ? AND artikel_id = ?").run(tekst(fotoId), tekst(artikelId)).changes;
    if(!c) throw new Fout("Deze foto bestaat niet (meer).", 404);
    bumpVersie();
    return await artikel(tekst(artikelId));
  });
}
async function extraFoto(id){
  const r = db.prepare("SELECT mime, data FROM extrafotos WHERE id = ?").get(tekst(id));
  return r ? { mime: r.mime, data: Buffer.from(r.data) } : null;
}

/* ---------------- Betaalherinneringen ---------------- */
async function markeerHerinnering(id){
  return transactie(async () => {
    const d = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
    if(!d) throw new Fout("Dit document bestaat niet (meer).", 404);
    if(d.soort !== "factuur" || d.status !== "open") throw new Fout("Alleen een openstaande factuur krijgt een herinnering.", 409);
    db.prepare("UPDATE documenten SET herinneringen = herinneringen + 1, herinnering_tijd = ?, gewijzigd = ? WHERE id = ?")
      .run(nu(), nu(), d.id);
    bumpVersie();
    return await document_(d.id);
  });
}

/* ---------------- Rapporten ----------------
   Marge per artikel en per klant, bestverkopers en dode voorraad. Omzet is
   exclusief btw: kassabonnen (retouren tellen negatief mee) plus definitieve
   facturen en creditnota's. De kostprijs is de inkoopprijs van dat moment
   (prijshistorie), anders de huidige. */
async function rapport({ van, tot, dagen } = {}){
  const vanDag = datumStrikt(van, "van", "De begindatum") || plusDagen(vandaag(), -30);
  const totDag = datumStrikt(tot, "tot", "De einddatum") || vandaag();
  if(totDag < vanDag) throw new Fout("De einddatum ligt vóór de begindatum.", 400, "tot");
  const vanIso = new Date(vanDag + "T00:00:00").toISOString();
  const totIso = new Date(plusDagen(totDag, 1) + "T00:00:00").toISOString();
  const prijzen = prijsKaart();
  const huidig = new Map(db.prepare("SELECT id, sku, naam, inkoop, eenheid FROM artikelen").all().map(a => [a.id, a]));

  const regels = [];
  for(const r of db.prepare(
    `SELECT g.artikel_id, g.sku, g.naam, g.aantal, g.regel, v.tijd, v.bedrijf_naam, v.klant
     FROM verkoopregels g JOIN verkopen v ON v.id = g.verkoop_id
     WHERE v.tijd >= ? AND v.tijd < ?`).all(vanIso, totIso)){
    regels.push({ artikelId: r.artikel_id, sku: r.sku, naam: r.naam, aantal: Number(r.aantal),
                  omzet: Number(r.regel), tijd: r.tijd, klant: r.bedrijf_naam || r.klant || "" });
  }
  for(const r of db.prepare(
    `SELECT r.artikel_id, r.sku, r.omschrijving, r.aantal, r.regel, d.datum, d.bedrijf_naam, d.soort
     FROM documentregels r JOIN documenten d ON d.id = r.document_id
     WHERE d.soort IN ('factuur','creditnota') AND d.nr <> '' AND d.datum >= ? AND d.datum <= ?`).all(vanDag, totDag)){
    const teken = r.soort === "creditnota" ? -1 : 1;
    regels.push({ artikelId: r.artikel_id, sku: r.sku, naam: r.omschrijving, aantal: teken * Number(r.aantal),
                  omzet: Number(r.regel), tijd: r.datum + "T12:00:00.000Z", klant: r.bedrijf_naam || "" });
  }
  const perArtikel = new Map(), perKlant = new Map();
  let omzet = 0, kosten = 0;
  for(const r of regels){
    const a = r.artikelId ? huidig.get(r.artikelId) : null;
    const kost = a ? inkoopOp(prijzen, r.artikelId, r.tijd, a.inkoop) * r.aantal : 0;
    omzet += r.omzet; kosten += kost;
    const sleutel = r.artikelId || ("los:" + r.naam);
    const x = perArtikel.get(sleutel) || { artikelId: r.artikelId || null, sku: a ? a.sku : (r.sku || ""),
      naam: a ? a.naam : r.naam, eenheid: a ? (a.eenheid || "") : "", aantal: 0, omzet: 0, kosten: 0, zonderInkoop: !a || a.inkoop === null };
    x.aantal += r.aantal; x.omzet += r.omzet; x.kosten += kost;
    perArtikel.set(sleutel, x);
    const k = r.klant || "";
    const y = perKlant.get(k) || { klant: k, omzet: 0, kosten: 0, regels: 0 };
    y.omzet += r.omzet; y.kosten += kost; y.regels++;
    perKlant.set(k, y);
  }
  const af = x => Object.assign(x, { omzet: cent(x.omzet), kosten: cent(x.kosten), marge: cent(x.omzet - x.kosten),
    margePct: x.omzet ? Math.round((x.omzet - x.kosten) / x.omzet * 1000) / 10 : null });
  const artikelenLijst = [...perArtikel.values()].map(af).sort((x, y) => y.marge - x.marge);
  const klantenLijst = [...perKlant.values()].map(af).sort((x, y) => y.omzet - x.omzet);

  /* Dode voorraad: ligt er, maar is al lang niet meer bewogen. */
  const d = Math.min(Math.max(geheel(dagen) || 90, 7), 3650);
  const grens = new Date(Date.now() - d * 86400000).toISOString();
  const dood = db.prepare(
    `SELECT a.id, a.sku, a.naam, a.aantal, a.inkoop, a.eenheid, a.aangemaakt,
            (SELECT max(m.tijd) FROM mutaties m WHERE m.artikel_id = a.id AND m.type <> 'verplaatsing') laatst
     FROM artikelen a WHERE a.gearchiveerd = 0 AND a.aantal > 0`).all()
    .filter(r => (r.laatst || r.aangemaakt || "") < grens)
    .map(r => ({ id: r.id, sku: r.sku, naam: r.naam, aantal: r.aantal, eenheid: r.eenheid || "",
                 laatst: r.laatst || r.aangemaakt || null,
                 waarde: r.inkoop === null ? null : cent(Number(r.inkoop) * r.aantal) }))
    .sort((x, y) => (y.waarde || 0) - (x.waarde || 0));

  return {
    van: vanDag, tot: totDag, dagen: d,
    totaal: { omzet: cent(omzet), kosten: cent(kosten), marge: cent(omzet - kosten),
              margePct: omzet ? Math.round((omzet - kosten) / omzet * 1000) / 10 : null },
    perArtikel: artikelenLijst,
    bestverkopers: [...artikelenLijst].filter(x => x.aantal > 0).sort((x, y) => y.aantal - x.aantal).slice(0, 25),
    perKlant: klantenLijst,
    dodeVoorraad: dood,
    dodeWaarde: cent(dood.reduce((t, x) => t + (x.waarde || 0), 0))
  };
}

/* Volgnummer per soort en per jaar: F2026-0001, O2026-0001. Een creditnota
   loopt mee in de factuurreeks — zo hoort het in de administratie. */
function volgendDocNr(soort, dag){
  const letter = soort === "offerte" ? "O" : "F";
  const jaar = String(dag || vandaag()).slice(0, 4);
  const sleutel = `docnr.${letter}.${jaar}`;
  let n = (Number(meta(sleutel)) || 0) + 1;
  /* Vangnet: na het terugzetten van een back-up kan de teller achterlopen
     op wat er al staat. Dan schuiven we door tot een vrij nummer. */
  const bezet = db.prepare("SELECT 1 FROM documenten WHERE nr = ?");
  while(bezet.get(`${letter}${jaar}-${String(n).padStart(4, "0")}`)) n++;
  zetMeta(sleutel, n);
  return `${letter}${jaar}-${String(n).padStart(4, "0")}`;
}

/* De regels uit het verzoek controleren en narekenen. Een artikel is
   optioneel; staat het er wel bij, dan moet het bestaan. */
/* Onder de KOR reken je geen btw: elke regel gaat dan op 0%. */
function zonderBtwBijKor(regels, kor){
  if(!kor) return regels;
  return regels.map(r => Object.assign({}, r, { btw: 0 }));
}

/* Soort werk (build of dienst) en het budget van de klant. */
/* Het id van een soort werk. Een soort die later uit de instellingen gaat,
   blijft op een oude offerte gewoon staan. */
function werksoortVan(w){ const s = tekst(w).trim().toLowerCase(); return WERKSOORT_ID.test(s) ? s : ""; }
function budgetVan(waarde){
  const b = getalStrikt(waarde, "budget", "Het budget", { min: 0, max: 10000000, leegIs: null });
  return b === null ? null : b;
}

function documentRegels(lijst){
  const regels = Array.isArray(lijst) ? lijst : [];
  if(regels.length > 200) throw new Fout("Een document kan hoogstens 200 regels hebben.", 400, "regels");
  return regels.map((r, i) => {
    const nr = i + 1;
    const artikelId = tekst(r && r.artikelId).trim();
    let a = null;
    if(artikelId){
      a = db.prepare("SELECT id, sku, naam, eenheid FROM artikelen WHERE id = ?").get(artikelId);
      if(!a) throw new Fout(`Het artikel op regel ${nr} bestaat niet meer.`, 400, "regels");
    }
    const omschrijving = tekstStrikt(r.omschrijving || (a ? a.naam : ""), "regels",
                                     `de omschrijving op regel ${nr}`, 300, true);
    const aantal = getalStrikt(r.aantal, "regels", `Het aantal op regel ${nr}`, { min: 0.01, max: 1000000 });
    const prijs = getalStrikt(r.prijs, "regels", `De prijs op regel ${nr}`, { min: -10000000, max: 10000000 });
    const korting = getalStrikt(r.korting, "regels", `De korting op regel ${nr}`, { min: 0, max: 100, leegIs: 0 });
    const btw = btwVan(r.btw);
    return {
      artikelId: a ? a.id : null, sku: a ? a.sku : "",
      omschrijving, aantal,
      eenheid: tekstStrikt(r.eenheid !== undefined ? r.eenheid : (a ? a.eenheid : ""), "regels",
                           `de eenheid op regel ${nr}`, 20, false),
      prijs, korting, btw, regel: regelBedrag(aantal, prijs, korting),
      serienummers: serieLijst(r.serienummers)
    };
  });
}

function schrijfRegels(docId, regels){
  db.prepare("DELETE FROM documentregels WHERE document_id = ?").run(docId);
  const inR = db.prepare(`INSERT INTO documentregels
    (id,document_id,positie,artikel_id,sku,omschrijving,aantal,eenheid,prijs,korting,btw,regel,serienummers)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  regels.forEach((r, i) => inR.run(uid(), docId, i + 1, r.artikelId, r.sku, r.omschrijving,
                                   r.aantal, r.eenheid, r.prijs, r.korting, r.btw, r.regel,
                                   serieLijst(r.serienummers).join("\n")));
  const t = rekenDocument(regels);
  db.prepare("UPDATE documenten SET subtotaal=?, btw=?, totaal=? WHERE id=?")
    .run(t.subtotaal, t.btw, t.totaal, docId);
}

/* Bedrijfsgegevens als momentopname op het document zetten. */
function zetKlant(docId, b){
  db.prepare(`UPDATE documenten SET bedrijf_id=?, bedrijf_naam=?, bedrijf_contact=?, bedrijf_adres=?,
              bedrijf_email=?, bedrijf_kvk=?, bedrijf_btw=?, bedrijf_soort=?, bedrijf_telefoon=? WHERE id=?`)
    .run(b ? b.id : null, b ? b.naam : "", b ? b.contactpersoon : "", b ? b.adres : "",
         b ? b.email : "", b ? b.kvkNummer : "", b ? b.btwNummer : "",
         b ? klantSoort(b.soort) : "zakelijk", b ? b.telefoon : "", docId);
}

async function zoekBedrijf(id){
  const s = tekst(id).trim();
  if(!s) return null;
  const b = await bedrijf(s);
  if(!b) throw new Fout("Dat bedrijf bestaat niet (meer).", 400, "bedrijf");
  return b;
}

async function standaardTermijn(soort){
  const i = await inst();
  return soort === "offerte"
    ? (Number(i.offerteGeldig) > 0 ? Number(i.offerteGeldig) : DOC_STD.offerteGeldig)
    : (Number(i.factuurTermijn) >= 0 && i.factuurTermijn !== "" ? Number(i.factuurTermijn) : DOC_STD.factuurTermijn);
}

async function nieuwDocument(v, door){
  const soort = tekst(v && v.soort);
  if(soort !== "offerte" && soort !== "factuur")
    throw new Fout("Kies offerte of factuur.", 400, "soort");
  const b = await zoekBedrijf(v.bedrijfId);
  /* De KOR van dit moment gaat als momentopname op het document. */
  const kor = (await inst()).btwKor ? 1 : 0;
  const regels = zonderBtwBijKor(documentRegels(v.regels), kor);
  const dag = datumStrikt(v.datum, "datum", "De datum") || vandaag();
  const verval = datumStrikt(v.vervaldatum, "vervaldatum", "De vervaldatum") ||
                 plusDagen(dag, await standaardTermijn(soort));
  if(verval < dag) throw new Fout("De vervaldatum ligt vóór de datum van het document.", 400, "vervaldatum");
  const budget = budgetVan(v.budget);
  return transactie(async () => {
    const id = uid(), tijd = nu();
    const nr = soort === "offerte" ? volgendDocNr("offerte", dag) : "";
    db.prepare(`INSERT INTO documenten
      (id,soort,nr,status,datum,vervaldatum,referentie,voorraad_afboeken,opmerking,
       van_offerte,aangemaakt,aangemaakt_door,gewijzigd,kor,werksoort,budget)
      VALUES(?,?,?,'concept',?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id, soort, nr, dag, verval,
           tekstStrikt(v.referentie, "referentie", "de referentie", 120, false),
           soort === "factuur" && v.voorraadAfboeken ? 1 : 0,
           tekstStrikt(v.opmerking, "opmerking", "de opmerking", 2000, false),
           null, tijd, tekst(door) || "—", tijd, kor, werksoortVan(v.werksoort), budget);
    zetKlant(id, b);
    schrijfRegels(id, regels);
    bumpVersie();
    return await document_(id);
  });
}

/* Bewerken kan zolang er nog niets vastligt: een conceptfactuur, of een
   offerte die nog niet geaccepteerd of afgewezen is. */
function magBewerken(d){
  return (d.soort === "factuur" && d.status === "concept") ||
         (d.soort === "offerte" && ["concept", "verzonden"].includes(d.status) && !d.factuur_id);
}

async function wijzigDocument(id, v){
  const huidig = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
  if(!huidig) throw new Fout("Dit document bestaat niet (meer).", 404);
  if(!magBewerken(huidig))
    throw new Fout(huidig.soort === "offerte"
      ? "Deze offerte ligt vast en kan niet meer bewerkt worden."
      : "Een definitieve factuur kan niet meer veranderen. Maak een creditnota als er iets niet klopt.", 409);
  const b = await zoekBedrijf(v.bedrijfId);
  /* De KOR blijft wat hij was toen het document gemaakt werd. */
  const regels = zonderBtwBijKor(documentRegels(v.regels), huidig.kor);
  const dag = datumStrikt(v.datum, "datum", "De datum") || huidig.datum || vandaag();
  const verval = datumStrikt(v.vervaldatum, "vervaldatum", "De vervaldatum") ||
                 plusDagen(dag, await standaardTermijn(huidig.soort));
  if(verval < dag) throw new Fout("De vervaldatum ligt vóór de datum van het document.", 400, "vervaldatum");
  const budget = v.budget === undefined ? huidig.budget : budgetVan(v.budget);
  const werksoort = v.werksoort === undefined ? (huidig.werksoort || "") : werksoortVan(v.werksoort);
  return transactie(async () => {
    db.prepare(`UPDATE documenten SET datum=?, vervaldatum=?, referentie=?, voorraad_afboeken=?,
                opmerking=?, gewijzigd=?, werksoort=?, budget=? WHERE id=?`)
      .run(dag, verval,
           tekstStrikt(v.referentie, "referentie", "de referentie", 120, false),
           huidig.soort === "factuur" && v.voorraadAfboeken ? 1 : 0,
           tekstStrikt(v.opmerking, "opmerking", "de opmerking", 2000, false),
           nu(), werksoort, budget, huidig.id);
    zetKlant(huidig.id, b);
    schrijfRegels(huidig.id, regels);
    bumpVersie();
    return await document_(huidig.id);
  });
}

/* Weggooien kan alleen als het nergens in de administratie meetelt: een
   conceptfactuur (die heeft nog geen nummer), of een offerte die nog geen
   factuur is geworden. */
async function verwijderDocument(id){
  return transactie(async () => {
    const d = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
    if(!d) throw new Fout("Dit document bestaat niet (meer).", 404);
    if(d.soort === "factuur" && d.status !== "concept")
      throw new Fout("Een definitieve factuur kan niet weg — die hoort bij de administratie. " +
                     "Maak een creditnota om hem ongedaan te maken.", 409);
    if(d.soort === "creditnota")
      throw new Fout("Een creditnota kan niet weg — die hoort bij de administratie.", 409);
    if(d.soort === "offerte" && d.factuur_id)
      throw new Fout("Van deze offerte is al een factuur gemaakt; hij kan niet meer weg.", 409);
    db.prepare("DELETE FROM documentregels WHERE document_id = ?").run(d.id);
    db.prepare("DELETE FROM documenten WHERE id = ?").run(d.id);
    /* Was dit een conceptfactuur uit een offerte, dan mag die offerte weer
       opnieuw omgezet worden. */
    if(d.van_offerte) db.prepare("UPDATE documenten SET factuur_id = NULL WHERE id = ? AND factuur_id = ?")
                        .run(d.van_offerte, d.id);
    bumpVersie();
    return true;
  });
}

/* Een factuur definitief maken: nummer erop, klantgegevens vastzetten, en —
   als dat gekozen is — de voorraad afboeken. Alles of niets: ligt er van één
   artikel te weinig, dan gebeurt er niets en zegt de melding welk artikel. */
async function maakDefinitief(id, door){
  return transactie(async () => {
    const d = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
    if(!d) throw new Fout("Dit document bestaat niet (meer).", 404);
    if(d.soort !== "factuur") throw new Fout("Alleen een factuur kan definitief gemaakt worden.", 409);
    if(d.status !== "concept") throw new Fout("Deze factuur is al definitief.", 409);
    if(!d.bedrijf_id && !d.bedrijf_naam)
      throw new Fout("Kies eerst voor wie de factuur is.", 400, "bedrijf");
    const regels = db.prepare("SELECT * FROM documentregels WHERE document_id = ? ORDER BY positie").all(d.id);
    if(!regels.length) throw new Fout("Er staat nog niets op de factuur.", 400, "regels");
    for(const r of regels){
      if(!r.artikel_id) continue;
      const a = db.prepare("SELECT naam, serienummer_verplicht FROM artikelen WHERE id = ?").get(r.artikel_id);
      if(a && a.serienummer_verplicht && serieLijst(r.serienummers).length !== Number(r.aantal))
        throw new Fout(`Vul bij "${r.omschrijving}" ${Number(r.aantal) === 1 ? "het serienummer" : r.aantal + " serienummers"} ` +
                       `in (één per stuk) voordat de factuur definitief wordt.`, 400, "regels");
    }

    /* Het bedrijf opnieuw ophalen: het concept kan dagen hebben gelegen. */
    if(d.bedrijf_id){
      const b = await bedrijf(d.bedrijf_id);
      if(b) zetKlant(d.id, b);
    }

    const wie = tekst(door) || "—";
    const mutaties = [];
    const dag = d.datum || vandaag();
    const nr = volgendDocNr("factuur", dag);
    if(d.voorraad_afboeken){
      const nodig = new Map();
      for(const r of regels){
        if(!r.artikel_id) continue;
        if(!Number.isInteger(Number(r.aantal))){
          /* Arbeid of een dienst mag 1,5 uur zijn: daar valt niets af te boeken. */
          const vrij = db.prepare("SELECT geen_voorraad FROM artikelen WHERE id = ?").get(r.artikel_id);
          if(!(vrij && vrij.geen_voorraad))
            throw new Fout(`"${r.omschrijving}" heeft een aantal met een komma. Voorraad gaat in hele stuks — ` +
                         `pas het aantal aan of zet "voorraad afboeken" uit.`, 400, "regels");
        }
        nodig.set(r.artikel_id, (nodig.get(r.artikel_id) || 0) + Number(r.aantal));
      }
      for(const [artId, n] of nodig){
        const a = db.prepare("SELECT id, sku, naam, aantal, eenheid, gearchiveerd, geen_voorraad FROM artikelen WHERE id = ?").get(artId);
        if(!a) throw new Fout("Een artikel op de factuur bestaat niet meer.", 409, "regels");
        if(a.geen_voorraad) continue;
        if(a.gearchiveerd)
          throw new Fout(`"${a.naam}" is gearchiveerd. Zet het terug of zet "voorraad afboeken" uit.`, 409, "regels");
        if(n > a.aantal)
          throw new Fout(`Er ${a.aantal === 1 ? "ligt" : "liggen"} maar ${a.aantal} ${a.eenheid || "stuks"} ` +
                         `van "${a.naam}" (nodig: ${n}). Boek eerst in, of zet "voorraad afboeken" uit.`, 409, "regels");
      }
      for(const [artId, n] of nodig){
        const a = db.prepare("SELECT id, sku, naam, aantal FROM artikelen WHERE id = ?").get(artId);
        if(!Number.isInteger(n)) continue;     // alleen mogelijk bij "niet waarschuwen"
        voegMutatieToe(mutaties, boekVoorBon(a, "uit", n, wie, `Factuur ${nr}`));
      }
    }
    const tijd = nu();
    db.prepare(`UPDATE documenten SET nr=?, status='open', datum=?, afgeboekt=?, definitief_tijd=?, gewijzigd=?
                WHERE id=?`)
      .run(nr, dag, mutaties.length ? 1 : 0, tijd, tijd, d.id);
    bumpVersie();
    return { document: await document_(d.id), mutaties };
  });
}

/* Status van een offerte zetten: verzonden, geaccepteerd, afgewezen, of terug
   naar concept. Een offerte waar al een factuur van is gemaakt ligt vast. */
async function zetOfferteStatus(id, status){
  return transactie(async () => {
    const d = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
    if(!d) throw new Fout("Dit document bestaat niet (meer).", 404);
    if(d.soort !== "offerte") throw new Fout("Alleen bij een offerte kies je zelf de status.", 409);
    if(!DOC_STATUS.offerte.includes(status)) throw new Fout("Onbekende status.", 400, "status");
    if(d.factuur_id) throw new Fout("Van deze offerte is al een factuur gemaakt.", 409);
    if(status !== "concept" && !d.bedrijf_id && !d.bedrijf_naam)
      throw new Fout("Kies eerst voor wie de offerte is.", 400, "bedrijf");
    const tijd = nu();
    db.prepare(`UPDATE documenten SET status=?, gewijzigd=?,
                verzonden_tijd = CASE WHEN ? = 'verzonden' AND verzonden_tijd IS NULL THEN ? ELSE verzonden_tijd END
                WHERE id=?`).run(status, tijd, status, tijd, d.id);
    bumpVersie();
    return await document_(d.id);
  });
}

/* Bijhouden dat een document de deur uit is (gemaild of afgedrukt).
   Een conceptofferte gaat daarmee meteen op "verzonden". */
async function markeerVerzonden(id){
  return transactie(async () => {
    const d = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
    if(!d) throw new Fout("Dit document bestaat niet (meer).", 404);
    if(d.soort === "factuur" && d.status === "concept")
      throw new Fout("Maak de factuur eerst definitief; een concept heeft nog geen nummer.", 409);
    const tijd = nu();
    db.prepare("UPDATE documenten SET verzonden_tijd = coalesce(verzonden_tijd, ?) WHERE id = ?").run(tijd, d.id);
    if(d.soort === "offerte" && d.status === "concept" && !d.factuur_id)
      db.prepare("UPDATE documenten SET status = 'verzonden', gewijzigd = ? WHERE id = ?").run(tijd, d.id);
    bumpVersie();
    return await document_(d.id);
  });
}

/* Van een offerte een conceptfactuur maken met dezelfde klant en regels.
   De offerte gaat op "geaccepteerd" en onthoudt welke factuur erbij hoort. */
async function offerteNaarFactuur(id, { voorraadAfboeken, door } = {}){
  return transactie(async () => {
    const o = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
    if(!o) throw new Fout("Deze offerte bestaat niet (meer).", 404);
    if(o.soort !== "offerte") throw new Fout("Alleen een offerte kan een factuur worden.", 409);
    if(o.factuur_id) throw new Fout("Van deze offerte is al een factuur gemaakt.", 409);
    if(o.status === "afgewezen")
      throw new Fout("Deze offerte is afgewezen. Zet hem eerst terug als je er toch een factuur van wilt maken.", 409);
    const regels = db.prepare("SELECT * FROM documentregels WHERE document_id = ? ORDER BY positie").all(o.id);
    const nieuw = uid(), tijd = nu(), dag = vandaag();
    const termijn = await standaardTermijn("factuur");
    /* Een artikel kan sinds de offerte verwijderd zijn; de regel blijft dan
       staan als losse tekstregel. */
    const bestaat = db.prepare("SELECT 1 FROM artikelen WHERE id = ?");
    const metArtikel = regels.some(r => r.artikel_id && bestaat.get(r.artikel_id));
    /* De factuur krijgt de KOR van vandaag: die bepaalt wat er nu op moet. */
    const kor = (await inst()).btwKor ? 1 : 0;
    db.prepare(`INSERT INTO documenten
      (id,soort,nr,status,datum,vervaldatum,referentie,voorraad_afboeken,opmerking,
       van_offerte,aangemaakt,aangemaakt_door,gewijzigd,kor,werksoort,budget)
      VALUES(?,'factuur','','concept',?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(nieuw, dag, plusDagen(dag, termijn),
           o.referentie || o.nr,
           (voorraadAfboeken === undefined ? metArtikel : !!voorraadAfboeken) ? 1 : 0,
           o.opmerking || "", o.id, tijd, tekst(door) || "—", tijd,
           kor, o.werksoort || "", o.budget === undefined ? null : o.budget);
    const b = o.bedrijf_id ? await bedrijf(o.bedrijf_id) : null;
    if(b) zetKlant(nieuw, b);
    else db.prepare(`UPDATE documenten SET bedrijf_naam=?, bedrijf_contact=?, bedrijf_adres=?, bedrijf_email=?,
                     bedrijf_kvk=?, bedrijf_btw=?, bedrijf_soort=?, bedrijf_telefoon=? WHERE id=?`)
           .run(o.bedrijf_naam, o.bedrijf_contact, o.bedrijf_adres, o.bedrijf_email, o.bedrijf_kvk, o.bedrijf_btw,
                klantSoort(o.bedrijf_soort), o.bedrijf_telefoon || "", nieuw);
    schrijfRegels(nieuw, zonderBtwBijKor(regels.map(r => ({
      artikelId: r.artikel_id && bestaat.get(r.artikel_id) ? r.artikel_id : null,
      sku: r.sku, omschrijving: r.omschrijving, aantal: Number(r.aantal), eenheid: r.eenheid,
      prijs: Number(r.prijs), korting: Number(r.korting) || 0, btw: r.btw, regel: Number(r.regel),
      serienummers: r.serienummers || ""
    })), kor));
    db.prepare("UPDATE documenten SET status='geaccepteerd', factuur_id=?, gewijzigd=? WHERE id=?")
      .run(nieuw, tijd, o.id);
    bumpVersie();
    return { factuur: await document_(nieuw), offerte: await document_(o.id) };
  });
}

/* "Opnieuw": een kopie van een (verlopen) offerte met een nieuw nummer, de
   datum van vandaag en een nieuwe geldigheid, als concept. Klant, regels,
   referentie, opmerking, soort werk en budget gaan mee. De oude offerte
   blijft zoals hij is. De KOR is die van nu, net als bij een nieuw document. */
async function offerteOpnieuw(id, door){
  const o = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
  if(!o) throw new Fout("Deze offerte bestaat niet (meer).", 404);
  if(o.soort !== "offerte") throw new Fout("Alleen een offerte kun je opnieuw maken.", 409);
  const regels = db.prepare("SELECT * FROM documentregels WHERE document_id = ? ORDER BY positie").all(o.id);
  const dag = vandaag();
  const verval = plusDagen(dag, await standaardTermijn("offerte"));
  const kor = (await inst()).btwKor ? 1 : 0;
  const b = o.bedrijf_id ? await bedrijf(o.bedrijf_id) : null;
  return transactie(async () => {
    const nieuw = uid(), tijd = nu();
    const nr = volgendDocNr("offerte", dag);
    db.prepare(`INSERT INTO documenten
      (id,soort,nr,status,datum,vervaldatum,referentie,voorraad_afboeken,opmerking,
       van_offerte,aangemaakt,aangemaakt_door,gewijzigd,kor,werksoort,budget)
      VALUES(?,'offerte',?,'concept',?,?,?,0,?,NULL,?,?,?,?,?,?)`)
      .run(nieuw, nr, dag, verval, o.referentie || "", o.opmerking || "", tijd, tekst(door) || "—", tijd,
           kor, o.werksoort || "", o.budget === undefined ? null : o.budget);
    if(b) zetKlant(nieuw, b);
    else db.prepare(`UPDATE documenten SET bedrijf_naam=?, bedrijf_contact=?, bedrijf_adres=?, bedrijf_email=?,
                     bedrijf_kvk=?, bedrijf_btw=?, bedrijf_soort=?, bedrijf_telefoon=? WHERE id=?`)
           .run(o.bedrijf_naam, o.bedrijf_contact, o.bedrijf_adres, o.bedrijf_email, o.bedrijf_kvk, o.bedrijf_btw,
                klantSoort(o.bedrijf_soort), o.bedrijf_telefoon || "", nieuw);
    const bestaat = db.prepare("SELECT 1 FROM artikelen WHERE id = ?");
    schrijfRegels(nieuw, zonderBtwBijKor(regels.map(r => ({
      artikelId: r.artikel_id && bestaat.get(r.artikel_id) ? r.artikel_id : null,
      sku: r.sku, omschrijving: r.omschrijving, aantal: Number(r.aantal), eenheid: r.eenheid,
      prijs: Number(r.prijs), korting: Number(r.korting) || 0, btw: r.btw, regel: Number(r.regel),
      serienummers: r.serienummers || ""
    })), kor).map(r => Object.assign(r, { regel: regelBedrag(r.aantal, r.prijs, r.korting) })));
    bumpVersie();
    return await document_(nieuw);
  });
}

/* Betaald afvinken, of terugzetten als dat per ongeluk gebeurde. Geldt voor
   een definitieve factuur, en voor een creditnota (= terugbetaald). */
async function zetDocumentBetaald(id, betaald, door){
  return transactie(async () => {
    const d = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
    if(!d) throw new Fout("Dit document bestaat niet (meer).", 404);
    if(d.soort === "offerte") throw new Fout("Een offerte wordt niet betaald — maak er eerst een factuur van.", 409);
    if(d.status === "concept") throw new Fout("Maak de factuur eerst definitief.", 409);
    if(d.status === "gecrediteerd") throw new Fout("Deze factuur is gecrediteerd.", 409);
    if(betaald) db.prepare("UPDATE documenten SET status='betaald', betaald_tijd=?, betaald_door=? WHERE id=?")
                  .run(nu(), tekst(door) || "—", d.id);
    else db.prepare("UPDATE documenten SET status='open', betaald_tijd=NULL, betaald_door=NULL WHERE id=?").run(d.id);
    bumpVersie();
    return await document_(d.id);
  });
}

/* Een definitieve factuur ongedaan maken. Er komt een creditnota bij met
   dezelfde regels in min, met een eigen nummer uit de factuurreeks; beide
   blijven staan. Was er voorraad afgeboekt, dan komt die weer terug. */
async function crediteer(id, { door, opmerking } = {}){
  return transactie(async () => {
    const f = db.prepare("SELECT * FROM documenten WHERE id = ?").get(tekst(id));
    if(!f) throw new Fout("Deze factuur bestaat niet (meer).", 404);
    if(f.soort !== "factuur") throw new Fout("Alleen een factuur kan gecrediteerd worden.", 409);
    if(f.status === "concept") throw new Fout("Een concept hoeft niet gecrediteerd te worden — gooi hem gewoon weg.", 409);
    if(f.status === "gecrediteerd") throw new Fout("Deze factuur is al gecrediteerd.", 409);
    const regels = db.prepare("SELECT * FROM documentregels WHERE document_id = ? ORDER BY positie").all(f.id);
    const wie = tekst(door) || "—";
    const id2 = uid(), tijd = nu(), dag = vandaag();
    const nr = volgendDocNr("creditnota", dag);
    const mutaties = [];
    if(f.afgeboekt){
      const terug = new Map();
      for(const r of regels) if(r.artikel_id)
        terug.set(r.artikel_id, (terug.get(r.artikel_id) || 0) + Number(r.aantal));
      for(const [artId, n] of terug){
        /* Het artikel kan inmiddels weg zijn; de creditnota klopt dan nog
           steeds, er valt alleen niets op terug te boeken. */
        const a = db.prepare("SELECT id, sku, naam, aantal FROM artikelen WHERE id = ?").get(artId);
        if(a) voegMutatieToe(mutaties, boekVoorBon(a, "in", n, wie, `Creditnota ${nr} (factuur ${f.nr})`, `Factuur ${f.nr}`));
      }
    }
    db.prepare(`INSERT INTO documenten
      (id,soort,nr,status,datum,vervaldatum,referentie,bedrijf_id,bedrijf_naam,bedrijf_contact,bedrijf_adres,
       bedrijf_email,bedrijf_kvk,bedrijf_btw,bedrijf_soort,bedrijf_telefoon,voorraad_afboeken,afgeboekt,opmerking,credit_van,
       aangemaakt,aangemaakt_door,gewijzigd,definitief_tijd)
      VALUES(?,'creditnota',?,'open',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(id2, nr, dag, dag, f.nr,
           f.bedrijf_id, f.bedrijf_naam, f.bedrijf_contact, f.bedrijf_adres, f.bedrijf_email,
           f.bedrijf_kvk, f.bedrijf_btw, klantSoort(f.bedrijf_soort), f.bedrijf_telefoon || "",
           f.voorraad_afboeken, mutaties.length ? 1 : 0,
           tekstStrikt(opmerking, "opmerking", "de opmerking", 2000, false), f.id,
           tijd, wie, tijd, tijd);
    schrijfRegels(id2, regels.map(r => ({
      artikelId: r.artikel_id, sku: r.sku, omschrijving: r.omschrijving,
      aantal: Number(r.aantal), eenheid: r.eenheid,
      prijs: -Number(r.prijs), korting: Number(r.korting) || 0, btw: r.btw,
      regel: cent(-Number(r.regel)), serienummers: r.serienummers || ""
    })));
    db.prepare("UPDATE documenten SET kor=?, werksoort=? WHERE id=?").run(f.kor ? 1 : 0, f.werksoort || "", id2);
    db.prepare("UPDATE documenten SET status='gecrediteerd', gewijzigd=? WHERE id=?").run(tijd, f.id);
    bumpVersie();
    return { creditnota: await document_(id2), factuur: await document_(f.id), mutaties };
  });
}

/* Voor de back-up: alles, met regels. */
async function alleDocumenten(){ return documenten({ limiet: 100000 }); }

/* Uit een back-up terugzetten. Draait binnen de transactie van importeerBackup. */
function zetDocumentenTerug(lijst, idKaart){
  db.exec("DELETE FROM documentregels; DELETE FROM documenten;");
  const inD = db.prepare(`INSERT INTO documenten
    (id,soort,nr,status,datum,vervaldatum,referentie,bedrijf_id,bedrijf_naam,bedrijf_contact,bedrijf_adres,
     bedrijf_email,bedrijf_kvk,bedrijf_btw,voorraad_afboeken,afgeboekt,subtotaal,btw,totaal,opmerking,
     van_offerte,factuur_id,credit_van,aangemaakt,aangemaakt_door,gewijzigd,definitief_tijd,verzonden_tijd,
     betaald_tijd,betaald_door,bedrijf_soort,bedrijf_telefoon)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const inR = db.prepare(`INSERT INTO documentregels
    (id,document_id,positie,artikel_id,sku,omschrijving,aantal,eenheid,prijs,korting,btw,regel,serienummers)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const nrs = new Set();
  const hoogste = new Map();
  for(const d of (Array.isArray(lijst) ? lijst : [])){
    if(!d || !DOC_SOORTEN.includes(d.soort)) continue;
    const id = tekst(d.id) || uid();
    let nr = tekst(d.nr);
    if(nr && nrs.has(nr)) nr = "";           // dubbel nummer in een kapotte back-up
    if(nr) nrs.add(nr);
    const m = /^([OF])(\d{4})-(\d+)$/.exec(nr);
    if(m){ const k = `docnr.${m[1]}.${m[2]}`; hoogste.set(k, Math.max(hoogste.get(k) || 0, Number(m[3]))); }
    const status = DOC_STATUS[d.soort].includes(d.status) ? d.status : DOC_STATUS[d.soort][0];
    inD.run(id, d.soort, nr, status, tekst(d.datum), tekst(d.vervaldatum), tekst(d.referentie),
            tekst(d.bedrijfId) || null, tekst(d.bedrijfNaam), tekst(d.bedrijfContact), tekst(d.bedrijfAdres),
            tekst(d.bedrijfEmail), tekst(d.bedrijfKvk), tekst(d.bedrijfBtw),
            d.voorraadAfboeken ? 1 : 0, d.afgeboekt ? 1 : 0,
            cent(d.subtotaal), cent(d.btw), cent(d.totaal), tekst(d.opmerking),
            tekst(d.vanOfferte) || null, tekst(d.factuurId) || null, tekst(d.creditVan) || null,
            tekst(d.aangemaakt) || nu(), tekst(d.aangemaaktDoor) || "—", tekst(d.gewijzigd),
            tekst(d.definitiefTijd) || null, tekst(d.verzondenTijd) || null,
            tekst(d.betaaldTijd) || null, tekst(d.betaaldDoor) || null,
            klantSoort(d.bedrijfSoort), tekst(d.bedrijfTelefoon));
    db.prepare("UPDATE documenten SET kor=?, werksoort=?, budget=? WHERE id=?")
      .run(d.kor ? 1 : 0, werksoortVan(d.werksoort),
           d.budget === null || d.budget === undefined || !Number.isFinite(Number(d.budget)) ? null : Number(d.budget), id);
    (Array.isArray(d.regels) ? d.regels : []).forEach((r, i) => {
      const artId = r.artikelId ? (idKaart.get(tekst(r.artikelId)) || tekst(r.artikelId)) : null;
      inR.run(tekst(r.id) || uid(), id, i + 1, artId, tekst(r.sku), tekst(r.omschrijving),
              Number(r.aantal) || 0, tekst(r.eenheid), Number(r.prijs) || 0, Number(r.korting) || 0,
              btwVan(r.btw), cent(r.regel), serieLos(r.serienummers));
    });
    db.prepare("UPDATE documenten SET herinneringen=?, herinnering_tijd=? WHERE id=?")
      .run(geheel(d.herinneringen), tekst(d.herinneringTijd) || null, id);
  }
  for(const [k, n] of hoogste) if((Number(meta(k)) || 0) < n) zetMeta(k, n);
  return nrs.size;
}

/* Back-up terugzetten, wat er in 1.2.0 bij kwam. Een oudere back-up kent
   het niet; dan blijft prijshistorie leeg (die begint bij de huidige
   prijzen) en blijven inkooporders en telrondes staan zoals ze zijn. */
function serieLos(v){ try{ return serieLijst(v).join("\n"); }catch(e){ return ""; } }
function zetExtraTerug(p, idKaart){
  const art = id => idKaart.get(tekst(id)) || null;
  const inP = db.prepare("INSERT INTO prijshistorie(id,artikel_id,tijd,inkoop,verkoop,door) VALUES(?,?,?,?,?,?)");
  if(Array.isArray(p.prijshistorie)){
    for(const r of p.prijshistorie){
      const a = art(r.artikel_id); if(!a) continue;
      inP.run(tekst(r.id) || uid(), a, tekst(r.tijd) || nu(), bedrag(r.inkoop), bedrag(r.verkoop), tekst(r.door) || "—");
    }
  }else{
    for(const r of db.prepare("SELECT id, inkoop, verkoop, aangemaakt FROM artikelen").all())
      inP.run(uid(), r.id, r.aangemaakt || nu(), r.inkoop, r.verkoop, "—");
  }
  for(const f of (Array.isArray(p.extrafotos) ? p.extrafotos : [])){
    const a = art(f.artikelId);
    const m = /^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i.exec(tekst(f.data));
    if(!a || !m) continue;
    db.prepare("INSERT INTO extrafotos(id,artikel_id,positie,mime,data,tijd) VALUES(?,?,?,?,?,?)")
      .run(tekst(f.id) || uid(), a, geheel(f.positie), m[1], new Uint8Array(Buffer.from(m[2], "base64")), tekst(f.tijd) || nu());
  }
  if(Array.isArray(p.inkooporders)){
    db.exec("DELETE FROM inkoopregels; DELETE FROM inkooporders;");
    for(const o of p.inkooporders){
      if(!o || !o.id) continue;
      db.prepare(`INSERT INTO inkooporders(id,nr,leverancier_id,leverancier_naam,leverancier_email,status,datum,verwacht,notitie,
                  aangemaakt,door,besteld_tijd,ontvangen_tijd) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(tekst(o.id), tekst(o.nr), tekst(o.leverancierId) || null, tekst(o.leverancierNaam), tekst(o.leverancierEmail),
             INKOOP_STATUS.includes(o.status) ? o.status : "concept", tekst(o.datum), tekst(o.verwacht), tekst(o.notitie),
             tekst(o.aangemaakt) || nu(), tekst(o.door) || "—", tekst(o.bestelTijd) || null, tekst(o.ontvangenTijd) || null);
      (Array.isArray(o.regels) ? o.regels : []).forEach((r, i) =>
        db.prepare("INSERT INTO inkoopregels(id,order_id,positie,artikel_id,sku,naam,eenheid,aantal,ontvangen,prijs) VALUES(?,?,?,?,?,?,?,?,?,?)")
          .run(tekst(r.id) || uid(), tekst(o.id), i + 1, art(r.artikelId), tekst(r.sku), tekst(r.naam), tekst(r.eenheid),
               nietNeg(r.aantal), nietNeg(r.ontvangen), bedrag(r.prijs)));
      const m = /^I(\d{4})-(\d+)$/.exec(tekst(o.nr));
      if(m && (Number(meta(`inkoopnr.${m[1]}`)) || 0) < Number(m[2])) zetMeta(`inkoopnr.${m[1]}`, Number(m[2]));
    }
  }
  if(Array.isArray(p.telrondes)){
    db.exec("DELETE FROM telregels; DELETE FROM telrondes;");
    let hoogste = 0;
    for(const r of p.telrondes){
      if(!r || !r.id) continue;
      hoogste = Math.max(hoogste, geheel(r.nr));
      db.prepare(`INSERT INTO telrondes(id,nr,naam,magazijn,stelling,status,aangemaakt,door,afgerond_tijd,afgerond_door)
                  VALUES(?,?,?,?,?,?,?,?,?,?)`)
        .run(tekst(r.id), geheel(r.nr), tekst(r.naam), tekst(r.magazijn), tekst(r.stelling),
             ["open","afgerond","geannuleerd"].includes(r.status) ? r.status : "afgerond",
             tekst(r.aangemaakt) || nu(), tekst(r.door), tekst(r.afgerond_tijd) || null, tekst(r.afgerond_door) || null);
    }
    for(const t of (Array.isArray(p.telregels) ? p.telregels : [])){
      const a = art(t.artikel_id); if(!a) continue;
      db.prepare("INSERT INTO telregels(id,telronde_id,artikel_id,verwacht,geteld,door,tijd) VALUES(?,?,?,?,?,?,?)")
        .run(tekst(t.id) || uid(), tekst(t.telronde_id), a, geheel(t.verwacht),
             t.geteld === null || t.geteld === undefined ? null : geheel(t.geteld), tekst(t.door), tekst(t.tijd) || null);
    }
    if((Number(meta("telnr")) || 0) < hoogste) zetMeta("telnr", hoogste);
  }
  if(Array.isArray(p.beheerlog)){
    for(const r of p.beheerlog){
      if(!r || !r.id || db.prepare("SELECT 1 FROM beheerlog WHERE id = ?").get(tekst(r.id))) continue;
      db.prepare("INSERT INTO beheerlog(id,tijd,door,actie,onderwerp,details) VALUES(?,?,?,?,?,?)")
        .run(tekst(r.id), tekst(r.tijd), tekst(r.door), tekst(r.actie), tekst(r.onderwerp), tekst(r.details));
    }
  }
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
async function tijdelijkePincodes(){
  try{
    const o = JSON.parse(meta("tijdelijkePincodes") || "{}");
    return o && typeof o === "object" ? o : {};
  }catch(e){ return {}; }
}
async function zetTijdelijkePincode(naam, pincode){
  const o = await tijdelijkePincodes();
  if(pincode) o[naam] = pincode; else delete o[naam];
  zetMeta("tijdelijkePincodes", JSON.stringify(o));
}
async function vergeetTijdelijkePincode(naam){ await zetTijdelijkePincode(naam, null); }

/* Iedereen zonder pincode er eentje geven (bij het bijwerken en na het
   terugzetten van een oude back-up). */
async function gevenTijdelijkePincodes(){
  /* Deze functie bestond al vóór de kolom "zonder_pincode" (migratie 12) en
     wordt door de oudere migratie 3 aangeroepen, dus vóórdat die kolom er
     staat. Vandaar de controle: zonder de kolom is niemand "zonder pincode". */
  const heeftKolom = (await kolommen("gebruikers")).includes("zonder_pincode");
  const zonder = db.prepare(
    heeftKolom
      ? "SELECT naam FROM gebruikers WHERE (pincode = '' OR pincode IS NULL) AND zonder_pincode = 0"
      : "SELECT naam FROM gebruikers WHERE pincode = '' OR pincode IS NULL"
  ).all();
  const o = await tijdelijkePincodes();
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

/* Wat iemand voor zijn eigen scherm kiest (Instellingen › Weergave).
   Alleen bekende sleutels met een geldige waarde komen erdoor:
   - thema:         "" (zoals het bedrijf), "donker" of "licht"
   - menuInklappen: mag hij de groepen in het menu dichtklappen?
   - menuDicht:     welke groepen hij dichtgeklapt heeft */
const MENU_GROEPEN = ["magazijn", "verkoop", "administratie", "relaties"];
function voorkeurenVan(v){
  let o = v;
  if(typeof v === "string"){
    try{ o = v ? JSON.parse(v) : {}; }catch(e){ o = {}; }
  }
  if(!o || typeof o !== "object") o = {};
  const thema = ["donker", "licht"].includes(o.thema) ? o.thema : "";
  const dicht = Array.isArray(o.menuDicht)
    ? [...new Set(o.menuDicht.filter(g => MENU_GROEPEN.includes(g)))] : [];
  return { thema, menuInklappen: !!o.menuInklappen, menuDicht: dicht };
}

function rijNaarGebruiker(r){
  const g = {
    naam: r.naam,
    rol: rolVan(r.rol),
    tijdelijk: !!r.tijdelijk,
    taal: taalVan(r.taal),
    zonderPincode: !!r.zonder_pincode
  };
  /* Alleen als de rij ze heeft (de namenlijst haalt ze niet op): de
     weergavekeuzes van een collega zijn niet voor iedereen. */
  if(r.voorkeuren !== undefined) g.voorkeuren = voorkeurenVan(r.voorkeuren);
  return g;
}

/* De lijst met namen zoals de app hem gebruikt. */
async function gebruikers(){
  return db.prepare("SELECT naam, rol, tijdelijk, taal, zonder_pincode FROM gebruikers").all()
           .map(rijNaarGebruiker)
           .sort((a,b) => a.naam.localeCompare(b.naam,"nl"));
}
async function gebruiker(naam){
  const r = db.prepare("SELECT * FROM gebruikers WHERE lower(naam) = lower(?)").get(tekst(naam));
  return r || null;
}
async function aantalBeheerders(){
  return db.prepare("SELECT count(*) n FROM gebruikers WHERE rol = 'beheerder'").get().n;
}

async function voegGebruikerToe(naam, pincode, rol, zonderPincode){
  const n = tekst(naam).trim();
  if(!n) throw new Fout("Vul een naam in.", 400, "naam");
  if(n.length > 40) throw new Fout("Die naam is wel erg lang — houd het onder de 40 tekens.", 400, "naam");
  const zp = !!zonderPincode;
  /* Zonder pincode hoeft er ook geen ingevuld te zijn — er komt dan gewoon
     niets te staan, want gecontroleerd wordt hij toch nooit. */
  const p = zp ? "" : controleerPincode(pincode);
  const r = rolVan(rol);
  return transactie(async () => {
    const bestaat = db.prepare("SELECT naam FROM gebruikers WHERE lower(naam) = lower(?)").get(n);
    if(bestaat) throw new Fout(`${n} staat al in de lijst.`, 409, "naam");
    db.prepare("INSERT INTO gebruikers(naam,pincode,rol,tijdelijk,aangemaakt,zonder_pincode) VALUES(?,?,?,0,?,?)")
      .run(n, zp ? "" : hashPincode(p), r, nu(), zp ? 1 : 0);
    bumpVersie();
    return await gebruikers();
  });
}

async function hernoemGebruiker(oud, nieuw){
  const n = tekst(nieuw).trim();
  if(!n) throw new Fout("De naam mag niet leeg zijn.", 400, "naam");
  if(n.length > 40) throw new Fout("Die naam is wel erg lang — houd het onder de 40 tekens.", 400, "naam");
  return transactie(async () => {
    const bestaat = db.prepare("SELECT naam FROM gebruikers WHERE naam = ?").get(oud);
    if(!bestaat) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
    const dubbel = db.prepare("SELECT naam FROM gebruikers WHERE lower(naam) = lower(?) AND naam <> ?").get(n, oud);
    if(dubbel) throw new Fout(`${n} staat al in de lijst.`, 409, "naam");
    db.prepare("UPDATE gebruikers SET naam = ? WHERE naam = ?").run(n, oud);
    // historie meenemen zodat oude mutaties bij dezelfde persoon blijven horen
    const aangepast = db.prepare("UPDATE mutaties SET door = ? WHERE trim(door) = ?").run(n, oud).changes;
    db.prepare("UPDATE artikelen SET besteld_door = ? WHERE besteld_door = ?").run(n, oud);
    db.prepare("UPDATE sessies SET gebruiker = ? WHERE gebruiker = ?").run(n, oud);
    const tp = await tijdelijkePincodes();
    if(tp[oud]){ tp[n] = tp[oud]; delete tp[oud]; zetMeta("tijdelijkePincodes", JSON.stringify(tp)); }
    bumpVersie();
    return { gebruikers: await gebruikers(), aangepast };
  });
}

/* Rol wisselen. De laatste beheerder mag niet verdwijnen, anders komt er
   niemand meer bij de instellingen. */
async function zetRol(naam, rol){
  const r = rolVan(rol);
  return transactie(async () => {
    const g = await gebruiker(naam);
    if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
    if(g.rol === "beheerder" && r !== "beheerder" && (await aantalBeheerders()) <= 1)
      throw new Fout("Er moet minstens één beheerder blijven.", 409);
    db.prepare("UPDATE gebruikers SET rol = ? WHERE naam = ?").run(r, g.naam);
    bumpVersie();
    return await gebruikers();
  });
}

/* De taal van één persoon. Bewust géén bumpVersie(): de keuze raakt alleen
   het scherm van deze gebruiker, en alle andere schermen hoeven daar niet
   voor opnieuw te laden. */
async function zetEigenTaal(naam, taal){
  const t = taalVan(taal);
  const g = await gebruiker(naam);
  if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
  db.prepare("UPDATE gebruikers SET taal = ? WHERE naam = ?").run(t, g.naam);
  return t;
}

/* Net als de taal: alleen voor jezelf, en het verandert niets aan de
   gegevens van het magazijn — dus ook geen bumpVersie(). Wat er niet in
   staat, blijft zoals het was. */
async function zetEigenVoorkeuren(naam, wijziging){
  const g = await gebruiker(naam);
  if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
  const r = db.prepare("SELECT voorkeuren FROM gebruikers WHERE naam = ?").get(g.naam);
  const nu = voorkeurenVan(r ? r.voorkeuren : "");
  const nieuw = voorkeurenVan(Object.assign({}, nu, wijziging && typeof wijziging === "object" ? wijziging : {}));
  db.prepare("UPDATE gebruikers SET voorkeuren = ? WHERE naam = ?").run(JSON.stringify(nieuw), g.naam);
  return nieuw;
}

/* ---------------- Eigen AI-assistent (bring-your-own-key) ----------------
   Elke collega kan in Instellingen › Mijn account zijn eigen AI-API koppelen
   aan de chatknop. Anders dan de pincode moet die sleutel omkeerbaar
   blijven — de server stuurt hem bij elke chatvraag door naar de AI-dienst —
   dus staat hij als platte tekst in de database. Hij verlaat de server
   verder nooit ongemaskeerd: niet via een API-antwoord (alleen de laatste
   tekens, zie mijnAi) en bewust ook niet via een back-up (backupJson hierna
   neemt hem niet mee). */

/* Een eindpunt is bruikbaar als het http of https is — net als bij de
   webhook (webhook.js) weten we niet wat voor pad erachter hoort. Een
   trailing slash halen we eraf, zodat "https://api.openai.com/v1/" en
   "https://api.openai.com/v1" hetzelfde adres worden. */
function geldigAiEindpunt(url){
  const s = tekst(url).trim();
  if(!s || s.length > 500) return "";
  try{
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") ? s.replace(/\/+$/, "") : "";
  }catch(e){ return ""; }
}

async function mijnAi(naam){
  const g = await gebruiker(naam);
  if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
  const sleutel = tekst(g.ai_sleutel);
  return {
    eindpunt: tekst(g.ai_eindpunt),
    model: tekst(g.ai_model),
    heeftSleutel: sleutel.length > 0,
    sleutelEinde: sleutel ? sleutel.slice(-4) : ""
  };
}

/* sleutel leeg/weggelaten = bestaande sleutel blijft staan (zo kun je
   eindpunt of model bijwerken zonder de sleutel opnieuw in te typen). */
async function zetMijnAi(naam, { eindpunt, model, sleutel } = {}){
  const g = await gebruiker(naam);
  if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
  const e = geldigAiEindpunt(eindpunt);
  if(!e) throw new Fout("Vul een geldig API-eindpunt in (moet beginnen met http:// of https://).", 400, "eindpunt");
  const m = tekstStrikt(model, "model", "het model", 100, true);
  const s = tekst(sleutel).trim();
  if(s.length > 500) throw new Fout("Die sleutel is wel erg lang.", 400, "sleutel");
  if(s){
    db.prepare("UPDATE gebruikers SET ai_eindpunt = ?, ai_model = ?, ai_sleutel = ? WHERE naam = ?")
      .run(e, m, s, g.naam);
  }else{
    db.prepare("UPDATE gebruikers SET ai_eindpunt = ?, ai_model = ? WHERE naam = ?")
      .run(e, m, g.naam);
  }
  return await mijnAi(g.naam);
}

async function wisMijnAi(naam){
  const g = await gebruiker(naam);
  if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
  db.prepare("UPDATE gebruikers SET ai_eindpunt = '', ai_model = '', ai_sleutel = '' WHERE naam = ?").run(g.naam);
  return await mijnAi(g.naam);
}

/* Intern — alleen voor de chat-route in server.js. Geeft de ruwe sleutel
   terug en hoort dus nooit rechtstreeks in een API-antwoord terecht te
   komen. Geeft null als er nog niets (compleets) is ingesteld. */
async function aiVoorGebruiker(naam){
  const g = await gebruiker(naam);
  if(!g) return null;
  const eindpunt = tekst(g.ai_eindpunt);
  const sleutel = tekst(g.ai_sleutel);
  const model = tekst(g.ai_model);
  if(!eindpunt || !sleutel || !model) return null;
  return { eindpunt, model, sleutel };
}

/* Pincode zetten. tijdelijk = true betekent: bij de eerste keer inloggen
   moet hij gewijzigd worden. */
async function zetPincode(naam, pincode, { tijdelijk = false } = {}){
  const p = controleerPincode(pincode);
  return transactie(async () => {
    const g = await gebruiker(naam);
    if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
    db.prepare("UPDATE gebruikers SET pincode = ?, tijdelijk = ?, mislukt = 0, wacht_tot = NULL WHERE naam = ?")
      .run(hashPincode(p), tijdelijk ? 1 : 0, g.naam);
    if(tijdelijk) await zetTijdelijkePincode(g.naam, p);
    else await vergeetTijdelijkePincode(g.naam);
    bumpVersie();
    return await gebruikers();
  });
}

/* Iemand een nieuwe tijdelijke pincode geven (beheerder helpt een collega
   die de zijne kwijt is). De code komt terug zodat hij te lezen is. */
async function resetPincode(naam){
  const pin = nieuwePincode();
  await zetPincode(naam, pin, { tijdelijk: true });
  return pin;
}

/* Een beheerder zet dit per collega aan of uit. Aanzetten maakt de pincode
   overbodig (inloggen kan dan met alleen de naam); uitzetten geeft meteen een
   nieuwe tijdelijke pincode terug, want er stond nooit een bruikbare klaar.
   Het uitzetten leunt op zetPincode(), die zelf al een transactie opent —
   daarom hier geen tweede transactie eromheen (SQLite kent geen geneste). */
async function zetZonderPincode(naam, aan){
  const g = await gebruiker(naam);
  if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
  if(!aan){
    db.prepare("UPDATE gebruikers SET zonder_pincode = 0 WHERE naam = ?").run(g.naam);
    const pin = nieuwePincode();
    await zetPincode(g.naam, pin, { tijdelijk: true });
    return { gebruikers: await gebruikers(), pincode: pin };
  }
  return transactie(async () => {
    db.prepare(`UPDATE gebruikers SET zonder_pincode = 1, pincode = '', tijdelijk = 0,
                mislukt = 0, wacht_tot = NULL WHERE naam = ?`).run(g.naam);
    await vergeetTijdelijkePincode(g.naam);
    bumpVersie();
    return { gebruikers: await gebruikers(), pincode: null };
  });
}

async function verwijderGebruiker(naam){
  return transactie(async () => {
    const g = await gebruiker(naam);
    if(!g) return await gebruikers();
    if(g.rol === "beheerder" && (await aantalBeheerders()) <= 1)
      throw new Fout("Dit is de laatste beheerder — maak eerst iemand anders beheerder.", 409);
    db.prepare("DELETE FROM gebruikers WHERE naam = ?").run(g.naam);
    db.prepare("DELETE FROM sessies WHERE gebruiker = ?").run(g.naam);
    await vergeetTijdelijkePincode(g.naam);
    bumpVersie();
    return await gebruikers();
  });
}

async function mutatiesPerGebruiker(){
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

async function sessieUren(){
  const u = Number((await inst()).sessieUren);
  return Number.isFinite(u) && u > 0 ? Math.min(u, 24 * 30) : STD_INST.sessieUren;
}
function overUren(uren){
  return new Date(Date.now() + uren * 3600 * 1000).toISOString();
}

async function ruimSessiesOp(){
  db.prepare("DELETE FROM sessies WHERE verloopt < ?").run(nu());
}

/* De sessie aanmaken zodra iemand — met of zonder pincode — bewezen heeft
   wie hij is. */
function afronden(g){
  return transactie(async () => {
    db.prepare("UPDATE gebruikers SET mislukt = 0, wacht_tot = NULL WHERE naam = ?").run(g.naam);
    await ruimSessiesOp();
    const token = crypto.randomBytes(24).toString("base64url");
    const t = nu();
    const uren = await sessieUren();
    db.prepare("INSERT INTO sessies(token,gebruiker,gemaakt,gezien,verloopt) VALUES(?,?,?,?,?)")
      .run(token, g.naam, t, t, overUren(uren));
    return { token, gebruiker: rijNaarGebruiker(g), uren };
  });
}

async function inloggen(naam, pincode){
  const g = await gebruiker(naam);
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
  if(g.zonder_pincode) return await afronden(g);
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
  return await afronden(g);
}

/* Hoort deze sleutel bij een geldige sessie? Zo ja, schuift het vervalmoment op. */
async function sessie(token){
  const t = tekst(token);
  if(!t) return null;
  const r = db.prepare("SELECT * FROM sessies WHERE token = ?").get(t);
  if(!r) return null;
  if(r.verloopt <= nu()){
    db.prepare("DELETE FROM sessies WHERE token = ?").run(t);
    return null;
  }
  const g = await gebruiker(r.gebruiker);
  if(!g){
    db.prepare("DELETE FROM sessies WHERE token = ?").run(t);
    return null;
  }
  db.prepare("UPDATE sessies SET gezien = ?, verloopt = ? WHERE token = ?")
    .run(nu(), overUren(await sessieUren()), t);
  return rijNaarGebruiker(g);
}

async function uitloggen(token){
  db.prepare("DELETE FROM sessies WHERE token = ?").run(tekst(token));
  return true;
}

/* Eigen pincode wijzigen: de oude moet erbij, behalve als hij tijdelijk was
   (dan is die code net op het scherm getoond en dwingen we de wijziging af). */
async function wijzigEigenPincode(naam, oud, nieuw){
  const g = await gebruiker(naam);
  if(!g) throw new Fout("Die gebruiker bestaat niet (meer).", 404);
  if(!g.tijdelijk && !pincodeKlopt(oud, g.pincode))
    throw new Fout("Je huidige pincode klopt niet.", 401, "oud");
  const p = controleerPincode(nieuw);
  if(pincodeKlopt(p, g.pincode) && !g.tijdelijk)
    throw new Fout("Kies een andere pincode dan je huidige.", 400, "nieuw");
  await zetPincode(g.naam, p, { tijdelijk: false });
  return await gebruikers();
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
async function apiSleutels(){
  return db.prepare(`SELECT ${API_KOLOMMEN} FROM api_sleutels ORDER BY aangemaakt DESC`).all()
    .map(rijNaarApiSleutel);
}

async function nieuweApiSleutel(naam, schrijven, door){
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

async function verwijderApiSleutel(id){
  db.prepare("DELETE FROM api_sleutels WHERE id = ?").run(tekst(id));
  return await apiSleutels();
}

/* Hoort deze sleutel bij een geldige, niet-ingetrokken API-toegang?
   Anders dan een sessie verloopt hij niet vanzelf — intrekken doet dat. */
async function apiWie(ruweSleutel){
  const s = tekst(ruweSleutel).trim();
  if(!s) return null;
  const r = db.prepare("SELECT id, naam, schrijven FROM api_sleutels WHERE sleutel_hash = ?")
    .get(apiSleutelHash(s));
  if(!r) return null;
  db.prepare("UPDATE api_sleutels SET laatst_gebruikt = ? WHERE id = ?").run(nu(), r.id);
  return { id: r.id, naam: r.naam, schrijven: !!r.schrijven };
}

/* ---------------- Instellingen ---------------- */

async function inst(){
  let opgeslagen = {};
  try{ opgeslagen = JSON.parse(meta("inst") || "{}"); }catch(e){ opgeslagen = {}; }
  const w = Object.assign({}, STD_INST, opgeslagen && typeof opgeslagen === "object" ? opgeslagen : {});
  /* Oudere installaties hebben "Aangeslagen door" (zonder {naam}) opgeslagen
     liggen, van vóór dit label instelbaar werd — dat toonde nooit een naam.
     Er was geen scherm om dit bewust op exact die tekst te zetten, dus dit
     rechtzetten is veilig. */
  if(w.bonAangeslagenLabel === "Aangeslagen door") w.bonAangeslagenLabel = STD_INST.bonAangeslagenLabel;
  /* Een tussenversie had één schakelaar "RigRevival-functies" met vaste
     soorten Build en Dienst. Stond die aan, dan worden dat nu twee gewone
     soorten werk (Build met budget) en staat het plakvak aan. */
  if(opgeslagen && Object.prototype.hasOwnProperty.call(opgeslagen, "rigFuncties")){
    if(opgeslagen.rigFuncties && !Object.prototype.hasOwnProperty.call(opgeslagen, "werksoorten")){
      w.werksoorten = [{ id: "build", naam: "Build", budget: true }, { id: "dienst", naam: "Dienst", budget: false }];
      if(!Object.prototype.hasOwnProperty.call(opgeslagen, "pcppPlakken")) w.pcppPlakken = true;
    }
    delete w.rigFuncties;
  }
  w.werksoorten = werksoortenVan(w.werksoorten);
  w.vasteRegels = vasteRegelsVan(w.vasteRegels, w.werksoorten);
  return w;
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

/* Logo als data-URI (bijv. "data:image/png;base64,...."). Leeg mag altijd
   (logo weghalen); anders moet het er een geldige afbeelding uitzien en
   niet te groot zijn — dit komt in elke instellingen-ophaal-response mee. */
function bonLogoData(v, huidig){
  if(v === undefined) return huidig;
  const s = tekst(v).trim();
  if(!s) return "";
  if(s.length > 700000) throw new Fout("Dat logo is te groot (max ca. 500 KB).", 400, "bonLogo");
  if(!/^data:image\/(png|jpeg|jpg|webp|gif|svg\+xml);base64,/.test(s))
    throw new Fout("Dat logo-bestand wordt niet herkend als afbeelding.", 400, "bonLogo");
  return s;
}

/* De lijst met vaste regels uit de instellingen. Lezen is mild (een oude of
   kapotte waarde wordt gewoon leeg), opslaan is streng met een duidelijke
   melding. */
/* Soorten werk: zelf te kiezen namen. Het id blijft gelijk als je de naam
   later verandert, zodat oude offertes en vaste regels erbij blijven horen. */
const WERKSOORT_ID = /^[a-z0-9-]{1,40}$/;
function werksoortenVan(lijst){
  try{ return werksoortenStrikt(lijst); }catch(e){ return []; }
}
function werksoortenStrikt(lijst){
  if(lijst === null || lijst === undefined || lijst === "") return [];
  if(!Array.isArray(lijst)) throw new Fout("De soorten werk moeten een lijst zijn.", 400, "werksoorten");
  if(lijst.length > 20) throw new Fout("Hoogstens 20 soorten werk.", 400, "werksoorten");
  const ids = new Set(), namen = new Set();
  return lijst.map((w, i) => {
    const naam = tekstStrikt(w && w.naam, "werksoorten", `de naam van soort ${i + 1}`, 40, true);
    if(namen.has(naam.toLowerCase())) throw new Fout(`De soort "${naam}" staat er twee keer in.`, 400, "werksoorten");
    namen.add(naam.toLowerCase());
    let id = tekst(w.id).trim().toLowerCase();
    if(!WERKSOORT_ID.test(id) || ids.has(id)){
      const basis = naam.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "soort";
      id = basis; let n = 2;
      while(ids.has(id)) id = `${basis}-${n++}`;
    }
    ids.add(id);
    return { id, naam, budget: !!w.budget };
  });
}

/* Vaste regels horen bij alle soorten ("") of bij één soort. Is die soort
   weg, dan geldt de regel weer voor alle soorten. */
function vasteRegelVoor(voor, werksoorten){
  const v = tekst(voor).trim().toLowerCase();
  if(!v || v === "beide") return "";
  return (werksoorten || []).some(w => w.id === v) ? v : "";
}
function vasteRegelsVan(lijst, werksoorten){
  try{ return vasteRegelsStrikt(lijst, werksoorten); }catch(e){ return []; }
}
function vasteRegelsStrikt(lijst, werksoorten){
  if(lijst === null || lijst === undefined || lijst === "") return [];
  if(!Array.isArray(lijst)) throw new Fout("De vaste regels moeten een lijst zijn.", 400, "vasteRegels");
  if(lijst.length > 40) throw new Fout("Hoogstens 40 vaste regels.", 400, "vasteRegels");
  return lijst.map((r, i) => {
    const nr = i + 1;
    const omschrijving = tekstStrikt(r && r.omschrijving, "vasteRegels", `de omschrijving van vaste regel ${nr}`, 300, true);
    const prijs = getalStrikt(r.prijs, "vasteRegels", `De prijs van vaste regel ${nr}`,
                              { min: -10000000, max: 10000000, leegIs: 0 });
    return { omschrijving, prijs, btw: btwVan(r.btw), voor: vasteRegelVoor(r.voor, werksoorten) };
  });
}

async function zetInst(v){
  const huidig = await inst();
  const werksoorten = v.werksoorten === undefined ? huidig.werksoorten : werksoortenStrikt(v.werksoorten);
  const w = {
    bedrijf:    tekst(v.bedrijf).trim()    || STD_INST.bedrijf,
    ondertitel: v.ondertitel === undefined ? huidig.ondertitel : tekst(v.ondertitel).trim(),
    thema:      v.thema === "licht" ? "licht" : "donker",
    accent:     /^#[0-9a-fA-F]{6}$/.test(tekst(v.accent)) ? tekst(v.accent) : STD_INST.accent,
    /* Een lege string is een bewuste keuze: nummers zonder voorvoegsel. */
    skuPrefix:  v.skuPrefix === "" ? "" : (tekst(v.skuPrefix).trim() || STD_INST.skuPrefix),
    skuStart:   Number(v.skuStart) > 0 ? Math.floor(Number(v.skuStart)) : huidig.skuStart,
    lbMagazijn: tekst(v.lbMagazijn).trim() || STD_INST.lbMagazijn,
    lbStelling: tekst(v.lbStelling).trim() || STD_INST.lbStelling,
    lbVak:      tekst(v.lbVak).trim()      || STD_INST.lbVak,
    sessieUren: Number(v.sessieUren) > 0 ? Math.min(Math.floor(Number(v.sessieUren)), 720) : huidig.sessieUren,
    schermslotMinuten: v.schermslotMinuten === undefined || v.schermslotMinuten === ""
      ? huidig.schermslotMinuten
      : Math.min(Math.max(Math.floor(Number(v.schermslotMinuten)) || 0, 0), 240),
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
    bonLogo:            bonLogoData(v.bonLogo, huidig.bonLogo || ""),
    bonToonAangeslagen:  v.bonToonAangeslagen === undefined ? (huidig.bonToonAangeslagen !== false) : !!v.bonToonAangeslagen,
    bonToonBtw:          v.bonToonBtw === undefined ? (huidig.bonToonBtw !== false) : !!v.bonToonBtw,
    bonToonNummer:       v.bonToonNummer === undefined ? (huidig.bonToonNummer !== false) : !!v.bonToonNummer,
    bonLettergrootte:    ["klein","normaal","groot"].includes(v.bonLettergrootte) ? v.bonLettergrootte : (huidig.bonLettergrootte || STD_INST.bonLettergrootte),
    bonBreedte:          ["58","80"].includes(tekst(v.bonBreedte)) ? tekst(v.bonBreedte) : (huidig.bonBreedte || STD_INST.bonBreedte),
    bedrijfAdres: v.bedrijfAdres === undefined ? huidig.bedrijfAdres : tekst(v.bedrijfAdres).trim().slice(0, 200),
    bedrijfKvk:   v.bedrijfKvk   === undefined ? huidig.bedrijfKvk   : tekst(v.bedrijfKvk).trim().slice(0, 40),
    bedrijfBtw:   v.bedrijfBtw   === undefined ? huidig.bedrijfBtw   : tekst(v.bedrijfBtw).trim().slice(0, 40),
    bedrijfIban:  v.bedrijfIban  === undefined ? (huidig.bedrijfIban || "") : tekst(v.bedrijfIban).trim().toUpperCase().slice(0, 40),
    bedrijfEmail: v.bedrijfEmail === undefined ? (huidig.bedrijfEmail || "") : tekst(v.bedrijfEmail).trim().slice(0, 120),
    bedrijfTelefoon: v.bedrijfTelefoon === undefined ? (huidig.bedrijfTelefoon || "") : tekst(v.bedrijfTelefoon).trim().slice(0, 40),
    factuurTermijn: v.factuurTermijn === undefined || v.factuurTermijn === "" || !(Number(v.factuurTermijn) >= 0)
      ? (huidig.factuurTermijn ?? STD_INST.factuurTermijn) : Math.min(Math.floor(Number(v.factuurTermijn)), 365),
    offerteGeldig: v.offerteGeldig === undefined || !(Number(v.offerteGeldig) > 0)
      ? (huidig.offerteGeldig || STD_INST.offerteGeldig) : Math.min(Math.floor(Number(v.offerteGeldig)), 365),
    factuurVoet: v.factuurVoet === undefined ? (huidig.factuurVoet || "") : tekst(v.factuurVoet).trim().slice(0, 600),
    offerteVoet: v.offerteVoet === undefined ? (huidig.offerteVoet || "") : tekst(v.offerteVoet).trim().slice(0, 600),
    btwKor:         v.btwKor === undefined ? !!huidig.btwKor : !!v.btwKor,
    logoZwarteBalk: v.logoZwarteBalk === undefined ? !!huidig.logoZwarteBalk : !!v.logoZwarteBalk,
    pdfDelen:       v.pdfDelen === undefined ? huidig.pdfDelen !== false : !!v.pdfDelen,
    pcppPlakken:    v.pcppPlakken === undefined ? !!huidig.pcppPlakken : !!v.pcppPlakken,
    autofillAan:    v.autofillAan === undefined ? huidig.autofillAan !== false : !!v.autofillAan,
    autofillVelden: autofillVeldenVan(v.autofillVelden, huidig.autofillVelden),
    werksoorten,
    vasteRegels:    v.vasteRegels === undefined ? vasteRegelsVan(huidig.vasteRegels, werksoorten)
                                                : vasteRegelsStrikt(v.vasteRegels, werksoorten)
  };
  return transactie(async () => { zetMeta("inst", JSON.stringify(w)); bumpVersie(); return w; });
}

/* ---------------- Alles ophalen ---------------- */

async function state(){
  return {
    versie: await versie(),
    artikelen: await artikelen(),
    mutaties: await mutaties(MUT_VENSTER, 0),
    mutatiesTotaal: await mutatiesTotaal(),
    mutatieVenster: MUT_VENSTER,
    gebruikers: await gebruikers(),
    leveranciers: await leveranciers(),
    bedrijven: await bedrijven(),
    verbruikPerDag: await verbruikPerDag(90),
    leveranciersSamengevoegd: (() => {
      try{ return JSON.parse(meta("leveranciersSamengevoegd") || "[]"); }catch(e){ return []; }
    })(),
    kassaTop: await kassaTop(),
    volgnr: Number(meta("volgnr")) || 1,
    inst: await inst(),
    schemaversie: await schemaVersie()
  };
}

/* Wat er de laatste maand het vaakst over de toonbank ging. De kassa zet die
   artikelen als tegel klaar, zodat de meeste verkopen één tik zijn. */
async function kassaTop(dagen){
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
async function backupJson({ metFotos = true } = {}){
  const basis = await artikelen();
  const arts = await Promise.all(basis.map(async a => {
    const kopie = Object.assign({}, a);
    if(metFotos && a.foto){
      const f = await foto(a.id);
      kopie.foto = f ? `data:${f.mime};base64,${f.data.toString("base64")}` : "";
    }else{
      kopie.foto = "";
    }
    return kopie;
  }));
  return {
    formaat: "stakkx-backup",
    gemaakt: nu(),
    artikelen: arts,
    mutaties: await mutaties(1000000, 0),
    /* Rol en (versleutelde) pincode gaan mee, anders staat iedereen na het
       terugzetten van een back-up buiten. */
    gebruikers: db.prepare("SELECT naam, rol, tijdelijk, pincode, taal, zonder_pincode FROM gebruikers").all()
                  .map(r => ({ naam: r.naam, rol: r.rol, tijdelijk: !!r.tijdelijk,
                               pincode: r.pincode, taal: taalVan(r.taal),
                               zonderPincode: !!r.zonder_pincode })),
    leveranciers: await leveranciers(),
    bedrijven: await bedrijven(),
    /* De bonnen gaan mee. Een back-up terugzetten mag geen dag omzet kosten. */
    verkopen: await verkopen({ limiet: 100000 }),
    /* Offertes en facturen horen bij de administratie: die gaan ook mee. */
    documenten: await alleDocumenten(),
    volgnr: Number(meta("volgnr")) || 1,
    verkoopnr: Number(meta("verkoopnr")) || 0,
    inst: await inst(),
    /* Sinds 1.2.0 */
    prijshistorie: db.prepare("SELECT * FROM prijshistorie").all(),
    inkooporders: await inkooporders(),
    telrondes: db.prepare("SELECT * FROM telrondes").all(),
    telregels: db.prepare("SELECT * FROM telregels").all(),
    beheerlog: db.prepare("SELECT * FROM beheerlog ORDER BY tijd DESC LIMIT 20000").all(),
    extrafotos: metFotos
      ? db.prepare("SELECT id, artikel_id, positie, mime, data, tijd FROM extrafotos").all()
          .map(r => ({ id: r.id, artikelId: r.artikel_id, positie: r.positie, tijd: r.tijd,
                       data: `data:${r.mime};base64,${Buffer.from(r.data).toString("base64")}` }))
      : []
  };
}

/* ---------------- Importeren ---------------- */

/* Back-up terugzetten: alles wat er staat gaat eruit, de back-up komt ervoor
   in de plaats. In één transactie, dus een half gelukte import bestaat niet. */
async function importeerBackup(p){
  if(!p || !Array.isArray(p.artikelen)) throw new Fout("Dit bestand is geen Stakkx-back-up.");
  /* Een back-up zonder documenten laat de documenten staan. Mét documenten
     vervangt hij ze allemaal: dan moet elke definitieve factuur en
     creditnota van nu er ongewijzigd in zitten (zelfde id, nummer en totaal). */
  if(Array.isArray(p.documenten)){
    const inBackup = new Map(p.documenten.filter(d => d && d.id).map(d => [tekst(d.id), d]));
    const mist = definitieveDocumenten().filter(d => {
      const b = inBackup.get(d.id);
      return !b || tekst(b.nr) !== tekst(d.nr) || Math.abs(Number(b.totaal) - Number(d.totaal)) > 0.005;
    });
    if(mist.length)
      throw new Fout(`Deze back-up mist definitieve facturen of creditnota's die je 7 jaar moet bewaren ` +
        `(${mist.slice(0, 5).map(d => d.nr).join(", ")}${mist.length > 5 ? ", …" : ""}). ` +
        `Er is niets teruggezet. Kies een nieuwere back-up.`, 409, "bewaarplicht");
  }
  return transactie(async () => {
    /* Artikelen, foto's en historie gaan eruit en komen uit de back-up terug.
       De gebruikerslijst blijft staan: pincodes en rollen zijn geen
       magazijngegevens, en wie ze weggooit sluit iedereen buiten. Namen uit
       de back-up die hier nog niet bestaan komen er hieronder bij. */
    db.exec("DELETE FROM extrafotos; DELETE FROM prijshistorie;");
    db.exec("DELETE FROM verkopen; DELETE FROM fotos; DELETE FROM mutaties; DELETE FROM artikelen;");
    /* Leveranciers blijven staan; artikelen uit de back-up koppelen zichzelf
       er weer aan op naam. */

    const inA = db.prepare(`INSERT INTO artikelen
      (id,sku,naam,barcode,magazijn,stelling,vak,aantal,"min",eenheid,leverancier,leverancier_id,
       bestelaantal,verpakking,notitie,inkoop,verkoop,btw,aangemaakt,besteld_tijd,besteld_door,
       besteld_notitie,gearchiveerd,gearchiveerd_tijd,geen_voorraad,link,besteld_aantal)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);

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
              a.gearchiveerd ? (tekst(a.gearchiveerdTijd) || nu()) : null,
              a.geenVoorraad ? 1 : 0,
              w.link,
              b ? nietNeg(b.aantal) : 0);
      if(a.serienummerVerplicht) db.prepare("UPDATE artikelen SET serienummer_verplicht = 1 WHERE id = ?").run(id);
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
    await gevenTijdelijkePincodes();
    if(!(await aantalBeheerders())){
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
      (id,verkoop_id,artikel_id,sku,naam,aantal,eenheid,prijs,btw,regel,serienummers) VALUES(?,?,?,?,?,?,?,?,?,?,?)`);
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
                 cent(r.prijs), btwVan(r.btw), cent(r.regel), serieLos(r.serienummers));
      }
    }
    zetMeta("verkoopnr", Number(p.verkoopnr) > 0 ? Math.floor(Number(p.verkoopnr)) : hoogsteBon);

    /* Klanten uit de back-up die hier nog niet staan, komen erbij. Wie er al
       staat blijft zoals hij is (net als bij leveranciers). Een zakelijke
       naam die al bestaat slaan we over: die moet uniek blijven. */
    for(const k of (Array.isArray(p.bedrijven) ? p.bedrijven : [])){
      const kid = tekst(k && k.id), knaam = tekst(k && k.naam).trim();
      if(!kid || !knaam) continue;
      if(db.prepare("SELECT 1 FROM bedrijven WHERE id = ?").get(kid)) continue;
      const ksoort = klantSoort(k.soort);
      if(ksoort === "zakelijk" && db.prepare(
        "SELECT 1 FROM bedrijven WHERE soort = 'zakelijk' AND lower(trim(naam)) = lower(trim(?))").get(knaam)) continue;
      db.prepare(`INSERT INTO bedrijven(id,soort,naam,contactpersoon,email,telefoon,adres,kvkNummer,btwNummer,notitie,aangemaakt)
                  VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
        .run(kid, ksoort, knaam.slice(0, 80), tekst(k.contactpersoon), tekst(k.email), tekst(k.telefoon),
             tekst(k.adres), tekst(k.kvkNummer), tekst(k.btwNummer), tekst(k.notitie), tekst(k.aangemaakt) || nu());
    }

    /* Offertes en facturen. Een oudere back-up heeft ze niet; dan laten we
       staan wat er is, in plaats van de administratie stilletjes leeg te
       maken met een back-up die er nooit van wist. */
    if(Array.isArray(p.documenten)) zetDocumentenTerug(p.documenten, idKaart);
    zetExtraTerug(p, idKaart);

    zetMeta("volgnr", Number(p.volgnr) > 0 ? Math.floor(Number(p.volgnr)) : n + 1);
    if(p.inst && typeof p.inst === "object")
      zetMeta("inst", JSON.stringify(Object.assign({}, STD_INST, p.inst)));
    bumpVersie();
    return { artikelen: n, mutaties: await mutatiesTotaal(), verkopen: bonLijst.length,
             documenten: Array.isArray(p.documenten) ? p.documenten.length : 0 };
  });
}

/* CSV-import: bestaande SKU's worden bijgewerkt, nieuwe erbij. */
async function importeerRijen(rijen){
  if(!Array.isArray(rijen)) throw new Fout("Geen rijen ontvangen.");
  return transactie(async () => {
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
        /* Alleen als het bestand een linkkolom heeft; anders blijft de link staan. */
        if(r && r.link !== undefined)
          db.prepare("UPDATE artikelen SET link = ? WHERE id = ?").run(w.link, best.id);
        logPrijs(best.id, w.inkoop, w.verkoop, "CSV-import");
        bij++;
      }else{
        const id = uid();
        const lev = bepaalLeverancier(r);
        db.prepare(`INSERT INTO artikelen
          (id,sku,naam,barcode,magazijn,stelling,vak,aantal,"min",eenheid,leverancier,leverancier_id,
           bestelaantal,verpakking,notitie,inkoop,verkoop,btw,aangemaakt,link)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
          .run(id, w.sku, w.naam || w.sku, w.barcode, w.magazijn, w.stelling, w.vak,
               nietNeg(r.aantal), w.min, w.eenheid, lev.naam, lev.id, w.bestelaantal, w.verpakking,
               w.notitie, w.inkoop, w.verkoop, w.btw, nu(), w.link);
        logPrijs(id, w.inkoop, w.verkoop, "CSV-import");
        zetMeta("volgnr", (Number(meta("volgnr")) || 1) + 1);
        nieuw++;
      }
    }
    bumpVersie();
    return { nieuw, bij };
  });
}

/* ---------------- Wissen ---------------- */

/* Bewaarplicht: definitieve facturen en creditnota's moeten 7 jaar bewaard
   blijven. Wat al definitief is mag daarom niet zomaar verdwijnen, ook niet
   via "Alles wissen" of het terugzetten van een oudere back-up. */
function definitieveDocumenten(){
  return db.prepare(`SELECT id, nr, totaal FROM documenten
    WHERE soort = 'creditnota' OR (soort = 'factuur' AND status <> 'concept')`).all();
}
const BEWAAR_WISSEN = "Je hebt definitieve facturen of creditnota's. Die moet je 7 jaar bewaren, " +
  "daarom kan \u201cAlles wissen\u201d niet. Wil je een kopie? Gebruik \u201cBack-up downloaden\u201d.";

async function wis(wat){
  if(wat === "alles" && definitieveDocumenten().length) throw new Fout(BEWAAR_WISSEN, 409, "bewaarplicht");
  return transactie(async () => {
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
      db.exec("DELETE FROM documentregels; DELETE FROM documenten;");
      db.exec("DELETE FROM meta WHERE sleutel LIKE 'docnr.%'");
      db.exec("DELETE FROM extrafotos; DELETE FROM prijshistorie; DELETE FROM telregels; DELETE FROM telrondes; " +
              "DELETE FROM inkoopregels; DELETE FROM inkooporders;");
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
  zoekOveral, boekMeerdere, dashboardGeld,
  serieLijst, reserveringen, prijsHistorie, logBeheer, logboek, instVerschil,
  telrondes, telronde, nieuweTelronde, zetTelling, rondTelrondeAf, annuleerTelronde,
  INKOOP_STATUS, inkooporders, inkooporder, nieuweInkooporder, wijzigInkooporder, verwijderInkooporder,
  bestelInkooporder, ontvangInkooporder, annuleerInkooporder,
  voegExtraFotoToe, verwijderExtraFoto, extraFoto, markeerHerinnering, rapport,
  open, sluit, handle, actieveDriver, STD_INST, MUT_VENSTER, BOEK_TYPES, Fout,
  SCHEMA_VERSIE, schemaVersie, migreer, kolommen, kolomErbij, tabelBestaat,
  versie, transactie, uid,
  artikelen, artikel, nieuwArtikel, wijzigArtikel, verwijderArtikelen, zetArchief, bulkWijzig,
  leveranciers, leverancier, nieuweLeverancier, wijzigLeverancier, verwijderLeverancier,
  KLANT_SOORTEN, bedrijven, bedrijf, nieuwBedrijf, wijzigBedrijf, verwijderBedrijf,
  volgendeSku, zetVolgendNummer, foto, definitieveDocumenten,
  boek, boekEen, zetBesteld,
  DOC_SOORTEN, DOC_STATUS, documenten, document: document_, documentTotalen, nieuwDocument, wijzigDocument,
  verwijderDocument, maakDefinitief, zetOfferteStatus, markeerVerzonden, offerteNaarFactuur, offerteOpnieuw,
  zetDocumentBetaald, crediteer,
  BETAALWIJZEN, verkopen, verkoop, verkoopTotalen, nieuweVerkoop, retourneerVerkoop, zetVerkoopBetaald, kassaTop,
  mutaties, mutatie, mutatiesVanArtikel, mutatiesTotaal, zoekMutaties, draaiTerug, mutatiesPerGebruiker,
  waardeVerloop, verbruik, verbruikPerDag, bestellijst,
  ROLLEN, ROL_LABEL, rolVan, magPrijzen,
  TALEN, TAAL_STANDAARD, taalVan, zetEigenTaal, voorkeurenVan, zetEigenVoorkeuren, MENU_GROEPEN,
  mijnAi, zetMijnAi, wisMijnAi, aiVoorGebruiker,
  gebruikers, gebruiker, voegGebruikerToe, hernoemGebruiker, verwijderGebruiker,
  zetRol, zetPincode, resetPincode, zetZonderPincode, wijzigEigenPincode, aantalBeheerders,
  inloggen, uitloggen, sessie, sessieUren, ruimSessiesOp,
  tijdelijkePincodes, gevenTijdelijkePincodes, hashPincode, pincodeKlopt,
  apiSleutels, nieuweApiSleutel, verwijderApiSleutel, apiWie,
  inst, zetInst, state, backupJson,
  importeerBackup, importeerRijen, wis
};
