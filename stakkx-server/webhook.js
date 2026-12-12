"use strict";
/* =====================================================================
   Stakkx — melding naar een webhook

   Naast de melding in de browser (die alleen werkt als er iemand voor het
   scherm zit) kan de server zelf een berichtje sturen zodra een artikel
   onder het minimum zakt. Eén adres in Instellingen › Meldingen, en de
   server doet er een POST naartoe.

   Het werkt met wat mensen in de praktijk gebruiken:
   - ntfy.sh    — het bericht gaat als gewone tekst, met kop en labels in
                  de kopregels, want dat is wat ntfy verwacht;
   - Slack, Discord, Teams, Zapier, Make, n8n en de rest krijgen JSON met
     zowel "text" (Slack) als "content" (Discord), plus de gegevens los,
     zodat je er zelf iets mee kunt.

   Fouten blijven hier: een webhook die niet werkt mag nooit een boeking
   tegenhouden. Het gaat naar het servervenster en verder niets.
   ===================================================================== */

const db = require("./db.js");

const TIJD_UIT     = 8000;   // langer dan acht seconden wachten we niet
const HERHAAL_UREN = 12;     // hetzelfde artikel hoogstens eens per zoveel uur

/* Wanneer is er voor het laatst over dit artikel bericht? Dit staat in het
   geheugen: na een herstart mag er gerust opnieuw gemeld worden. */
const laatst = new Map();

/* Een adres is bruikbaar als het http of https is. Meer eisen we niet —
   welk pad erachter zit, weet de gebruiker beter dan wij. */
function geldigAdres(url){
  const s = String(url || "").trim();
  if(!s) return "";
  if(s.length > 500) return "";
  try{
    const u = new URL(s);
    return (u.protocol === "http:" || u.protocol === "https:") ? s : "";
  }catch(e){ return ""; }
}

async function adres(){
  try{ return geldigAdres((await db.inst()).webhook); }catch(e){ return ""; }
}

function isNtfy(url){
  try{ return /(^|\.)ntfy\.[a-z]+$/i.test(new URL(url).hostname); }
  catch(e){ return false; }
}

async function bedrijf(){
  try{ return (await db.inst()).bedrijf || "Stakkx"; }catch(e){ return "Stakkx"; }
}

/* Het versturen zelf. Geeft terug of het gelukt is; gooit nooit. */
async function verstuur(url, { titel, tekst, gegevens }){
  const doel = geldigAdres(url);
  if(!doel) return { ok: false, fout: "Geen geldig webhook-adres." };
  try{
    const opties = { method: "POST", signal: AbortSignal.timeout(TIJD_UIT) };
    if(isNtfy(doel)){
      opties.headers = {
        "Content-Type": "text/plain; charset=utf-8",
        /* ntfy leest deze kopregels; niet-ascii mag daar niet in staan. */
        "Title": ascii(titel),
        "Tags": "package"
      };
      opties.body = tekst;
    }else{
      opties.headers = { "Content-Type": "application/json; charset=utf-8" };
      opties.body = JSON.stringify(Object.assign({
        text: `*${titel}*\n${tekst}`,     // Slack, Mattermost, Rocket.Chat
        content: `**${titel}**\n${tekst}`, // Discord
        titel, tekst,
        bedrijf: await bedrijf(),
        tijd: new Date().toISOString()
      }, gegevens || {}));
    }
    const r = await fetch(doel, opties);
    if(!r.ok) return { ok: false, fout: `De ontvanger antwoordde met ${r.status} ${r.statusText || ""}`.trim() };
    return { ok: true, status: r.status };
  }catch(e){
    const m = e && e.name === "TimeoutError"
      ? `Geen antwoord binnen ${TIJD_UIT / 1000} seconden.`
      : (e && e.message) || String(e);
    return { ok: false, fout: m };
  }
}

/* Kopregels mogen alleen gewone tekens bevatten. */
function ascii(s){
  return String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x20-\x7E]/g, "");
}

function locatieVan(a){
  return [a.magazijn, a.stelling, a.vak].filter(Boolean).join("-");
}

/* ---------------- Zodra er iets onder het minimum zakt ----------------
   We melden alleen de overgang: van "genoeg" naar "te weinig". Blijft het
   daarna zakken, dan hoor je het niet elke keer opnieuw. */

function zaktErDoorheen(mutatie, artikel){
  if(!mutatie || !artikel || artikel.geenVoorraad) return false;
  const van = Number(mutatie.van), naar = Number(mutatie.naar);
  if(!(naar < van)) return false;                 // er ging niets af
  const min = Number(artikel.min) || 0;
  if(naar <= 0 && van > 0) return true;           // helemaal op
  return min > 0 && naar <= min && van > min;     // net onder het minimum
}

async function bijBoeking(artikel, mutatie){
  const url = await adres();
  if(!url || !zaktErDoorheen(mutatie, artikel)) return null;

  const vorige = laatst.get(artikel.id) || 0;
  if(Date.now() - vorige < HERHAAL_UREN * 3600 * 1000) return null;
  laatst.set(artikel.id, Date.now());

  const e = artikel.eenheid || "stuks";
  const naamBedrijf = await bedrijf();
  const titel = artikel.aantal <= 0
    ? `${naamBedrijf}: ${artikel.naam} is op`
    : `${naamBedrijf}: ${artikel.naam} onder het minimum`;
  const tekst = [
    `${artikel.sku} — ${artikel.naam}`,
    `Nog ${artikel.aantal} ${e} (minimum ${artikel.min})`,
    locatieVan(artikel) ? `Locatie ${locatieVan(artikel)}` : "",
    artikel.leverancier ? `Leverancier ${artikel.leverancier}` : "",
    mutatie.door ? `Laatste boeking door ${mutatie.door}` : ""
  ].filter(Boolean).join("\n");

  const uit = await verstuur(url, {
    titel, tekst,
    gegevens: {
      gebeurtenis: "lage-voorraad",
      artikel: {
        sku: artikel.sku, naam: artikel.naam, aantal: artikel.aantal,
        minimum: artikel.min, eenheid: e, locatie: locatieVan(artikel),
        leverancier: artikel.leverancier || "", barcode: artikel.barcode || ""
      }
    }
  });
  if(!uit.ok) console.error(`  Let op: de webhook-melding lukte niet — ${uit.fout}`);
  return uit;
}

/* ---------------- De dagelijkse samenvatting ---------------- */

async function dagelijks(rijen){
  const url = await adres();
  if(!url) return null;
  const lijst = (rijen || []).filter(r => !r.besteld);
  if(!lijst.length) return null;      // niets te melden is geen bericht waard

  const dringend = lijst.filter(r => r.dringend).length;
  const titel = `${await bedrijf()}: ${lijst.length} artikel${lijst.length === 1 ? "" : "en"} te bestellen`;
  const regels = lijst.slice(0, 20)
    .map(r => `${r.dringend ? "! " : "- "}${r.naam} — nog ${r.aantal} ${r.eenheid || "stuks"}, ` +
              `bestellen ${r.bestellen}${r.leverancier ? ` bij ${r.leverancier}` : ""}`);
  const tekst = [
    dringend ? `Waarvan ${dringend} dringend (haalt de levertijd niet).` : "",
    "",
    ...regels,
    lijst.length > regels.length ? `… en nog ${lijst.length - regels.length} andere.` : ""
  ].filter(r => r !== "").join("\n");

  const uit = await verstuur(url, {
    titel, tekst,
    gegevens: {
      gebeurtenis: "dagelijkse-bestellijst",
      aantal: lijst.length,
      dringend,
      artikelen: lijst.map(r => ({
        sku: r.sku, naam: r.naam, aantal: r.aantal, minimum: r.min,
        bestellen: r.bestellen, eenheid: r.eenheid, leverancier: r.leverancier,
        dringend: !!r.dringend
      }))
    }
  });
  if(!uit.ok) console.error(`  Let op: de dagelijkse webhook-melding lukte niet — ${uit.fout}`);
  return uit;
}

/* ---------------- Uitproberen vanuit de instellingen ---------------- */

async function proef(url){
  return verstuur(url, {
    titel: `${await bedrijf()}: testbericht`,
    tekst: "Dit is een testbericht van Stakkx. Komt hij aan, dan krijg je voortaan " +
           "ook bericht zodra een artikel onder het minimum zakt.",
    gegevens: { gebeurtenis: "test" }
  });
}

module.exports = { geldigAdres, verstuur, bijBoeking, dagelijks, proef, zaktErDoorheen, isNtfy };
