"use strict";
/* =====================================================================
   Stakkx — een mislukte update terugdraaien
   start.bat roept dit aan als de server met een fout stopt. Was er net
   bijgewerkt en is de nieuwe versie nooit goed opgestart, dan:
     - komen de oude programmabestanden terug uit _vorige-versie
     - komt de database van vlak voor de update terug
       (de nieuwe versie kan hem al omgebouwd hebben, en een oudere versie
       weigert een nieuwere database)
   Is er niets terug te zetten, dan stopt dit met code 1 en doet niets.

   Met de hand:  node herstel.js
   ===================================================================== */

const fs   = require("node:fs");
const path = require("node:path");

const MAP  = __dirname;
const DATA = process.env.STAKKX_DATA || path.join(MAP, "data");

function herstel(map, data, opties){
  const o = opties || {};
  const bestand = path.join(data, "update.json");
  let s;
  try{ s = JSON.parse(fs.readFileSync(bestand, "utf8")); }catch(e){ return { gedaan: false, reden: "geen update" }; }

  /* Alleen een update die nog nooit is opgestart terugdraaien — tenzij met
     de hand gevraagd (node herstel.js --forceer). */
  if(s.fase !== "geinstalleerd" && !(o.forceer && s.fase === "gelukt"))
    return { gedaan: false, reden: "niets terug te zetten (" + s.fase + ")" };

  const { terugzetten } = leesTerugzetten(map, s);
  terugzetten(s, map);

  if(s.dbKopie && s.dbBestand && fs.existsSync(s.dbKopie)){
    for(const ext of ["-wal", "-shm"]){
      try{ fs.unlinkSync(s.dbBestand + ext); }catch(e){}
    }
    fs.copyFileSync(s.dbKopie, s.dbBestand);
  }

  s.fase = "teruggezet";
  s.reden = o.reden || "De nieuwe versie startte niet op.";
  s.teruggezet = new Date().toISOString();
  fs.writeFileSync(bestand, JSON.stringify(s, null, 2));
  return { gedaan: true, van: s.naar, naar: s.van };
}

/* updater.js kan zelf net vervangen zijn door de kapotte versie; dan liever
   de oude uit _vorige-versie. Lukt geen van beide, dan de eenvoudige versie
   hieronder. */
function leesTerugzetten(map, s){
  for(const p of [path.join(s.vorigeMap || "", "updater.js"), path.join(map, "updater.js")]){
    try{
      const m = require(p);
      if(typeof m.terugzetten === "function") return m;
    }catch(e){}
  }
  return { terugzetten(st, mp){
    for(const n of st.vervangen || [])
      try{ fs.copyFileSync(path.join(st.vorigeMap, ...n.split("/")), path.join(mp, ...n.split("/"))); }catch(e){}
    for(const n of [...(st.toegevoegd || []), ...(st.bats || [])])
      try{ fs.unlinkSync(path.join(mp, ...n.split("/"))); }catch(e){}
  } };
}

if(require.main === module){
  const uit = herstel(MAP, DATA, { forceer: process.argv.includes("--forceer"),
    reden: process.argv.includes("--forceer") ? "Met de hand teruggezet." : undefined });
  if(uit.gedaan){
    console.log("");
    console.log(`  [!] De update naar ${uit.van} is teruggedraaid. Versie ${uit.naar} en de`);
    console.log("      database van vlak voor de update staan weer klaar.");
    console.log("");
    process.exit(0);
  }
  console.log("  " + uit.reden);
  process.exit(1);
}

module.exports = { herstel };
