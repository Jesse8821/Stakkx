"use strict";
/* =====================================================================
   Stakkx — dagelijkse bestellijst
   Schrijft één keer per dag een bestand met alles wat onder het minimum
   zit, in de map data/bestellijst. Dat bestand kun je openen in Excel of
   in een gedeelde map zetten; er is ook een vaste link in de app.
   ===================================================================== */

const fs   = require("node:fs");
const path = require("node:path");
const db   = require("./db.js");
const webhook = require("./webhook.js");

function map(data){
  const m = path.join(data, "bestellijst");
  fs.mkdirSync(m, { recursive: true });
  return m;
}

function vandaag(){
  const d = new Date();
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`;
}

function cel(v){
  const s = String(v === null || v === undefined ? "" : v);
  return /[";\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/* Puntkomma's en een BOM: dan opent het bestand netjes in Nederlandse Excel. */
function naarCsv(rijen){
  const kop = ["SKU","Artikel","Locatie","Voorraad","Minimum","Bestellen","Eenheid",
               "Leverancier","Klantnummer","Levertijd (dagen)","Dagen vooruit","Dringend",
               "Al besteld","Status"];
  const regels = rijen.map(r => [r.sku, r.naam, r.locatie, r.aantal, r.min, r.bestellen, r.eenheid,
    r.leverancier, r.klantnummer, r.levertijd || "",
    r.dagenVoorraad === null || r.dagenVoorraad === undefined ? "" : r.dagenVoorraad,
    r.dringend ? "ja" : "", r.besteld ? "ja" : "", r.status]);
  return "﻿" + [kop, ...regels].map(r => r.map(cel).join(";")).join("\r\n");
}

/* Het bestand van vandaag maken. Geeft het pad terug, of null als er niets
   te bestellen valt. */
async function schrijf(data, reden){
  const rijen = await db.bestellijst();
  const m = map(data);
  const naam = `bestellijst_${vandaag()}${reden ? "_" + reden : ""}.csv`;
  const doel = path.join(m, naam);
  fs.writeFileSync(doel, naarCsv(rijen), "utf8");
  /* ook altijd een vaste naam, handig voor een snelkoppeling of een
     gedeelde map: die wijst altijd naar de laatste stand */
  fs.writeFileSync(path.join(m, "bestellijst-laatste.csv"), naarCsv(rijen), "utf8");
  opruimen(m);
  return { bestand: doel, regels: rijen.length };
}

/* Meer dan 60 dagen bewaren heeft weinig zin. */
function opruimen(m){
  try{
    const lijst = fs.readdirSync(m)
      .filter(n => /^bestellijst_\d{4}-\d{2}-\d{2}/.test(n))
      .sort()
      .reverse();
    lijst.slice(60).forEach(n => { try{ fs.unlinkSync(path.join(m, n)); }catch(e){} });
  }catch(e){}
}

function vandaagAlGedaan(m){
  try{
    return fs.readdirSync(m).some(n => n.startsWith("bestellijst_" + vandaag()));
  }catch(e){ return false; }
}

/* Is het al na het ingestelde tijdstip? */
function hetIsTijd(i){
  const [uur, min] = String(i.bestelExportTijd || "07:30").split(":").map(Number);
  const nu = new Date();
  return nu.getHours() * 60 + nu.getMinutes() >= uur * 60 + min;
}

/* De dagelijkse webhook-samenvatting gaat op hetzelfde tijdstip als het
   bestand, maar staat er verder los van: je kunt de melding aan hebben
   zonder dat er bestanden weggeschreven worden. Dit onthouden we in het
   geheugen — na een herstart mag hij gerust opnieuw. */
let webhookDag = "";

/* Elke minuut kijken of het tijd is. Zo licht dat het niets kost, en het
   werkt ook als de computer tussendoor uit heeft gestaan: is de tijd
   voorbij en is het bestand van vandaag er nog niet, dan komt het er alsnog. */
function plan(data){
  const t = setInterval(async () => {
    let i;
    try{ i = await db.inst(); }catch(e){ return; }

    if(i.bestelExport){
      try{
        const m = map(data);
        if(!vandaagAlGedaan(m) && hetIsTijd(i)){
          const uit = await schrijf(data, "dagelijks");
          console.log(`  Bestellijst weggeschreven: ${path.basename(uit.bestand)} (${uit.regels} artikelen)`);
        }
      }catch(e){
        console.error("  Let op: de dagelijkse bestellijst maken lukte niet — " + e.message);
      }
    }

    if(i.webhook && webhookDag !== vandaag() && hetIsTijd(i)){
      webhookDag = vandaag();
      try{
        const rijen = await db.bestellijst();
        webhook.dagelijks(rijen).catch(() => {});
      }catch(e){
        console.error("  Let op: de dagelijkse webhook-melding lukte niet — " + e.message);
      }
    }
  }, 60 * 1000);
  t.unref && t.unref();
  return t;
}

module.exports = { schrijf, plan, map, naarCsv };
