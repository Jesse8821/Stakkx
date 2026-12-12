/* Browsertest voor bijwerken: wat de beheerder ziet bij Instellingen ›
   Mijn account, dat een medewerker het niet ziet, en het scherm dat
   iedereen krijgt terwijl de server opnieuw start. Installeren zelf wordt
   in test-update.js getest (zonder browser, in een nep-installatie). */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
function laadPlaywright(){
  for(const naam of ["playwright", "playwright-core"]){
    try{ return require(naam); }catch(e){}
  }
  console.error("Playwright is niet gevonden. Installeer het met:\n" +
                "  npm install playwright && npx playwright install chromium");
  process.exit(1);
}
const { chromium } = laadPlaywright();
const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-ui-upd-"));
process.env.STAKKX_DATA = map;
process.removeAllListeners("warning");

const server = require("../server.js");
const db = require("../db.js");
const U = require("../updater.js");
const zip = require("../zip.js");

let goed = 0, fout = 0;
const fouten = [];
async function test(naam, fn){
  process.stdout.write("  · " + naam + " ... ");
  try{ await fn(); goed++; console.log("ok"); }
  catch(e){ fout++; fouten.push([naam, e]); console.log("MISLUKT"); }
}
function eis(v, m){ if(!v) throw new Error(m || "verwachting klopt niet"); }

/* Een updateserver met een ondertekende versie 99.0.0, maar een zip die niet
   bij het controlegetal past: installeren moet dus netjes mislukken, zonder
   dat er in de echte programmamap iets verandert. */
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const sleutel = path.join(map, "test-sleutel.pem");
fs.writeFileSync(sleutel, publicKey.export({ type: "spki", format: "pem" }));
const manifest = { versie: "99.0.0", datum: "2026-12-04", bestand: "stakkx-99.zip",
  sha256: "0".repeat(64), grootte: 10, node: null,
  notities: { nl: "Mooie nieuwe dingen.", en: "Nice new things." } };
const aanbod = {
  "/latest.json": JSON.stringify({ manifest, handtekening: U.onderteken(manifest, privateKey) }),
  "/stakkx-99.zip": zip.maak([{ naam: "server.js", data: Buffer.from("x") }])
};
const upd = http.createServer((req, res) => {
  const b = aanbod[req.url];
  res.writeHead(b ? 200 : 404); res.end(b || "");
});
await new Promise(r => upd.listen(0, "127.0.0.1", r));
const bron = `http://127.0.0.1:${upd.address().port}/latest.json`;

const s = await server.start(0, { updateBron: bron, updateSleutel: sleutel, magHerstarten: true,
                                  updatesPlannen: false });
await new Promise(res => s.once("listening", res));
const adres = "http://127.0.0.1:" + s.address().port + "/";

const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});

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
const p = await browser.newPage();
await p.goto(adres);

async function naarAccount(){
  if(!(await p.locator("#page-instellingen.active").count())) await p.click("#btnProfiel");
  await p.click('.inst-btn[data-inst="account"]');
}

await test("een beheerder ziet het updateblok, nog niet gecontroleerd", async () => {
  await p.waitForSelector("#inlogEerste:not([hidden])");
  await p.fill("#eersteNaam", "Jesse");
  await p.fill("#eerstePin", "1234");
  await p.fill("#eersteHerhaal", "1234");
  await p.click("#eersteOk");
  await p.waitForSelector("#dashStats .stat");
  await naarAccount();
  eis(await p.locator("#updBlok").isVisible(), "blok zichtbaar");
  await p.waitForFunction(() => document.querySelector("#updStatus").textContent !== "—");
  const t = await p.textContent("#updStatus");
  eis(/Nog niet gecontroleerd/.test(t), t);
  eis(!(await p.locator("#btnUpdInstalleer").isVisible()), "nog geen installeerknop");
});

await test("controleren toont de nieuwe versie met wat er nieuw is", async () => {
  await p.click("#btnUpdControleer");
  await p.waitForFunction(() => /99\.0\.0/.test(document.querySelector("#updStatus").textContent));
  eis(await p.locator("#btnUpdInstalleer").isVisible(), "installeerknop zichtbaar");
  eis(/Bijwerken naar 99\.0\.0/.test(await p.textContent("#btnUpdInstalleer")));
  /* geen hele changelog meer in het blok, wel een link naar de releases */
  eis(await p.locator("#updNotities a[href*='github.com']").count() === 1, "link naar wat er nieuw is");
});

await test("een mislukte download wordt gemeld en er verandert niets", async () => {
  const voor = fs.readFileSync(new URL("../server.js", import.meta.url), "utf8");
  await p.click("#btnUpdInstalleer");
  await p.waitForSelector("#ovConfirm.open");
  eis(/99\.0\.0/.test(await p.textContent("#cfTekst")), "bevestiging noemt de versie");
  await p.click("#cfOk");
  await p.waitForFunction(() => /controlegetal/.test(document.querySelector("#updStatus").textContent), null, { timeout: 8000 });
  eis(fs.readFileSync(new URL("../server.js", import.meta.url), "utf8") === voor, "server.js onveranderd");
  eis(await p.locator("#btnUpdInstalleer").isVisible(), "opnieuw proberen kan");
});

await test("in het Engels", async () => {
  await p.evaluate(async () => { await fetch("api/taal", { method:"POST",
    headers:{ "Content-Type":"application/json" }, body: JSON.stringify({ taal:"en" }) }); });
  await p.reload();
  await p.waitForSelector("#dashStats .stat");
  await naarAccount();
  await p.click("#btnUpdControleer");
  await p.waitForFunction(() => /available/.test(document.querySelector("#updStatus").textContent));
  eis(/Update to 99\.0\.0/.test(await p.textContent("#btnUpdInstalleer")));
  eis(await p.locator("#updNotities a[href*='github.com']").count() === 1, "link naar wat er nieuw is");
  await p.evaluate(async () => { await fetch("api/taal", { method:"POST",
    headers:{ "Content-Type":"application/json" }, body: JSON.stringify({ taal:"nl" }) }); });
});

await test("tijdens het herstarten ziet iedereen een melding; een nieuwe versie herlaadt het scherm", async () => {
  await p.reload();
  await p.waitForSelector("#dashStats .stat");
  await p.evaluate(() => bekijkAppVersie({ herstart: true, app: appVersie }));
  eis(await p.locator("#bijwerkScherm").isVisible(), "bijwerkscherm zichtbaar");
  const herladen = p.waitForEvent("load");
  await p.evaluate(() => bekijkAppVersie({ app: "99.0.0" }));
  await herladen;
  eis(!(await p.locator("#bijwerkScherm").count()), "na herladen weg");
});

await test("komt dezelfde versie terug na een herstart, dan is het teruggedraaid", async () => {
  await p.waitForSelector("#dashStats .stat");
  await p.waitForFunction(() => !!appVersie);
  await p.evaluate(() => { bekijkAppVersie({ herstart: true }); bijwerkWeg = true; bekijkAppVersie({ app: appVersie }); });
  eis(!(await p.locator("#bijwerkScherm").count()), "scherm weg");
  eis(/teruggedraaid/.test(await p.textContent("#toasts")), "melding dat het mislukt is");
});

await test("een medewerker ziet het updateblok niet en mag er niet bij", async () => {
  await p.evaluate(async () => {
    await fetch("api/gebruikers", { method:"POST", headers:{ "Content-Type":"application/json" },
      body: JSON.stringify({ naam:"Anke", pincode:"5678", rol:"medewerker" }) });
    await fetch("api/inloggen", { method:"POST", headers:{ "Content-Type":"application/json" },
      body: JSON.stringify({ naam:"Anke", pincode:"5678" }) });
  });
  await p.reload();
  await p.waitForSelector("#dashStats .stat");
  await naarAccount();
  eis(!(await p.locator("#updBlok").isVisible()), "blok verborgen");
  const st = await p.evaluate(async () => (await fetch("api/update")).status);
  eis(st === 403, "server zegt 403, kreeg " + st);
});

await browser.close();
s.close(); upd.close();
await db.sluit();
console.log(`\nBijwerken (browser): ${goed} geslaagd, ${fout} mislukt`);
fouten.forEach(([n, e]) => console.log(`  ✗ ${n}\n     ${e.message}`));
fs.rmSync(map, { recursive: true, force: true });
process.exit(fout ? 1 : 0);
