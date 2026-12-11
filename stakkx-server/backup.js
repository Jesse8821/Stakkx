"use strict";
/* =====================================================================
   Stakkx — automatische back-ups
   Maakt een complete kopie van het databasebestand in data/backups.
   Gebeurt vanzelf: bij het starten, elke dag, bij het afsluiten en vlak
   voor een riskante actie (importeren of wissen).
   ===================================================================== */

const fs   = require("node:fs");
const path = require("node:path");
const db   = require("./db.js");

const BEWAAR = 40;                 // hoeveel kopieën we bewaren
const DAG    = 24 * 60 * 60 * 1000;

function map(data){
  const m = path.join(data, "backups");
  fs.mkdirSync(m, { recursive: true });
  return m;
}

function stempel(){
  const d = new Date();
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}_${p(d.getHours())}${p(d.getMinutes())}`;
}

/* Kopie maken. VACUUM INTO schrijft een net databasebestand weg, ook als er
   op dat moment iemand aan het boeken is — geen half gekopieerd bestand. */
function maak(dbfile, data, reden){
  const m = map(data);
  const naam = `stakkx_${stempel()}${reden ? "_" + reden : ""}.db`;
  let doel = path.join(m, naam);
  let k = 2;
  while(fs.existsSync(doel)) doel = path.join(m, naam.replace(/\.db$/, `-${k++}.db`));

  const h = db.handle();
  if(!h) throw new Error("Database is niet open.");
  h.exec(`VACUUM INTO '${doel.replace(/'/g, "''")}'`);
  opruimen(m);
  return doel;
}

/* Oudste kopieën weggooien, zodat de schijf niet volloopt. */
function opruimen(m){
  const lijst = fs.readdirSync(m)
    .filter(n => n.endsWith(".db"))
    .map(n => ({ n, t: fs.statSync(path.join(m, n)).mtimeMs }))
    .sort((a,b) => b.t - a.t);
  lijst.slice(BEWAAR).forEach(x => { try{ fs.unlinkSync(path.join(m, x.n)); }catch(e){} });
}

function vandaagAlGedaan(m){
  const vandaag = stempel().slice(0, 10);
  return fs.readdirSync(m).some(n => n.startsWith("stakkx_" + vandaag));
}

/* Bij het starten meteen één, daarna elke dag automatisch. */
function plan(dbfile, data){
  const m = map(data);
  const doe = reden => {
    try{
      const bestand = maak(dbfile, data, reden);
      console.log("  Back-up gemaakt: " + path.basename(bestand));
    }catch(e){
      console.error("  Let op: back-up maken lukte niet — " + e.message);
    }
  };
  if(!vandaagAlGedaan(m)) doe("start");
  const t = setInterval(() => { if(!vandaagAlGedaan(m)) doe("dagelijks"); }, 60 * 60 * 1000);
  t.unref && t.unref();
  return t;
}

/* De nieuwste kopie en hoeveel er zijn — voor het instellingenoverzicht.
   Geen map (bv. bij PostgreSQL) = nog geen kopieën. */
function laatste(data){
  const m = path.join(data, "backups");
  let lijst = [];
  try{
    lijst = fs.readdirSync(m).filter(n => n.endsWith(".db"))
      .map(n => ({ naam: n, t: fs.statSync(path.join(m, n)).mtimeMs }))
      .sort((a, b) => b.t - a.t);
  }catch(e){ return { aantal: 0, laatste: null }; }
  return { aantal: lijst.length,
           laatste: lijst.length ? { naam: lijst[0].naam, tijd: new Date(lijst[0].t).toISOString() } : null };
}

module.exports = { maak, plan, opruimen, map, laatste };
