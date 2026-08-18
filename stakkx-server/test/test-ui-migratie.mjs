/* Overstappen vanaf de losse-bestandsversie, plus importeren, foto's en back-up. */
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

const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-mig-"));
process.env.STAKKX_DATA = map;
process.removeAllListeners("warning");

const server = require("../server.js");
const db = require("../db.js");

let goed = 0, fout = 0;
const fouten = [];
async function test(naam, fn){
  process.stdout.write("  · " + naam + " ... ");
  try{ await fn(); goed++; console.log("ok"); }
  catch(e){ fout++; fouten.push([naam, e]); console.log("MISLUKT"); }
}
function eis(v, m){ if(!v) throw new Error(m || "verwachting klopt niet"); }

const s = server.start(0);
await new Promise(r => s.once("listening", r));
const URL = "http://127.0.0.1:" + s.address().port + "/";

const browser = await chromium.launch();
const ctx = await browser.newContext();
const pagina = await ctx.newPage();
pagina.setDefaultTimeout(8000);
const jsFouten = [];
pagina.on("pageerror", e => jsFouten.push(String(e)));

/* De oude versie zoals hij op de pc van de gebruiker staat: alles in localStorage. */
const OUD = {
  artikelen: [
    { id:"a1", sku:"SF-1001", naam:"Kartonnen doos", barcode:"871", magazijn:"A", stelling:"12", vak:"3",
      aantal:250, min:50, eenheid:"stuks", leverancier:"Verpakking BV", bestelaantal:500,
      inkoop:0.85, verkoop:1.95, btw:21, foto:"", aangemaakt:"2026-01-05T10:00:00.000Z" },
    { id:"a2", sku:"SF-1002", naam:"Tape transparant", aantal:8, min:24, eenheid:"rollen",
      leverancier:"Verpakking BV", inkoop:1.2, verkoop:2.75, btw:21, aangemaakt:"2026-01-05T10:05:00.000Z",
      besteld:{ notitie:"spoed", door:"Kees", tijd:"2026-02-01T09:00:00.000Z" } }
  ],
  mutaties: [
    { id:"m1", artikelId:"a1", sku:"SF-1001", naam:"Kartonnen doos", type:"in", aantal:250,
      van:0, naar:250, door:"Kees", notitie:"Beginvoorraad", tijd:"2026-01-05T10:00:00.000Z" },
    { id:"m2", artikelId:"a2", sku:"SF-1002", naam:"Tape transparant", type:"uit", aantal:16,
      van:24, naar:8, door:"Wim", notitie:"", tijd:"2026-02-01T08:00:00.000Z" }
  ],
  gebruikers: ["Kees","Wim"],
  gebruiker: "Kees",
  volgnr: 3,
  inst: { bedrijf:"Magazijn Jansen", ondertitel:"VOORRAAD", thema:"licht", accent:"#2ecc71", skuPrefix:"MJ-" }
};

await pagina.goto(URL);
await pagina.evaluate(o => localStorage.setItem("stockflow.v1", JSON.stringify(o)), OUD);
await pagina.reload();
await pagina.waitForSelector("#dashStats .stat");

await test("de app biedt aan de oude gegevens over te nemen", async () => {
  await pagina.waitForSelector("#ovConfirm.open");
  const t = await pagina.locator("#cfTekst").textContent();
  eis(t.includes("2 artikelen"), "noemt het aantal: " + t);
});

await test("overnemen zet alles op de server", async () => {
  await pagina.click("#cfOk");
  await pagina.waitForFunction(() => db.artikelen.length === 2, null, { timeout: 10000 });
  const st = await (await fetch(URL + "api/state")).json();
  eis(st.artikelen.length === 2, "twee artikelen");
  eis(st.mutatiesTotaal === 2, "twee mutaties, kreeg " + st.mutatiesTotaal);
  eis(st.gebruikers.includes("Kees") && st.gebruikers.includes("Wim"), "beide gebruikers");
  eis(st.inst.bedrijf === "Magazijn Jansen", "instellingen mee");
  const tape = st.artikelen.find(a => a.sku === "SF-1002");
  eis(tape.besteld && tape.besteld.notitie === "spoed", "besteld-tag mee");
  eis(tape.aantal === 8 && tape.min === 24, "aantallen kloppen");
});

await test("het scherm laat de overgenomen gegevens meteen zien", async () => {
  eis(await pagina.locator("#merkNaam").textContent() === "Magazijn Jansen", "bedrijfsnaam");
  eis(await pagina.getAttribute("html", "data-thema") === "licht", "licht thema");
  await pagina.click('.nav-btn[data-page="voorraad"]');
  const t = await pagina.locator("#tbodyVoorraad").textContent();
  eis(t.includes("Kartonnen doos") && t.includes("Tape transparant"), "beide artikelen in beeld");
});

await test("het aanbod komt niet elke keer opnieuw", async () => {
  await pagina.reload();
  await pagina.waitForSelector("#dashStats .stat");
  await pagina.waitForTimeout(700);
  eis(!(await pagina.locator("#ovConfirm.open").count()), "geen tweede aanbod");
});

await test("een foto uploaden slaat op in de database", async () => {
  const png = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAYAAADED76LAAAAHElEQVQoz2NkYPjPQApgYh" +
    "gNo9EwGg2j0TAaDaMRALa4AR9uKlnFAAAAAElFTkSuQmCC", "base64");
  const bestand = path.join(map, "proef.png");
  fs.writeFileSync(bestand, png);

  await pagina.click('.nav-btn[data-page="voorraad"]');
  await pagina.click("#tbodyVoorraad tr");
  await pagina.waitForSelector("#ovDetail.open");
  await pagina.click("#dtBewerk");
  await pagina.waitForSelector("#ovArtikel.open");
  await pagina.setInputFiles("#fileFoto", bestand);
  await pagina.waitForFunction(() => document.querySelector("#artFotoImg").classList.contains("on"));
  await pagina.click("#btnArtOpslaan");
  await pagina.waitForFunction(() => db.artikelen.some(a => a.foto));

  const a = await pagina.evaluate(() => db.artikelen.find(x => x.foto));
  eis(/^api\/foto\//.test(a.foto), "foto is een adres: " + a.foto);
  const r = await fetch(URL + a.foto);
  eis(r.ok && Number(r.headers.get("content-length")) > 100, "foto is op te halen");
  const st = await (await fetch(URL + "api/state")).json();
  eis(JSON.stringify(st).length < 60000, "de fotogegevens zitten niet in elke pagina-lading");
});

await test("CSV importeren voegt toe en werkt bij", async () => {
  const csv = "sku;naam;magazijn;aantal;min;eenheid;inkoop\r\n" +
              "SF-1001;Kartonnen doos;A;300;50;stuks;0,90\r\n" +
              "SF-2001;Pallet;B;40;20;stuks;12,50\r\n";
  const bestand = path.join(map, "import.csv");
  fs.writeFileSync(bestand, "﻿" + csv);
  await pagina.click('.sidebar-foot .nav-btn[data-page="instellingen"]');
  await pagina.click('.inst-btn[data-inst="importeren"]');
  await pagina.setInputFiles("#fileCsv", bestand);
  await pagina.waitForFunction(() => db.artikelen.length === 3, null, { timeout: 10000 });
  const doos = await pagina.evaluate(() => db.artikelen.find(a => a.sku === "SF-1001"));
  eis(doos.aantal === 300, "bestaand artikel bijgewerkt naar 300, kreeg " + doos.aantal);
  eis(doos.inkoop === 0.9, "komma-bedrag ingelezen: " + doos.inkoop);
});

await test("back-up downloaden geeft een compleet bestand", async () => {
  const [download] = await Promise.all([
    pagina.waitForEvent("download"),
    (async () => { await pagina.click("#btnInstTerug"); await pagina.click('.sidebar-foot .nav-btn[data-page="instellingen"]');
                   await pagina.click('.inst-btn[data-inst="backup"]'); await pagina.click("#btnExportJson"); })()
  ]);
  const pad = path.join(map, "back.json");
  await download.saveAs(pad);
  const b = JSON.parse(fs.readFileSync(pad, "utf8"));
  eis(b.artikelen.length === 3, "drie artikelen");
  eis(b.artikelen.some(a => String(a.foto).startsWith("data:")), "foto zit erin");
  eis(b.inst.bedrijf === "Magazijn Jansen", "instellingen erin");
});

await test("een kopie op de server maken lukt vanuit het scherm", async () => {
  await pagina.click("#btnBackupNu");
  await pagina.waitForFunction(() =>
    (document.querySelector("#toasts").textContent||"").includes("Kopie gemaakt"));
  const n = fs.readdirSync(path.join(map, "backups")).filter(x => x.endsWith(".db")).length;
  eis(n >= 2, "meerdere kopieën, kreeg " + n);
});

await test("back-up terugzetten herstelt alles", async () => {
  await pagina.click("#btnInstTerug");
  await pagina.click('.sidebar-foot .nav-btn[data-page="instellingen"]');
  await pagina.click('.inst-btn[data-inst="wissen"]');
  await pagina.click("#btnWisAlles");
  await pagina.waitForSelector("#ovConfirm.open");
  await pagina.click("#cfOk");
  await pagina.waitForFunction(() => db.artikelen.length === 0, null, { timeout: 10000 });

  await pagina.click('.inst-btn[data-inst="backup"]');
  await pagina.setInputFiles("#fileJson", path.join(map, "back.json"));
  await pagina.waitForSelector("#ovConfirm.open");
  await pagina.click("#cfOk");
  await pagina.waitForFunction(() => db.artikelen.length === 3, null, { timeout: 10000 });
  const st = await (await fetch(URL + "api/state")).json();
  eis(st.artikelen.length === 3, "artikelen terug");
  eis(st.artikelen.some(a => a.foto), "foto terug");
});

await test("wissen maakte eerst een veiligheidskopie", () => {
  const namen = fs.readdirSync(path.join(map, "backups"));
  eis(namen.some(n => n.includes("voor-wissen")), "kopie voor het wissen: " + namen.join(", "));
  eis(namen.some(n => n.includes("voor-import")), "kopie voor het importeren");
});

await test("geen javascriptfouten", () => {
  eis(jsFouten.length === 0, jsFouten.join("\n     "));
});

console.log(`\nOverstap: ${goed} geslaagd, ${fout} mislukt`);
fouten.forEach(([n, e]) => console.log(`  ✗ ${n}\n     ${e.message}`));

await browser.close();
s.close();
db.sluit();
fs.rmSync(map, { recursive:true, force:true });
process.exit(fout ? 1 : 0);
