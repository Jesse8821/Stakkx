"use strict";
/* =====================================================================
   Stakkx SaaS — back-up-overzicht
   Elk tenant-proces maakt zijn eigen back-ups al automatisch (zie
   stakkx-server/backup.js en docs/saas-architectuur.md §"Wat dit bewust
   niet doet"). Dit script controleert alleen of dat ook echt gebeurt, per
   tenant — handig als dagelijkse cronjob die een waarschuwing geeft
   voordat het off-site sync-script (zie docs/hosting-deploy.md §5) iets
   probeert te syncen dat er niet is.

   Gebruik:  node backup-alle-tenants.js
   ===================================================================== */

const fs = require("node:fs");
const path = require("node:path");
const tenants = require("./tenants.js");

const VANDAAG_MAX_UUR = 30; // een back-up van de afgelopen 30 uur telt als "van vandaag"

function nieuwsteBackup(dataMap){
  const map = path.join(dataMap, "backups");
  if(!fs.existsSync(map)) return null;
  const bestanden = fs.readdirSync(map).filter(n => n.endsWith(".db"));
  if(!bestanden.length) return null;
  let nieuwste = null;
  for(const naam of bestanden){
    const t = fs.statSync(path.join(map, naam)).mtimeMs;
    if(!nieuwste || t > nieuwste.tijd) nieuwste = { naam, tijd: t };
  }
  return nieuwste;
}

function run(){
  const alle = tenants.alleTenants().filter(t => t.status === "actief");
  if(!alle.length){ console.log("Geen actieve tenants."); return; }

  let problemen = 0;
  for(const t of alle){
    const laatste = nieuwsteBackup(t.dataMap);
    if(!laatste){
      console.warn(`[${t.subdomein}] GEEN back-up gevonden in ${t.dataMap}/backups`);
      problemen++;
      continue;
    }
    const uurGeleden = (Date.now() - laatste.tijd) / 3600000;
    if(uurGeleden > VANDAAG_MAX_UUR){
      console.warn(`[${t.subdomein}] laatste back-up is ${uurGeleden.toFixed(1)} uur oud (${laatste.naam}) — draait het proces nog?`);
      problemen++;
    }else{
      console.log(`[${t.subdomein}] ok — laatste back-up ${uurGeleden.toFixed(1)} uur geleden (${laatste.naam})`);
    }
  }
  if(problemen) process.exitCode = 1;
}

run();
