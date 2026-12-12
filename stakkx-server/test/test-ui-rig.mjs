/* Browsertest voor de extra functies bij offertes en facturen:
   particuliere klant, vaste regels, Build/Dienst, budget, "inbegrepen" en
   KOR. Alleen nepgegevens ("Test Klant", "Testbedrijf BV"). */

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
const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-uirig-"));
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

await db.voegGebruikerToe("Jesse", "1234", "beheerder");
await db.zetInst(Object.assign({}, await db.inst(), {
  bedrijf: "Testbedrijf BV", bedrijfIban: "NL00 TEST 0000 0000 00", offerteVoet: "Testvoorwaarden voor de offerte."
}));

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
const regelTeksten = () => p.$$eval("#docRegels [data-v=omschrijving]", els => els.map(e => e.value));

await inloggen("Jesse", "1234");

await test("standaard: geen soorten werk, geen plakvak en geen vaste regels in de editor", async () => {
  await naarDocPagina("offertes");
  await p.click("#btnNieuweOfferte");
  await p.waitForSelector("#ovDocument.open");
  eis(await p.locator("#docExtra").isHidden(), "geen soorten en geen plakvak");
  eis(await p.locator("#docVast button").count() === 0, "geen vaste regels");
  await p.keyboard.press("Escape");
});

await test("in de instellingen soorten werk, het plakvak en vaste regels instellen", async () => {
  await p.evaluate(() => ga("instellingen"));
  await p.evaluate(() => toonInstSectie("documenten"));
  eis(await p.isChecked("#setPdfDelen"), "PDF delen staat standaard aan");
  eis(!(await p.isChecked("#setPcppPlakken")), "plakvak staat standaard uit");
  eis(await p.locator("#vasteRegelsVak").isVisible(), "vaste regels altijd te zien");
  await p.check("#setPcppPlakken");
  for(const [naam, budget] of [["Build", true], ["Dienst", false]]){
    await p.click("#btnWerksoortErbij");
    const rij = p.locator("#werksoortenLijst .ws-rij").last();
    await rij.locator('[data-ws="naam"]').fill(naam);
    if(budget) await rij.locator('[data-ws="budget"]').check();
  }
  const regels = [
    ["Testlicentie", "100", "Build"],
    ["Testbouwen", "200", "Build"],
    ["Testdiagnose (wordt verrekend)", "25", "Dienst"],
    ["Testoptimalisatie", "0", "Build"]
  ];
  for(const [oms, prijs, voor] of regels){
    await p.click("#btnVasteRegelErbij");
    const rij = p.locator("#vasteRegelsLijst .vr-rij").last();
    await rij.locator('[data-vr="omschrijving"]').fill(oms);
    await rij.locator('[data-vr="prijs"]').fill(prijs);
    await rij.locator('[data-vr="voor"]').selectOption({ label: voor });
  }
  await p.waitForFunction(() => (db.inst.vasteRegels || []).length === 4 && (db.inst.werksoorten || []).length === 2
    && db.inst.pcppPlakken, null, { timeout: 6000 });
  const i = await db.inst();
  eis(i.vasteRegels.length === 4 && i.vasteRegels[3].prijs === 0, "vier vaste regels bewaard op de server");
  eis(i.werksoorten.map(w => w.naam + (w.budget ? "+" : "")).join(",") === "Build+,Dienst", "soorten: " + JSON.stringify(i.werksoorten));
  const build = i.werksoorten[0].id, dienst = i.werksoorten[1].id;
  eis(i.vasteRegels.map(r => r.voor).join(",") === [build, build, dienst, build].join(","), "vaste regels horen bij hun soort");
});

let klantId = "";
await test("een particuliere klant toevoegen vanuit de editor", async () => {
  await naarDocPagina("offertes");
  await p.click("#btnNieuweOfferte");
  await p.waitForSelector("#ovDocument.open");
  await p.click("#docNieuwBedrijf");
  await p.waitForSelector("#ovBedrijf.open");
  eis(await p.getAttribute('#bedrSoort [data-soort="particulier"]', "aria-pressed") === "true", "standaard particulier");
  eis(await p.locator("#bedrKvk").isHidden(), "geen KVK-veld bij een particulier");
  await p.fill("#bedrNaam", "Test Klant");
  await p.fill("#bedrTel", "0600000000");
  await p.fill("#bedrAdres", "Teststraat 1, 0000 AA Teststad");
  await p.click("#bedrOk");
  await p.waitForFunction(() => document.querySelector("#docBedrijf").value !== "");
  klantId = await p.inputValue("#docBedrijf");
  eis((await p.textContent("#docKlantInfo")).includes("0600000000"), "tweede regel met telefoon");
});

const soortKnop = naam => `#docWerksoort button:has-text("${naam}")`;
await test("de eerste soort (Build) staat standaard aan en toont zijn vaste regels", async () => {
  eis(await p.getAttribute(soortKnop("Build"), "aria-pressed") === "true", "build standaard");
  const knoppen = await p.$$eval("#docVast button", els => els.map(e => e.textContent));
  eis(knoppen.length === 3, "drie build-regels, kreeg " + knoppen.join(" / "));
  eis(!knoppen.some(t => t.includes("Testdiagnose")), "geen dienstregel bij een build");
  await p.click(soortKnop("Dienst"));
  const dienst = await p.$$eval("#docVast button", els => els.map(e => e.textContent));
  eis(dienst.length === 1 && dienst[0].includes("Testdiagnose"), "bij dienst alleen de diagnose");
  eis(await p.locator("#docBudgetVak").isHidden(), "geen budget bij een dienst");
  await p.click(soortKnop("Build"));
});

await test("vaste regels met één tik, €0 wordt 'inbegrepen'", async () => {
  await p.fill('#docRegels tr[data-i="0"] [data-v="omschrijving"]', "Testonderdeel");
  await p.fill('#docRegels tr[data-i="0"] [data-v="prijs"]', "500");
  await p.click('#docVast button:has-text("Testbouwen")');
  await p.click('#docVast button:has-text("Testoptimalisatie")');
  eis((await regelTeksten()).join("|") === "Testonderdeel|Testbouwen|Testoptimalisatie", (await regelTeksten()).join("|"));
  eis((await p.textContent('#docRegels tr[data-i="2"] [data-bedrag]')).trim() === "inbegrepen", "€0 is inbegrepen");
});

await test("budgetmelding verschijnt als het totaal hoger is dan het budget", async () => {
  /* 500 + 200 + 0 = 700 excl., 847 incl. btw */
  await p.fill("#docBudget", "900");
  eis(!(await p.textContent("#docBudgetMelding")).trim(), "onder het budget: geen melding");
  await p.fill("#docBudget", "800");
  const m = await p.textContent("#docBudgetMelding");
  eis(m.includes("47,00") && m.includes("800,00"), "melding met het verschil: " + m);
});

let offerteId = "";
await test("opslaan: het budget staat nergens op het A4", async () => {
  await p.click("#docOpslaan");
  await p.waitForSelector("#ovDocBekijk.open");
  offerteId = await p.evaluate(() => docInBeeld.id);
  const d = await db.document(offerteId);
  const build = (await db.inst()).werksoorten.find(w => w.naam === "Build").id;
  eis(d.budget === 800 && d.werksoort === build, "budget en soort bewaard: " + d.werksoort);
  const a4 = await p.textContent("#dbInhoud");
  eis(!a4.includes("800"), "geen budget op het A4");
  eis(a4.includes("inbegrepen"), "inbegrepen op het A4");
  eis(a4.includes("Geldig tot en met"), "geldigheid op het A4");
  eis(a4.includes("Testvoorwaarden"), "tekst uit offerteVoet");
  await p.keyboard.press("Escape");
});

await test("KOR aan: nieuwe factuur zonder btw en met de vrijstellingstekst", async () => {
  await db.zetInst(Object.assign({}, await db.inst(), { btwKor: true }));
  await p.evaluate(() => synchroniseer());
  await p.waitForFunction(() => db.inst.btwKor === true);
  await naarDocPagina("facturen");
  await p.click("#btnNieuweFactuur");
  await p.waitForSelector("#ovDocument.open");
  await p.selectOption("#docBedrijf", klantId);
  await p.fill('#docRegels tr[data-i="0"] [data-v="omschrijving"]', "Testreparatie");
  await p.fill('#docRegels tr[data-i="0"] [data-v="prijs"]', "50");
  eis(await p.inputValue('#docRegels tr[data-i="0"] [data-v="btw"]') === "0", "0% btw onder de KOR");
  eis((await p.textContent("#docSommen")).includes("50,00"), "totaal zonder btw");
  await p.click("#docOpslaan");
  await p.waitForSelector("#ovDocBekijk.open");
  eis((await p.textContent("#dbInhoud")).includes("artikel 25 Wet OB"), "KOR-tekst op de factuur");
  await p.keyboard.press("Escape");
});

await test("de oude offerte (zonder KOR) heeft geen KOR-tekst", async () => {
  await p.evaluate(id => openDocMetId(id), offerteId);
  await p.waitForSelector("#ovDocBekijk.open");
  eis(!(await p.textContent("#dbInhoud")).includes("artikel 25"), "geen KOR-tekst");
  await p.keyboard.press("Escape");
  await naarDocPagina("offertes");
});

const PLAKLIJST = `PCPartPicker Part List: https://nl.pcpartpicker.com/list/AbCdEf

CPU: AMD Ryzen 5 7600X 4.7 GHz 6-Core Processor  (€199.00 @ Alternate)
Motherboard: MSI B650 GAMING PLUS WIFI ATX AM5 Motherboard  (€1,159.95 @ Megekko)
Video Card: Sapphire PULSE Radeon RX 9070 XT 16 GB Video Card
Total: €1358.95
Generated by PCPartPicker 2026-12-03 21:00 CET+0100`;

await test("PCPartPicker plakken: onderdelen vóór de vaste regels, nooit de winkel", async () => {
  await p.click("#btnNieuweOfferte");
  await p.waitForSelector("#ovDocument.open");
  await p.selectOption("#docBedrijf", klantId);
  await p.click('#docVast button:has-text("Testlicentie")');
  await p.click('#docVast button:has-text("Testbouwen")');
  await p.fill("#docPcpp", PLAKLIJST);
  await p.click("#docPcppOmzetten");
  const teksten = await regelTeksten();
  eis(teksten.length === 5, "3 onderdelen + 2 vaste regels: " + teksten.join(" | "));
  eis(teksten[0].startsWith("Processor: AMD Ryzen 5 7600X"), "eerste regel is de processor");
  eis(teksten[2].startsWith("Videokaart: "), "videokaart in het Nederlands");
  eis(teksten[3] === "Testlicentie" && teksten[4] === "Testbouwen", "vaste regels onderaan");
  const alles = await p.evaluate(() => document.querySelector("#ovDocument").innerText + JSON.stringify(docWerk));
  for(const w of ["Alternate", "Megekko", "@"]) eis(!alles.includes(w), "winkel/teken zichtbaar: " + w);
  eis(await p.inputValue('#docRegels tr[data-i="1"] [data-v="prijs"]') === "1159,95", "duizendtal goed gelezen");
  eis(await p.locator('#docRegels tr[data-i="2"] [data-v="prijs"].zonder-prijs').count() === 1, "rode rand zonder prijs");
  eis((await p.textContent("#docPcppMelding")).includes("1 zonder prijs"), "melding over de prijs");
});

await test("opslaan met een regel zonder prijs vraagt eerst om bevestiging", async () => {
  await p.click("#docOpslaan");
  await p.waitForSelector("#ovConfirm.open");
  eis((await p.textContent("#cfTekst")).includes("geen prijs"), "vraag over de ontbrekende prijs");
  await p.click("#ovConfirm .modal-foot [data-close]");
  await p.waitForSelector("#ovConfirm.open", { state: "detached" });
  eis(await p.locator("#ovDocument.open").count() === 1, "de editor staat nog open");
  await p.fill('#docRegels tr[data-i="2"] [data-v="prijs"]', "649");
  eis(await p.locator('#docRegels tr[data-i="2"] [data-v="prijs"].zonder-prijs').count() === 0, "rode rand weg");
  await p.click("#docOpslaan");
  await p.waitForSelector("#ovDocBekijk.open");
  const a4 = await p.textContent("#dbInhoud");
  eis(a4.includes("Videokaart: Sapphire") && !a4.includes("Megekko"), "onderdelen op het A4, zonder winkel");
  await p.keyboard.press("Escape");
});

/* De tekst uit een PDF halen met pdftotext, als dat op deze computer staat.
   Zo niet, dan controleren we alleen dat het een PDF is. */
function pdfNaarTekst(bestand){
  try{
    return require("node:child_process").execFileSync("pdftotext", ["-layout", bestand, "-"], { encoding: "utf8" });
  }catch(e){ return null; }
}

await test("PDF delen: op de pc wordt de PDF gedownload met een nette naam", async () => {
  eis(await p.locator("#dbPdf").count() === 1, "knop bestaat");
  await p.evaluate(id => openDocMetId(id), offerteId);
  await p.waitForSelector("#ovDocBekijk.open");
  eis(await p.locator("#dbPdf").isVisible(), "PDF delen is zichtbaar (staat standaard aan)");
  const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#dbPdf")]);
  eis(/^Testbedrijf BV Offerte O\d{4}-0001\.pdf$/.test(dl.suggestedFilename()), "bestandsnaam: " + dl.suggestedFilename());
  const bestand = path.join(map, "proef.pdf");
  await dl.saveAs(bestand);
  eis(fs.readFileSync(bestand).subarray(0, 5).toString() === "%PDF-", "het is een PDF");
  const tekst = pdfNaarTekst(bestand);
  if(tekst !== null){
    eis(tekst.includes("Testbouwen") && tekst.includes("inbegrepen"), "regels en 'inbegrepen' op de PDF");
    eis(tekst.includes("Geldig tot en met") && tekst.includes("Testvoorwaarden"), "geldigheid en offerteVoet");
    eis(!tekst.includes("800,00"), "het budget staat er niet op");
    eis(!tekst.includes("artikel 25"), "geen KOR-tekst op deze offerte");
  }
  await p.keyboard.press("Escape");
});

await test("PDF van een KOR-factuur: vrijstellingstekst, IBAN en geen winkelnamen", async () => {
  const f = (await db.documenten({ soort: "factuur" }))[0];
  await db.maakDefinitief(f.id, "Jesse");
  await p.evaluate(() => haalDocumenten());
  await p.evaluate(id => openDocMetId(id), f.id);
  await p.waitForSelector("#ovDocBekijk.open");
  await p.waitForFunction(() => docInBeeld && docInBeeld.nr);
  const [dl] = await Promise.all([p.waitForEvent("download"), p.click("#dbPdf")]);
  eis(/^Testbedrijf BV Factuur F\d{4}-0001\.pdf$/.test(dl.suggestedFilename()), "bestandsnaam: " + dl.suggestedFilename());
  const bestand = path.join(map, "factuur.pdf");
  await dl.saveAs(bestand);
  const tekst = pdfNaarTekst(bestand);
  if(tekst !== null){
    eis(tekst.includes("Factuur vrijgesteld van OB o.g.v. artikel 25 Wet OB"), "KOR-tekst");
    eis(tekst.includes("NL00 TEST 0000 0000 00"), "IBAN in de betaalinstructie");
    eis(tekst.includes("Factuurdatum") && tekst.includes("Vervaldatum"), "factuurdatum en betaaldatum");
    for(const w of ["Alternate", "Megekko", "@"]) eis(!tekst.includes(w), "winkel op de PDF: " + w);
  }
  await p.keyboard.press("Escape");
});

await test("PDF delen op een telefoon gebruikt de deelknop met het bestand", async () => {
  /* De deelknop van een telefoon nabootsen: canShare/share vangen. */
  await p.evaluate(() => {
    window.__gedeeld = null;
    navigator.canShare = d => !!(d && d.files && d.files.length);
    navigator.share = async d => { window.__gedeeld = { naam: d.files[0].name, type: d.files[0].type, grootte: d.files[0].size }; };
  });
  await p.evaluate(id => openDocMetId(id), offerteId);
  await p.waitForSelector("#ovDocBekijk.open");
  await p.click("#dbPdf");
  await p.waitForFunction(() => window.__gedeeld);
  const g = await p.evaluate(() => window.__gedeeld);
  eis(g.type === "application/pdf" && g.grootte > 1000, "een PDF-bestand gedeeld");
  eis(/^Testbedrijf BV Offerte O\d{4}-0001\.pdf$/.test(g.naam), "met de nette naam: " + g.naam);
  /* gedeeld = de deur uit: de offerte staat daarna op verzonden */
  await p.waitForFunction(() => docInBeeld && docInBeeld.status === "verzonden");
  await p.keyboard.press("Escape");
});

await test("een verlopen offerte krijgt de knop Opnieuw en wordt een nieuwe offerte", async () => {
  const oud = await db.nieuwDocument({ soort: "offerte", bedrijfId: klantId, datum: "2026-01-05", vervaldatum: "2026-01-08",
    werksoort: "build", regels: [{ omschrijving: "Testonderdeel oud", aantal: 1, prijs: 100, btw: 21 }] }, "Jesse");
  await p.waitForFunction(() => !docBezig);
  await p.evaluate(() => haalDocumenten());
  await p.waitForFunction(id => docLijst.some(d => d.id === id), oud.id);
  await p.evaluate(id => openDocMetId(id), oud.id);
  await p.waitForSelector("#ovDocBekijk.open");
  eis(await p.locator('#dbActies [data-actie="opnieuw"]').count() === 1, "knop Opnieuw bij een verlopen offerte");
  await p.click('#dbActies [data-actie="opnieuw"]');
  await p.waitForSelector("#ovDocument.open");
  eis((await regelTeksten())[0] === "Testonderdeel oud", "de regels gaan mee");
  const nieuwId = await p.inputValue("#docId");
  const nieuw = await db.document(nieuwId);
  eis(nieuw.nr !== oud.nr && nieuw.status === "concept" && !nieuw.verlopen, "nieuw nummer, concept, niet verlopen");
  await p.keyboard.press("Escape");
  /* een offerte die nog geldig is heeft de knop niet */
  await p.evaluate(id => openDocMetId(id), nieuwId);
  await p.waitForSelector("#ovDocBekijk.open");
  eis(await p.locator('#dbActies [data-actie="opnieuw"]').count() === 0, "geen Opnieuw bij een geldige offerte");
  await p.keyboard.press("Escape");
});

await test("Definitief maken waarschuwt als KVK of adres nog leeg is, maar houdt niet tegen", async () => {
  const c = await db.nieuwDocument({ soort: "factuur", bedrijfId: klantId,
    regels: [{ omschrijving: "Testdienst", aantal: 1, prijs: 25, btw: 0 }] }, "Jesse");
  await p.waitForFunction(() => !docBezig);
  await p.evaluate(() => haalDocumenten());
  await p.waitForFunction(id => docLijst.some(d => d.id === id), c.id);
  await p.evaluate(id => openDocMetId(id), c.id);
  await p.waitForSelector("#ovDocBekijk.open");
  await p.click('#dbActies [data-actie="definitief"]');
  await p.waitForSelector("#ovConfirm.open");
  const let_ = await p.textContent("#cfLet");
  eis(await p.isVisible("#cfLet"), "waarschuwing zichtbaar");
  eis(let_.includes("KVK-nummer") && let_.includes("adres") && !let_.includes("IBAN"), "noemt wat leeg is: " + let_);
  eis(let_.includes("btw"), "noemt KVK-inschrijving en btw");
  await p.click("#cfOk");
  await p.waitForFunction(id => docInBeeld && docInBeeld.id === id && docInBeeld.status === "open", c.id);
  /* en bij een gewone vraag staat er geen waarschuwing */
  await p.evaluate(() => bevestig("Test", "Testvraag", null));
  eis(!(await p.isVisible("#cfLet")), "geen waarschuwing bij een andere vraag");
  await p.click("#ovConfirm .modal-foot [data-close]");
  await p.waitForSelector("#ovConfirm.open", { state: "detached" }).catch(() => {});
  await p.keyboard.press("Escape");
});

await test("Alles wissen wordt geweigerd zolang er definitieve facturen zijn", async () => {
  await p.evaluate(() => { ga("instellingen"); toonInstSectie("database"); });
  await p.waitForSelector("#btnWisAlles", { state: "visible" });
  await p.click("#btnWisAlles");
  await p.waitForSelector("#ovConfirm.open");
  await p.click("#cfOk");
  const t = await p.waitForSelector("#toasts .toast.err", { state: "attached" });
  const tekst = await t.textContent();
  eis(tekst.includes("7 jaar") && tekst.includes("Back-up downloaden"), "melding: " + tekst);
  eis((await db.definitieveDocumenten()).length > 0, "de facturen staan er nog");
  /* de browser meldt de geweigerde aanvraag (409) zelf in de console; die hoort hierbij */
  for(let i = consoleFouten.length - 1; i >= 0; i--) if(consoleFouten[i].includes("409")) consoleFouten.splice(i, 1);
  await p.evaluate(() => ga("documenten"));
});

await test("PDF delen en het plakvak zijn los uit te zetten", async () => {
  await db.zetInst(Object.assign({}, await db.inst(), { pdfDelen: false, pcppPlakken: false }));
  await p.evaluate(() => synchroniseer());
  await p.waitForFunction(() => db.inst.pdfDelen === false && db.inst.pcppPlakken === false);
  const o = (await db.documenten({ soort: "offerte" }))[0];
  await p.waitForFunction(() => !docBezig);
  await p.evaluate(() => haalDocumenten());
  await p.evaluate(id => openDocMetId(id), o.id);
  await p.waitForSelector("#ovDocBekijk.open");
  eis(await p.locator("#dbPdf").isHidden(), "geen PDF-knop");
  await p.keyboard.press("Escape");
  await p.click("#btnNieuweOfferte");
  await p.waitForSelector("#ovDocument.open");
  eis(await p.locator("#docPcppVak").isHidden(), "geen plakvak");
  eis(await p.locator("#docWerksoort").isVisible(), "de soorten blijven");
  await p.keyboard.press("Escape");
  await db.zetInst(Object.assign({}, await db.inst(), { pdfDelen: true, pcppPlakken: true }));
  await p.evaluate(() => synchroniseer());
});

await test("geen fouten in de console", async () => {
  eis(consoleFouten.length === 0, consoleFouten.join(" | "));
});

await browser.close();
s.close();
await db.sluit();
fs.rmSync(map, { recursive:true, force:true });
console.log(`\nExtra functies offertes (browser): ${goed} geslaagd, ${fout} mislukt`);
fouten.forEach(([n, e]) => console.log(`  ✗ ${n}\n     ${e.message}`));
process.exit(fout ? 1 : 0);
