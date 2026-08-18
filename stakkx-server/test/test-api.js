"use strict";
/* Tests op de server: de weg die de browser aflegt. */
process.removeAllListeners("warning");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, eis, eisGelijk, eisFout, rapport } = require("./hulp.js");

const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-api-"));
process.env.STAKKX_DATA = map;

const server = require("../server.js");
const db = require("../db.js");

let basisUrl = "";

async function vraag(pad, opties){
  const o = Object.assign({}, opties || {});
  o.headers = Object.assign({}, o.headers);
  if(o.body !== undefined && typeof o.body !== "string"){
    o.body = JSON.stringify(o.body);
    o.headers["Content-Type"] = "application/json";
  }
  const r = await fetch(basisUrl + pad, o);
  let data = null;
  try{ data = await r.json(); }catch(e){}
  if(!r.ok) throw new Error((data && data.fout) || ("status " + r.status));
  return data;
}

(async () => {
  const s = server.start(0);
  await new Promise(res => s.once("listening", res));
  basisUrl = "http://127.0.0.1:" + s.address().port + "/";

  await test("de app zelf wordt geserveerd", async () => {
    const r = await fetch(basisUrl);
    eis(r.ok, "hoofdpagina komt binnen");
    const t = await r.text();
    eis(t.includes("Stakkx"), "het is de app");
    eis(!t.includes('localStorage.getItem(KEY)'), "de oude browseropslag zit er niet meer in");
  });

  await test("state ophalen", async () => {
    const st = await vraag("api/state");
    eisGelijk(st.artikelen, []);
    eis(st.versie >= 1, "versie aanwezig");
    eis(st.mutatieVenster > 0, "vensterlengte meegestuurd");
  });

  let art;
  await test("artikel aanmaken via de API", async () => {
    const r = await vraag("api/artikelen", { method:"POST", body:{
      sku:"SF-1001", naam:"Kartonnen doos", aantal:100, min:20, eenheid:"stuks",
      inkoop:"0,85", verkoop:"1,95", btw:21, door:"Jesse" } });
    art = r.artikel;
    eis(art.aantal === 100, "aantal klopt");
    eis(r.mutatie.notitie === "Beginvoorraad", "beginvoorraad geboekt");
    eis(r.versie > 1, "versienummer meegestuurd");
  });

  await test("dubbele SKU geeft een leesbare fout", () =>
    eisFout(() => vraag("api/artikelen", { method:"POST", body:{ sku:"sf-1001", naam:"x" } }), "bestaat al"));

  await test("50 boekingen tegelijk gaan geen van alle verloren", async () => {
    /* Dit is precies wat in de losse-bestandsversie misging: twee mensen
       lezen hetzelfde aantal en schrijven allebei hun eigen uitkomst terug. */
    const opdrachten = [];
    for(let i = 0; i < 30; i++)
      opdrachten.push(vraag("api/boekingen", { method:"POST",
        body:{ artikelId: art.id, type:"uit", aantal:1, door:"Anna" } }));
    for(let i = 0; i < 20; i++)
      opdrachten.push(vraag("api/boekingen", { method:"POST",
        body:{ artikelId: art.id, type:"in", aantal:2, door:"Bram" } }));
    await Promise.all(opdrachten);
    const st = await vraag("api/state");
    const a = st.artikelen.find(x => x.id === art.id);
    eis(a.aantal === 100 - 30 + 40, `verwacht 110, kreeg ${a.aantal}`);
    eis(st.mutatiesTotaal === 51, `51 mutaties (1 begin + 50), kreeg ${st.mutatiesTotaal}`);
  });

  await test("te veel uitboeken wordt geweigerd met uitleg", () =>
    eisFout(() => vraag("api/boekingen", { method:"POST",
      body:{ artikelId: art.id, type:"uit", aantal:100000 } }), "liggen maar"));

  await test("correctie zet het aantal precies goed", async () => {
    const r = await vraag("api/boekingen", { method:"POST",
      body:{ artikelId: art.id, type:"correctie", aantal:42, door:"Jesse", notitie:"geteld" } });
    eis(r.artikel.aantal === 42, "aantal is 42");
    eis(r.mutatie.type === "correctie", "type klopt");
  });

  await test("foto opslaan en weer ophalen", async () => {
    const gif = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
    const r = await vraag("api/artikelen/" + art.id, { method:"PUT", body:{
      sku:"SF-1001", naam:"Kartonnen doos", min:20, eenheid:"stuks", foto: gif } });
    eis(/^api\/foto\//.test(r.artikel.foto), "adres van de foto: " + r.artikel.foto);
    const f = await fetch(basisUrl + r.artikel.foto);
    eis(f.ok, "foto komt binnen");
    eis(f.headers.get("content-type") === "image/gif", "juiste soort");
    const etag = f.headers.get("etag");
    const nogmaals = await fetch(basisUrl + r.artikel.foto, { headers:{ "If-None-Match": etag } });
    eis(nogmaals.status === 304, "tweede keer uit de cache van de browser");
  });

  await test("besteld-tag zetten en weghalen", async () => {
    const aan = await vraag("api/artikelen/" + art.id + "/besteld",
      { method:"POST", body:{ door:"Jesse", notitie:"bij Verpakking BV" } });
    eis(aan.artikel.besteld.notitie === "bij Verpakking BV", "notitie bewaard");
    const uit = await vraag("api/artikelen/" + art.id + "/besteld", { method:"DELETE" });
    eis(!uit.artikel.besteld, "tag weg");
  });

  await test("gebruikers via de API", async () => {
    await vraag("api/gebruikers", { method:"POST", body:{ naam:"Jesse" } });
    const r = await vraag("api/gebruikers", { method:"POST", body:{ naam:"Anna" } });
    eisGelijk(r.gebruikers, ["Anna","Jesse"]);
    const h = await vraag("api/gebruikers/Anna", { method:"PUT", body:{ naam:"Anna de Vries" } });
    eis(h.gebruikers.includes("Anna de Vries"), "hernoemd");
    const tel = await vraag("api/gebruikers/tellingen");
    eis(typeof tel === "object", "tellingen komen binnen");
  });

  await test("naam met apostrof overleeft de reis heen en terug", async () => {
    const r = await vraag("api/gebruikers", { method:"POST", body:{ naam:"O'Brien" } });
    eis(r.gebruikers.includes("O'Brien"), "O'Brien staat erin");
    const weg = await vraag("api/gebruikers/" + encodeURIComponent("O'Brien"), { method:"DELETE" });
    eis(!weg.gebruikers.includes("O'Brien"), "en is weer weg");
  });

  await test("instellingen opslaan", async () => {
    const r = await vraag("api/inst", { method:"PUT", body:{
      bedrijf:"Magazijn Jansen", thema:"licht", accent:"#22cc88", skuPrefix:"MJ-", skuStart:200 } });
    eisGelijk(r.inst.bedrijf, "Magazijn Jansen");
    const st = await vraag("api/state");
    eisGelijk(st.inst.accent, "#22cc88");
  });

  await test("volgende SKU volgt de instellingen", async () => {
    const r = await vraag("api/volgende-sku");
    eis(r.sku.startsWith("MJ-"), "eigen voorvoegsel: " + r.sku);
  });

  await test("CSV-rijen importeren", async () => {
    const r = await vraag("api/import/rijen", { method:"POST", body:{ rijen:[
      { sku:"CSV-1", naam:"Doos klein", aantal:12, min:4, inkoop:"0,55" },
      { sku:"CSV-2", naam:"Doos groot", aantal:0,  min:2 } ] } });
    eisGelijk(r, { nieuw:2, bij:0, versie:r.versie });
  });

  await test("mutaties van één artikel", async () => {
    const r = await vraag("api/artikelen/" + art.id + "/mutaties?limiet=5");
    eis(r.totaal >= 50, "alle mutaties geteld: " + r.totaal);
    eis(r.mutaties.length === 5, "vijf teruggegeven");
  });

  await test("back-up downloaden bevat alles", async () => {
    const r = await fetch(basisUrl + "api/backup.json");
    eis(r.headers.get("content-disposition").includes("stakkx-backup"), "wordt als bestand aangeboden");
    const b = await r.json();
    eis(b.artikelen.length >= 3, "artikelen erin");
    eis(b.mutaties.length >= 50, "volledige historie erin, niet alleen het venster");
    eis(b.artikelen.some(a => String(a.foto).startsWith("data:")), "foto's zitten in de back-up");
  });

  await test("een wijziging bereikt de andere computers (server-sent events)", async () => {
    const ac = new AbortController();
    const r = await fetch(basisUrl + "api/events", { signal: ac.signal });
    const lezer = r.body.getReader();
    const eerste = new TextDecoder().decode((await lezer.read()).value);
    eis(eerste.includes("versie"), "eerste bericht bevat het versienummer");

    const wacht = lezer.read();
    await vraag("api/gebruikers", { method:"POST", body:{ naam:"Testpersoon" } });
    const tweede = new TextDecoder().decode((await wacht).value);
    const nieuw = JSON.parse(tweede.replace(/^data: /, "").trim());
    const nu = await vraag("api/versie");
    eis(nieuw.versie === nu.versie, `melding ${nieuw.versie} hoort bij ${nu.versie}`);
    ac.abort();
  });

  await test("de server maakt automatisch back-ups", async () => {
    const r = await vraag("api/backup/nu", { method:"POST" });
    eis(fs.existsSync(r.bestand), "back-upbestand bestaat");
    const kopieen = fs.readdirSync(path.join(map, "backups")).filter(n => n.endsWith(".db"));
    eis(kopieen.length >= 1, "er staan kopieën in de back-upmap");
  });

  await test("back-up terugzetten herstelt de hele stand", async () => {
    const back = await (await fetch(basisUrl + "api/backup.json")).json();
    const aantal = back.artikelen.length;
    await vraag("api/wissen", { method:"POST", body:{ wat:"alles" } });
    eisGelijk((await vraag("api/state")).artikelen, [], "leeg na wissen");
    const r = await vraag("api/import/backup", { method:"POST", body: back });
    eis(r.artikelen === aantal, `${aantal} artikelen terug, kreeg ${r.artikelen}`);
    const st = await vraag("api/state");
    eis(st.artikelen.length === aantal, "ook echt in de state");
  });

  await test("onbekend adres geeft 404, geen crash", async () => {
    const r = await fetch(basisUrl + "api/bestaat-niet");
    eis(r.status === 404, "404");
  });

  await test("onleesbare invoer geeft een nette fout", async () => {
    const r = await fetch(basisUrl + "api/artikelen",
      { method:"POST", headers:{ "Content-Type":"application/json" }, body:"{kapot" });
    eis(r.status === 400, "400, kreeg " + r.status);
    const d = await r.json();
    eis(d.fout, "met uitleg");
  });

  await test("pad-truc naar bestanden buiten de map werkt niet", async () => {
    const r = await fetch(basisUrl + "../db.js");
    eis(r.status === 404 || r.status === 403, "geen toegang, kreeg " + r.status);
  });

  await rapport("Server");
  s.close();
  db.sluit();
  fs.rmSync(map, { recursive:true, force:true });
  process.exit(process.exitCode || 0);
})();
