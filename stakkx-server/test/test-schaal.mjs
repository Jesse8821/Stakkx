/* Hoe voelt het met een groot magazijn? 10.000 artikelen, 50.000 mutaties. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
/* Playwright hoeft niet in dit project te staan; een globale installatie
   (npm install -g playwright) mag ook. */
function laadPlaywright(){
  for(const naam of ["playwright", "playwright-core"]){
    try{ return require(naam); }catch(e){}
  }
  try{
    const uit = require("node:child_process")
      .execSync("npm root -g", { encoding:"utf8" }).trim();
    return require(require("node:path").join(uit, "playwright"));
  }catch(e){}
  console.error("Playwright is niet gevonden. Installeer het met:\n" +
                "  npm install playwright && npx playwright install chromium");
  process.exit(1);
}
const { chromium } = laadPlaywright();

const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-schaal-"));
process.env.STAKKX_DATA = map;
process.removeAllListeners("warning");
const server = require("../server.js");
const db = require("../db.js");

const s = server.start(0);
await new Promise(r => s.once("listening", r));
const URL = "http://127.0.0.1:" + s.address().port + "/";

const N_ART = 10000, N_MUT = 50000;
console.log(`  ${N_ART} artikelen en ${N_MUT} mutaties aanmaken...`);

let t = Date.now();
const rijen = [];
for(let i = 1; i <= N_ART; i++){
  rijen.push({ sku:"SF-" + (1000+i), naam:"Artikel " + i, magazijn:String.fromCharCode(65 + i%6),
    stelling:String(i%40), vak:String(i%12), aantal:(i*7)%400, min:i%50,
    eenheid:"stuks", leverancier:"Leverancier " + (i%25), inkoop:((i%900)/100).toFixed(2) });
}
db.importeerRijen(rijen);
console.log(`  artikelen: ${Date.now()-t} ms`);

t = Date.now();
const alle = db.artikelen();
db.transactie(() => {
  const h = db.handle();
  const st = h.prepare("INSERT INTO mutaties(id,artikel_id,sku,naam,type,aantal,van,naar,door,notitie,tijd) VALUES(?,?,?,?,?,?,?,?,?,?,?)");
  for(let i = 0; i < N_MUT; i++){
    const a = alle[i % alle.length];
    st.run("m" + i, a.id, a.sku, a.naam, i%3===0?"uit":"in", 1, 10, 11,
           "Medewerker " + (i%8), "", new Date(Date.now() - i*60000).toISOString());
  }
});
console.log(`  mutaties:  ${Date.now()-t} ms`);

const meet = async (naam, fn) => { const t0 = Date.now(); const r = await fn(); console.log(`  ${naam}: ${Date.now()-t0} ms`); return r; };

const st1 = await meet("state ophalen (server)", async () =>
  await (await fetch(URL + "api/state")).json());
console.log(`     -> ${st1.artikelen.length} artikelen, ${st1.mutaties.length} van ${st1.mutatiesTotaal} mutaties`);

await meet("één boeking", async () => {
  const r = await fetch(URL + "api/boekingen", { method:"POST",
    headers:{ "Content-Type":"application/json" },
    body: JSON.stringify({ artikelId: st1.artikelen[5000].id, type:"in", aantal:1, door:"Test" }) });
  if(!r.ok) throw new Error(await r.text());
});

await meet("mutaties van één artikel", async () =>
  await (await fetch(URL + "api/artikelen/" + st1.artikelen[5000].id + "/mutaties?limiet=12")).json());

const browser = await chromium.launch();
const pagina = await (await browser.newContext()).newPage();
pagina.setDefaultTimeout(60000);
const jsFouten = [];
pagina.on("pageerror", e => jsFouten.push(String(e)));

const t0 = Date.now();
await pagina.goto(URL);
await pagina.waitForSelector("#tbodyVoorraad tr, #dashStats .stat");
await pagina.waitForFunction(() => typeof db !== "undefined" && db.artikelen.length === 10000);
console.log(`  app openen tot alles in beeld: ${Date.now()-t0} ms`);

await meet("naar het voorraadscherm", async () => {
  await pagina.click('.nav-btn[data-page="voorraad"]');
  await pagina.waitForFunction(() => document.querySelectorAll("#tbodyVoorraad tr").length > 100);
});
await meet("zoeken in de voorraad", async () => {
  await pagina.fill("#zoek", "Artikel 4242");
  await pagina.waitForFunction(() => document.querySelectorAll("#tbodyVoorraad tr").length === 1);
});
await meet("naar de historie", async () => {
  await pagina.fill("#zoek", "");
  await pagina.click('.nav-btn[data-page="historie"]');
  await pagina.waitForFunction(() => document.querySelectorAll("#tbodyHist tr").length > 10);
});
console.log("  historie-ondertitel:", await pagina.locator("#histSub").textContent());

const grootte = fs.statSync(path.join(map, "stakkx.db")).size;
console.log(`  databasebestand: ${(grootte/1024/1024).toFixed(1)} MB`);
console.log(jsFouten.length ? "  FOUTEN: " + jsFouten.join(" | ") : "  geen javascriptfouten");

await browser.close();
s.close(); db.sluit();
fs.rmSync(map, { recursive:true, force:true });
process.exit(jsFouten.length ? 1 : 0);
