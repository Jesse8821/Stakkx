/* Tests met een echte browser: klikken zoals een gebruiker dat doet,
   inclusief twee computers tegelijk. */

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
const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-ui-"));
process.env.STAKKX_DATA = map;
process.removeAllListeners("warning");

const server = require("../server.js");
const db = require("../db.js");

/* Hoeveel instellingenpagina's een beheerder als tegel ziet. */
const INST_TEGELS = 12;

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

const toastTekst = () => pagina.locator("#toasts .toast").last().textContent();

await test("de app laadt zonder fouten en is verbonden", async () => {
  eis(await pagina.locator("#verbTekst").textContent() === "Verbonden", "verbindingslampje staat op verbonden");
  eis(!(await pagina.locator(".startfout").count()), "geen startfout");
});

await test("de eerste beheerder is ingelogd en ziet de instellingen", async () => {
  eis((await pagina.locator("#wieNaam").textContent()) === "Jesse", "naam staat in de zijbalk");
  eis((await pagina.locator("#wieRol").textContent()) === "beheerder", "en de rol erbij");
  await pagina.click("#btnProfiel");
  eis(await pagina.locator("#page-instellingen.active").count() === 1, "de profielknop opent de instellingen");
  eis(await pagina.locator('.inst-sectie[data-inst="account"].on').count() === 1, "en wel op Mijn account");
  eis(await pagina.locator('.inst-btn[data-inst="database"]').isVisible(), "een beheerder ziet Database");
  await pagina.click("#btnInstTerug");
  await pagina.click("#btnInstellingen");
  eis(await pagina.locator('.inst-sectie[data-inst="overzicht"].on').count() === 1, "het tandwiel opent het overzicht");
  eis(await pagina.locator("#instOverzicht .inst-tegel").count() === INST_TEGELS, "met een tegel voor elke pagina");
});

await test("een medewerker toevoegen met pincode en rol", async () => {
  await naarInst(pagina, "gebruikers");
  await pagina.fill("#nieuwGebruiker", "Anna");
  await pagina.fill("#nieuwPincode", "5678");
  await pagina.selectOption("#nieuwRol", "medewerker");
  await pagina.click("#btnAddUser");
  await pagina.waitForSelector("#userLijst table");
  eis((await pagina.locator("#userLijst").textContent()).includes("Anna"), "Anna staat in de lijst");
});

await test("een verkeerde pincode komt er niet in", async () => {
  const p = await (await browser.newContext()).newPage();
  await p.goto(URL);
  await p.waitForSelector("#inlogScherm:not([hidden])");
  await p.click('.naamknop[data-naam="Anna"]');
  for(const c of "9999") await p.click(`.pin-pad [data-cijfer="${c}"]`);
  await p.click("#pinOk");
  await p.waitForSelector("#inlogErr.show");
  eis((await p.locator("#inlogErr").textContent()).includes("klopt niet"), "duidelijke melding");
  await p.close();
});

await test("een medewerker ziet alleen zijn eigen instellingen", async () => {
  const p = await (await browser.newContext()).newPage();
  await p.goto(URL);
  await inloggen(p, "Anna", "5678");
  await p.click("#btnProfiel");
  eis(await p.locator('.inst-btn[data-inst="account"]').isVisible(), "wel Mijn account");
  eis(!(await p.locator('.inst-btn[data-inst="database"]').isVisible()), "geen Database");
  eis(!(await p.locator('.inst-btn[data-inst="gebruikers"]').isVisible()), "geen Gebruikers");
  eis(!(await p.locator('.nav-kop[data-kop="bedrijf"]').isVisible()), "en dus ook geen kopje Bedrijf");
  eis((await p.locator("#wieRol").textContent()) === "medewerker", "rol klopt");
  /* En ook langs de knoppen om is er niets te halen: de server weigert het. */
  const status = await p.evaluate(async () => {
    const r = await fetch("api/wissen", { method:"POST",
      headers:{ "Content-Type":"application/json" }, body: JSON.stringify({ wat:"alles" }) });
    return r.status;
  });
  eis(status === 403, "de server weigert wissen door een medewerker, kreeg " + status);
  await p.close();
});

await test("artikel aanmaken met beginvoorraad", async () => {
  await naar(pagina, "voorraad");
  await pagina.click("#btnNieuw");
  await pagina.waitForSelector("#ovArtikel.open");
  await pagina.fill("#artNaam", "Kartonnen doos 40x30");
  await pagina.fill("#artAantal", "100");
  await pagina.fill("#artMin", "20");
  await pagina.fill("#artInkoop", "0.85");
  await pagina.fill("#artVerkoop", "1.95");
  await pagina.click("#btnArtOpslaan");
  await pagina.waitForSelector("#ovArtikel.open", { state:"detached" }).catch(() => {});
  await pagina.waitForFunction(() => document.querySelectorAll("#tbodyVoorraad tr").length === 1);
  const rij = await pagina.locator("#tbodyVoorraad tr").first().textContent();
  eis(rij.includes("Kartonnen doos"), "staat in de voorraadtabel");
  eis(rij.includes("100"), "aantal klopt");
  eis((await pagina.locator("#voorraadSub").textContent()).includes("voorraadwaarde"), "voorraadwaarde berekend");
});

await test("een artikel kan een vrije notitie krijgen, zichtbaar en doorzoekbaar", async () => {
  await naar(pagina, "voorraad");
  /* bij het bestaande artikel een notitie zetten */
  const id = await pagina.evaluate(() => db.artikelen[0].id);
  await pagina.evaluate(i => openArtikel(i), id);
  await pagina.waitForSelector("#ovArtikel.open");
  await pagina.fill("#artNotitie", "Alleen per pallet bestellen.\nVervanger: SF-9999.");
  await pagina.click("#btnArtOpslaan");
  await pagina.waitForSelector("#ovArtikel.open", { state:"detached" }).catch(() => {});
  await pagina.waitForFunction(() => (db.artikelen[0].notitie || "").includes("pallet"));

  /* staat hij in het vergrote scherm? */
  await pagina.evaluate(i => openDetail(i), id);
  await pagina.waitForSelector("#ovDetail.open");
  const tekst = await pagina.locator("#ovDetail").textContent();
  eis(/Notities/.test(tekst) && /Alleen per pallet bestellen/.test(tekst),
      "de notitie staat in het artikeldetail");
  await pagina.click('#ovDetail [data-close]');

  /* en kun je erop zoeken? */
  await pagina.click("#zoek");
  await pagina.fill("#zoek", "pallet");
  await pagina.waitForFunction(() => document.querySelectorAll("#tbodyVoorraad tr").length === 1);
  eis((await pagina.locator("#tbodyVoorraad").textContent()).includes("Kartonnen doos"),
      "zoeken op een woord uit de notitie vindt het artikel");
  await pagina.fill("#zoek", "");

  /* weer weghalen laat het blok verdwijnen */
  await pagina.evaluate(i => openArtikel(i), id);
  await pagina.waitForSelector("#ovArtikel.open");
  await pagina.fill("#artNotitie", "");
  await pagina.click("#btnArtOpslaan");
  await pagina.waitForFunction(() => !db.artikelen[0].notitie);
  await pagina.evaluate(i => openDetail(i), id);
  await pagina.waitForSelector("#ovDetail.open");
  eis(!/Notities/.test(await pagina.locator("#ovDetail").textContent()),
      "zonder notitie staat het blok er niet");
  await pagina.click('#ovDetail [data-close]');
});

await test("het artikelnummer komt van de server", async () => {
  await pagina.click("#btnNieuw");
  await pagina.waitForSelector("#ovArtikel.open");
  await pagina.waitForFunction(() => document.querySelector("#artSku").value === "SF-1002");
  await pagina.click('#ovArtikel [data-close]');
});

await test("boeken past de voorraad aan en logt de mutatie", async () => {
  await naar(pagina, "boeken");
  await kiesBoekArtikel(pagina, { index: 1 });
  await kiesType(pagina, "uit");
  await pagina.fill("#boekAantal", "30");
  await pagina.click("#btnBoek");
  await pagina.waitForFunction(() => /nieuwe voorraad 70/.test(document.querySelector("#toasts").textContent||""));
  await naar(pagina, "historie");
  const hist = await pagina.locator("#tbodyHist").textContent();
  eis(hist.includes("Uit"), "mutatie staat in de historie");
  eis(hist.includes("Jesse"), "op naam van Jesse");
});

await test("de snelkoppelingen op het boekscherm kiezen een artikel in één klik", async () => {
  await naar(pagina, "boeken");
  await pagina.waitForSelector("#boekSnelVak:not([style*='display: none'])");
  const chips = await pagina.locator("#boekSnel .snelchip").count();
  eis(chips >= 1 && chips <= 8, "er staan tussen de 1 en 8 snelkoppelingen, kreeg " + chips);
  const eerste = pagina.locator("#boekSnel .snelchip").first();
  eis((await eerste.textContent()).includes("Kartonnen doos"),
      "het laatst geboekte artikel staat vooraan: " + (await eerste.textContent()));

  /* eerst het artikel loslaten, zodat de klik ook echt iets doet */
  await kiesBoekArtikel(pagina, "");
  await eerste.click();
  await pagina.waitForFunction(() => document.querySelector("#boekArtikel").value !== "");
  eis(await pagina.locator("#boekSnel .snelchip.gekozen").count() === 1,
      "de aangeklikte snelkoppeling licht op");
  eis((await pagina.locator("#boekPreview").textContent()).includes("Kartonnen doos"),
      "de voorbeeldregel toont het gekozen artikel");
  eis(await pagina.evaluate(() => document.activeElement.id === "boekAantal"),
      "de cursor staat meteen in het aantalveld");

  /* een zoekterm mag de snelkoppeling niet blokkeren */
  await pagina.click("#boekZoek");
  await pagina.fill("#boekZoek", "bestaatniet");
  await eerste.click();
  await pagina.waitForFunction(() => document.querySelector("#boekArtikel").value !== "");
  eis((await pagina.locator("#boekZoek").inputValue()) === "",
      "het zoekfilter wordt opgeheven, anders is het artikel niet kiesbaar");
});

await test("meer uitboeken dan er ligt wordt geweigerd", async () => {
  await naar(pagina, "boeken");
  await kiesBoekArtikel(pagina, { index: 1 });
  await kiesType(pagina, "uit");
  await pagina.fill("#boekAantal", "9999");
  await pagina.click("#btnBoek");
  await pagina.waitForSelector("#boekAantal.fout");
  eis((await pagina.locator("#page-boeken .veldfout").first().textContent()).includes("liggen maar"),
      "duidelijke uitleg bij het aantalveld");
});

/* ---- tweede computer ---- */
const pc2 = await browser.newContext();
const pagina2 = await pc2.newPage();
pagina2.setDefaultTimeout(8000);
pagina2.on("pageerror", e => consoleFouten.push("pc2: " + e));
globalThis.pagina2 = pagina2;
await pagina2.goto(URL);
await inloggen(pagina2, "Jesse", "1234");
await pagina2.waitForSelector("#dashStats .stat");

await test("de tweede computer ziet dezelfde voorraad", async () => {
  await naar(pagina2, "voorraad");
  const rij = await pagina2.locator("#tbodyVoorraad tr").first().textContent();
  eis(rij.includes("Kartonnen doos"), "zelfde artikel");
  eis(rij.includes("70"), "zelfde aantal, kreeg: " + rij.replace(/\s+/g," "));
});

await test("een boeking op pc 1 verschijnt vanzelf op pc 2", async () => {
  await naar(pagina, "boeken");
  await kiesBoekArtikel(pagina, { index: 1 });
  await kiesType(pagina, "in");
  await pagina.fill("#boekAantal", "5");
  await pagina.click("#btnBoek");
  await pagina2.waitForFunction(
    () => (document.querySelector("#tbodyVoorraad")?.textContent || "").includes("75"),
    null, { timeout: 8000 });
});

await test("twee mensen tegelijk boeken: geen enkele boeking gaat verloren", async () => {
  /* pc 2 leest 75, pc 1 boekt 10 af, daarna boekt pc 2 er 10 bij vanaf zijn
     eigen (oude) scherm. In de losse-bestandsversie zou pc 2 de 65 van pc 1
     overschrijven. Nu rekent de server, dus komt er 75 uit. */
  const id = await pagina.evaluate(() => db.artikelen[0].id);
  await Promise.all([
    pagina.evaluate(async (id) => {
      await api("api/boekingen", { method:"POST", body:{ artikelId:id, type:"uit", aantal:10, door:"Jesse" } });
    }, id),
    pagina2.evaluate(async (id) => {
      await api("api/boekingen", { method:"POST", body:{ artikelId:id, type:"in", aantal:10, door:"Anna" } });
    }, id)
  ]);
  await pagina.waitForFunction(() => db.artikelen[0].aantal === 75, null, { timeout: 8000 });
  /* Rechtstreeks in de database kijken: dat is de echte stand, los van wat
     welk scherm dan ook laat zien. */
  const opServer = await db.artikelen();
  eis(opServer[0].aantal === 75, "server staat op 75, kreeg " + opServer[0].aantal);
});

await test("een boeking staat op naam van wie er is ingelogd", async () => {
  /* Anna logt in op haar eigen computer en boekt; in de historie komt haar
     naam te staan, niet die van Jesse. De naam komt van de server. */
  const pAnna = await (await browser.newContext()).newPage();
  await pAnna.goto(URL);
  await inloggen(pAnna, "Anna", "5678");
  const id = await pAnna.evaluate(() => db.artikelen[0].id);
  await pAnna.evaluate(async (id) => {
    await api("api/boekingen", { method:"POST", body:{ artikelId:id, type:"in", aantal:1, door:"Jesse" } });
  }, id);
  await pagina.waitForFunction(() =>
    (db.mutaties[0] || {}).door === "Anna", null, { timeout: 8000 });
  eis(await pagina.evaluate(() => db.mutaties[0].door) === "Anna",
      "de laatste mutatie staat op naam van Anna");
  await pAnna.close();
});

await test("besteld-tag zetten werkt op beide computers", async () => {
  await naar(pagina, "boeken");
  await kiesBoekArtikel(pagina, { index: 1 });
  await kiesType(pagina, "correctie");
  await pagina.fill("#boekAantal", "2");
  await pagina.click("#btnBoek");
  await pagina.waitForFunction(() => db.artikelen[0].aantal === 2);
  await naar(pagina, "bestellijst");
  await pagina.click("#tbodyBestel .btn.primary");
  await pagina.waitForSelector("#ovBesteldTag.open");
  await pagina.fill("#btNotitie", "besteld bij Verpakking BV");
  await pagina.click("#btOk");
  await pagina.waitForFunction(() => !!db.artikelen[0].besteld);
  await pagina2.waitForFunction(() => !!db.artikelen[0].besteld, null, { timeout: 8000 });
});

await test("detailscherm toont de mutaties van het artikel", async () => {
  await naar(pagina, "voorraad");
  await pagina.click("#tbodyVoorraad tr");
  await pagina.waitForSelector("#ovDetail.open");
  const t = await pagina.locator("#dtBody").textContent();
  eis(t.includes("Mutaties van dit artikel"), "kopje aanwezig");
  eis(/Mutaties van dit artikel \(\d+\)/.test(t), "met een aantal: " + (t.match(/Mutaties[^<]*/)||[])[0]);
  eis(t.includes("Besteld"), "besteld-tag zichtbaar");
  await pagina.click('#ovDetail [data-close]');
});

await test("+1 knop in het detailscherm boekt en werkt het scherm bij", async () => {
  await pagina.click("#tbodyVoorraad tr");
  await pagina.waitForSelector("#ovDetail.open");
  const voor = await pagina.evaluate(() => db.artikelen[0].aantal);
  await pagina.click('#ovDetail button[title="Eén erbij"]');
  await pagina.waitForFunction(v => db.artikelen[0].aantal === v + 1, voor);
  await pagina.click('#ovDetail [data-close]');
});

await test("instellingen gelden voor iedereen", async () => {
  await naarInst(pagina, "bedrijf");
  /* instellingen slaan zichzelf op; een opslaanknop is er niet meer */
  await pagina.fill("#setBedrijf", "Magazijn Jansen");
  await pagina.waitForFunction(() => document.querySelector("#merkNaam").textContent === "Magazijn Jansen");
  await pagina2.waitForFunction(
    () => document.querySelector("#merkNaam").textContent === "Magazijn Jansen",
    null, { timeout: 8000 });
});

await test("een mutatie terugdraaien in plaats van weggooien", async () => {
  await naar(pagina, "boeken");
  await kiesBoekArtikel(pagina, { index: 1 });
  await kiesType(pagina, "in");
  await pagina.fill("#boekAantal", "7");
  const eerst = await pagina.evaluate(() => db.artikelen[0].aantal);
  await pagina.click("#btnBoek");
  /* wachten tot de boeking echt verwerkt is, anders lezen we de oude stand */
  await pagina.waitForFunction(v => db.artikelen[0].aantal === v + 7, eerst, { timeout: 8000 });
  const voor = eerst + 7;
  await naar(pagina, "historie");
  await pagina.click("#tbodyHist tr:first-child .td-knop");
  await pagina.waitForSelector("#ovTerugdraai.open");
  await pagina.fill("#tdNotitie", "verkeerd geteld");
  await pagina.click("#tdOk");
  await pagina.waitForSelector("#ovTerugdraai.open", { state:"detached" }).catch(() => {});
  await pagina.waitForFunction(v => db.artikelen[0].aantal === v - 7, voor, { timeout: 10000 });
  const hist = await pagina.locator("#tbodyHist").textContent();
  eis(hist.includes("teruggedraaid"), "de oude regel is gemarkeerd als teruggedraaid");
  eis(hist.includes("Terugdraaiing van mutatie #"), "de tegenboeking verwijst naar het nummer");
  eis(hist.includes("verkeerd geteld"), "de reden staat erbij");
  const uit = await pagina.locator("#tbodyHist tr:nth-child(2) .td-knop").isDisabled();
  eis(uit, "de knop van de teruggedraaide regel is uitgeschakeld");
});

await test("archiveren haalt het artikel uit de lijst, terugzetten brengt het terug", async () => {
  await naar(pagina, "voorraad");
  await pagina.click("#tbodyVoorraad tr");
  await pagina.waitForSelector("#ovDetail.open");
  await pagina.click("#dtArchief");
  await pagina.waitForSelector("#ovConfirm.open");
  await pagina.click("#cfOk");
  await pagina.waitForFunction(() => (document.querySelector("#tbodyVoorraad").textContent||"").includes("gearchiveerd"),
    null, { timeout: 8000 });
  eis((await pagina.locator("#tbodyVoorraad").textContent()).includes("Toon gearchiveerd"),
      "de lege tabel legt uit waar het artikel gebleven is");
  eis(await pagina.evaluate(() => db.artikelen.length === 1 && db.artikelen[0].gearchiveerd),
      "het artikel bestaat nog, maar is gearchiveerd");
  const hist = await pagina.evaluate(() => db.mutatiesTotaal);
  eis(hist > 0, "de historie staat er nog: " + hist);

  await pagina.check("#toonArchief");
  await pagina.waitForFunction(() => document.querySelectorAll("#tbodyVoorraad tr.gearchiveerd").length === 1);
  await pagina.click("#tbodyVoorraad tr");
  await pagina.waitForSelector("#ovDetail.open");
  eis((await pagina.locator("#dtArchief").textContent()) === "Weer activeren", "de knop heet nu Weer activeren");
  await pagina.click("#dtArchief");
  await pagina.waitForSelector("#ovConfirm.open");
  await pagina.click("#cfOk");
  await pagina.waitForFunction(() => db.artikelen[0] && !db.artikelen[0].gearchiveerd, null, { timeout: 8000 });
  await pagina.uncheck("#toonArchief");
});

await test("een artikel met historie kan niet zomaar verwijderd worden", async () => {
  await naar(pagina, "voorraad");
  await pagina.click("#tbodyVoorraad tr");
  await pagina.waitForSelector("#ovDetail.open");
  eis(!(await pagina.locator("#dtWeg").isVisible()),
      "de knop Definitief verwijderen is er niet bij een artikel met mutaties");
  await pagina.click('#ovDetail [data-close]');
  /* En ook rechtstreeks lukt het niet. */
  const status = await pagina.evaluate(async () => {
    const id = db.artikelen[0].id;
    const r = await fetch("api/artikelen/" + id, { method:"DELETE" });
    return r.status;
  });
  eis(status === 409, "de server weigert het, kreeg " + status);
});

await test("de historie telt gewoon door", async () => {
  await naar(pagina, "historie");
  eis((await pagina.locator("#histSub").textContent()).match(/\d+ van \d+ mutaties/), "historie telt door");
});

await test("gegevens overleven een herstart van de browser", async () => {
  const pagina3 = await (await browser.newContext()).newPage();
  await pagina3.goto(URL);
  await inloggen(pagina3, "Jesse", "1234");
  eis(await pagina3.locator("#merkNaam").textContent() === "Magazijn Jansen", "instellingen bewaard");
  const n = await pagina3.evaluate(() => db.mutatiesTotaal);
  eis(n > 5, "historie bewaard: " + n);
  await pagina3.close();
});

await test("html in een artikelnaam wordt als tekst getoond, niet uitgevoerd", async () => {
  /* Iemand die < en > in een naam zet (of dat expres probeert) mag het scherm
     niet kunnen kapen. Alles wat in beeld komt moet tekst blijven. */
  await pagina.evaluate(() => { window.__gehackt = false; });
  const gemeen = `<img src=x onerror="window.__gehackt=true"> & "aanhalingstekens" 'los'`;
  await pagina.evaluate(async naam => {
    await api("api/artikelen", { method:"POST", body:{ sku:"XSS-1", naam, aantal:3, notitie:naam } });
  }, gemeen);
  await pagina.evaluate(() => synchroniseer());
  await naar(pagina, "voorraad");
  await pagina.waitForFunction(() => (document.querySelector("#tbodyVoorraad").textContent||"").includes("aanhalingstekens"));
  await pagina.waitForTimeout(400);
  eis(await pagina.evaluate(() => window.__gehackt === false), "er is geen code uitgevoerd");
  eis(await pagina.evaluate(() => document.querySelectorAll('#tbodyVoorraad img[src="x"]').length === 0),
      "de nep-afbeelding is niet in het scherm gezet");
  const tekst = await pagina.locator("#tbodyVoorraad").textContent();
  eis(tekst.includes("<img src=x"), "de naam staat er gewoon als tekst: " + tekst.slice(0, 80));
  await naar(pagina, "historie");
  await pagina.waitForTimeout(300);
  eis(await pagina.evaluate(() => window.__gehackt === false), "ook in de historie niet");
});

await test("de server weigert onzinnige aantallen en prijzen", async () => {
  const proef = async body => await pagina.evaluate(async b => {
    const r = await fetch("api/artikelen", { method:"POST",
      headers:{ "Content-Type":"application/json" }, body: JSON.stringify(b) });
    return { status: r.status, d: await r.json() };
  }, body);
  let r = await proef({ sku:"VAL-1", naam:"Test", aantal:-5 });
  eis(r.status === 400 && /negatief/.test(r.d.fout), "negatief aantal: " + JSON.stringify(r.d));
  eis(r.d.veld === "aantal", "met de veldnaam erbij: " + r.d.veld);
  r = await proef({ sku:"VAL-2", naam:"Test", aantal:2.5 });
  eis(r.status === 400 && /heel getal/.test(r.d.fout), "half stuk: " + JSON.stringify(r.d));
  r = await proef({ sku:"VAL-3", naam:"Test", inkoop:"-3" });
  eis(r.status === 400 && r.d.veld === "inkoop", "negatieve prijs: " + JSON.stringify(r.d));
  r = await proef({ sku:"", naam:"Zonder sku" });
  eis(r.status === 400 && r.d.veld === "sku", "lege sku: " + JSON.stringify(r.d));
  r = await proef({ sku:"XSS-1", naam:"Dubbel" });
  eis(r.status === 409 && r.d.veld === "sku", "dubbele sku: " + JSON.stringify(r.d));
});

await test("een geweigerde invoer verschijnt onder het juiste vak", async () => {
  await naar(pagina, "voorraad");
  await pagina.click("#btnNieuw");
  await pagina.waitForSelector("#ovArtikel.open");
  await pagina.fill("#artNaam", "Foutentest");
  await pagina.fill("#artAantal", "-4");
  await pagina.click("#btnArtOpslaan");
  await pagina.waitForSelector("#artAantal.fout");
  const melding = await pagina.locator("#ovArtikel .veldfout").first().textContent();
  eis(/negatief/.test(melding), "melding bij het vak: " + melding);
  await pagina.fill("#artAantal", "4");
  eis(!(await pagina.locator("#artAantal.fout").count()), "de melding verdwijnt zodra je het aanpast");
  await pagina.click('#ovArtikel [data-close]');
});

await test("de zoekbalk in de zijbalk werkt overal, ook met een sneltoets", async () => {
  await naar(pagina, "dashboard");
  await pagina.keyboard.press("Control+k");
  eis(await pagina.evaluate(() => document.activeElement.id === "navZoek"), "Ctrl+K zet de cursor in de zoekbalk");
  await pagina.keyboard.type("XSS");
  await pagina.waitForSelector("#navZoekLijst.open .zk");
  eis((await pagina.locator("#navZoekLijst").textContent()).includes("Enter opent"), "de hint staat eronder");
  await pagina.keyboard.press("Enter");
  await pagina.waitForSelector("#ovDetail.open");
  eis((await pagina.locator("#dtSku").textContent()) === "XSS-1", "het artikeldetail is geopend vanaf het dashboard");
  await pagina.click('#ovDetail [data-close]');

  await naar(pagina, "boeken");
  await pagina.keyboard.press("/");
  eis(await pagina.evaluate(() => document.activeElement.id === "navZoek"), "en met / vanaf het boekscherm");
  await pagina.keyboard.press("Escape");
});

await test("de zoekvelden houden de autofill van de browser buiten de deur", async () => {
  await naar(pagina, "dashboard");
  eis(await pagina.locator(".zoekwrap .lokvak").count() === 2,
      "er staan twee lokvakken vóór het zoekveld");
  eis(await pagina.evaluate(() => document.getElementById("navZoek").hasAttribute("readonly")),
      "het zoekveld staat op alleen-lezen zolang niemand het gebruikt");

  await pagina.keyboard.press("Control+k");
  eis(!(await pagina.evaluate(() => document.getElementById("navZoek").hasAttribute("readonly"))),
      "zodra de cursor erin staat kun je gewoon typen");

  /* Vult de browser er tóch een adres in zonder dat er getypt wordt? Weg ermee. */
  await pagina.evaluate(() => {
    const el = document.getElementById("navZoek");
    el.value = "iemand@voorbeeld.nl";
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
  eis((await pagina.evaluate(() => document.getElementById("navZoek").value)) === "",
      "een ongevraagd ingevuld e-mailadres wordt meteen gewist");

  /* Wat je zelf typt blijft natuurlijk staan, ook al lijkt het op een adres. */
  await pagina.keyboard.type("a@b.nl");
  eis((await pagina.evaluate(() => document.getElementById("navZoek").value)) === "a@b.nl",
      "wat je zelf intikt blijft wel staan");
  await pagina.keyboard.press("Escape");
});

await test("sorteren laat zien op welke kolom en in welke richting", async () => {
  await naar(pagina, "voorraad");
  await pagina.click('#tblVoorraad thead th[data-sort="sku"]');
  await pagina.waitForSelector('#tblVoorraad thead th[data-sort="sku"].gesorteerd');
  eis((await pagina.locator('#tblVoorraad th[data-sort="sku"] .pijl').textContent()) === "▲", "pijltje omhoog");
  eis((await pagina.getAttribute('#tblVoorraad th[data-sort="sku"]', "aria-sort")) === "ascending", "ook voor schermlezers");
  const eerste = await pagina.locator("#tbodyVoorraad tr td:nth-child(2)").first().textContent();
  await pagina.click('#tblVoorraad thead th[data-sort="sku"]');
  await pagina.waitForFunction(() =>
    document.querySelector('#tblVoorraad th[data-sort="sku"] .pijl').textContent === "▼");
  const anders = await pagina.locator("#tbodyVoorraad tr td:nth-child(2)").first().textContent();
  eis(eerste !== anders, `omgedraaid: ${eerste} werd ${anders}`);
});

await test("de sorteerkeuze blijft bewaard na het herladen", async () => {
  await pagina.reload();
  await pagina.waitForSelector("#dashStats .stat");
  await naar(pagina, "voorraad");
  await pagina.waitForSelector('#tblVoorraad thead th[data-sort="sku"].gesorteerd');
  eis((await pagina.locator('#tblVoorraad th[data-sort="sku"] .pijl').textContent()) === "▼",
      "nog steeds aflopend op SKU");
});

await test("de historie is ook te sorteren", async () => {
  await naar(pagina, "historie");
  await pagina.click('#page-historie thead th[data-sort="nr"]');
  await pagina.waitForSelector('#page-historie th[data-sort="nr"].gesorteerd');
  const nummers = await pagina.evaluate(() =>
    Array.from(document.querySelectorAll("#tbodyHist tr td:first-child")).map(t => Number(t.textContent.replace("#",""))));
  const oplopend = nummers.every((n,i) => i === 0 || n >= nummers[i-1]);
  const aflopend = nummers.every((n,i) => i === 0 || n <= nummers[i-1]);
  eis(oplopend || aflopend, "de nummers staan op volgorde: " + nummers.slice(0,6).join(","));
});

await test("de teller voor artikelnummers is uit te leggen en te corrigeren", async () => {
  await naarInst(pagina, "artikelen");
  const uitleg = await pagina.locator('.inst-sectie[data-inst="artikelen"] details.help').first().textContent();
  eis(uitleg.includes("nooit opnieuw gebruikt"), "de uitleg staat erbij");
  await pagina.click('.inst-sectie[data-inst="artikelen"] details.help summary');
  await pagina.fill("#setVolgend", "2500");
  await pagina.click("#btnVolgnr");
  await pagina.waitForSelector("#ovConfirm.open");
  await pagina.click("#cfOk");
  await pagina.waitForFunction(() =>
    (document.querySelector("#skuVoorbeeld").textContent || "").includes("2500"), null, { timeout: 8000 });
  eis((await pagina.locator("#skuVoorbeeld").textContent()).includes("2500"),
      "het voorbeeld laat het nieuwe nummer zien");
});

await test("een tabelrij is met Tab te bereiken en met Enter te openen", async () => {
  await naar(pagina, "voorraad");
  await pagina.locator("#tbodyVoorraad tr").first().focus();
  eis(await pagina.evaluate(() => document.activeElement.tagName === "TR"), "de rij heeft de focus");
  const label = await pagina.evaluate(() => document.activeElement.getAttribute("aria-label"));
  eis(label && label.includes("openen"), "met een uitleg voor de schermlezer: " + label);
  await pagina.keyboard.press("Enter");
  await pagina.waitForSelector("#ovDetail.open");
  await pagina.keyboard.press("Escape");
  await pagina.waitForSelector("#ovDetail.open", { state:"detached" }).catch(() => {});
});

await test("de focus blijft in een venster en komt daarna terug", async () => {
  await naar(pagina, "voorraad");
  await pagina.locator("#btnNieuw").focus();
  await pagina.keyboard.press("Enter");            // opent Nieuw artikel
  await pagina.waitForSelector("#ovArtikel.open");
  eis(await pagina.evaluate(() => document.querySelector("#ovArtikel").contains(document.activeElement)),
      "de cursor springt het venster in");
  /* dertig keer Tab: we mogen nooit buiten het venster belanden */
  for(let i = 0; i < 30; i++) await pagina.keyboard.press("Tab");
  eis(await pagina.evaluate(() => document.querySelector("#ovArtikel").contains(document.activeElement)),
      "en blijft erin, ook na dertig keer Tab");
  await pagina.keyboard.press("Escape");
  await pagina.waitForSelector("#ovArtikel.open", { state:"detached" }).catch(() => {});
  await pagina.waitForTimeout(150);
  eis(await pagina.evaluate(() => document.activeElement.id === "btnNieuw"),
      "en komt terug op de knop die het venster opende");
});

await test("icoonknoppen hebben een uitleg voor schermlezers", async () => {
  const zonder = await pagina.evaluate(() => {
    const knoppen = Array.from(document.querySelectorAll("button"));
    return knoppen.filter(b => {
      if(b.offsetParent === null) return false;                 // niet zichtbaar
      const tekst = (b.textContent || "").trim();
      const uitleg = b.getAttribute("aria-label") || b.getAttribute("title");
      return tekst.length <= 2 && !uitleg;                      // alleen een teken, geen uitleg
    }).map(b => b.className + ":" + (b.textContent||"").trim());
  });
  eis(zonder.length === 0, "knoppen zonder uitleg: " + zonder.join(", "));
});

await test("tabelkoppen zijn benoemd voor schermlezers", async () => {
  const fout = await pagina.evaluate(() =>
    Array.from(document.querySelectorAll("th")).filter(t => !t.getAttribute("scope")).length);
  eis(fout === 0, fout + " kolomkoppen zonder scope");
});

await test("de grijze tekst is goed genoeg leesbaar in beide thema's", async () => {
  const meet = async () => await pagina.evaluate(() => {
    const lum = kleur => {
      const [r,g,b] = kleur.match(/\d+/g).map(Number).map(c => c/255)
        .map(c => c <= 0.03928 ? c/12.92 : Math.pow((c+0.055)/1.055, 2.4));
      return 0.2126*r + 0.7152*g + 0.0722*b;
    };
    const st = getComputedStyle(document.documentElement);
    const cr = (a,b) => { const l1=lum(a), l2=lum(b); const [h,l]=l1>l2?[l1,l2]:[l2,l1]; return (h+0.05)/(l+0.05); };
    const w = v => getComputedStyle(document.body).getPropertyValue(v);
    const dim = st.getPropertyValue("--text-dim").trim();
    const accentTekst = st.getPropertyValue("--accent-tekst").trim();
    const naarRgb = h => { const d=document.createElement("div"); d.style.color=h; document.body.appendChild(d);
      const c=getComputedStyle(d).color; d.remove(); return c; };
    return {
      opAchtergrond: cr(naarRgb(dim), naarRgb(st.getPropertyValue("--bg").trim())),
      opKaart:       cr(naarRgb(dim), naarRgb(st.getPropertyValue("--surface").trim())),
      opVak:         cr(naarRgb(dim), naarRgb(st.getPropertyValue("--surface-2").trim())),
      accentOpKaart: cr(naarRgb(accentTekst), naarRgb(st.getPropertyValue("--surface").trim()))
    };
  });
  const donker = await meet();
  for(const [wat, r] of Object.entries(donker))
    eis(r >= 4.5, `donker thema, ${wat}: ${r.toFixed(2)} (moet 4,5 zijn)`);
  /* het lichte thema echt aanzetten, inclusief het bijstellen van de
     accentkleur — daar zit juist de valkuil */
  await pagina.evaluate(() => { db.inst.thema = "licht"; pasInstellingenToe(); });
  const licht = await meet();
  for(const [wat, r] of Object.entries(licht))
    eis(r >= 4.5, `licht thema, ${wat}: ${r.toFixed(2)} (moet 4,5 zijn)`);
  await pagina.evaluate(() => pasInstellingenToe());
});

await test("een leverancier toevoegen vanuit het artikelvenster", async () => {
  await naar(pagina, "voorraad");
  await pagina.click("#btnNieuw");
  await pagina.waitForSelector("#ovArtikel.open");
  await pagina.fill("#artNaam", "Doos met leverancier");
  await pagina.click("#btnNieuweLev");
  await pagina.waitForSelector("#ovLeverancier.open");
  await pagina.fill("#levNaam", "Verpakking BV");
  await pagina.fill("#levContact", "Marja de Wit");
  await pagina.fill("#levEmail", "verkoop@verpakking.nl");
  await pagina.fill("#levKlant", "KL-8842");
  await pagina.fill("#levLevertijd", "5");
  await pagina.click("#levOk");
  await pagina.waitForSelector("#ovLeverancier.open", { state:"detached" }).catch(() => {});
  await pagina.waitForFunction(() => db.leveranciers.some(l => l.naam === "Verpakking BV"), null, { timeout: 8000 });
  eis((await pagina.locator("#artLev option:checked").textContent()) === "Verpakking BV",
      "de nieuwe leverancier staat meteen gekozen");
  await pagina.fill("#artAantal", "2");
  await pagina.fill("#artMin", "10");
  await pagina.click("#btnArtOpslaan");
  await pagina.waitForSelector("#ovArtikel.open", { state:"detached" }).catch(() => {});
  await pagina.waitForFunction(() =>
    db.artikelen.some(a => a.naam === "Doos met leverancier" && a.leverancierId), null, { timeout: 8000 });
});

await test("de bestellijst staat per leverancier gegroepeerd", async () => {
  await naar(pagina, "bestellijst");
  await pagina.waitForSelector("#tbodyBestel tr.groepkop");
  const kop = await pagina.locator("#tbodyBestel tr.groepkop").first().textContent();
  eis(kop.includes("Verpakking BV"), "de leverancier staat als kop: " + kop);
  eis(kop.includes("levertijd 5 dagen"), "met de levertijd erbij");
  eis(kop.includes("KL-8842"), "en het klantnummer");
  eis(await pagina.locator("#tbodyBestel .bestelmail").first().isEnabled(),
      "de knop Bestelmail opmaken kan gebruikt worden");
  eis(await pagina.locator("#tbodyBestel .bestelcsv").first().isEnabled(),
      "en er staat een CSV-knop naast, om als bijlage mee te sturen");
});

await test("de bestellijst is te filteren op leverancier, met een mailknop in de kop", async () => {
  await naar(pagina, "bestellijst");
  await pagina.waitForSelector("#tbodyBestel tr.groepkop");

  /* zonder filter: mailknop uit, alle regels in beeld */
  eis(await pagina.locator("#btnBestelMail").isDisabled(),
      "zonder gekozen leverancier kun je niet mailen");
  const alles = await pagina.locator("#tbodyBestel tr:not(.groepkop)").count();

  /* het lijstje bevat alleen leveranciers waar echt iets voor open staat */
  const opties = await pagina.evaluate(() =>
    [...document.querySelectorAll("#bestelLev option")].map(o => o.textContent));
  eis(opties[0] === "Alle leveranciers", "de eerste optie is Alle leveranciers");
  eis(opties.includes("Verpakking BV"), "Verpakking BV staat erbij: " + opties.join(", "));

  const id = await pagina.evaluate(() =>
    (db.leveranciers.find(l => l.naam === "Verpakking BV") || {}).id);
  await pagina.selectOption("#bestelLev", id);
  await pagina.waitForFunction(() => !document.querySelector("#btnBestelMail").disabled);
  const gefilterd = await pagina.locator("#tbodyBestel tr:not(.groepkop)").count();
  eis(gefilterd > 0 && gefilterd <= alles, `gefilterd ${gefilterd} van ${alles} regels`);
  eis((await pagina.locator("#tbodyBestel tr.groepkop").count()) === 1,
      "nog maar één groepskop");
  eis((await pagina.locator("#bestelLevInfo").textContent()).includes("van de"),
      "er staat bij hoeveel regels je ziet");

  /* terug naar alles */
  await pagina.selectOption("#bestelLev", "");
  await pagina.waitForFunction(n => document.querySelectorAll("#tbodyBestel tr:not(.groepkop)").length === n,
                               alles);
  eis(await pagina.locator("#btnBestelMail").isDisabled(), "de mailknop staat weer uit");
});

await test("bulkacties: minimum instellen voor de selectie", async () => {
  await naar(pagina, "voorraad");
  await pagina.evaluate(() => { $("#toonArchief").checked = false; tekenVoorraad(); });
  await pagina.waitForSelector("#tbodyVoorraad .kiesArt");
  const vinkjes = await pagina.locator("#tbodyVoorraad .kiesArt").all();
  for(const v of vinkjes) await v.check();
  const n = vinkjes.length;
  await pagina.waitForSelector("#vrdBalk.on");
  eis((await pagina.locator("#vrdBalkTekst").textContent()).includes(String(n)), "de balk telt de selectie");

  await pagina.click('[data-bulk="min"]');
  await pagina.waitForSelector("#ovBulk.open");
  eis((await pagina.locator("#bulkAantal").textContent()).includes(String(n)),
      "het venster zegt hoeveel artikelen het raakt");
  await pagina.fill("#bulkMin", "12");
  await pagina.click("#bulkOk");
  await pagina.waitForSelector("#ovConfirm.open");
  eis((await pagina.locator("#cfTekst").textContent()).includes("overschreven"), "er wordt om bevestiging gevraagd");
  await pagina.click("#cfOk");
  await pagina.waitForFunction(() => db.artikelen.filter(a => !a.gearchiveerd).every(a => a.min === 12),
    null, { timeout: 8000 });
});

await test("bulkacties: leverancier toewijzen aan de selectie", async () => {
  await pagina.click('[data-bulk="leverancier"]');
  await pagina.waitForSelector("#ovBulk.open");
  await pagina.selectOption("#bulkLev", { label: "Verpakking BV" });
  await pagina.click("#bulkOk");
  await pagina.waitForSelector("#ovConfirm.open");
  await pagina.click("#cfOk");
  await pagina.waitForFunction(() =>
    db.artikelen.filter(a => !a.gearchiveerd).every(a => a.leverancier === "Verpakking BV"),
    null, { timeout: 8000 });
});

await test("bulkacties: alleen de selectie exporteren", async () => {
  const [download] = await Promise.all([
    pagina.waitForEvent("download"),
    pagina.click('[data-bulk="export"]')
  ]);
  eis(download.suggestedFilename().includes("selectie"), "bestandsnaam: " + download.suggestedFilename());
  await pagina.click("#vrdBalkNiets");
});

await test("verplaatsen verandert de locatie en niet het aantal", async () => {
  await naar(pagina, "voorraad");
  const id = await pagina.evaluate(() => db.artikelen.find(a => !a.gearchiveerd).id);
  const voor = await pagina.evaluate(i => {
    const a = db.artikelen.find(x => x.id === i);
    return { aantal: a.aantal, locatie: [a.magazijn,a.stelling,a.vak].filter(Boolean).join("-") };
  }, id);
  await naar(pagina, "boeken");
  await kiesBoekArtikel(pagina, id);
  await kiesType(pagina, "verplaatsing");
  await pagina.waitForSelector("#boekNaarVak:visible");
  eis(!(await pagina.locator("#boekAantalVak").isVisible()), "het aantalveld is niet in beeld bij verplaatsen");
  await pagina.fill("#boekNaarMag", "Z");
  await pagina.fill("#boekNaarStel", "9");
  await pagina.fill("#boekNaarVakInp", "2");
  eis((await pagina.locator("#boekPreview").textContent()).includes("Z-9-2"), "het voorbeeld toont de nieuwe plek");
  await pagina.fill("#boekNotitie", "rek was vol");
  await pagina.click("#btnBoek");
  await pagina.waitForFunction(i => {
    const a = db.artikelen.find(x => x.id === i);
    return a && a.magazijn === "Z" && a.stelling === "9" && a.vak === "2";
  }, id, { timeout: 8000 });
  const na = await pagina.evaluate(i => db.artikelen.find(x => x.id === i).aantal, id);
  eis(na === voor.aantal, `het aantal blijft ${voor.aantal}, kreeg ${na}`);

  await naar(pagina, "historie");
  await pagina.waitForSelector("#tbodyHist tr[data-mutatie]");
  const rij = await pagina.locator("#tbodyHist tr[data-mutatie]").first().textContent();
  eis(rij.includes("Verplaatst"), "eigen label in de historie: " + rij.slice(0, 90));
  eis(rij.includes(voor.locatie) && rij.includes("Z-9-2"), "beide locaties staan erbij");
});

/* De tegel met in- en uitgaande mutaties van vandaag staat sinds 1.1.0 niet
   meer op het dashboard; de bijbehorende test is daarmee vervallen. */

await test("een verplaatsing terugdraaien legt het artikel terug", async () => {
  await naar(pagina, "historie");
  await pagina.click("#tbodyHist tr[data-mutatie]:first-child .td-knop");
  await pagina.waitForSelector("#ovTerugdraai.open");
  await pagina.click("#tdOk");
  await pagina.waitForFunction(() => {
    const a = db.artikelen.find(x => x.magazijn === "Z");
    return !a;
  }, null, { timeout: 8000 });
});

await test("boeken per verpakking rekent de stuks uit", async () => {
  await naar(pagina, "voorraad");
  await pagina.click("#btnNieuw");
  await pagina.waitForSelector("#ovArtikel.open");
  await pagina.fill("#artNaam", "Tape per doos");
  await pagina.fill("#artAantal", "0");
  await pagina.fill("#artVerpakking", "6");
  await pagina.fill("#artEenheid", "rollen");
  await pagina.click("#btnArtOpslaan");
  await pagina.waitForSelector("#ovArtikel.open", { state:"detached" }).catch(() => {});
  const id = await pagina.evaluate(() => (db.artikelen.find(a => a.naam === "Tape per doos") || {}).id);
  eis(id, "artikel aangemaakt");

  await naar(pagina, "boeken");
  await kiesBoekArtikel(pagina, id);
  await kiesType(pagina, "in");
  await pagina.waitForSelector("#boekEenheidKeuze:visible");
  await pagina.click('#boekEenheidKeuze label:has(input[value="verpakking"])');
  await pagina.fill("#boekAantal", "3");
  const voorbeeld = await pagina.locator("#boekPreview").textContent();
  eis(/3 verpakkingen × 6 = 18 rollen/.test(voorbeeld.replace(/\s+/g," ")),
      "het voorbeeld rekent het om: " + voorbeeld.replace(/\s+/g," ").slice(0,120));
  await pagina.click("#btnBoek");
  await pagina.waitForFunction(i => (db.artikelen.find(a => a.id === i) || {}).aantal === 18, id, { timeout: 8000 });
  await naar(pagina, "historie");
  await pagina.waitForSelector("#tbodyHist tr[data-mutatie]");
  const rij = await pagina.locator("#tbodyHist tr[data-mutatie]").first().textContent();
  eis(rij.includes("3 verpakkingen van 6"), "de historie legt uit hoe het geboekt is: " + rij.slice(0,110));
});

await test("de zelfgemaakte barcodes zijn echt te scannen", async () => {
  /* De sterkste controle die er is: we tekenen de barcode zoals hij op het
     etiket komt en laten hem daarna door een scanner-bibliotheek teruglezen.
     Komt er hetzelfde uit, dan werkt hij ook op de werkvloer. */
  const uitslag = await pagina.evaluate(async () => {
    await new Promise((klaar, mis) => {
      const el = document.createElement("script");
      el.src = "zxing.min.js"; el.onload = klaar; el.onerror = mis;
      document.head.appendChild(el);
    });
    const lees = async (waarde, module) => {
      const svg = barcodeSvg(waarde, { hoogte: 90, module });
      const blob = new Blob([svg], { type: "image/svg+xml" });
      const url = URL.createObjectURL(blob);
      const img = new Image();
      await new Promise((k, m) => { img.onload = k; img.onerror = m; img.src = url; });
      const c = document.createElement("canvas");
      c.width = img.width; c.height = img.height;
      const ctx = c.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0);
      URL.revokeObjectURL(url);
      const lezer = new ZXing.BrowserMultiFormatReader();
      try{
        const r = await lezer.decodeFromImageUrl(c.toDataURL("image/png"));
        return { tekst: r.getText(), formaat: String(r.getBarcodeFormat()) };
      }catch(e){
        return { fout: String(e && e.message || e) };
      }
    };
    return {
      sku:   await lees("SF-1001", 3),
      lang:  await lees("STAKKX-LOC-A-12-3", 3),
      ean:   await lees("8712345678906", 3),
      /* dertien cijfers met een fout controlecijfer: dan moet de app er een
         Code 128 van maken, want als EAN-13 zou niemand hem kunnen lezen */
      onecht: await lees("8712345678904", 3)
    };
  });
  eis(uitslag.sku.tekst === "SF-1001", "artikelnummer: " + JSON.stringify(uitslag.sku));
  eis(uitslag.lang.tekst === "STAKKX-LOC-A-12-3", "langere code: " + JSON.stringify(uitslag.lang));
  eis(uitslag.ean.tekst === "8712345678906", "EAN-13: " + JSON.stringify(uitslag.ean));
  eis(uitslag.ean.formaat === "7", "en wordt als EAN-13 herkend (formaat 7), kreeg " + uitslag.ean.formaat);
  eis(uitslag.onecht.tekst === "8712345678904" && uitslag.onecht.formaat === "4",
      "een code met een fout controlecijfer wordt Code 128 (formaat 4): " + JSON.stringify(uitslag.onecht));
});

await test("etiketten printen vanuit het artikeldetail", async () => {
  await naar(pagina, "voorraad");
  await pagina.click("#tbodyVoorraad tr");
  await pagina.waitForSelector("#ovDetail.open");
  await pagina.click("#dtEtiket");
  await pagina.waitForSelector("#ovEtiket.open");
  eis((await pagina.locator("#etiketVoorbeeld .etiket").count()) === 1, "één etiket in het voorbeeld");
  eis((await pagina.locator("#etiketVoorbeeld .etiket svg").count()) === 1, "met een barcode erop");
  await pagina.fill("#etiketHerhaal", "4");
  await pagina.waitForFunction(() => document.querySelectorAll("#etiketVoorbeeld .etiket").length === 4);
  await pagina.selectOption("#etiketSoort", "locatie");
  await pagina.waitForFunction(() => !!document.querySelector("#etiketVoorbeeld .et-loc"));
  eis((await pagina.locator("#etiketVel .etiket").count()) === 4, "het printvel is gevuld");
  await pagina.click('#ovEtiket [data-close]');
});

await test("etiketten printen voor een hele selectie", async () => {
  await naar(pagina, "voorraad");
  const vinkjes = await pagina.locator("#tbodyVoorraad .kiesArt").all();
  for(const v of vinkjes) await v.check();
  await pagina.click('[data-bulk="etiket"]');
  await pagina.waitForSelector("#ovEtiket.open");
  const titel = await pagina.locator("#etiketTitel").textContent();
  eis(titel.includes(String(vinkjes.length)), "de titel noemt het aantal: " + titel);
  await pagina.click('#ovEtiket [data-close]');
  await pagina.click("#vrdBalkNiets");
});

await test("scannen zegt eerlijk wat er kan en biedt intypen aan", async () => {
  /* In de testbrowser is er geen camera; dan moet de app dat netjes melden en
     een uitweg bieden in plaats van vast te lopen. */
  await naar(pagina, "boeken");
  await pagina.click("#btnScanBoek");
  await pagina.waitForSelector("#ovScan.open");
  await pagina.waitForSelector("#scanHandmatig:visible", { timeout: 10000 });
  const melding = await pagina.locator("#scanErr").textContent();
  eis(/camera/i.test(melding), "duidelijke melding: " + melding);
  const code = await pagina.evaluate(() => (db.artikelen.find(a => a.barcode) || {}).barcode || "");
  if(code){
    await pagina.fill("#scanTyp", code);
    await pagina.click("#scanTypOk");
    await pagina.waitForSelector("#ovScan.open", { state:"detached" }).catch(() => {});
    await pagina.waitForFunction(c => {
      const gekozen = document.querySelector("#boekArtikel").value;
      const a = db.artikelen.find(x => x.id === gekozen);
      return a && a.barcode === c;
    }, code, { timeout: 8000 });
  }
});

await test("het besteladvies op het scherm is hetzelfde als dat van de server", async () => {
  await naar(pagina, "bestellijst");
  await pagina.waitForSelector("#tbodyBestel tr");
  const opScherm = await pagina.evaluate(() =>
    bestelLijst().map(r => ({ sku: r.a.sku, bestellen: r.bestellen })).sort((x,y) => x.sku.localeCompare(y.sku)));
  const opServer = (await db.bestellijst())
    .map(r => ({ sku: r.sku, bestellen: r.bestellen })).sort((x,y) => x.sku.localeCompare(y.sku));
  eis(opScherm.length === opServer.length,
      `evenveel regels (scherm ${opScherm.length}, server ${opServer.length})`);
  for(let i = 0; i < opServer.length; i++){
    eis(opScherm[i].sku === opServer[i].sku && opScherm[i].bestellen === opServer[i].bestellen,
        `zelfde advies voor ${opServer[i].sku}: scherm ${JSON.stringify(opScherm[i])}, ` +
        `server ${JSON.stringify(opServer[i])}`);
  }
});

await test("de trendgrafiek verschijnt op het dashboard", async () => {
  await naar(pagina, "dashboard");
  await pagina.waitForSelector("#trendWrap svg", { timeout: 10000 });
  eis((await pagina.locator("#trendWrap svg .gr-lijn").count()) === 1, "één lijn in de grafiek");
  eis((await pagina.locator("#trendWrap svg .gr-as").count()) > 2, "de assen hebben labels");
  await pagina.selectOption("#trendPeriode", "3");
  await pagina.waitForTimeout(700);
  eis((await pagina.locator("#trendWrap svg").count()) === 1, "ook na het wisselen van periode");
  /* muis erover: tekstballon met de waarde */
  await pagina.locator("#trendWrap svg").scrollIntoViewIfNeeded();
  const doos = await pagina.locator("#trendWrap svg").boundingBox();
  await pagina.mouse.move(doos.x + doos.width * 0.6, doos.y + doos.height / 2);
  await pagina.waitForSelector(".gr-tip", { state:"visible", timeout: 5000 });
  const tip = await pagina.locator(".gr-tip").textContent();
  eis(/€/.test(tip), "de ballon toont een bedrag: " + tip.replace(/\s+/g, " "));
});

await test("de lege waardegrafiek wijst je de weg in plaats van alleen uit te leggen", async () => {
  await naar(pagina, "dashboard");
  const uit = await pagina.evaluate(() => {
    const echt = window.actieveArtikelen;
    const proef = lijst => { window.actieveArtikelen = () => lijst; return legeTrend(); };
    const r = {
      geen:     proef([]),
      geenPrijs: proef([{ id:"x", naam:"Doos", inkoop:null }]),
      welPrijs:  proef([{ id:"x", naam:"Doos", inkoop:2.5 }])
    };
    window.actieveArtikelen = echt;
    return r;
  });
  eis(/Voeg je eerste artikel toe/.test(uit.geen) && /openArtikel\(null\)/.test(uit.geen),
      "zonder artikelen staat er een knop om er meteen één te maken");
  eis(/Naar de voorraad/.test(uit.geenPrijs) && /Nog geen inkoopprijzen/.test(uit.geenPrijs),
      "met artikelen zonder inkoopprijs verwijst hij naar de voorraad");
  eis(/Naar boeken/.test(uit.welPrijs) && /te weinig historie/.test(uit.welPrijs),
      "met prijzen maar zonder historie verwijst hij naar boeken");
  /* en de knop doet ook echt iets. Eerst wachten tot de echte grafiek klaar
     is met tekenen, anders overschrijft die onze lege staat weer. */
  await pagina.waitForSelector("#trendWrap svg", { timeout: 10000 });
  await pagina.evaluate(() => {
    document.getElementById("trendWrap").innerHTML = legeTrend();
  });
  eis(await pagina.locator("#trendWrap .btn").count() === 1, "er staat precies één knop in de lege staat");
  await pagina.click("#trendWrap .btn");
  eis(await pagina.locator("#page-boeken.active").count() === 1, "de knop brengt je naar de juiste pagina");
  await naar(pagina, "dashboard");
});

await test("het artikeldetail toont verbruik en stelt een minimum voor", async () => {
  await naar(pagina, "voorraad");
  /* een artikel met uitboekingen zoeken */
  const id = await pagina.evaluate(() => {
    const uit = db.mutaties.find(m => m.type === "uit" && m.artikelId);
    return uit ? uit.artikelId : (db.artikelen[0] || {}).id;
  });
  await pagina.evaluate(i => openDetail(i), id);
  await pagina.waitForSelector("#ovDetail.open");
  await pagina.waitForSelector("#dtVerbruik svg, #dtVerbruik .grafiek-leeg", { timeout: 10000 });
  const uitleg = await pagina.locator("#dtVerbruikUitleg").textContent();
  eis(/uitgeboekt|nog niets/.test(uitleg), "er staat uitleg bij: " + uitleg.replace(/\s+/g," ").slice(0,100));
  if(await pagina.locator("#dtNeemMin").count()){
    const voorstel = Number((uitleg.match(/Voorgesteld minimum: (\d+)/) || [])[1]);
    await pagina.click("#dtNeemMin");
    await pagina.waitForFunction(([i, v]) => (db.artikelen.find(a => a.id === i) || {}).min === v,
      [id, voorstel], { timeout: 8000 });
  }
  await pagina.click('#ovDetail [data-close]');
});

await test("de vaste link naar de bestellijst werkt en is beveiligd", async () => {
  const eigen = await pagina.evaluate(async () => {
    const r = await fetch("/bestellijst");
    return { status: r.status, tekst: (await r.text()).slice(0, 400) };
  });
  eis(eigen.status === 200, "ingelogd komt de pagina binnen, kreeg " + eigen.status);
  eis(/Bestellijst/.test(eigen.tekst), "het is de bestellijst");

  const zonder = await (await browser.newContext()).newPage();
  const antwoord = await zonder.goto(URL + "bestellijst");
  /* zonder inloggen: doorgestuurd naar het inlogscherm */
  await zonder.waitForSelector("#inlogScherm:not([hidden])");
  eis(zonder.url().replace(/\/$/, "") === URL.replace(/\/$/, ""), "doorgestuurd naar het inlogscherm: " + zonder.url());
  await zonder.close();
});

await test("de dagelijkse bestellijst is in te stellen en nu al te maken", async () => {
  await naarInst(pagina, "meldingen");
  await pagina.click('.mut label:has(input[name="bestelExport"][value="aan"])');
  await pagina.fill("#setBestelTijd", "06:45");
  await pagina.dispatchEvent("#setBestelTijd", "change");
  await pagina.waitForFunction(() => db.inst.bestelExport === true && db.inst.bestelExportTijd === "06:45",
    null, { timeout: 8000 });
  await pagina.click("#btnBestelNu");
  await pagina.waitForFunction(() =>
    (document.querySelector("#toasts").textContent || "").includes("Bestellijst weggeschreven"),
    null, { timeout: 8000 });
  const bestanden = fs.readdirSync(path.join(map, "bestellijst"));
  eis(bestanden.some(n => n.startsWith("bestellijst_")), "er staat een bestand: " + bestanden.join(", "));
  eis(bestanden.includes("bestellijst-laatste.csv"), "en een vaste naam met de nieuwste stand");
  const inhoud = fs.readFileSync(path.join(map, "bestellijst", "bestellijst-laatste.csv"), "utf8");
  eis(inhoud.includes("SKU;Artikel"), "met een kop erin");
});

await test("vanuit het artikelscherm doorklikken naar de leverancier", async () => {
  await naar(pagina, "leveranciers");
  await pagina.click("#btnNieuweLev2");
  await pagina.fill("#levNaam", "Doorklik BV");
  await pagina.click("#levOk");
  await pagina.waitForSelector("#ovLeverancier.open", { state:"hidden" });
  await naar(pagina, "voorraad");
  await pagina.click("#tbodyVoorraad tr");
  await pagina.waitForSelector("#ovDetail.open");
  /* het artikel heeft nog geen leverancier: eerst even koppelen */
  await pagina.click("#dtBewerk");
  await pagina.waitForSelector("#ovArtikel.open");
  await pagina.selectOption("#artLev", { label:"Doorklik BV" });
  await pagina.fill("#artMag", "A");
  await pagina.click("#btnArtOpslaan");
  await pagina.waitForSelector("#ovArtikel.open", { state:"hidden" });
  await pagina.click("#tbodyVoorraad tr");
  await pagina.waitForSelector("#ovDetail.open");
  await pagina.click('#dtBody .veld-link:has-text("Doorklik BV")');
  await pagina.waitForSelector('#page-relaties.active #relLeveranciers:not([hidden])');
  await pagina.waitForTimeout(300);
  eis(await pagina.locator("#levLijst tr.oplichten").count() === 1, "de leverancier licht op");
});

await test("vanuit het artikelscherm doorklikken naar de locatie", async () => {
  await naar(pagina, "voorraad");
  await pagina.click("#tbodyVoorraad tr");
  await pagina.waitForSelector("#ovDetail.open");
  await pagina.click('#dtBody .dt-veld:has-text("A") .veld-link');
  await pagina.waitForSelector("#page-voorraad.active");
  await pagina.waitForTimeout(200);
  eis(await pagina.locator("#filtLoc").inputValue() === "A", "de voorraad staat gefilterd op A");
  await pagina.selectOption("#filtLoc", "");
});

await test("de rol alleen boeken ziet geen prijzen en geen instellingen", async () => {
  await db.voegGebruikerToe("Bram", "4321", "boeker");
  const p = await (await browser.newContext()).newPage();
  p.setDefaultTimeout(8000);
  const fouten = [];
  p.on("pageerror", e => fouten.push(String(e)));
  await p.goto(URL);
  await inloggen(p, "Bram", "4321");

  eis((await p.locator("#wieRol").textContent()) === "alleen boeken",
      "de rol staat in de zijbalk: " + (await p.locator("#wieRol").textContent()));
  eis(await p.evaluate(() => document.documentElement.dataset.rol === "boeker"),
      "de pagina weet welke rol er ingelogd is");

  /* dashboard: geen voorraadwaarde, geen waardegrafiek */
  const stats = await p.locator("#dashStats").textContent();
  eis(!/Voorraadwaarde/.test(stats), "de tegel Voorraadwaarde staat er niet: " + stats);
  eis(!(await p.locator("#trendWrap").isVisible()), "de waardegrafiek is verborgen");

  /* voorraad: geen prijskolommen, geen knop om iets te maken of te wijzigen */
  await naar(p, "voorraad");
  await p.waitForSelector("#tbodyVoorraad tr");
  eis(!(await p.locator('#tblVoorraad th[data-sort="inkoop"]').isVisible()), "kolom Inkoop weg");
  eis(!(await p.locator('#tblVoorraad th[data-sort="waarde"]').isVisible()), "kolom Waarde weg");
  eis(!(await p.locator("#btnNieuw").isVisible()), "geen knop + Nieuw artikel");
  eis(!(await p.locator("#vrdBalk .balk-acties").isVisible()) ||
      !(await p.locator("#tbodyVoorraad .kiesArt").first().isVisible()),
      "geen bulkacties");
  eis(!/€/.test(await p.locator("#tbodyVoorraad").textContent()), "nergens een bedrag in de tabel");

  /* het artikeldetail: geen prijzenblok, geen Bewerken */
  const id = await p.evaluate(() => db.artikelen[0].id);
  await p.evaluate(i => openDetail(i), id);
  await p.waitForSelector("#ovDetail.open");
  eis(!/Prijzen en waarde/.test(await p.locator("#ovDetail").textContent()), "geen prijzenblok");
  eis(!(await p.locator("#dtBewerk").isVisible()), "geen knop Bewerken");
  eis(!(await p.locator("#dtArchief").isVisible()), "geen knop Archiveren");
  eis(await p.locator("#dtBoek").isVisible(), "boeken mag wel");
  await p.click('#ovDetail [data-close]');

  /* boeken werkt gewoon */
  await naar(p, "boeken");
  await kiesBoekArtikel(p, { index: 1 });
  await kiesType(p, "uit");
  await p.fill("#boekAantal", "1");
  await p.click("#btnBoek");
  await p.waitForFunction(() => /nieuwe voorraad/.test(document.querySelector("#toasts").textContent || ""));

  /* instellingen: Mijn account, en Personalisatie om de taal te kiezen —
     maar daar mag dan ook alléén de taal staan. */
  await p.click("#btnProfiel");
  await p.waitForSelector("#page-instellingen.active");
  const zichtbaar = await p.evaluate(() =>
    [...document.querySelectorAll(".inst-btn")].filter(b => b.offsetParent !== null).map(b => b.dataset.inst));
  eis(zichtbaar.join(",") === "overzicht,account,verbinding,weergave",
      "Overzicht, Mijn account, App en verbinding en Weergave zijn bereikbaar, kreeg: " + zichtbaar.join(", "));
  await p.click('.inst-btn[data-inst="weergave"]');
  eis(await p.locator('.inst-sectie[data-inst="weergave"] .taalkeuze').isVisible(),
      "de taalkeuze staat er voor iedereen");
  eis(!(await p.locator("#setBedrijf").isVisible()),
      "de instellingen van de hele installatie blijven verborgen");
  eis(!(await p.locator("#btnInstOpslaan").isVisible()), "geen opslaanknop voor de systeeminstellingen");
  await p.click('.inst-btn[data-inst="account"]');
  eis(/Prijzen en voorraadwaarde zie je niet/.test(await p.locator("#accUitleg").textContent()),
      "bij Mijn account staat uitgelegd wat de rol inhoudt");

  /* en de server weigert het ook echt, niet alleen de knoppen */
  const status = await p.evaluate(async () => {
    const r = await fetch("api/inst", { method:"PUT",
      headers:{ "Content-Type":"application/json" }, body: JSON.stringify({ bedrijf:"Gekaapt" }) });
    return r.status;
  });
  eis(status === 403, "de server houdt de deur dicht, kreeg " + status);

  eis(!fouten.length, "geen javascriptfouten bij deze rol: " + fouten.join(" | "));
  await p.context().close();
});

/* ---------------- Taal: per gebruiker, niet per computer ---------------- */

/* De schakelaar staat bij Instellingen › Weergave. */
async function kiesTaal(p, taal){
  if(!(await p.locator("#page-instellingen.active").count())) await p.click("#btnProfiel");
  await p.click('.inst-btn[data-inst="weergave"]');
  await p.click(`.inst-sectie[data-inst="weergave"] .taalknop[data-taal="${taal}"]`);
  await p.waitForFunction(t => document.documentElement.lang === t, taal);
}

await test("de taalkeuze staat in de instellingen en niet meer in de zijbalk", async () => {
  eis(!(await pagina.locator(".sidebar .taalkeuze").count()),
      "de zijbalk heeft geen taalknoppen meer");
  await pagina.click("#btnProfiel");
  await pagina.click('.inst-btn[data-inst="weergave"]');
  eis(await pagina.locator('.inst-sectie[data-inst="weergave"] .taalkeuze').isVisible(),
      "de taalkeuze staat bij Weergave");
  /* En op het inlogscherm, want daar is nog niemand ingelogd. */
  eis(await pagina.locator("#inlogScherm .taalkeuze").count(),
      "het inlogscherm heeft een eigen schakelaar");
});

await test("Engels vertaalt de pagina's echt, en niet alleen het menu", async () => {
  await kiesTaal(pagina, "en");
  await naar(pagina, "voorraad");
  await pagina.waitForSelector("#tbodyVoorraad tr");
  const menu = await pagina.locator('.nav-btn[data-page="voorraad"]').textContent();
  eis(/Stock/.test(menu), "het menu is Engels: " + menu);
  const koppen = await pagina.locator("#tblVoorraad thead").textContent();
  eis(/Location/.test(koppen) && !/Locatie/.test(koppen), "de tabelkoppen zijn Engels: " + koppen);
  const sub = await pagina.locator("#voorraadSub").textContent();
  eis(/item/.test(sub) && !/artikel/.test(sub), "ook tekst die de app zelf schrijft: " + sub);

  await naar(pagina, "dashboard");
  const stats = await pagina.locator("#dashStats").textContent();
  eis(/Items/.test(stats) && !/Artikelen/.test(stats), "het dashboard is Engels: " + stats);

  await naar(pagina, "bestellijst");
  const uitleg = await pagina.locator("#page-bestellijst p").first().textContent();
  eis(/Ordered/.test(uitleg), "de uitleg met opmaak is Engels: " + uitleg.slice(0, 60));
  eis(await pagina.locator("#page-bestellijst p strong").count() > 0,
      "de vetgedrukte woorden staan er nog in");
});

await test("terug naar Nederlands geeft exact de oude tekst terug", async () => {
  await kiesTaal(pagina, "nl");
  await naar(pagina, "voorraad");
  await pagina.waitForSelector("#tbodyVoorraad tr");
  const koppen = await pagina.locator("#tblVoorraad thead").textContent();
  eis(/Locatie/.test(koppen) && /Voorraad/.test(koppen), "de koppen zijn weer Nederlands: " + koppen);
  const plh = await pagina.locator("#navZoek").getAttribute("placeholder");
  eis(plh === "Zoeken…  (Ctrl+K)",
      "ook de plaatshouder komt exact terug (inclusief de dubbele spatie): " + JSON.stringify(plh));
});

await test("de taal blijft bij de gebruiker, niet bij de computer", async () => {
  await kiesTaal(pagina, "en");
  /* herladen: de server moet de keuze onthouden hebben */
  await pagina.reload();
  await pagina.waitForSelector("#dashStats .stat");
  eis(await pagina.evaluate(() => document.documentElement.lang) === "en",
      "na herladen staat het scherm nog in het Engels");

  /* een collega op dezelfde computer houdt zijn eigen taal */
  await db.voegGebruikerToe("Anke", "5678", "medewerker");
  const p2 = await (await browser.newContext()).newPage();
  p2.setDefaultTimeout(8000);
  await p2.goto(URL);
  await inloggen(p2, "Anke", "5678");
  eis(await p2.evaluate(() => document.documentElement.lang) === "nl",
      "Anke werkt gewoon in het Nederlands");
  const menu2 = await p2.locator('.nav-btn[data-page="voorraad"]').textContent();
  eis(/Voorraad/.test(menu2), "en ziet dus Voorraad staan: " + menu2);
  await p2.context().close();

  /* en de server bewaart het echt bij de naam */
  eis((await db.gebruiker("Jesse")).taal === "en", "de taal van Jesse staat in de database");
  eis((await db.gebruiker("Anke")).taal === "", "die van Anke is nog niet gekozen");
  await kiesTaal(pagina, "nl");
});

await test("een openstaand venster verandert mee van taal", async () => {
  await naar(pagina, "voorraad");
  await pagina.waitForSelector("#tbodyVoorraad tr");
  const id = await pagina.evaluate(() => db.artikelen[0].id);
  await pagina.evaluate(i => openDetail(i), id);
  await pagina.waitForSelector("#ovDetail.open");
  eis(/Gegevens/.test(await pagina.locator("#ovDetail").textContent()), "eerst Nederlands");
  await pagina.evaluate(() => zetTaal("en"));
  await pagina.waitForFunction(() => /Details/.test(document.querySelector("#ovDetail").textContent));
  const t = await pagina.locator("#ovDetail").textContent();
  eis(/Details/.test(t) && !/Gegevens/.test(t), "het venster is meegegaan: " + t.slice(0, 60));
  await pagina.evaluate(() => zetTaal("nl"));
  await pagina.click('#ovDetail [data-close]');
});

await test("zonder vertaalbestand blijft het scherm gewoon Nederlands", async () => {
  const p3 = await (await browser.newContext()).newPage();
  p3.setDefaultTimeout(8000);
  const stil = [];
  p3.on("pageerror", e => stil.push(String(e)));
  /* Het mislukte ophalen van het bestand meldt de browser zelf; dat is geen
     fout van de app. Waar het om gaat: de app zelf gooit er niets overheen. */
  p3.on("console", m => {
    if(m.type() === "error" && !/Failed to load resource/.test(m.text())) stil.push(m.text());
  });
  /* het bestand wegnemen vóór het laden */
  await p3.route("**/translations.json", r => r.fulfill({ status:404, body:"" }));
  await p3.goto(URL);
  await inloggen(p3, "Jesse", "1234");
  const menu = await p3.locator('.nav-btn[data-page="voorraad"]').textContent();
  eis(/Voorraad/.test(menu), "de Nederlandse tekst uit de html blijft staan: " + menu);
  eis(!stil.length, "en het is een waarschuwing, geen fout: " + stil.join(" | "));
  await p3.context().close();
});

await test("de server weigert een taal die hij niet kent", async () => {
  const uit = await pagina.evaluate(async () => {
    const r = await fetch("api/taal", { method:"POST",
      headers:{ "Content-Type":"application/json" }, body: JSON.stringify({ taal:"klingon" }) });
    return { status: r.status, body: await r.json() };
  });
  eis(uit.status === 200, "het verzoek zelf mag");
  eis(uit.body.taal === "nl", "onbekende taal valt terug op het Nederlands, kreeg: " + uit.body.taal);
});

await test("de server uit de lucht? Dan zegt de app dat eerlijk", async () => {
  await pagina.evaluate(() => { window.fetch = () => Promise.reject(new Error("weg")); });
  await naarInst(pagina, "gebruikers");
  await pagina.fill("#nieuwGebruiker", "Test");
  await pagina.fill("#nieuwPincode", "1357");
  await pagina.click("#btnAddUser");
  await pagina.waitForSelector("#userErr.show");
  const t = await pagina.locator("#userErr").textContent();
  eis(t.includes("Geen verbinding"), "duidelijke melding, kreeg: " + t);
});

await test("er zijn geen javascriptfouten opgetreden", () => {
  const echt = consoleFouten.filter(t => !/Failed to load resource|net::ERR|weg/.test(t));
  eis(echt.length === 0, "fouten in de browser:\n     " + echt.join("\n     "));
});

console.log(`\nBrowser: ${goed} geslaagd, ${fout} mislukt`);
fouten.forEach(([n, e]) => console.log(`  ✗ ${n}\n     ${e.message}`));

await browser.close();
s.close();
await db.sluit();
fs.rmSync(map, { recursive:true, force:true });
process.exit(fout ? 1 : 0);
