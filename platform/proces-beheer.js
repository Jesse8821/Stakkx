"use strict";
/* =====================================================================
   Stakkx SaaS — procesbeheer
   Start, stopt en bewaakt één kind-proces "node stakkx-server/server.js"
   per actieve tenant. Elk kind-proces is functioneel identiek aan een
   losse Stakkx-installatie — alleen STAKKX_DATA en PORT wijzen naar de
   map/poort van die ene tenant. Geen enkele wijziging in server.js of
   db.js is hiervoor nodig (zie docs/saas-architectuur.md).
   ===================================================================== */

const { spawn } = require("node:child_process");
const path = require("node:path");
const fs   = require("node:fs");

const STAKKX_SERVER = path.join(__dirname, "..", "stakkx-server", "server.js");

/* tenantId -> { proces, herstartTeller, gestoptDoorOns } */
const lopend = new Map();

const MAX_HERSTARTPOGINGEN = 5;

function start(tenant, { log } = {}){
  if(lopend.has(tenant.id)) return lopend.get(tenant.id).proces;
  fs.mkdirSync(tenant.dataMap, { recursive: true });

  const schrijf = log || ((...a) => console.log(`[tenant ${tenant.subdomein}]`, ...a));

  const proces = spawn(process.execPath, [STAKKX_SERVER], {
    cwd: path.dirname(STAKKX_SERVER),
    env: Object.assign({}, process.env, {
      STAKKX_DATA: tenant.dataMap,
      PORT: String(tenant.poort)
    }),
    stdio: ["ignore", "pipe", "pipe"]
  });

  const staat = { proces, herstartTeller: 0, gestoptDoorOns: false };
  lopend.set(tenant.id, staat);

  proces.stdout.on("data", d => schrijf(d.toString().trimEnd()));
  proces.stderr.on("data", d => schrijf("[stderr]", d.toString().trimEnd()));

  proces.on("exit", (code) => {
    lopend.delete(tenant.id);
    if(staat.gestoptDoorOns) return;
    schrijf(`proces stopte onverwacht (code ${code}).`);
    if(staat.herstartTeller >= MAX_HERSTARTPOGINGEN){
      schrijf("te vaak achter elkaar gestopt — ik probeer het niet nog een keer. Handmatig nakijken.");
      return;
    }
    /* Oplopende wachttijd: 2s, 4s, 8s, ... zodat een structureel kapot
       proces niet de CPU opvreet met eindeloos herstarten. */
    const wacht = 2000 * Math.pow(2, staat.herstartTeller);
    setTimeout(() => {
      const opnieuw = start(tenant, { log: schrijf });
      const nieuweStaat = lopend.get(tenant.id);
      if(nieuweStaat) nieuweStaat.herstartTeller = staat.herstartTeller + 1;
    }, wacht).unref();
  });

  return proces;
}

function stop(tenantId){
  const staat = lopend.get(tenantId);
  if(!staat) return false;
  staat.gestoptDoorOns = true;
  staat.proces.kill("SIGTERM");
  lopend.delete(tenantId);
  return true;
}

function draait(tenantId){ return lopend.has(tenantId); }

module.exports = { start, stop, draait };
