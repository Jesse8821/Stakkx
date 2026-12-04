"use strict";
/* =====================================================================
   Stakkx SaaS — poorttoewijzing
   Elke tenant draait op een eigen lokale poort (nooit van buiten bereikbaar
   — alleen platform/server.js praat ermee, zie docs/saas-architectuur.md).
   ===================================================================== */

const START = Number(process.env.STAKKX_TENANT_POORT_START) || 4000;

/* Eerste poort vanaf START die nog door geen enkele tenant gebruikt wordt. */
function volgendeVrijePoort(tenants){
  const bezet = new Set(tenants.filter(t => t.poort).map(t => t.poort));
  let p = START;
  while(bezet.has(p)) p++;
  return p;
}

module.exports = { volgendeVrijePoort };
