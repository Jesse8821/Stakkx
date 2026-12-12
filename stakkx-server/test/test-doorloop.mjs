/* =====================================================================
   De hele app doorlopen: elk scherm, elk venster, op de computer én op
   een telefoon, in beide thema's. Controleert onderweg op javascriptfouten
   en of er niets buiten het scherm valt. Maakt van elk scherm een plaatje
   in test/schermen, zodat je zelf kunt kijken.
   ===================================================================== */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

const hier = path.dirname(fileURLToPath(import.meta.url));
const schermen = path.join(hier, "schermen");
fs.rmSync(schermen, { recursive:true, force:true });
fs.mkdirSync(schermen, { recursive:true });

const map = fs.mkdtempSync(path.join(os.tmpdir(), "stakkx-doorloop-"));
process.env.STAKKX_DATA = map;
process.removeAllListeners("warning");
const server = require("../server.js");
const db = require("../db.js");

const s = await server.start(0);
await new Promise(r => s.once("listening", r));
const URL = "http://127.0.0.1:" + s.address().port + "/";

let goed = 0, fout = 0;
const fouten = [];
const jsFouten = [];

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
  catch(e){ fout++; fouten.push([naam, e]); console.log("MISLUKT"); }
}
function eis(v, m){ if(!v) throw new Error(m || "verwachting klopt niet"); }

/* ---- gegevens klaarzetten die op elk scherm iets laten zien ---- */
await db.voegGebruikerToe("Jesse", "1234", "beheerder");
await db.voegGebruikerToe("Anke", "5678", "medewerker");
const lev = await db.nieuweLeverancier({ naam:"Verpakking BV", contact:"Marja de Wit",
  email:"verkoop@verpakking.nl", telefoon:"010 123 45 67", klantnummer:"KL-8842", levertijd:5 });
await db.nieuweLeverancier({ naam:"Houthandel Jansen", contact:"Piet Jansen",
  email:"info@houthandel.nl", klantnummer:"HJ-114", levertijd:12 });
const artInvoer = [
  { sku:"SF-1001", naam:"Kartonnen doos 40x30x30", aantal:250, min:50, inkoop:"0,85", verkoop:"1,95",
    barcode:"8712345678906", magazijn:"A", stelling:"12", vak:"3", verpakking:25, leverancierId:lev.id },
  { sku:"SF-1002", naam:"Tape transparant 50mm", aantal:8, min:24, inkoop:"1,20", verkoop:"2,75",
    barcode:"8712345678913", magazijn:"A", stelling:"12", vak:"4", eenheid:"rollen", verpakking:6,
    leverancierId:lev.id },
  { sku:"SF-1003", naam:"Pallet europallet", aantal:0, min:20, inkoop:"12,50", verkoop:"24,95",
    magazijn:"B", stelling:"1", vak:"1" }
];
/* op de rij af, niet via Promise.all: db.transactie() spant BEGIN...COMMIT
   over een await heen, en een tweede BEGIN terwijl de eerste nog open staat
   zou SQLite laten klagen. */
const arts = [];
for(const v of artInvoer) arts.push((await db.nieuwArtikel(v, "Jesse")).artikel);

/* wat historie, zodat de grafieken en de historie gevuld zijn */
const h = db.handle();
await db.transactie(() => {
  const ins = h.prepare("INSERT INTO mutaties(id,nr,artikel_id,sku,naam,type,aantal,van,naar,door,notitie,tijd) " +
                        "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)");
  let nr = 100;
  for(let d = 120; d >= 1; d -= 3){
    const a = arts[nr % arts.length];
    ins.run("d" + nr, nr, a.id, a.sku, a.naam, nr % 4 === 0 ? "in" : "uit", 6, 100, nr % 4 === 0 ? 106 : 94,
            nr % 3 === 0 ? "Anke" : "Jesse", nr % 9 === 0 ? "spoedorder" : "",
            new Date(Date.now() - d * 86400000).toISOString());
    nr++;
  }
  h.prepare("UPDATE meta SET waarde=? WHERE sleutel='mutnr'").run(String(nr));
});
await db.boek({ artikelId: arts[0].id, type:"verplaatsing", door:"Jesse",
          naarLocatie:{ magazijn:"A", stelling:"14", vak:"1" }, notitie:"rek verbouwd" });
await db.zetBesteld(arts[2].id, true, { door:"Jesse", notitie:"besteld bij Houthandel" });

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

async function meldFouten(pagina, waar){
  pagina.on("pageerror", e => jsFouten.push(`${waar}: ${e}`));
  pagina.on("console", m => { if(m.type() === "error") jsFouten.push(`${waar}: ${m.text()}`); });
}

/* Valt er iets buiten het scherm? Op een telefoon is dat meteen hinderlijk. */
async function geenOverloop(pagina, waar){
  const uit = await pagina.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    breed: window.innerWidth,
    boosdoeners: Array.from(document.querySelectorAll("body *"))
      .filter(el => el.getBoundingClientRect().right > window.innerWidth + 2 &&
                    getComputedStyle(el).position !== "fixed" &&
                    el.offsetParent !== null)
      .slice(0, 3).map(el => el.tagName.toLowerCase() + "." + String(el.className || "").split(" ")[0])
  }));
  eis(uit.scroll <= uit.breed + 2,
      `${waar}: er valt iets buiten het scherm (${uit.scroll} > ${uit.breed}) — ${uit.boosdoeners.join(", ")}`);
}

async function plaatje(pagina, naam){
  await pagina.screenshot({ path: path.join(schermen, naam + ".png") });
}

async function inloggen(pagina, naam, pincode){
  await pagina.goto(URL);
  await pagina.waitForSelector("#inlogScherm:not([hidden])");
  await pagina.click(`.naamknop[data-naam="${naam}"]`);
  for(const c of String(pincode)) await pagina.click(`.pin-pad [data-cijfer="${c}"]`);
  await pagina.click("#pinOk");
  await pagina.waitForSelector("#dashStats .stat");
}

/* ---------------- de doorloop ---------------- */
async function doorloop(pagina, soort){
  const paginas = ["dashboard","voorraad","boeken","bestellijst","historie","klanten","leveranciers"];
  const sectieVan = p => ({ klanten:"relaties", leveranciers:"relaties" }[p] || p);
  for(const p of paginas){
    await test(`${soort}: scherm ${p}`, async () => {
      if(await pagina.locator("#page-instellingen.active").count()) await pagina.click("#btnInstTerug");
      await pagina.click(`.nav-btn[data-page="${p}"]`);
      await pagina.waitForSelector(`#page-${sectieVan(p)}.active`);
      await pagina.waitForTimeout(500);
      eis(await pagina.locator(`#page-${sectieVan(p)} h2`).count() > 0, "er staat een kop op het scherm");
      await geenOverloop(pagina, p);
      await plaatje(pagina, `${soort}-${p}`);
    });
  }
  await test(`${soort}: een leverancier bekijken`, async () => {
    await pagina.click('.nav-btn[data-page="leveranciers"]');
    await pagina.click('#levLijst tr[data-lev]:has-text("Verpakking BV")');
    await pagina.waitForSelector("#ovRelatie.open");
    eis(await pagina.locator("#relDetInhoud tr[data-art]").count() >= 2, "zijn artikelen staan erbij");
    await pagina.waitForTimeout(250);
    await geenOverloop(pagina, "leverancier bekijken");
    await plaatje(pagina, `${soort}-venster-leverancier`);
    await pagina.click('#ovRelatie [data-close]');
  });
  await test(`${soort}: instellingen overzicht`, async () => {
    if(await pagina.locator("#page-instellingen.active").count()) await pagina.click("#btnInstTerug");
    await pagina.click("#btnInstellingen");
    await pagina.waitForSelector('.inst-sectie[data-inst="overzicht"].on .inst-tegel');
    eis(await pagina.locator("#instOverzicht .inst-tegel").count() === 12, "twaalf tegels voor een beheerder");
    await pagina.waitForTimeout(300);
    await geenOverloop(pagina, "instellingen/overzicht");
    await plaatje(pagina, `${soort}-inst-overzicht`);
  });
  for(const sectie of ["account","weergave","bedrijf","gebruikers","kassabon","documenten","artikelen","meldingen","api","database"]){
    await test(`${soort}: instellingen ${sectie}`, async () => {
      if(!(await pagina.locator("#page-instellingen.active").count()))
        await pagina.click("#btnInstellingen");
      await pagina.click(`.inst-btn[data-inst="${sectie}"]`);
      await pagina.waitForSelector(`.inst-sectie[data-inst="${sectie}"].on`);
      await pagina.waitForTimeout(300);
      await geenOverloop(pagina, "instellingen/" + sectie);
      await plaatje(pagina, `${soort}-inst-${sectie}`);
    });
  }
  await test(`${soort}: terug naar het hoofdmenu`, async () => {
    await pagina.click("#btnInstTerug");
    await pagina.waitForSelector("#page-instellingen.active", { state:"detached" }).catch(() => {});
    eis(await pagina.locator('#navHoofd .nav-btn').first().isVisible(), "het gewone menu is er weer");
  });
}

async function vensters(pagina, soort){
  await test(`${soort}: artikelvenster`, async () => {
    if(await pagina.locator("#page-instellingen.active").count()) await pagina.click("#btnInstTerug");
    await pagina.click('.nav-btn[data-page="voorraad"]');
    await pagina.click("#btnNieuw");
    await pagina.waitForSelector("#ovArtikel.open");
    await pagina.waitForTimeout(300);
    await geenOverloop(pagina, "artikelvenster");
    await plaatje(pagina, `${soort}-venster-artikel`);
    await pagina.click('#ovArtikel [data-close]');
  });
  await test(`${soort}: artikeldetail met grafiek`, async () => {
    await pagina.click("#tbodyVoorraad tr");
    await pagina.waitForSelector("#ovDetail.open");
    await pagina.waitForSelector("#dtVerbruik svg, #dtVerbruik .grafiek-leeg", { timeout: 15000 });
    await pagina.waitForTimeout(300);
    await geenOverloop(pagina, "artikeldetail");
    await plaatje(pagina, `${soort}-venster-detail`);
    await pagina.click('#ovDetail [data-close]');
  });
  await test(`${soort}: etiketten`, async () => {
    await pagina.click("#tbodyVoorraad tr");
    await pagina.waitForSelector("#ovDetail.open");
    await pagina.click("#dtEtiket");
    await pagina.waitForSelector("#ovEtiket.open");
    await pagina.waitForTimeout(300);
    eis(await pagina.locator("#etiketVoorbeeld .etiket svg").count() > 0, "er staat een barcode op");
    await geenOverloop(pagina, "etiketten");
    await plaatje(pagina, `${soort}-venster-etiket`);
    await pagina.click('#ovEtiket [data-close]');
  });
  await test(`${soort}: terugdraaien`, async () => {
    await pagina.click('.nav-btn[data-page="historie"]');
    await pagina.waitForSelector("#tbodyHist tr[data-mutatie]");
    await pagina.click("#tbodyHist tr[data-mutatie] .td-knop:not([disabled])");
    await pagina.waitForSelector("#ovTerugdraai.open");
    await pagina.waitForTimeout(200);
    await geenOverloop(pagina, "terugdraaien");
    await plaatje(pagina, `${soort}-venster-terugdraaien`);
    await pagina.click('#ovTerugdraai [data-close]');
  });
  await test(`${soort}: pincode wijzigen`, async () => {
    if(!(await pagina.locator("#page-instellingen.active").count()))
      await pagina.click("#btnProfiel");
    await pagina.click('.inst-btn[data-inst="account"]');
    await pagina.waitForSelector('.inst-sectie[data-inst="account"].on');
    await pagina.click("#btnPincode");
    await pagina.waitForSelector("#ovPincode.open");
    await pagina.waitForTimeout(200);
    await geenOverloop(pagina, "pincode");
    await plaatje(pagina, `${soort}-venster-pincode`);
    await pagina.click('#ovPincode [data-close]');
  });
}

/* ---- 1. verse installatie ---- */
await test("een verse installatie vraagt om de eerste beheerder", async () => {
  const leeg = fs.mkdtempSync(path.join(os.tmpdir(), "stakkx-vers-"));
  const eigenServer = require("node:child_process").spawn(process.execPath, ["server.js"], {
    cwd: path.join(hier, ".."),
    env: Object.assign({}, process.env, { STAKKX_DATA: leeg, PORT: "0" }),
    stdio: ["ignore", "pipe", "pipe"]
  });
  const regels = [], klachten = [];
  eigenServer.stderr.on("data", d => klachten.push(String(d)));
  await new Promise((klaar, mis) => {
    /* ruim de tijd: op een drukke computer duurt het starten wat langer */
    const tijd = setTimeout(() => mis(new Error("server startte niet binnen 40 seconden.\n" +
      "uitvoer: " + regels.join("") + "\nfouten: " + klachten.join(""))), 40000);
    eigenServer.stdout.on("data", d => {
      regels.push(String(d));
      if(regels.join("").includes("Laat dit venster open staan")){ clearTimeout(tijd); klaar(); }
    });
    eigenServer.on("exit", code => { clearTimeout(tijd); mis(new Error("server stopte meteen (code " + code + "): " + klachten.join(""))); });
  });
  const uitvoer = regels.join("");
  eis(/draait/.test(uitvoer), "de server meldt dat hij draait");
  eis(!/fout|error/i.test(uitvoer), "geen foutmeldingen bij het starten: " + uitvoer);
  /* Eerst echt wachten tot de server weg is. Bij het afsluiten schrijft hij
     nog een back-up; als we de map meteen weggooien, zet hij er ondertussen
     nieuwe bestanden in en klapt het opruimen om ("ENOTEMPTY"). */
  eigenServer.kill();
  await new Promise(klaar => {
    if(eigenServer.exitCode !== null || eigenServer.signalCode !== null) return klaar();
    const noodrem = setTimeout(() => { eigenServer.kill("SIGKILL"); klaar(); }, 8000);
    eigenServer.on("exit", () => { clearTimeout(noodrem); klaar(); });
  });
  fs.rmSync(leeg, { recursive:true, force:true });
});

/* ---- 2. donker thema op de computer ---- */
const pc = await (await browser.newContext({ viewport:{ width:1400, height:950 } })).newPage();
await meldFouten(pc, "computer");
pc.setDefaultTimeout(15000);
await inloggen(pc, "Jesse", "1234");
await doorloop(pc, "donker");
await vensters(pc, "donker");

/* ---- 3. licht thema ---- */
await test("overschakelen naar het lichte thema", async () => {
  await pc.evaluate(() => api("api/inst", { method:"PUT", body: Object.assign({}, db.inst, { thema:"licht" }) }));
  await pc.waitForFunction(() => document.documentElement.getAttribute("data-thema") === "licht",
    null, { timeout: 10000 });
});
await doorloop(pc, "licht");
await vensters(pc, "licht");

/* ---- 4. telefoon, staand ---- */
await test("terug naar het donkere thema voor de telefoon", async () => {
  await pc.evaluate(() => api("api/inst", { method:"PUT", body: Object.assign({}, db.inst, { thema:"donker" }) }));
  await pc.waitForFunction(() => document.documentElement.getAttribute("data-thema") === "donker",
    null, { timeout: 10000 });
});
const tel = await (await browser.newContext({
  viewport:{ width:390, height:844 }, isMobile:true, hasTouch:true, deviceScaleFactor:2
})).newPage();
await meldFouten(tel, "telefoon");
tel.setDefaultTimeout(15000);
await inloggen(tel, "Anke", "5678");
await test("telefoon: een medewerker ziet alleen zijn eigen instellingen", async () => {
  await tel.click("#btnInstellingen");
  await tel.waitForSelector("#page-instellingen.active");
  eis(await tel.locator("#instOverzicht .inst-tegel").count() === 3, "alleen account, weergave en app en verbinding");
  await plaatje(tel, "telefoon-inst-overzicht");
  await tel.click("#btnMenu");
  eis(await tel.locator('.inst-btn[data-inst="account"]').isVisible(), "wel Mijn account");
  eis(!(await tel.locator('.inst-btn[data-inst="database"]').isVisible()), "geen Database");
  await tel.click("#btnInstTerug");
  await geenOverloop(tel, "dashboard (medewerker)");
});
await test("telefoon: het menu klapt uit met de menuknop", async () => {
  eis(!(await tel.locator('#navHoofd .nav-btn[data-page="voorraad"]').isVisible()), "dicht: geen menu over het scherm");
  await tel.click("#btnMenu");
  eis(await tel.locator('#navHoofd .nav-btn[data-page="voorraad"]').isVisible(), "open: de knoppen staan er");
  await plaatje(tel, "telefoon-menu");
  await tel.click("#btnMenu");
});
/* op een telefoon zit het menu achter de menuknop */
async function telMenu(p){
  if(!(await tel.locator(`#navHoofd .nav-btn[data-page="${p}"]`).isVisible())) await tel.click("#btnMenu");
  await tel.click(`#navHoofd .nav-btn[data-page="${p}"]`);
}
for(const p of ["dashboard","voorraad","boeken","bestellijst","historie"]){
  await test(`telefoon: scherm ${p}`, async () => {
    await telMenu(p);
    await tel.waitForSelector(`#page-${p}.active`);
    await tel.waitForTimeout(500);
    await geenOverloop(tel, "telefoon/" + p);
    await plaatje(tel, `telefoon-${p}`);
  });
}
await test("telefoon: artikeldetail", async () => {
  await telMenu("voorraad");
  await tel.click("#tbodyVoorraad tr");
  await tel.waitForSelector("#ovDetail.open");
  await tel.waitForTimeout(600);
  await geenOverloop(tel, "telefoon/detail");
  await plaatje(tel, "telefoon-detail");
  await tel.click('#ovDetail [data-close]');
});
await test("telefoon: boeken met het aantalveld", async () => {
  await telMenu("boeken");
  await kiesBoekArtikel(tel, { index: 1 });
  await tel.fill("#boekAantal", "2");
  await tel.waitForTimeout(300);
  eis(await tel.locator("#btnBoek").isVisible(), "de boekknop is bereikbaar");
  await geenOverloop(tel, "telefoon/boeken");
  await plaatje(tel, "telefoon-boeken-ingevuld");
});

/* ---- 5. back-up maken en terugzetten ---- */
await test("een back-up maken en weer terugzetten", async () => {
  if(await pc.locator("#page-instellingen.active").count() === 0)
    await pc.click("#btnProfiel");
  await pc.click('.inst-btn[data-inst="database"]');
  const [download] = await Promise.all([
    pc.waitForEvent("download"),
    pc.click("#btnExportJson")
  ]);
  const bestand = path.join(map, "doorloop-backup.json");
  await download.saveAs(bestand);
  const back = JSON.parse(fs.readFileSync(bestand, "utf8"));
  eis(back.artikelen.length === 3, "drie artikelen in de back-up");
  eis(back.leveranciers.length === 2, "de leveranciers zitten erin");
  eis(back.gebruikers.length === 2, "de gebruikers ook");
  eis(back.mutaties.length > 10, "en de historie: " + back.mutaties.length);

  /* alles wissen en terugzetten */
  await pc.click('.inst-btn[data-inst="database"]');
  await pc.click("#btnWisAlles");
  await pc.waitForSelector("#ovConfirm.open");
  await pc.click("#cfOk");
  await pc.waitForFunction(() => db.artikelen.length === 0, null, { timeout: 15000 });

  await pc.click('.inst-btn[data-inst="database"]');
  await pc.setInputFiles("#fileJson", bestand);
  await pc.waitForSelector("#ovConfirm.open");
  await pc.click("#cfOk");
  await pc.waitForFunction(() => db.artikelen.length === 3, null, { timeout: 15000 });

  const na = await pc.evaluate(() => ({
    artikelen: db.artikelen.length,
    mutaties: db.mutatiesTotaal,
    leveranciers: db.leveranciers.length,
    verplaatsing: db.mutaties.some(m => m.type === "verplaatsing"),
    verpakking: db.artikelen.some(a => a.verpakking === 25),
    besteld: db.artikelen.some(a => a.besteld)
  }));
  eis(na.artikelen === 3, "artikelen terug");
  eis(na.mutaties > 10, "historie terug: " + na.mutaties);
  eis(na.leveranciers === 2, "leveranciers terug");
  eis(na.verplaatsing, "de verplaatsing staat er nog");
  eis(na.verpakking, "aantal per verpakking is bewaard");
  eis(na.besteld, "de besteld-tag is bewaard");
});

await test("er zijn geen javascriptfouten opgetreden", () => {
  const echt = jsFouten.filter(t => !/Failed to load resource|net::ERR|favicon/.test(t));
  eis(echt.length === 0, "fouten in de browser:\n     " + echt.join("\n     "));
});

console.log(`\nDoorloop: ${goed} geslaagd, ${fout} mislukt`);
fouten.forEach(([n, e]) => console.log(`  ✗ ${n}\n     ${e.message}`));
console.log(`  Plaatjes staan in test/schermen (${fs.readdirSync(schermen).length} stuks)`);

await browser.close();
s.close();
await db.sluit();
fs.rmSync(map, { recursive:true, force:true });
process.exit(fout ? 1 : 0);
