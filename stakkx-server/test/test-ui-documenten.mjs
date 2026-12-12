/* Browsertest voor offertes en facturen: klikken zoals een gebruiker dat
   doet — offerte maken, omzetten, definitief, betaald, crediteren. */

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
const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-uidoc-"));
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

const s = await server.start(0);
await new Promise(r => s.once("listening", r));
const URL = "http://127.0.0.1:" + s.address().port + "/";

/* Gegevens klaarzetten via de database zelf: deze test gaat over het
   scherm, niet over het aanmaken van artikelen. */
await db.voegGebruikerToe("Jesse", "1234", "beheerder");
await db.voegGebruikerToe("Bram", "4321", "boeker");
const kabel = (await db.nieuwArtikel({ sku:"SF-1", naam:"Kabel", aantal:10, min:0, eenheid:"stuks", verkoop:"5", btw:21 }, "Jesse")).artikel;
const klant = await db.nieuwBedrijf({ naam:"Klant BV", email:"inkoop@klant.nl", adres:"Straat 1, 1234 AB Plaats" });
await db.zetInst(Object.assign({}, await db.inst(), { bedrijfIban:"NL91 ABNA 0417 1643 00" }));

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
const p = await (await browser.newContext()).newPage();
p.setDefaultTimeout(8000);
const consoleFouten = [];
p.on("pageerror", e => consoleFouten.push(e.message));
p.on("console", m => { if(m.type() === "error") consoleFouten.push(m.text()); });

async function inloggen(naam, pincode){
  await p.goto(URL);
  await p.waitForSelector("#inlogScherm:not([hidden])");
  await p.click(`.naamknop[data-naam="${naam}"]`);
  for(const c of String(pincode)) await p.click(`.pin-pad [data-cijfer="${c}"]`);
  await p.click("#pinOk");
  await p.waitForSelector("#dashStats .stat");
}

/* Offertes en facturen staan in het menu onder het kopje Administratie. */
async function naarDocPagina(soort){
  const knop = `#navHoofd .nav-btn[data-page="${soort}"]`;
  if(await p.locator("#page-instellingen.active").count()) await p.click("#btnInstTerug");
  await p.click(knop);
  await p.waitForSelector("#page-documenten.active");
}
const voorraad = () => p.evaluate(id => db.artikelen.find(a => a.id === id).aantal, kabel.id);

await inloggen("Jesse", "1234");

await test("de pagina staat in het menu onder Administratie", async () => {
  await naarDocPagina("offertes");
  await p.waitForSelector("#page-documenten.active");
  eis((await p.locator("#tbodyDocumenten .empty").count()) === 1, "lege staat met uitleg");
});

await test("een offerte maken met een artikel en een vrije regel", async () => {
  await p.click("#btnNieuweOfferte");
  await p.waitForSelector("#ovDocument.open");
  await p.selectOption("#docBedrijf", klant.id);
  await p.click('#docRegels [data-v="omschrijving"]');
  await p.keyboard.type("Kabel · SF-1");
  await p.waitForSelector("#docRegels .sku-tag");
  eis(await p.inputValue('#docRegels tr[data-i="0"] [data-v="prijs"]') === "5,00", "prijs uit het artikel");
  await p.fill('#docRegels tr[data-i="0"] [data-v="aantal"]', "3");
  await p.click("#docRegelErbij");
  await p.keyboard.type("Montage");
  await p.fill('#docRegels tr[data-i="1"] [data-v="prijs"]', "40");
  eis((await p.textContent("#docSommen")).includes("66,55"), "totaal 3×5 + 40 + 21% = 66,55");
  await p.click("#docOpslaan");
  await p.waitForSelector("#ovDocBekijk.open");
  eis(/Offerte O\d{4}-0001/.test(await p.textContent("#dbTitel")), "titel met offertenummer");
});

await test("van de offerte een factuur maken en definitief maken boekt af", async () => {
  await p.click('#dbActies [data-actie="maakFactuur"]');
  await p.waitForSelector("#ovDocument.open");
  eis(await p.inputValue("#docBedrijf") === klant.id, "klant overgenomen");
  eis(await p.isChecked("#docAfboeken"), "voorraad afboeken staat aan");
  await p.click("#docOpslaan");
  await p.waitForSelector("#ovDocBekijk.open");
  eis(await p.isDisabled("#dbMail"), "een concept kun je nog niet mailen");
  await p.click('#dbActies [data-actie="definitief"]');
  await p.waitForSelector("#ovConfirm.open");
  await p.click("#cfOk");     // de bevestigvraag ligt bovenop het venster
  await p.waitForFunction(() => docInBeeld && docInBeeld.nr && docInBeeld.status === "open");
  eis(/^F\d{4}-0001$/.test(await p.evaluate(() => docInBeeld.nr)), "factuurnummer");
  await p.waitForFunction(id => db.artikelen.find(a => a.id === id).aantal === 7, kabel.id);
  eis((await p.textContent("#dbInhoud")).includes("NL91 ABNA"), "IBAN staat op de factuur");
});

await test("betaald afvinken en crediteren zet de voorraad terug", async () => {
  await p.click('#dbActies [data-actie="betaald"]');
  await p.waitForFunction(() => docInBeeld.status === "betaald");
  await p.click('#dbActies [data-actie="crediteer"]');
  await p.waitForSelector("#ovConfirm.open");
  await p.click("#cfOk");
  await p.waitForFunction(() => docInBeeld.soort === "creditnota");
  await p.waitForFunction(id => db.artikelen.find(a => a.id === id).aantal === 10, kabel.id);
  eis(await voorraad() === 10, "kabel terug op 10");
  await p.keyboard.press("Escape");
});

await test("filters en zoeken in het overzicht", async () => {
  await naarDocPagina("offertes");
  eis(await p.locator("#tbodyDocumenten tr[data-doc]").count() === 1, "één offerte");
  eis(await p.isVisible("#btnNieuweOfferte") && !(await p.isVisible("#btnNieuweFactuur")), "alleen de offerteknop");
  await naarDocPagina("facturen");
  eis(await p.locator("#tbodyDocumenten tr[data-doc]").count() === 2, "factuur en creditnota");
  eis(await p.isVisible("#btnNieuweFactuur") && !(await p.isVisible("#btnNieuweOfferte")), "alleen de factuurknop");
  await p.selectOption("#docStatusFilter", "gecrediteerd");
  eis(await p.locator("#tbodyDocumenten tr[data-doc]").count() === 1, "filter op status");
  await p.selectOption("#docStatusFilter", "");
  await naarDocPagina("offertes");
  await p.fill("#docZoek", "O20");
  eis(await p.locator("#tbodyDocumenten tr[data-doc]").count() >= 1, "zoeken op nummer");
});

await test("nieuw bedrijf vanuit het bewerkvenster komt bovenop en wordt gekozen", async () => {
  await naarDocPagina("facturen");
  await p.click("#btnNieuweFactuur");
  await p.waitForSelector("#ovDocument.open");
  await p.click("#docNieuwBedrijf");
  await p.waitForSelector("#ovBedrijf.open");
  await p.fill("#bedrNaam", "Nieuwe Klant");
  await p.click("#bedrOk");
  await p.waitForFunction(() => {
    const el = document.querySelector("#docBedrijf");
    return el.options[el.selectedIndex] && el.options[el.selectedIndex].text === "Nieuwe Klant";
  });
  await p.keyboard.press("Escape");
});

await test("weggaan met niet-opgeslagen wijzigingen vraagt het eerst", async () => {
  /* de pagina van de vorige test staat nog open, met een gekozen klant */
  await p.waitForSelector("#ovConfirm.open");
  await p.keyboard.press("Escape");                       // vraag weg, pagina blijft
  eis(await p.isVisible("#ovDocument.open"), "bewerkpagina blijft staan");
  await p.click('.nav-btn[data-page="offertes"]');
  await p.waitForSelector("#ovConfirm.open");
  await p.click("#cfOk");
  await p.waitForSelector("#ovDocument:not(.open)", { state: "attached" });
  eis((await p.textContent("#docPaginaTitel")) === "Offertes", "daarna naar de offertes");
  /* niets veranderd: gewoon terug zonder vraag */
  await p.click("#btnNieuweOfferte");
  await p.waitForSelector("#ovDocument.open");
  await p.click("#ovDocument .doc-terug");
  await p.waitForSelector("#ovDocument:not(.open)", { state: "attached" });
  eis(!(await p.isVisible("#ovConfirm.open")), "geen vraag als er niets veranderd is");
});

await test("een boeker ziet de kassa en dus deze pagina niet", async () => {
  await p.evaluate(() => api("api/uitloggen", { method:"POST" }));
  await inloggen("Bram", "4321");
  eis(!(await p.locator('#navHoofd .nav-btn[data-page="kassa"]').isVisible()), "kassa verborgen");
  eis(!(await p.locator('#navHoofd .nav-btn[data-page="offertes"]').isVisible()), "offertes verborgen");
});

await test("geen fouten in de console", async () => {
  eis(consoleFouten.length === 0, consoleFouten.join(" | "));
});

await browser.close();
s.close();
await db.sluit();
fs.rmSync(map, { recursive:true, force:true });
console.log(`\nOffertes en facturen (browser): ${goed} geslaagd, ${fout} mislukt`);
fouten.forEach(([n, e]) => console.log(`  ✗ ${n}\n     ${e.message}`));
process.exit(fout ? 1 : 0);
