"use strict";
/* =====================================================================
   Stakkx — test/test-opslag-postgres.js
   Bewijst CRUD-pariteit van de Postgres-backend (opslag/postgres-driver.js
   + opslag/postgres-schema.js) t.o.v. de bestaande SQLite-backend, door een
   herkenbare deelverzameling van test-db.js's eigen scenario's tegen een
   echte Postgres-server te draaien. Latere mijlpalen breiden dit bestand
   uit met de omschakelflow (zie het plan, Fasering-stap 5).

   Draait ALLEEN als er een bereikbare Postgres-server is opgegeven —
   anders wordt er netjes overgeslagen (exit 0), zodat niemand zonder
   Docker vastloopt. Zet één van de volgende om dit uit te voeren:

     TEST_POSTGRES_URL=postgres://gebruiker:wachtwoord@host:poort/database
   of losse velden:
     TEST_PG_HOST=localhost TEST_PG_PORT=5432 TEST_PG_DATABASE=postgres
     TEST_PG_USER=postgres TEST_PG_PASSWORD=test TEST_PG_SSL=0

   Lokaal opzetten, bijvoorbeeld:
     docker run -d --name stakkx-test-pg -e POSTGRES_PASSWORD=test -p 5432:5432 postgres:16
     TEST_PG_HOST=localhost TEST_PG_PASSWORD=test npm run test:postgres
     docker rm -f stakkx-test-pg
   ===================================================================== */
process.removeAllListeners("warning");
const { test, eis, eisGelijk, eisFout, rapport } = require("./hulp.js");

function verbindingsgegevens(){
  if(process.env.TEST_POSTGRES_URL){
    const u = new URL(process.env.TEST_POSTGRES_URL);
    return {
      type: "postgres",
      host: u.hostname,
      port: Number(u.port) || 5432,
      database: (u.pathname || "/postgres").slice(1) || "postgres",
      user: decodeURIComponent(u.username || "postgres"),
      password: decodeURIComponent(u.password || ""),
      ssl: u.searchParams.get("ssl") === "1" || u.searchParams.get("sslmode") === "require"
    };
  }
  if(process.env.TEST_PG_HOST){
    return {
      type: "postgres",
      host: process.env.TEST_PG_HOST,
      port: Number(process.env.TEST_PG_PORT) || 5432,
      database: process.env.TEST_PG_DATABASE || "postgres",
      user: process.env.TEST_PG_USER || "postgres",
      password: process.env.TEST_PG_PASSWORD || "",
      ssl: process.env.TEST_PG_SSL === "1"
    };
  }
  return null;
}

async function draai(){
  const cfg = verbindingsgegevens();
  if(!cfg){
    console.log("Postgres-tests overgeslagen (geen TEST_POSTGRES_URL/TEST_PG_* ingesteld)");
    return;
  }

  const db = require("../db.js");
  /* Een schone lei: elke testrun begint met een leeg schema, anders lopen
     de "lege database"-verwachtingen hieronder niet en botsen SKU's met
     een vorige run tegen dezelfde server. Dit is toegestaan omdat deze
     tests bewust tegen een wegwerp-Postgres-server draaien (zie de
     docker-instructie hierboven), nooit tegen een echte installatie. */
  const { Client } = require("pg");
  const opruimClient = new Client({
    host: cfg.host, port: cfg.port, database: cfg.database,
    user: cfg.user, password: cfg.password, ssl: cfg.ssl ? {} : false
  });
  await opruimClient.connect();
  await opruimClient.query(
    "DROP TABLE IF EXISTS api_sleutels, sessies, verkoopregels, verkopen, bedrijven, " +
    "leveranciers, mutaties, fotos, artikelen, gebruikers, meta CASCADE");
  await opruimClient.end();

  const basis = (v) => Object.assign({ sku:"A-1", naam:"Doos", aantal:0, min:0, eenheid:"stuks" }, v);

  await db.open(cfg);

  await test("[pg] verse database heeft standaardinstellingen en versie 13", async () => {
    const s = await db.state();
    eisGelijk(s.artikelen, []);
    eisGelijk(s.mutaties, []);
    eis(s.inst.bedrijf === "Stakkx", "standaard bedrijfsnaam");
    eis((await db.schemaVersie()) === 13, "schemaversie 13, kreeg " + await db.schemaVersie());
    eisGelijk(db.actieveDriver(), { type: "postgres" }, "actieveDriver() klopt");
  });

  let art;
  await test("[pg] artikel aanmaken met beginvoorraad logt een mutatie", async () => {
    const r = await db.nieuwArtikel(basis({ sku:"SF-1001", naam:"Kartonnen doos", aantal:10, min:5, inkoop:"0,85" }), "Jesse");
    art = r.artikel;
    eis(art.id, "krijgt een id");
    eis(art.aantal === 10, "aantal klopt");
    eis(art.inkoop === 0.85, "komma-bedrag wordt 0.85, kreeg " + art.inkoop);
    eis(r.mutatie && r.mutatie.type === "in" && r.mutatie.naar === 10, "beginvoorraad geboekt");
    eis((await db.mutatiesTotaal()) === 1, "één mutatie");
  });

  await test("[pg] dubbele SKU wordt geweigerd", async () =>
    eisFout(() => db.nieuwArtikel(basis({ sku:"sf-1001" })), "bestaat al"));

  await test("[pg] boeken telt op en af, mutaties/historie kloppen", async () => {
    await db.boek({ artikelId: art.id, type:"in", aantal:5, door:"Jesse" });
    eis((await db.artikel(art.id)).aantal === 15, "10 + 5 = 15");
    await db.boek({ artikelId: art.id, type:"uit", aantal:3, door:"Jesse", notitie:"test" });
    eis((await db.artikel(art.id)).aantal === 12, "15 - 3 = 12");
    const { mutaties, totaal } = await db.mutatiesVanArtikel(art.id, 10);
    eis(totaal === 3, "drie mutaties (beginvoorraad + in + uit), kreeg " + totaal);
    eis(mutaties[0].type === "uit" && mutaties[0].naar === 12, "nieuwste eerst, kreeg " + JSON.stringify(mutaties[0]));
    const alle = await db.mutaties(10, 0);
    eis(alle.length === 3, "db.mutaties() (ORDER BY tijd, id — geen rowid) geeft ook 3 rijen");
  });

  await test("[pg] leverancier: aanmaken, wijzigen, verwijderen", async () => {
    const l = await db.nieuweLeverancier({ naam: "Verpakking BV", contact: "Piet", levertijd: 3 });
    eis(l.id, "krijgt een id");
    const gew = await db.wijzigLeverancier(l.id, { naam: "Verpakking BV", contact: "Piet Jansen", levertijd: 5 });
    eis(gew.contact === "Piet Jansen", "wijziging komt aan");
    await db.verwijderLeverancier(l.id);
    eis((await db.leveranciers()).every(x => x.id !== l.id), "weg na verwijderen");
  });

  await test("[pg] foto: BYTEA-rondje met echte binaire data", async () => {
    const kleinste = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
    const a = (await db.nieuwArtikel(basis({ sku:"SF-3000", foto: kleinste }))).artikel;
    eis(/^api\/foto\//.test(a.foto), "foto is een adres: " + a.foto);
    const f = await db.foto(a.id);
    eis(Buffer.isBuffer(f.data), "foto.data is een Buffer, kreeg " + typeof f.data);
    eis(f.data.length > 20, "foto-data staat echt in de database (" + f.data.length + " bytes)");
    eis(f.data.equals(Buffer.from(kleinste.split(",")[1], "base64")), "bytes komen ongeschonden terug");
  });

  await test("[pg] instellingen: zetten en teruglezen", async () => {
    await db.zetInst({ bedrijf: "Testbedrijf BV", skuPrefix: "TB-" });
    const i = await db.inst();
    eis(i.bedrijf === "Testbedrijf BV", "bedrijfsnaam onthouden");
    eis(i.skuPrefix === "TB-", "sku-prefix onthouden");
  });

  await test("[pg] verkoop met regels: voorraad, mutatie en totalen kloppen", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-4000", naam:"Widget", aantal:20, verkoop:"10,00", btw:21 }))).artikel;
    const b = (await db.nieuwArtikel(basis({ sku:"SF-4001", naam:"Gadget", aantal:5,  verkoop:"5,00",  btw:9  }))).artikel;
    const { verkoop, mutaties } = await db.nieuweVerkoop({
      regels: [{ artikelId: a.id, aantal: 3 }, { artikelId: b.id, aantal: 2 }],
      betaalwijze: "contant", gegeven: 50, door: "Jesse"
    });
    eis(verkoop.id, "bon heeft een id");
    eis(verkoop.regels.length === 2, "twee bonregels (ORDER BY id — geen rowid — werkt)");
    // 3x10,00 (21% btw) + 2x5,00 (9% btw) = 30 + 6,30 + 10 + 0,90 = 47,20
    eis(Math.abs(verkoop.totaal - 47.20) < 0.001, "totaal klopt, kreeg " + verkoop.totaal);
    eis(mutaties.length === 2, "twee voorraadmutaties (één per regel)");
    eis((await db.artikel(a.id)).aantal === 17, "20 - 3 = 17");
    eis((await db.artikel(b.id)).aantal === 3, "5 - 2 = 3");
    const opgehaald = await db.verkoop(verkoop.id);
    eisGelijk(opgehaald.regels.map(r => r.sku).sort(), ["SF-4000","SF-4001"], "verkoop(id) geeft dezelfde regels terug");
    const totalen = await db.verkoopTotalen({});
    eis(totalen.bonnen === 1, "verkoopTotalen ziet de bon");
  });

  await test("[pg] versienummer loopt op bij elke wijziging", async () => {
    const v = await db.versie();
    await db.boek({ artikelId: art.id, type:"in", aantal:1 });
    eis((await db.versie()) > v, "versie omhoog");
  });

  await test("[pg] wis(\"historie\"): multi-statement exec() werkt via het simple query protocol", async () => {
    eis((await db.mutatiesTotaal()) > 0, "er is historie vóór het wissen");
    await db.wis("historie");
    eis((await db.mutatiesTotaal()) === 0, "historie leeg na wis()");
    // artikelen en voorraad blijven staan, alleen de historie is weg
    eis((await db.artikelen()).length > 0, "artikelen blijven staan");
  });

  await test("[pg] mislukte actie verandert niets (transactie draait terug)", async () => {
    const voor = await db.state();
    try{ await db.nieuwArtikel(basis({ sku:"SF-1001", naam:"botsing" })); }catch(e){}
    const na = await db.state();
    eis(voor.artikelen.length === na.artikelen.length, "geen half aangemaakt artikel");
  });

  await db.sluit();

  const goed = await rapport("Postgres-opslag");
  if(!goed) process.exitCode = 1;
}

draai().catch(e => {
  console.error("\nPostgres-test kon niet draaien:", e.message);
  console.error(e.stack);
  process.exitCode = 1;
});
