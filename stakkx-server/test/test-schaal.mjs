/* Hoe voelt het met een groot magazijn? 2.000 artikelen en 20.000 mutaties —
   ruim meer dan een gemiddeld magazijn, zodat er nog lucht in zit.

   Deze test maakt zijn eigen database in een tijdelijke map en ruimt die aan
   het eind weer op; de echte gegevens blijven onaangeroerd. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
function laadPlaywright(){
  for(const naam of ["playwright", "playwright-core"]){
    try{ return require(naam); }catch(e){}
  }
  try{
    const uit = require("node:child_process").execSync("npm root -g", { encoding:"utf8" }).trim();
    return require(path.join(uit, "playwright"));
  }catch(e){}
  console.error("Playwright is niet gevonden. Installeer het met:\n" +
                "  npm install playwright && npx playwright install chromium");
  process.exit(1);
}
const { chromium } = laadPlaywright();

const map = fs.mkdtempSync(path.join(os.tmpdir(), "stakkx-schaal-"));
process.env.STAKKX_DATA = map;
process.removeAllListeners("warning");
const server = require("../server.js");
const db = require("../db.js");

const s = await server.start(0);
await new Promise(r => s.once("listening", r));
const URL = "http://127.0.0.1:" + s.address().port + "/";

/* Wat we hoogstens acceptabel vinden. Ruim genomen: dit draait op een
   magazijncomputer, niet op een racemachine. */
const GRENS = {
  "app openen tot alles in beeld": 4000,
  "naar het voorraadscherm": 1500,
  "zoeken in de voorraad": 1500,
  "sorteren op waarde": 1500,
  "naar de historie": 2500,
  "zoeken in de historie": 2500,
  "filteren op persoon": 2500,
  "sorteren in de historie": 2500
};
const traag = [];
const fouten = [];

const N_ART = 2000, N_MUT = 20000;
console.log(`  ${N_ART} artikelen en ${N_MUT} mutaties aanmaken...`);

let t = Date.now();
const rijen = [];
for(let i = 1; i <= N_ART; i++){
  rijen.push({ sku:"SF-" + (1000+i), naam:"Artikel " + i, magazijn:String.fromCharCode(65 + i%6),
    stelling:String(i%40), vak:String(i%12), aantal:(i*7)%400, min:i%50,
    eenheid:"stuks", leverancier:"Leverancier " + (i%25), inkoop:((i%900)/100).toFixed(2) });
}
await db.importeerRijen(rijen);
console.log(`  artikelen aanmaken: ${Date.now()-t} ms`);

t = Date.now();
const alle = await db.artikelen();
await db.transactie(() => {
  const h = db.handle();
  const st = h.prepare("INSERT INTO mutaties(id,nr,artikel_id,sku,naam,type,aantal,van,naar,door,notitie,tijd) " +
                       "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
  for(let i = 0; i < N_MUT; i++){
    const a = alle[i % alle.length];
    st.run("m" + i, i + 1, a.id, a.sku, a.naam, i%3===0?"uit":"in", 1, 10, 11,
           "Medewerker " + (i%8), i%50 === 0 ? "spoedorder" : "", new Date(Date.now() - i*60000).toISOString());
  }
});
console.log(`  mutaties aanmaken:  ${Date.now()-t} ms`);

const meet = async (naam, fn) => {
  const t0 = Date.now();
  let uit;
  try{ uit = await fn(); }
  catch(e){ fouten.push(`${naam}: ${e.message}`); console.log(`  ${naam}: MISLUKT — ${e.message}`); return null; }
  const ms = Date.now() - t0;
  const grens = GRENS[naam];
  const oordeel = grens ? (ms <= grens ? "ok" : `TE TRAAG (max ${grens})`) : "";
  if(grens && ms > grens) traag.push(`${naam}: ${ms} ms (max ${grens})`);
  console.log(`  ${naam}: ${ms} ms ${oordeel}`);
  return uit;
};

const browser = await chromium.launch();

/* Automatische artikelnummering is een keuze per browser en staat standaard
   uit. Deze tests rekenen erop dat hij aan staat, behalve waar een test hem
   zelf uitzet. Het schermslot staat in de tests uit. */
{
  const nieuwContext = browser.newContext.bind(browser);
  browser.newContext = async (...a) => {
    const c = await nieuwContext(...a);
    await c.addInitScript(() => {
      try{ if(localStorage.getItem("autoNummeringAan") === null)
             localStorage.setItem("autoNummeringAan", "true");
           /* Het schermslot (standaard na 10 minuten) hoort niet midden in
              een lange testreeks toe te slaan; de schermslottest zet hem zelf aan. */
           if(localStorage.getItem("stakkxSchermslotUit") === null)
             localStorage.setItem("stakkxSchermslotUit", "1"); }catch(e){}
    });
    return c;
  };
}
const pagina = await (await browser.newContext()).newPage();
pagina.setDefaultTimeout(60000);
const jsFouten = [];
pagina.on("pageerror", e => jsFouten.push(String(e)));

/* De zoekvelden staan op alleen-lezen tot je ze aanraakt; dat houdt de
   autofill van de browser buiten de deur. Een echte gebruiker klikt er eerst
   in, dus dat doen we hier ook. */
async function tikIn(sel, tekst){
  await pagina.click(sel);
  await pagina.fill(sel, tekst);
}

/* inloggen als eerste beheerder */
await pagina.goto(URL);
await pagina.waitForSelector("#inlogEerste:not([hidden])");
await pagina.fill("#eersteNaam", "Jesse");
await pagina.fill("#eerstePin", "1234");
await pagina.fill("#eersteHerhaal", "1234");
await pagina.click("#eersteOk");
await pagina.waitForSelector("#dashStats .stat");

await meet("app openen tot alles in beeld", async () => {
  await pagina.reload();
  await pagina.waitForSelector("#dashStats .stat");
  await pagina.waitForFunction(n => typeof db !== "undefined" && db.artikelen.length === n, N_ART);
});

await meet("naar het voorraadscherm", async () => {
  await pagina.click('.nav-btn[data-page="voorraad"]');
  await pagina.waitForFunction(() => document.querySelectorAll("#tbodyVoorraad tr").length > 100);
});

await meet("zoeken in de voorraad", async () => {
  await tikIn("#zoek", "Artikel 1242");
  await pagina.waitForFunction(() => document.querySelectorAll("#tbodyVoorraad tr").length === 1);
});

await meet("sorteren op waarde", async () => {
  await tikIn("#zoek", "");
  await pagina.click('#tblVoorraad thead th[data-sort="waarde"]');
  await pagina.waitForSelector('#tblVoorraad th[data-sort="waarde"].gesorteerd');
});

const vrdSub = await pagina.locator("#voorraadSub").textContent();
console.log("  voorraad-ondertitel:", vrdSub);
/* De teller schrijft grote getallen met puntjes (2.000), net als de rest van
   de ondertitel; vandaar dat we de getallen hier net zo opmaken. */
const alsGetal = n => n.toLocaleString("nl-NL");
if(!vrdSub.includes(`van ${alsGetal(N_ART)} artikelen`)) fouten.push("teller voorraad klopt niet: " + vrdSub);

await meet("naar de historie", async () => {
  await pagina.click('.nav-btn[data-page="historie"]');
  await pagina.waitForFunction(() => document.querySelectorAll("#tbodyHist tr").length > 10);
});

await meet("zoeken in de historie", async () => {
  await tikIn("#histZoek", "spoedorder");
  await pagina.waitForFunction(() => {
    const rijen = Array.from(document.querySelectorAll("#tbodyHist tr[data-mutatie]"));
    return rijen.length > 5 && rijen.every(r => /spoedorder/.test(r.textContent));
  });
});

const histSub = await pagina.locator("#histSub").textContent();
console.log("  historie-ondertitel bij zoeken:", histSub);
/* 20.000 mutaties, elke 50e heeft "spoedorder": dat zijn er 400. Het scherm
   heeft er maar 2.000 in het geheugen, dus dit kan alleen kloppen als de
   server meezoekt. */
if(!/400/.test(histSub)) fouten.push("zoeken in de historie vindt niet alle regels: " + histSub);

await meet("filteren op persoon", async () => {
  await tikIn("#histZoek", "");
  await pagina.selectOption("#histDoor", "Medewerker 3");
  /* alleen echte mutatieregels bekijken; onderaan staat een knop "toon meer" */
  await pagina.waitForFunction(() => {
    const rijen = Array.from(document.querySelectorAll("#tbodyHist tr[data-mutatie]"));
    return rijen.length > 5 && rijen.every(r => /Medewerker 3/.test(r.textContent));
  });
});
const persoonSub = await pagina.locator("#histSub").textContent();
console.log("  historie-ondertitel bij filteren:", persoonSub);
if(!/2\.?500/.test(persoonSub)) fouten.push("teller bij filteren op persoon klopt niet: " + persoonSub);

await meet("sorteren in de historie", async () => {
  await pagina.selectOption("#histDoor", "");
  /* een keer klikken sorteert op nummer (nieuwste eerst), nog een keer draait
     het om — dan moet de allereerste mutatie bovenaan staan */
  await pagina.click('#page-historie thead th[data-sort="nr"]');
  await pagina.waitForFunction(() =>
    document.querySelector('#page-historie th[data-sort="nr"] .pijl').textContent === "▼");
  await pagina.click('#page-historie thead th[data-sort="nr"]');
  await pagina.waitForFunction(() => {
    const rijen = Array.from(document.querySelectorAll("#tbodyHist tr[data-mutatie] td:first-child"))
      .map(t => Number(String(t.textContent).replace("#","")));
    return rijen.length > 5 && rijen[0] === 1 && rijen.every((n,i) => i === 0 || n >= rijen[i-1]);
  });
});
const eersteNr = await pagina.locator("#tbodyHist tr[data-mutatie]:first-child td:first-child").textContent();
console.log("  oudste mutatie na sorteren op nummer:", eersteNr);
if(eersteNr.trim() !== "#1") fouten.push("sorteren op nummer haalt niet de oudste regel op: " + eersteNr);

const grootte = fs.statSync(path.join(map, "stakkx.db")).size;
console.log(`  databasebestand: ${(grootte/1024/1024).toFixed(1)} MB`);
console.log(jsFouten.length ? "  JAVASCRIPTFOUTEN: " + jsFouten.join(" | ") : "  geen javascriptfouten");

await browser.close();
s.close(); await db.sluit();
fs.rmSync(map, { recursive:true, force:true });
console.log("\n  Testgegevens opgeruimd:", fs.existsSync(map) ? "NEE" : "ja");

const mis = [...fouten, ...traag, ...jsFouten];
console.log(mis.length ? "\nSchaal: " + mis.length + " punt(en) om naar te kijken:\n  - " + mis.join("\n  - ")
                       : "\nSchaal: alles binnen de grenzen");
process.exit(mis.length ? 1 : 0);
