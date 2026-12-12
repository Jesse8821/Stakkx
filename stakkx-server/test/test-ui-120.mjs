/* Browsertests voor wat er in Stakkx 1.2.0 bij is gekomen. */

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
const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-ui120-"));
process.env.STAKKX_DATA = map;
process.removeAllListeners("warning");

const server = require("../server.js");
const db = require("../db.js");

let goed = 0, fout = 0;
const fouten = [];

/* Het boekscherm kiest een artikel door te zoeken en een treffer aan te
   klikken, zoals een gebruiker dat doet. { index: n } is het n-de artikel op
   naam (zoals de oude keuzelijst), een tekst is een artikel-id, "" laat los. */
async function kiesBoekArtikel(p, keuze){
  const sku = await p.evaluate(k => {
    if(k === "") return "";
    const lijst = actieveArtikelen().filter(a => !a.geenVoorraad)
      .sort((a,b) => a.naam.localeCompare(b.naam, landInstelling()));
    const a = (k && typeof k === "object") ? lijst[k.index - 1]
                                           : db.artikelen.find(x => x.id === k);
    return a ? a.sku : null;
  }, keuze);
  if(sku === null) throw new Error("artikel om te boeken niet gevonden");
  if(sku === ""){
    await p.click("#boekZoek");
    await p.fill("#boekZoek", "");
    await p.evaluate(() => { const s = document.querySelector("#boekArtikel");
      s.innerHTML = '<option value=""></option>'; s.value = ""; tekenBoekPreview(); tekenBoekSnel(); });
    return;
  }
  await p.click("#boekZoek");
  await p.fill("#boekZoek", sku);
  await p.locator("#boekZoekLijst .zk", { has: p.locator(".mono", { hasText: new RegExp("^" + sku + "$") }) }).first().click();
}

async function test(naam, fn){
  process.stdout.write("  · " + naam + " ... ");
  try{ await fn(); goed++; console.log("ok"); }
  catch(e){ fout++; fouten.push([naam, e]); console.log("MISLUKT"); if(process.env.SCHERM) try{ await globalThis.pagina.screenshot({ path: "/tmp/fail-" + fout + ".png" }); }catch(x){} }
  // opruimen: open vensters sluiten zodat de volgende test schoon begint
  for(const p of [globalThis.pagina, globalThis.pagina2]){
    if(!p) continue;
    try{ await p.evaluate(() => document.querySelectorAll(".overlay.open")
      .forEach(o => o.classList.remove("open"))); }catch(e){}
  }
}
function eis(v, m){ if(!v) throw new Error(m || "verwachting klopt niet"); }

/* Vanuit het instellingenmenu is het hoofdmenu verborgen: eerst terug. */
async function naar(p, pagina_naam){
  if(await p.locator("#page-instellingen.active").count()) await p.click("#btnInstTerug");
  await p.click(`.nav-btn[data-page="${pagina_naam}"]`);
}
/* De rondjes bij Inboeken/Uitboeken/Correctie zijn opgemaakt met CSS;
   je klikt in de praktijk op het label ernaast. */
async function kiesType(p, waarde){
  await p.click(`.mut label:has(input[name="mtype"][value="${waarde}"])`);
}
/* Inloggen zoals een medewerker dat doet: naam aantikken, pincode op het
   cijferblok intoetsen. */
async function inloggen(p, naam, pincode){
  await p.waitForSelector("#inlogScherm:not([hidden])");
  await p.click(`.naamknop[data-naam="${naam}"]`);
  for(const c of String(pincode)) await p.click(`.pin-pad [data-cijfer="${c}"]`);
  await p.click("#pinOk");
  await p.waitForSelector("#dashStats .stat");
}
/* De allereerste keer: er is nog niemand, dus maakt de eerste zichzelf aan. */
async function eersteBeheerder(p, naam, pincode){
  await p.waitForSelector("#inlogEerste:not([hidden])");
  await p.fill("#eersteNaam", naam);
  await p.fill("#eerstePin", pincode);
  await p.fill("#eersteHerhaal", pincode);
  await p.click("#eersteOk");
  await p.waitForSelector("#dashStats .stat");
}
async function naarInst(p, sectie){
  if(!(await p.locator("#page-instellingen.active").count()))
    await p.click("#btnInstellingen");
  await p.click(`.inst-btn[data-inst="${sectie}"]`);
}

const s = await server.start(0);
await new Promise(r => s.once("listening", r));
const URL = "http://127.0.0.1:" + s.address().port + "/";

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
const pc1 = await browser.newContext();
const pagina = await pc1.newPage();
pagina.setDefaultTimeout(8000);
const consoleFouten = [];
pagina.on("pageerror", e => consoleFouten.push(String(e)));
pagina.on("console", m => { if(m.type() === "error") consoleFouten.push(m.text()); });

globalThis.pagina = pagina;
await pagina.goto(URL);
await eersteBeheerder(pagina, "Jesse", "1234");

const toastTekst = () => pagina.locator("#toasts").textContent();

/* ---------- start: wat artikelen en een leverancier ---------- */
const lev = await db.nieuweLeverancier({ naam: "Gamma Groothandel", email: "inkoop@gamma.test" });
const doos = (await db.nieuwArtikel({ sku:"SF-1001", naam:"Kartonnen doos", aantal:3, min:10,
  eenheid:"stuks", leverancierId: lev.id, inkoop: 1, verkoop: 2 }, "Jesse")).artikel;
const tape = (await db.nieuwArtikel({ sku:"SF-1002", naam:"Tape", aantal:50, min:5,
  eenheid:"rollen", inkoop: 0.5, verkoop: 1.5 }, "Jesse")).artikel;
await pagina.reload();
await pagina.waitForSelector("#dashStats .stat");

await test("bestellen met aantal, dan Ontvangen: deellevering houdt de tag, de rest haalt hem weg", async () => {
  await naar(pagina, "bestellijst");
  await pagina.click(`#tbodyBestel tr[data-artikel="${doos.id}"] button:has-text("Markeer als besteld")`);
  await pagina.waitForSelector("#ovBesteldTag.open");
  eis(Number(await pagina.inputValue("#btAantal")) > 0, "er staat een voorstel voor het aantal");
  await pagina.fill("#btAantal", "20");
  await pagina.click("#btOk");
  await pagina.waitForFunction(i => (db.artikelen.find(a => a.id === i).besteld || {}).aantal === 20, doos.id);
  eis(/nog 20 onderweg/.test(await pagina.locator(`#tbodyBestel tr[data-artikel="${doos.id}"]`).textContent()),
      "de bestellijst noemt wat er nog komt");

  await pagina.click(`#tbodyBestel tr[data-artikel="${doos.id}"] button:has-text("Ontvangen")`);
  await pagina.waitForSelector("#page-boeken.active");
  eis(await pagina.inputValue("#boekAantal") === "20", "het bestelde aantal staat klaar");
  eis(await pagina.locator('input[name="mtype"][value="in"]').isChecked(), "op Inboeken");
  await pagina.fill("#boekAantal", "15");
  await pagina.click("#btnBoek");
  await pagina.waitForFunction(() => /nog 5 onderweg/.test(document.querySelector("#toasts").textContent));
  await pagina.waitForFunction(i => (db.artikelen.find(a => a.id === i).besteld || {}).aantal === 5, doos.id);

  await naar(pagina, "bestellijst");
  await pagina.click(`#tbodyBestel tr[data-artikel="${doos.id}"] button:has-text("Ontvangen")`);
  eis(await pagina.inputValue("#boekAantal") === "5", "nu staat de rest klaar");
  await pagina.click("#btnBoek");
  await pagina.waitForFunction(i => !db.artikelen.find(a => a.id === i).besteld, doos.id);
  eis(/alles binnen/.test(await toastTekst()), "de melding zegt dat alles binnen is");
});

await test("de zoekbalk vindt ook leveranciers, klanten, facturen en bonnen", async () => {
  const klant = await db.nieuwBedrijf({ naam: "Bakkerij Zonneveld", email: "info@zonneveld.test" });
  await pagina.click("#navZoek");
  await pagina.fill("#navZoek", "gamma");
  await pagina.waitForSelector('#navZoekLijst .zk-kop:has-text("Leveranciers")');
  await pagina.click('#navZoekLijst .zk:has-text("Gamma Groothandel") >> nth=-1');
  await pagina.waitForSelector("#ovLeverancier.open");
  eis(await pagina.inputValue("#levNaam") === "Gamma Groothandel", "de leverancier gaat open");
  await pagina.click("#ovLeverancier [data-close]");

  await pagina.click("#navZoek");
  await pagina.fill("#navZoek", "zonnev");
  await pagina.waitForSelector('#navZoekLijst .zk-kop:has-text("Klanten")');
  await pagina.click('#navZoekLijst .zk:has-text("Bakkerij Zonneveld")');
  await pagina.waitForSelector("#ovBedrijf.open");
  await pagina.click("#ovBedrijf [data-close]");

  const bon = await db.nieuweVerkoop({ regels: [{ artikelId: tape.id, aantal: 1 }],
    betaalwijze: "pin", door: "Jesse" });
  const nr = (bon.verkoop || bon).nr;
  await pagina.click("#navZoek");
  await pagina.fill("#navZoek", "#" + nr);
  await pagina.waitForSelector('#navZoekLijst .zk-kop:has-text("Bonnen")');
  await pagina.click('#navZoekLijst .zk:has-text("Bon")');
  await pagina.waitForSelector("#ovBon.open");
  await pagina.click("#ovBon [data-close]");
  eis(klant.id, "klant aangemaakt");
});

await test("een boeker vindt via de zoekbalk geen klanten of bonnen", async () => {
  await db.voegGebruikerToe("Bram", "4321", "boeker");
  const p = await (await browser.newContext()).newPage();
  await p.goto(URL);
  await inloggen(p, "Bram", "4321");
  const r = await p.evaluate(async () => (await fetch("api/zoek?q=zonnev")).json());
  eis(r.klanten.length === 0 && r.bonnen.length === 0 && r.documenten.length === 0, "niets over geld");
  const l = await p.evaluate(async () => (await fetch("api/zoek?q=gamma")).json());
  eis(l.leveranciers.length === 1, "wel de leverancier");
  await p.close();
});

await test("meerdere artikelen tegelijk inboeken met één klik, en in één keer ongedaan maken", async () => {
  await naar(pagina, "boeken");
  await pagina.click('#boekModus label:has(input[value="pakbon"])');
  await pagina.waitForSelector("#pakbonVak:visible");
  eis(!(await pagina.locator("#btnBoek").isVisible()), "het gewone boekformulier is weg");
  const voorDoos = (await db.artikel(doos.id)).aantal;
  const voorTape = (await db.artikel(tape.id)).aantal;
  await pagina.click("#pbZoek");
  /* zoals een handscanner: code + Enter */
  await pagina.fill("#pbZoek", "SF-1002"); await pagina.keyboard.press("Enter");
  await pagina.fill("#pbZoek", "SF-1002"); await pagina.keyboard.press("Enter");
  await pagina.fill("#pbZoek", "karton");
  await pagina.click('#pbZoekLijst .zk:has-text("Kartonnen doos")');
  eis(await pagina.locator("#pbRegels tr").count() === 2, "twee regels");
  eis(await pagina.inputValue("#pbRegels tr >> nth=0 >> input") === "2", "twee keer gescand telt op");
  await pagina.fill("#pbRegels tr >> nth=1 >> input", "4");
  await pagina.locator("#pbRegels tr >> nth=1 >> input").dispatchEvent("change");
  await pagina.waitForTimeout(50);
  eis(/2 regels inboeken \(6 stuks\)/.test(await pagina.textContent("#btnPbBoek")), "de knop zegt wat er gebeurt: " + await pagina.textContent("#btnPbBoek"));
  await pagina.fill("#pbNotitie", "pakbon 4711");
  await pagina.click("#btnPbBoek");
  await pagina.waitForFunction(() => /2 regels ingeboekt/.test(document.querySelector("#toasts").textContent));
  const na = await pagina.evaluate(([d, t]) => [db.artikelen.find(a => a.id === d).aantal, db.artikelen.find(a => a.id === t).aantal], [doos.id, tape.id]);
  eis(na[0] === voorDoos + 4 && na[1] === voorTape + 2, "beide geboekt: " + na);
  eis(await pagina.locator("#pbRegels tr").count() === 0, "de lijst is weer leeg");

  await pagina.click('#toasts .toast:has-text("2 regels ingeboekt") .toast-actie');
  await pagina.waitForFunction(([d, t, vd, vt]) => db.artikelen.find(a => a.id === d).aantal === vd &&
    db.artikelen.find(a => a.id === t).aantal === vt, [doos.id, tape.id, voorDoos, voorTape]);
});

await test("uitboeken van meer dan er ligt: niets geboekt en de regel kleurt rood", async () => {
  await pagina.click('#pakbonVak label:has(input[value="uit"])');
  await pagina.click("#pbZoek");
  await pagina.fill("#pbZoek", "SF-1001"); await pagina.keyboard.press("Enter");
  await pagina.fill("#pbRegels tr >> nth=0 >> input", "9999");
  await pagina.locator("#pbRegels tr >> nth=0 >> input").dispatchEvent("change");
  await pagina.waitForTimeout(50);
  eis(await pagina.locator("#pbRegels tr.fout").count() === 1, "vooraf al rood");
  await pagina.click("#btnPbBoek");
  await pagina.waitForSelector("#pbErr.show");
  eis(/Regel 1/.test(await pagina.textContent("#pbErr")), "de fout noemt de regel");
  await pagina.click("#btnPbLeeg");
  await pagina.click('#boekModus label:has(input[value="een"])');
  eis(await pagina.locator("#btnBoek").isVisible(), "terug naar één artikel");
});

await test("Ongedaan maken in de melding draait een gewone boeking terug", async () => {
  await naar(pagina, "boeken");
  await kiesBoekArtikel(pagina, tape.id);
  await kiesType(pagina, "uit");
  await pagina.fill("#boekAantal", "3");
  const voor = await pagina.evaluate(i => db.artikelen.find(a => a.id === i).aantal, tape.id);
  await pagina.click("#btnBoek");
  await pagina.waitForFunction(([i, v]) => db.artikelen.find(a => a.id === i).aantal === v - 3, [tape.id, voor]);
  await pagina.click("#toasts .toast-actie >> nth=-1");
  await pagina.waitForFunction(([i, v]) => db.artikelen.find(a => a.id === i).aantal === v, [tape.id, voor]);
  await pagina.waitForFunction(() => /Ongedaan gemaakt/.test(document.querySelector("#toasts").textContent));
});

await test("het dashboard toont omzet, openstaande en te late facturen en bijna verlopen offertes", async () => {
  /* een factuur van vorige maand die nog openstaat, en een offerte die overmorgen verloopt */
  const klant = (await db.bedrijven())[0];
  const dag = n => { const d = new Date(); d.setDate(d.getDate() + n);
    return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`; };
  const f = await db.nieuwDocument({ soort:"factuur", bedrijfId: klant.id, datum: dag(-40),
    regels:[{ omschrijving:"Werk", aantal:1, prijs: 100, btw: 21 }] }, "Jesse");
  await db.maakDefinitief(f.id, "Jesse");
  const o = await db.nieuwDocument({ soort:"offerte", bedrijfId: klant.id,
    regels:[{ omschrijving:"Nieuwe pc", aantal:1, prijs: 900, btw: 21 }] }, "Jesse");
  await db.wijzigDocument(o.id, Object.assign({}, o, { vervaldatum: dag(2) }), "Jesse");
  await naar(pagina, "voorraad");
  await naar(pagina, "dashboard");
  await pagina.evaluate(() => haalDashGeld(true));
  await pagina.waitForSelector("#dashGeld:not([hidden]) .stat");
  const tekst = await pagina.textContent("#dashGeld");
  eis(/Omzet vandaag/.test(tekst) && /Openstaande facturen/.test(tekst), "de tegels staan er: " + tekst.replace(/\s+/g, " "));
  eis(/1 factuur over de vervaldatum/.test(tekst), "de te late factuur telt mee");
  const lijst = await pagina.textContent("#dashGeldLijst");
  eis(/Te laat betaald/.test(lijst) && /Offertes die binnen een week verlopen/.test(lijst), "en staan in de lijst eronder");
});

await test("een boeker ziet geen geldtegels en de server geeft ze hem ook niet", async () => {
  const p = await (await browser.newContext()).newPage();
  await p.goto(URL);
  await inloggen(p, "Bram", "4321");
  eis(await p.locator("#dashGeld").isHidden(), "verborgen");
  const st = await p.evaluate(async () => (await fetch("api/dashboard/geld")).status);
  eis(st === 403, "403, kreeg " + st);
  await p.close();
});

await test("? toont de sneltoetsen, B gaat naar boeken en N maakt een nieuw artikel", async () => {
  await naar(pagina, "dashboard");
  await pagina.locator("body").click({ position: { x: 900, y: 30 } });
  await pagina.keyboard.press("Shift+Slash");
  await pagina.waitForSelector("#ovSneltoetsen.open");
  eis(/Nieuw artikel/.test(await pagina.textContent("#sneltoetsLijst")), "het overzicht noemt Nieuw artikel");
  await pagina.keyboard.press("Escape");
  await pagina.waitForSelector("#ovSneltoetsen.open", { state: "detached" }).catch(() => {});
  await pagina.locator("body").click({ position: { x: 900, y: 30 } });
  await pagina.keyboard.press("b");
  await pagina.waitForSelector("#page-boeken.active");
  await pagina.locator("body").click({ position: { x: 900, y: 30 } });
  await pagina.keyboard.press("n");
  await pagina.waitForSelector("#ovArtikel.open");
  await pagina.click("#ovArtikel [data-close]");
});

await test("een snelle reeks toetsen (handscanner) start geen sneltoets", async () => {
  await naar(pagina, "dashboard");
  await pagina.locator("body").click({ position: { x: 900, y: 30 } });
  await pagina.keyboard.type("bnv12", { delay: 5 });
  await pagina.waitForTimeout(250);
  eis(await pagina.locator("#page-dashboard.active").count() === 1, "nog steeds op het dashboard");
  eis(!(await pagina.locator("#ovArtikel.open").count()), "geen artikelvenster");
});

await test("schermslot: na een minuut waarschuwing gaat het scherm terug naar de pincode", async () => {
  await db.zetInst(Object.assign({}, await db.inst(), { schermslotMinuten: 2 }));
  const ctx = await browser.newContext();
  await ctx.addInitScript(() => { try{ localStorage.setItem("stakkxSchermslotUit", "0"); }catch(e){} });
  const p = await ctx.newPage();
  await p.clock.install();
  await p.goto(URL);
  await inloggen(p, "Bram", "4321");
  await p.clock.fastForward(50 * 1000);
  eis(!(await p.locator("#ovSchermslot.open").count()), "na 50 seconden nog geen waarschuwing");
  await p.clock.fastForward(15 * 1000);
  await p.waitForSelector("#ovSchermslot.open");
  eis(/seconden/.test(await p.textContent("#slotTekst")), "de waarschuwing telt af");
  await p.click("#slotBlijf");
  await p.waitForSelector("#ovSchermslot.open", { state: "detached" }).catch(() => {});
  eis(!(await p.locator("#ovSchermslot.open").count()), "weg na Ik ben er nog");
  await p.clock.fastForward(125 * 1000);
  await p.waitForSelector("#inlogScherm:not([hidden])");
  eis(/vergrendeld/.test(await p.textContent("#inlogScherm")), "het pincodescherm zegt waarom");
  const st = await p.evaluate(async () => (await fetch("api/state")).status);
  eis(st === 401, "en de sessie is echt dicht, kreeg " + st);
  await ctx.close();
  await db.zetInst(Object.assign({}, await db.inst(), { schermslotMinuten: 10 }));
});

await test("telronde: blind tellen, verschillen tonen en afronden boekt een correctie", async () => {
  const k = (await db.nieuwArtikel({ sku:"TL-1", naam:"Kabelbinder", aantal:40, min:0, magazijn:"Q", stelling:"1" }, "Jesse")).artikel;
  await db.nieuwArtikel({ sku:"TL-2", naam:"Schroevendraaier", aantal:7, min:0, magazijn:"Q", stelling:"1" }, "Jesse");
  await pagina.reload(); await pagina.waitForSelector("#dashStats .stat");
  await naar(pagina, "telrondes");
  await pagina.click("#btnNieuweTelronde");
  await pagina.waitForSelector("#ovTelNieuw.open");
  await pagina.selectOption("#tnMag", "Q");
  eis(/2 artikelen om te tellen/.test(await pagina.textContent("#tnInfo")), "teller zegt hoeveel");
  await pagina.click("#tnOk");
  await pagina.waitForSelector("#telDetail:not([hidden]) #tbodyTelRegels tr[data-art]");
  eis(!(await pagina.locator(".tel-tabel.met-verschil").count()), "standaard blind");
  await pagina.fill(`#tbodyTelRegels tr[data-art="${k.id}"] .tel-in`, "37");
  await pagina.press(`#tbodyTelRegels tr[data-art="${k.id}"] .tel-in`, "Enter");
  await pagina.waitForFunction(() => /1 van 2 geteld/.test(document.querySelector("#telInfo").textContent));
  await pagina.check("#telToonVerschil");
  await pagina.waitForSelector(".tel-tabel.met-verschil");
  eis(/-3/.test(await pagina.textContent(`#tbodyTelRegels tr[data-art="${k.id}"]`)), "verschil −3 zichtbaar");
  await pagina.click("#btnTelAfronden");
  await pagina.waitForSelector("#ovConfirm.open");
  eis(/niet geteld/.test(await pagina.textContent("#cfLet")), "waarschuwt voor het niet getelde artikel");
  await pagina.click("#cfOk");
  await pagina.waitForFunction(() => /1 correctie geboekt/.test(document.querySelector("#toasts").textContent));
  eis((await db.artikel(k.id)).aantal === 37, "voorraad gecorrigeerd");
});

await test("een boeker telt blind mee en ziet geen afrondknop", async () => {
  const t = (await db.telrondes())[0];
  await db.annuleerTelronde(t.id, "Jesse").catch(() => {});
  const r = await db.nieuweTelronde({ magazijn: "Q" }, "Jesse");
  const p = await (await browser.newContext()).newPage();
  await p.goto(URL); await inloggen(p, "Bram", "4321");
  await p.click('.nav-btn[data-page="telrondes"]');
  await p.click(`#tbodyTel tr[data-tel="${r.id}"]`);
  await p.waitForSelector("#tbodyTelRegels .tel-in");
  eis(await p.locator("#telBeheer").isHidden() && await p.locator("#telVerschilVak").isHidden(), "geen beheerknoppen");
  const j = await p.evaluate(async id => (await fetch("api/telrondes/" + id)).json(), r.id);
  eis(j.telronde.regels.every(x => x.verwacht === undefined), "de server geeft geen verwacht aantal");
  await p.close();
  await db.annuleerTelronde(r.id, "Jesse");
});

await test("inkooporder vanaf de bestellijst: versturen, deels ontvangen en klaar", async () => {
  const lev = (await db.leveranciers()).find(l => l.naam === "Gamma Groothandel");
  const a = (await db.nieuwArtikel({ sku:"IK-1", naam:"Pallet folie", aantal:0, min:5, bestelaantal: 12,
    eenheid:"rollen", leverancierId: lev.id, inkoop: 4 }, "Jesse")).artikel;
  await pagina.reload(); await pagina.waitForSelector("#dashStats .stat");
  await naar(pagina, "bestellijst");
  await pagina.click(`#tbodyBestel .bestelinkoop[data-id="${lev.id}"]`);
  await pagina.waitForSelector("#ovInkoop.open");
  eis(await pagina.locator(`#inkRegels tr`).count() >= 1, "regels van de leverancier staan erop");
  await pagina.click('#inkKnoppen [data-ink-actie="versturen"]');
  await pagina.waitForFunction(() => /staat op besteld/.test(document.querySelector("#toasts").textContent));
  eis((await db.artikel(a.id)).besteld, "Besteld-tag gezet");
  const regel = (await db.inkooporders())[0].regels.find(r => r.artikelId === a.id);
  await pagina.click('#inkKnoppen [data-ink-actie="ontvang"]');
  const rij = pagina.locator("#inkRegels tr").filter({ hasText: "Pallet folie" });
  await rij.locator(".ink-nu-in").fill("5");
  await rij.locator(".ink-nu-in").dispatchEvent("change");
  /* de andere regels nu niet ontvangen */
  for(const x of await pagina.locator("#inkRegels tr").filter({ hasNotText: "Pallet folie" }).all()){
    const inp = x.locator(".ink-nu-in");
    if(await inp.isEnabled()){ await inp.fill("0"); await inp.dispatchEvent("change"); }
  }
  await pagina.click('#inkKnoppen [data-ink-actie="ontvangOk"]');
  await pagina.waitForFunction(() => /ingeboekt, nog/.test(document.querySelector("#toasts").textContent));
  eis((await db.artikel(a.id)).aantal === 5, "5 ingeboekt");
  eis((await db.artikel(a.id)).besteld.aantal === regel.aantal - 5, "tag houdt de rest vast");
  await pagina.click("#ovInkoop [data-close]");
  await naar(pagina, "inkoop");
  eis(/Deels binnen/.test(await pagina.textContent("#tbodyInkoop")), "status in de lijst");
});

await test("kassa: serienummers vragen en een reservering waarschuwt de beheerder", async () => {
  const mb = (await db.nieuwArtikel({ sku:"SN-1", naam:"Moederbord X", aantal:2, min:0, verkoop: 100,
    serienummerVerplicht: true }, "Jesse")).artikel;
  const klant = (await db.bedrijven())[0];
  const o = await db.nieuwDocument({ soort:"offerte", bedrijfId: klant.id,
    regels:[{ artikelId: mb.id, aantal: 1, prijs: 100, btw: 21 }] }, "Jesse");
  await db.zetOfferteStatus(o.id, "geaccepteerd");
  await pagina.reload(); await pagina.waitForSelector("#dashStats .stat");
  await naar(pagina, "kassa");
  await pagina.evaluate(id => { bon = [{ artikelId: id, aantal: 2 }]; tekenKassa(); }, mb.id);
  await pagina.click("#btnKasAfrekenen");
  await pagina.waitForSelector("#ovAfrekenen.open");
  await pagina.click('label:has(input[name="betaalwijze"][value="pin"])');
  await pagina.click("#btnAfBevestig");
  await pagina.waitForSelector("#ovSerie.open");
  await pagina.fill("#ovSerie .serie-in", "AAA-1");
  await pagina.click("#serieOk");
  eis(/2 nodig, 1 ingevuld/.test(await pagina.textContent("#serieErr")), "telt na");
  await pagina.fill("#ovSerie .serie-in", "AAA-1\nAAA-2");
  await pagina.click("#serieOk");
  await pagina.waitForSelector("#ovConfirm.open");
  eis(/offerte/.test(await pagina.textContent("#cfTekst")), "de reservering wordt genoemd");
  await pagina.click("#cfOk");
  await pagina.waitForFunction(id => db.artikelen.find(a => a.id === id).aantal === 0, mb.id);
  const log = await db.logboek({ actie: "reservering" });
  eis(log.regels.length === 1, "doorzetten staat in het logboek");
  const z = await db.zoekOveral("aaa-2");
  eis(z.bonnen.length === 1, "de bon is te vinden op serienummer");
});

await test("rapporten en logboek zijn te openen en tonen gegevens", async () => {
  await naar(pagina, "rapporten");
  await pagina.selectOption("#rapPeriode", "jaar");
  await pagina.waitForFunction(() => document.querySelectorAll("#rapArtikel tr.klikbaar").length > 0);
  eis(/Marge/.test(await pagina.textContent("#rapTotalen")), "totalen");
  await pagina.evaluate(() => naarInstellingen("logboek"));
  await pagina.waitForFunction(() => document.querySelectorAll("#tbodyLog tr").length > 1);
  eis(/Reservering/.test(await pagina.textContent("#tbodyLog")), "het logboek toont de reservering");
});

await test("factuur toont een QR-betaalcode als hij openstaat en er een IBAN is", async () => {
  await db.zetInst(Object.assign({}, await db.inst(), { bedrijfIban: "NL91ABNA0417164300" }));
  const klant = (await db.bedrijven())[0];
  const f = await db.nieuwDocument({ soort:"factuur", bedrijfId: klant.id,
    regels:[{ omschrijving:"Montage", aantal:1, prijs: 50, btw: 21 }] }, "Jesse");
  await db.maakDefinitief(f.id, "Jesse");
  await pagina.reload(); await pagina.waitForSelector("#dashStats .stat");
  await naar(pagina, "facturen");
  await pagina.waitForFunction(() => !!window.ZXing, null, { timeout: 10000 });
  const svg = await pagina.evaluate(id => { const d = docLijst.find(x => x.id === id); return d ? docHtml(d) : ""; }, f.id);
  eis(/class="d-qr"/.test(svg) && /<svg/.test(svg), "QR in het A4-blad");
  const tekst = await pagina.evaluate(id => epcTekst(docLijst.find(x => x.id === id)), f.id);
  eis(tekst.startsWith("BCD\n002\n1\nSCT") && /EUR60\.50/.test(tekst), "EPC-inhoud: " + JSON.stringify(tekst));
});

await test("meerdere foto's: toevoegen in het detailvenster", async () => {
  await naar(pagina, "voorraad");
  await pagina.evaluate(id => openDetail(id), tape.id);
  await pagina.waitForSelector("#ovDetail.open .dt-mini.plus");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  await pagina.setInputFiles("#ovDetail .dt-mini.plus input", { name: "a.png", mimeType: "image/png", buffer: png });
  await pagina.waitForSelector("#ovDetail .dt-mini img");
  eis((await db.artikel(tape.id)).fotos.length === 1, "opgeslagen");
  await pagina.click("#ovDetail [data-close]");
});

/* @@TESTS@@ */

await test("er zijn geen javascriptfouten opgetreden", () => {
  const echt = consoleFouten.filter(t => !/Failed to load resource|net::ERR|weg/.test(t));
  eis(echt.length === 0, "fouten in de browser:\n     " + echt.join("\n     "));
});

console.log(`\nNieuw in 1.2.0 (browser): ${goed} geslaagd, ${fout} mislukt`);
fouten.forEach(([n, e]) => console.log(`  ✗ ${n}\n     ${e.message}`));

await browser.close();
s.close();
await db.sluit();
fs.rmSync(map, { recursive:true, force:true });
process.exit(fout ? 1 : 0);
