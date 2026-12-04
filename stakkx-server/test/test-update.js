"use strict";
/* Tests voor het zelf bijwerken: zip, handtekening, installeren, de
   beveiliging tegen nep- of kapotte updates, en terugdraaien. Alles in een
   tijdelijke map met een nep-installatie en een eigen mini-updateserver. */
process.removeAllListeners("warning");
const fs     = require("node:fs");
const os     = require("node:os");
const path   = require("node:path");
const http   = require("node:http");
const crypto = require("node:crypto");
const { test, eis, eisGelijk, eisFout, rapport } = require("./hulp.js");

const zip = require("../zip.js");
const U = require("../updater.js");
const { herstel } = require("../herstel.js");
const { maakRelease } = require("../ontwikkeling/release/maak-release.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "stakkx-upd-"));
const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const PUB  = publicKey.export({ type: "spki", format: "pem" });
const PRIV = privateKey.export({ type: "pkcs8", format: "pem" });
const vreemd = crypto.generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" });

/* Een nep-installatie van versie 1.0.0 met een database en gebruikersdata. */
function maakInstallatie(naam){
  const map = path.join(tmp, naam);
  const schrijf = (rel, inhoud) => {
    const p = path.join(map, ...rel.split("/"));
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, inhoud);
  };
  schrijf("package.json", JSON.stringify({ version: "1.0.0", engines: { node: ">=18" } }));
  schrijf("server.js", "// versie 1");
  schrijf("public/Stakkx.html", "<html>v1</html>");
  schrijf("oud-bestand.js", "// blijft staan");
  schrijf("start.bat", "@echo v1");
  schrijf("update-sleutel.pem", PUB);
  schrijf("data/stakkx.db", "DATABASE-V1");
  schrijf("data/backups/kopie.db", "KOPIE");
  schrijf("node_modules/pg/index.js", "// pakket");
  return map;
}

/* Wat er in de zip van versie 2.0.0 zit. */
function releaseBestanden(extra){
  return [
    { naam: "package.json", data: Buffer.from(JSON.stringify({ version: "2.0.0", engines: { node: ">=18" } })) },
    { naam: "server.js", data: Buffer.from("// versie 2") },
    { naam: "public/Stakkx.html", data: Buffer.from("<html>v2</html>") },
    { naam: "nieuw/hulp.js", data: Buffer.from("// nieuw in v2") },
    { naam: "start.bat", data: Buffer.from("@echo v2") },
    { naam: "update-sleutel.pem", data: Buffer.from(PUB) },
    ...(extra || [])
  ];
}

/* Mini-updateserver: serveert wat er in `aanbod` staat. */
const aanbod = {};
let teller = { latest: 0, zip: 0 };
const srv = http.createServer((req, res) => {
  const p = req.url.split("?")[0];
  if(p === "/latest.json") teller.latest++;
  if(p.endsWith(".zip")) teller.zip++;
  if(!(p in aanbod)){ res.writeHead(404); return res.end("weg"); }
  res.writeHead(200); res.end(aanbod[p]);
});

function publiceer(bestanden, o){
  const opt = o || {};
  const buf = zip.maak(bestanden);
  const manifest = {
    versie: opt.versie || "2.0.0", datum: "2026-12-04", bestand: "stakkx-2.0.0.zip",
    sha256: opt.sha || U.sha256(buf), grootte: buf.length, node: opt.node || null,
    notities: { nl: "Nieuw!", en: "New!" }
  };
  aanbod["/stakkx-2.0.0.zip"] = opt.zipAnders || buf;
  aanbod["/latest.json"] = JSON.stringify({ manifest, handtekening: U.onderteken(manifest, opt.sleutel || PRIV) });
}

function updater(map, extra){
  let herstart = 0;
  const u = U.maakUpdater(Object.assign({
    map, data: path.join(map, "data"), versie: "1.0.0",
    bron: basis + "latest.json",
    magHerstarten: true,
    dbBestand: path.join(map, "data", "stakkx.db"),
    backup: () => {
      const k = path.join(map, "data", "backups", "voor-update.db");
      fs.copyFileSync(path.join(map, "data", "stakkx.db"), k);
      return k;
    },
    herstart: async () => { herstart++; }
  }, extra || {}));
  u.herstarts = () => herstart;
  return u;
}

const lees = (map, rel) => fs.readFileSync(path.join(map, ...rel.split("/")), "utf8");
const bestaat = (map, rel) => fs.existsSync(path.join(map, ...rel.split("/")));
let basis = "";

(async () => {
  await new Promise(r => srv.listen(0, "127.0.0.1", r));
  basis = `http://127.0.0.1:${srv.address().port}/`;

  /* ---------- zip ---------- */
  await test("zip: inpakken en uitpakken geeft precies hetzelfde terug", () => {
    const groot = crypto.randomBytes(5000);
    const herhaal = Buffer.from("abc".repeat(10000));
    const uit = zip.lees(zip.maak([
      { naam: "a.txt", data: Buffer.from("hallo") },
      { naam: "map/ü-ñ.bin", data: groot },
      { naam: "leeg.txt", data: Buffer.alloc(0) },
      { naam: "veel.txt", data: herhaal }
    ]));
    eisGelijk(uit.map(b => b.naam), ["a.txt", "map/ü-ñ.bin", "leeg.txt", "veel.txt"]);
    eis(uit[1].data.equals(groot) && uit[3].data.equals(herhaal) && uit[2].data.length === 0);
  });

  await test("zip: een beschadigd bestand wordt geweigerd", async () => {
    const buf = zip.maak([{ naam: "a.txt", data: Buffer.from("hallo wereld, hallo wereld") }]);
    const kapot = Buffer.from(buf); kapot[35] ^= 0xff;
    await eisFout(() => zip.lees(kapot));
    await eisFout(() => zip.lees(buf.slice(0, 20)), "geen geldig");
  });

  /* ---------- losse onderdelen ---------- */
  await test("versies worden als getal vergeleken", () => {
    eisGelijk(U.vergelijk("2.10.0", "2.9.9"), 1);
    eisGelijk(U.vergelijk("2.5", "2.5.0"), 0);
    eisGelijk(U.vergelijk("1.0.0", "1.0.1"), -1);
  });

  await test("paden buiten de programmamap of in data/ zijn verboden", () => {
    for(const p of ["../x.js", "/etc/x", "C:/x", "a/../../b", "data/stakkx.db", "DATA/x", "node_modules/pg/x.js", "_vorige-versie/x", "a//b"])
      eisGelijk(U.veiligPad(p), null, p);
    eisGelijk(U.veiligPad("public\\Stakkx.html"), "public/Stakkx.html");
  });

  await test("handtekening: klopt met de eigen sleutel, niet met een andere of na knoeien", () => {
    const m = { versie: "2.0.0", b: [1, { z: 1, a: 2 }] };
    const h = U.onderteken(m, PRIV);
    eis(U.klopt({ b: [1, { a: 2, z: 1 }], versie: "2.0.0" }, h, PUB), "volgorde van sleutels maakt niet uit");
    eis(!U.klopt(Object.assign({}, m, { versie: "2.0.1" }), h, PUB), "gewijzigd manifest");
    eis(!U.klopt(m, U.onderteken(m, vreemd), PUB), "andere sleutel");
    eis(!U.klopt(m, "onzin", PUB));
  });

  /* ---------- controleren ---------- */
  await test("controleren vindt een nieuwere versie", async () => {
    publiceer(releaseBestanden());
    const s = await updater(maakInstallatie("c1")).controleer();
    eisGelijk(s.fout, null);
    eisGelijk(s.beschikbaar.versie, "2.0.0");
    eisGelijk(s.beschikbaar.notities.nl, "Nieuw!");
  });

  await test("dezelfde of een oudere versie wordt niet aangeboden", async () => {
    publiceer(releaseBestanden(), { versie: "1.0.0" });
    const s = await updater(maakInstallatie("c2")).controleer();
    eisGelijk(s.beschikbaar, null);
    eisGelijk(s.fout, null);
  });

  await test("een update met een vreemde handtekening wordt niet vertrouwd", async () => {
    publiceer(releaseBestanden(), { sleutel: vreemd });
    const s = await updater(maakInstallatie("c3")).controleer();
    eisGelijk(s.beschikbaar, null);
    eis(/handtekening/.test(s.fout), s.fout);
  });

  await test("zonder update-sleutel wordt er niets opgehaald", async () => {
    const map = maakInstallatie("c4");
    fs.unlinkSync(path.join(map, "update-sleutel.pem"));
    teller.latest = 0;
    const s = await updater(map).controleer();
    eis(!s.sleutel && /update-sleutel/.test(s.fout));
    eisGelijk(teller.latest, 0);
  });

  await test("een onbereikbare updateserver geeft een nette melding", async () => {
    const s = await updater(maakInstallatie("c5"), { bron: "http://127.0.0.1:1/latest.json" }).controleer();
    eisGelijk(s.beschikbaar, null);
    eis(s.fout && s.fout.length > 0);
  });

  /* ---------- installeren ---------- */
  await test("installeren vervangt het programma en laat de gegevens van de klant staan", async () => {
    publiceer(releaseBestanden());
    const map = maakInstallatie("i1");
    const u = updater(map);
    await u.controleer();
    const uit = await u.installeer();
    eisGelijk(uit.naar, "2.0.0");
    eisGelijk(lees(map, "server.js"), "// versie 2");
    eisGelijk(lees(map, "public/Stakkx.html"), "<html>v2</html>");
    eisGelijk(lees(map, "nieuw/hulp.js"), "// nieuw in v2");
    eisGelijk(lees(map, "oud-bestand.js"), "// blijft staan", "bestanden die niet in de release staan blijven");
    eisGelijk(lees(map, "data/stakkx.db"), "DATABASE-V1");
    eisGelijk(lees(map, "data/backups/kopie.db"), "KOPIE");
    eisGelijk(lees(map, "node_modules/pg/index.js"), "// pakket");
    /* de oude bestanden staan klaar om terug te zetten */
    eisGelijk(lees(map, "_vorige-versie/1.0.0/server.js"), "// versie 1");
    eis(!bestaat(map, "_vorige-versie/1.0.0/update-sleutel.pem"), "ongewijzigde bestanden worden niet gekopieerd");
    eisGelijk(u.herstarts(), 1);
    const st = JSON.parse(lees(map, "data/update.json"));
    eisGelijk([st.van, st.naar, st.fase], ["1.0.0", "2.0.0", "geinstalleerd"]);
    eisGelijk(st.toegevoegd, ["nieuw/hulp.js"]);
  });

  await test("start.bat wordt niet overschreven terwijl hij draait, maar komt als .nieuw", async () => {
    publiceer(releaseBestanden());
    const map = maakInstallatie("i2");
    const u = updater(map);
    await u.controleer(); await u.installeer();
    eisGelijk(lees(map, "start.bat"), "@echo v1");
    eisGelijk(lees(map, "start.bat.nieuw"), "@echo v2");
  });

  await test("na het opstarten van de nieuwe versie staat de update op 'gelukt'", async () => {
    publiceer(releaseBestanden());
    const map = maakInstallatie("i3");
    const u = updater(map);
    await u.controleer(); await u.installeer();
    const nieuw = U.maakUpdater({ map, data: path.join(map, "data"), versie: "2.0.0" });
    eisGelijk(nieuw.naStart().fase, "gelukt");
    eisGelijk(nieuw.status().vorige.naar, "2.0.0");
    /* en dan valt er niets meer terug te draaien */
    eisGelijk(herstel(map, path.join(map, "data")).gedaan, false);
  });

  await test("installeren zonder de herstartlus van start.bat mag niet", async () => {
    publiceer(releaseBestanden());
    const map = maakInstallatie("i4");
    const u = updater(map, { magHerstarten: false });
    await u.controleer();
    await eisFout(() => u.installeer(), "start.bat");
    eisGelijk(lees(map, "server.js"), "// versie 1");
  });

  await test("een download met het verkeerde controlegetal wordt niet geïnstalleerd", async () => {
    publiceer(releaseBestanden(), { zipAnders: zip.maak([{ naam: "server.js", data: Buffer.from("kwaad") }]) });
    const map = maakInstallatie("i5");
    const u = updater(map);
    await u.controleer();
    await eisFout(() => u.installeer(), "controlegetal");
    eisGelijk(lees(map, "server.js"), "// versie 1");
    eisGelijk(u.status().bezig, null, "na een fout kan het opnieuw geprobeerd worden");
  });

  await test("een zip die in data/ of buiten de map wil schrijven wordt geweigerd", async () => {
    for(const slecht of ["data/stakkx.db", "../buiten.js"]){
      publiceer(releaseBestanden([{ naam: slecht, data: Buffer.from("weg ermee") }]));
      const map = maakInstallatie("i6-" + slecht.length);
      const u = updater(map);
      await u.controleer();
      await eisFout(() => u.installeer(), "niet mag");
      eisGelijk(lees(map, "data/stakkx.db"), "DATABASE-V1");
      eisGelijk(lees(map, "server.js"), "// versie 1");
      eis(!fs.existsSync(path.join(map, "..", "buiten.js")));
    }
  });

  await test("een zip waarvan de versie niet klopt met de aankondiging wordt geweigerd", async () => {
    const b = releaseBestanden();
    b[0] = { naam: "package.json", data: Buffer.from(JSON.stringify({ version: "1.9.0" })) };
    publiceer(b);
    const map = maakInstallatie("i7");
    const u = updater(map);
    await u.controleer();
    await eisFout(() => u.installeer(), "1.9.0");
    eisGelijk(lees(map, "server.js"), "// versie 1");
  });

  await test("een update die een nieuwere Node nodig heeft wordt niet geïnstalleerd", async () => {
    publiceer(releaseBestanden(), { node: ">=99.0.0" });
    const map = maakInstallatie("i8");
    const u = updater(map);
    await u.controleer();
    await eisFout(() => u.installeer(), "Node.js 99");
    eisGelijk(lees(map, "server.js"), "// versie 1");
  });

  /* ---------- terugdraaien ---------- */
  await test("herstel: start de nieuwe versie niet op, dan komt alles van vóór de update terug", async () => {
    publiceer(releaseBestanden());
    const map = maakInstallatie("h1");
    const u = updater(map);
    await u.controleer(); await u.installeer();
    /* de nieuwe versie heeft de database al omgebouwd en crasht dan */
    fs.writeFileSync(path.join(map, "data", "stakkx.db"), "DATABASE-V2-HALF");
    fs.writeFileSync(path.join(map, "data", "stakkx.db-wal"), "wal");
    const uit = herstel(map, path.join(map, "data"));
    eis(uit.gedaan);
    eisGelijk(lees(map, "server.js"), "// versie 1");
    eisGelijk(lees(map, "public/Stakkx.html"), "<html>v1</html>");
    eis(!bestaat(map, "nieuw/hulp.js"), "nieuwe bestanden zijn weg");
    eis(!bestaat(map, "start.bat.nieuw"), "de nieuwe start.bat is weg");
    eisGelijk(lees(map, "start.bat"), "@echo v1");
    eisGelijk(lees(map, "data/stakkx.db"), "DATABASE-V1");
    eis(!bestaat(map, "data/stakkx.db-wal"));
    eisGelijk(JSON.parse(lees(map, "data/update.json")).fase, "teruggezet");
    /* tweede keer: niets meer te doen, zodat start.bat niet blijft herstarten */
    eisGelijk(herstel(map, path.join(map, "data")).gedaan, false);
  });

  await test("herstel gebruikt de verste databasekopie (van het moment van herstarten)", async () => {
    publiceer(releaseBestanden());
    const map = maakInstallatie("h2");
    const u = updater(map);
    await u.controleer(); await u.installeer();
    const laatste = path.join(map, "data", "backups", "voor-herstart.db");
    fs.writeFileSync(laatste, "DATABASE-V1-MET-LAATSTE-BOEKING");
    u.zetDbKopie(laatste);
    fs.writeFileSync(path.join(map, "data", "stakkx.db"), "KAPOT");
    herstel(map, path.join(map, "data"));
    eisGelijk(lees(map, "data/stakkx.db"), "DATABASE-V1-MET-LAATSTE-BOEKING");
  });

  await test("zonder update is er niets terug te zetten", () => {
    const map = maakInstallatie("h3");
    eisGelijk(herstel(map, path.join(map, "data")).gedaan, false);
    eisGelijk(lees(map, "server.js"), "// versie 1");
  });

  /* ---------- het releasescript ---------- */
  await test("maak-release maakt een zip en latest.json die de updater accepteert", async () => {
    const bron = maakInstallatie("r-bron");
    fs.writeFileSync(path.join(bron, "package.json"), JSON.stringify({ version: "2.0.0", engines: { node: ">=18" } }));
    fs.mkdirSync(path.join(bron, "test")); fs.writeFileSync(path.join(bron, "test", "t.js"), "x");
    fs.writeFileSync(path.join(tmp, "prive.pem"), PRIV);
    const uitMap = path.join(tmp, "release");
    const r = maakRelease({ server: bron, priveSleutel: path.join(tmp, "prive.pem"), uitMap,
                            urlBasis: basis, nl: "Test" });
    const namen = zip.lees(fs.readFileSync(r.zip)).map(b => b.naam);
    eis(namen.includes("server.js") && namen.includes("public/Stakkx.html"));
    eis(!namen.some(n => n.startsWith("data/") || n.startsWith("node_modules/") || n.startsWith("test/")), namen.join(","));

    aanbod["/latest.json"] = fs.readFileSync(r.latest);
    aanbod["/stakkx-2.0.0.zip"] = fs.readFileSync(r.zip);
    const map = maakInstallatie("r-doel");
    const u = updater(map);
    const s = await u.controleer();
    eisGelijk(s.beschikbaar && s.beschikbaar.versie, "2.0.0", s.fout);
    await u.installeer();
    eisGelijk(JSON.parse(lees(map, "package.json")).version, "2.0.0");
    eisGelijk(lees(map, "data/stakkx.db"), "DATABASE-V1");
  });

  await test("maak-release weigert een geheime sleutel die niet bij update-sleutel.pem past", async () => {
    const bron = maakInstallatie("r-fout");
    fs.writeFileSync(path.join(tmp, "vreemd.pem"), vreemd);
    await eisFout(() => maakRelease({ server: bron, priveSleutel: path.join(tmp, "vreemd.pem"),
                                     uitMap: path.join(tmp, "release2") }), "past niet");
  });

  srv.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  await rapport("Bijwerken");
})();
