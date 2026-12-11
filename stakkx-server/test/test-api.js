"use strict";
/* Tests op de server: de weg die de browser aflegt. */
process.removeAllListeners("warning");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const http = require("node:http");
const { test, eis, eisGelijk, eisFout, rapport } = require("./hulp.js");

/* Wachten tot iets waar is; de webhook gaat op de achtergrond weg, dus het
   antwoord van de server komt eerder dan het bericht bij de ontvanger. */
async function wachtOp(fn, ms = 4000){
  const eind = Date.now() + ms;
  while(Date.now() < eind){
    if(fn()) return true;
    await new Promise(r => setTimeout(r, 25));
  }
  throw new Error("te lang gewacht");
}

const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-api-"));
process.env.STAKKX_DATA = map;

const server = require("../server.js");
const db = require("../db.js");

let basisUrl = "";
let koekje = "";          // de sleutel van de sessie, net als in een browser

async function rauw(pad, opties){
  const o = Object.assign({}, opties || {});
  o.headers = Object.assign({}, o.headers);
  if(koekje) o.headers["Cookie"] = koekje;
  if(o.body !== undefined && typeof o.body !== "string"){
    o.body = JSON.stringify(o.body);
    o.headers["Content-Type"] = "application/json";
  }
  const r = await fetch(basisUrl + pad, o);
  const k = r.headers.get("set-cookie");
  if(k) koekje = k.split(";")[0];
  let data = null;
  try{ data = await r.json(); }catch(e){}
  return { status: r.status, data };
}

async function vraag(pad, opties){
  const r = await rauw(pad, opties);
  if(r.status < 200 || r.status >= 300)
    throw new Error((r.data && r.data.fout) || ("status " + r.status));
  return r.data;
}

(async () => {
  const s = await server.start(0);
  await new Promise(res => s.once("listening", res));
  basisUrl = "http://127.0.0.1:" + s.address().port + "/";

  await test("zonder inloggen komt er niets binnen", async () => {
    const r = await rauw("api/state");
    eisGelijk(r.status, 401, "state is dicht");
    eis(r.data.inloggen, "het scherm weet dat het moet inloggen");
    const w = await rauw("api/wissen", { method:"POST", body:{ wat:"alles" } });
    eisGelijk(w.status, 401, "wissen is dicht");
    const v = await rauw("api/artikelen/verwijder", { method:"POST", body:{ ids:["x"] } });
    eisGelijk(v.status, 401, "verwijderen is dicht");
  });

  await test("de eerste beheerder maakt zichzelf aan en is daarna ingelogd", async () => {
    const r = await vraag("api/eerste-beheerder", { method:"POST", body:{ naam:"Jesse", pincode:"1234" } });
    eisGelijk(r.gebruiker.rol, "beheerder", "de eerste is beheerder");
    eis(koekje.startsWith("stakkx_sessie="), "er is een sessiekoekje: " + koekje.slice(0,20));
    const st = await vraag("api/state");
    eis(Array.isArray(st.artikelen), "state komt nu wel binnen");
    const nog = await rauw("api/eerste-beheerder", { method:"POST", body:{ naam:"Indringer", pincode:"9999" } });
    eisGelijk(nog.status, 409, "een tweede keer kan niet meer");
  });

  await test("een medewerker komt niet bij de instellingen en het wissen", async () => {
    await vraag("api/gebruikers", { method:"POST", body:{ naam:"Anke", pincode:"5678", rol:"medewerker" } });
    const baas = koekje;
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Anke", pincode:"5678" } });
    eisGelijk((await rauw("api/inst", { method:"PUT", body:{ bedrijf:"Hack" } })).status, 403, "instellingen");
    eisGelijk((await rauw("api/wissen", { method:"POST", body:{ wat:"alles" } })).status, 403, "wissen");
    eisGelijk((await rauw("api/import/rijen", { method:"POST", body:{ rijen:[] } })).status, 403, "importeren");
    eisGelijk((await rauw("api/backup.json")).status, 403, "back-up downloaden");
    eisGelijk((await rauw("api/gebruikers", { method:"POST", body:{ naam:"X", pincode:"1111" } })).status, 403, "gebruikers");
    // een medewerker mag wél gewoon boeken
    eisGelijk((await rauw("api/state")).status, 200, "voorraad bekijken mag");
    koekje = baas;   // verder als beheerder
  });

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
    const f = await fetch(basisUrl + r.artikel.foto, { headers:{ Cookie: koekje } });
    eis(f.ok, "foto komt binnen");
    eis(f.headers.get("content-type") === "image/gif", "juiste soort");
    const etag = f.headers.get("etag");
    const nogmaals = await fetch(basisUrl + r.artikel.foto,
      { headers:{ "If-None-Match": etag, Cookie: koekje } });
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
    const r = await vraag("api/gebruikers", { method:"POST", body:{ naam:"Anna", pincode:"3333" } });
    const namen = r.gebruikers.map(g => g.naam);
    eis(namen.includes("Anna") && namen.includes("Jesse"), "beiden in de lijst: " + namen);
    const h = await vraag("api/gebruikers/Anna", { method:"PUT", body:{ naam:"Anna de Vries" } });
    eis(h.gebruikers.some(g => g.naam === "Anna de Vries"), "hernoemd");
    const rol = await vraag("api/gebruikers/" + encodeURIComponent("Anna de Vries") + "/rol",
      { method:"PUT", body:{ rol:"beheerder" } });
    eis(rol.gebruikers.find(g => g.naam === "Anna de Vries").rol === "beheerder", "rol gewijzigd");
    const tel = await vraag("api/gebruikers/tellingen");
    eis(typeof tel === "object", "tellingen komen binnen");
  });

  await test("een beheerder kan een collega een nieuwe pincode geven", async () => {
    const r = await vraag("api/gebruikers/Anke/pincode", { method:"POST", body:{} });
    eis(/^[0-9]{6}$/.test(String(r.pincode)), "er komt een leesbare tijdelijke pincode terug: " + r.pincode);
    eis(r.gebruikers.find(g => g.naam === "Anke").tijdelijk, "Anke moet hem zelf wijzigen");
    const start = await vraag("api/start");
    eisGelijk(start.tijdelijkePincodes.Anke, r.pincode, "en hij staat op het inlogscherm");
    const baas = koekje;
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Anke", pincode:r.pincode } });
    await vraag("api/pincode", { method:"POST", body:{ nieuw:"246810" } });
    const na = await vraag("api/start");
    eis(!na.tijdelijkePincodes.Anke, "zodra Anke zelf kiest, verdwijnt de code van het scherm");
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Anke", pincode:"246810" } });
    koekje = baas;
  });

  await test("een beheerder kan inloggen zonder pincode aan- en uitzetten", async () => {
    const aan = await vraag("api/gebruikers/Anke/zonder-pincode",
      { method:"PUT", body:{ zonderPincode:true } });
    eis(aan.gebruikers.find(g => g.naam === "Anke").zonderPincode, "staat aan in de lijst");
    eisGelijk(aan.pincode, null, "geen pincode terug bij het aanzetten");

    const start = await vraag("api/start");
    eis(start.gebruikers.find(g => g.naam === "Anke").zonderPincode, "en op het inlogscherm");

    const baas = koekje;
    koekje = "";
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Anke", pincode:"" } });
    const ik = await vraag("api/sessie");
    eisGelijk(ik.gebruiker.naam, "Anke", "inloggen lukt zonder pincode");
    koekje = baas;

    const uit = await vraag("api/gebruikers/Anke/zonder-pincode",
      { method:"PUT", body:{ zonderPincode:false } });
    eis(/^[0-9]{6}$/.test(String(uit.pincode)), "uitzetten geeft een verse tijdelijke pincode: " + uit.pincode);
    eis(!uit.gebruikers.find(g => g.naam === "Anke").zonderPincode, "staat weer uit");
  });

  await test("naam met apostrof overleeft de reis heen en terug", async () => {
    const r = await vraag("api/gebruikers", { method:"POST", body:{ naam:"O'Brien", pincode:"4444" } });
    eis(r.gebruikers.some(g => g.naam === "O'Brien"), "O'Brien staat erin");
    const weg = await vraag("api/gebruikers/" + encodeURIComponent("O'Brien"), { method:"DELETE" });
    eis(!weg.gebruikers.some(g => g.naam === "O'Brien"), "en is weer weg");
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
    const r = await fetch(basisUrl + "api/backup.json", { headers:{ Cookie: koekje } });
    eis(r.headers.get("content-disposition").includes("stakkx-backup"), "wordt als bestand aangeboden");
    const b = await r.json();
    eis(b.artikelen.length >= 3, "artikelen erin");
    eis(b.mutaties.length >= 50, "volledige historie erin, niet alleen het venster");
    eis(b.artikelen.some(a => String(a.foto).startsWith("data:")), "foto's zitten in de back-up");
  });

  await test("een wijziging bereikt de andere computers (server-sent events)", async () => {
    const ac = new AbortController();
    const r = await fetch(basisUrl + "api/events", { signal: ac.signal, headers:{ Cookie: koekje } });
    const lezer = r.body.getReader();
    const eerste = new TextDecoder().decode((await lezer.read()).value);
    eis(eerste.includes("versie"), "eerste bericht bevat het versienummer");

    const wacht = lezer.read();
    await vraag("api/gebruikers", { method:"POST", body:{ naam:"Testpersoon", pincode:"7777" } });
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
    const back = await (await fetch(basisUrl + "api/backup.json", { headers:{ Cookie: koekje } })).json();
    const aantal = back.artikelen.length;
    await vraag("api/wissen", { method:"POST", body:{ wat:"alles" } });
    eisGelijk((await vraag("api/state")).artikelen, [], "leeg na wissen");
    const r = await vraag("api/import/backup", { method:"POST", body: back });
    eis(r.artikelen === aantal, `${aantal} artikelen terug, kreeg ${r.artikelen}`);
    const st = await vraag("api/state");
    eis(st.artikelen.length === aantal, "ook echt in de state");
  });

  await test("de naam bij een boeking komt uit de sessie, niet uit het verzoek", async () => {
    const a = await vraag("api/artikelen", { method:"POST",
      body:{ sku:"SES-1", naam:"Sessietest", aantal:1, door:"Iemand Anders" } });
    eisGelijk(a.mutatie.door, "Jesse", "de beginvoorraad staat op naam van wie is ingelogd");
    const b = await vraag("api/boekingen", { method:"POST",
      body:{ artikelId:a.artikel.id, type:"in", aantal:2, door:"Iemand Anders" } });
    eisGelijk(b.mutatie.door, "Jesse", "ook bij een gewone boeking");
  });

  await test("uitloggen maakt de sleutel ongeldig", async () => {
    const oud = koekje;
    await vraag("api/uitloggen", { method:"POST" });
    koekje = oud;
    eisGelijk((await rauw("api/state")).status, 401, "de oude sleutel doet niets meer");
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Jesse", pincode:"1234" } });
    eisGelijk((await rauw("api/state")).status, 200, "opnieuw inloggen werkt");
  });

  await test("een mutatie terugdraaien via de API", async () => {
    const a = await vraag("api/artikelen", { method:"POST", body:{ sku:"TD-1", naam:"Terugdraaitest", aantal:20 } });
    const b = await vraag("api/boekingen", { method:"POST",
      body:{ artikelId:a.artikel.id, type:"uit", aantal:5 } });
    eisGelijk(b.artikel.aantal, 15, "eerst 15");
    const t = await vraag("api/mutaties/" + b.mutatie.id + "/terugdraaien",
      { method:"POST", body:{ notitie:"toch niet" } });
    eisGelijk(t.artikel.aantal, 20, "weer 20");
    eis(t.mutatie.notitie.includes("toch niet"), "de reden staat in de notitie");
    eisGelijk(t.mutatie.door, "Jesse", "op naam van wie is ingelogd");
    const nog = await rauw("api/mutaties/" + b.mutatie.id + "/terugdraaien", { method:"POST", body:{} });
    eisGelijk(nog.status, 409, "een tweede keer kan niet");
  });

  await test("mutaties verwijderen bestaat niet meer", async () => {
    const st = await vraag("api/state");
    const m = st.mutaties[0];
    eisGelijk((await rauw("api/mutaties/" + m.id, { method:"DELETE" })).status, 404, "losse regel");
    eisGelijk((await rauw("api/mutaties/verwijder", { method:"POST", body:{ ids:[m.id] } })).status, 404, "meerdere regels");
    const na = await vraag("api/state");
    eisGelijk(na.mutatiesTotaal, st.mutatiesTotaal, "er is niets verdwenen");
  });

  await test("archiveren en weer activeren via de API", async () => {
    const a = await vraag("api/artikelen", { method:"POST", body:{ sku:"ARCH-1", naam:"Archieftest", aantal:4 } });
    const r = await vraag("api/artikelen/archiveren", { method:"POST", body:{ ids:[a.artikel.id], aan:true } });
    eis(r.artikelen[0].gearchiveerd, "staat op gearchiveerd");
    const boek = await rauw("api/boekingen", { method:"POST",
      body:{ artikelId:a.artikel.id, type:"in", aantal:1 } });
    eisGelijk(boek.status, 409, "boeken op een gearchiveerd artikel wordt geweigerd");
    const terug = await vraag("api/artikelen/archiveren", { method:"POST", body:{ ids:[a.artikel.id], aan:false } });
    eis(!terug.artikelen[0].gearchiveerd, "weer actief");
  });

  await test("een artikel met historie verwijderen wordt geweigerd", async () => {
    const st = await vraag("api/state");
    const metHistorie = st.artikelen.find(x => x.sku === "TD-1");
    const r = await rauw("api/artikelen/" + metHistorie.id, { method:"DELETE" });
    eisGelijk(r.status, 409, "geweigerd");
    eis(String(r.data.fout).includes("Archiveer"), "met de tip om te archiveren: " + r.data.fout);
  });

  await test("de webhook krijgt bericht zodra een artikel onder het minimum zakt", async () => {
    /* een nepontvanger die opschrijft wat er binnenkomt */
    const binnen = [];
    const ontvanger = http.createServer((req, res) => {
      let body = "";
      req.on("data", d => body += d);
      req.on("end", () => {
        binnen.push({ pad: req.url, type: req.headers["content-type"] || "", body });
        res.writeHead(204); res.end();
      });
    });
    await new Promise(r => ontvanger.listen(0, "127.0.0.1", r));
    const adres = "http://127.0.0.1:" + ontvanger.address().port + "/haak";

    /* eerst uitproberen vanuit de instellingen */
    await vraag("api/webhook/test", { method:"POST", body:{ webhook: adres } });
    await wachtOp(() => binnen.length >= 1);
    eis(/testbericht/i.test(binnen[0].body), "het testbericht komt aan: " + binnen[0].body.slice(0,80));

    /* adres opslaan */
    const inst = await vraag("api/inst", { method:"PUT",
      body: Object.assign({}, (await vraag("api/state")).inst, { webhook: adres }) });
    eisGelijk(inst.inst.webhook, adres, "het adres is bewaard");

    /* artikel met minimum 5, voorraad 10; er gaan er 6 af -> onder het minimum */
    const a = (await vraag("api/artikelen", { method:"POST",
      body:{ sku:"WH-1", naam:"Webhaakdoos", aantal:10, min:5, eenheid:"stuks" } })).artikel;
    binnen.length = 0;
    await vraag("api/boekingen", { method:"POST", body:{ artikelId:a.id, type:"uit", aantal:6 } });
    await wachtOp(() => binnen.length >= 1);
    const bericht = JSON.parse(binnen[0].body);
    eis(/application\/json/.test(binnen[0].type), "een gewone ontvanger krijgt json");
    eis(/Webhaakdoos/.test(bericht.text), "Slack-veld text bevat het artikel: " + bericht.text);
    eis(/Webhaakdoos/.test(bericht.content), "Discord-veld content ook");
    eisGelijk(bericht.gebeurtenis, "lage-voorraad");
    eisGelijk(bericht.artikel.sku, "WH-1");
    eisGelijk(bericht.artikel.aantal, 4);
    eisGelijk(bericht.artikel.minimum, 5);

    /* nog verder zakken geeft geen tweede bericht: alleen de overgang telt */
    binnen.length = 0;
    await vraag("api/boekingen", { method:"POST", body:{ artikelId:a.id, type:"uit", aantal:1 } });
    await new Promise(r => setTimeout(r, 300));
    eisGelijk(binnen.length, 0, "geen herhaling zolang het al te laag stond");

    /* adres weer uit, zodat de rest van de tests niets stuurt */
    await vraag("api/inst", { method:"PUT",
      body: Object.assign({}, (await vraag("api/state")).inst, { webhook: "" }) });
    ontvanger.close();
  });

  await test("een onzinnig webhook-adres wordt geweigerd, met het veld erbij", async () => {
    const huidig = (await vraag("api/state")).inst;
    const r = await rauw("api/inst", { method:"PUT",
      body: Object.assign({}, huidig, { webhook: "zomaar wat" }) });
    eisGelijk(r.status, 400, "geweigerd");
    eisGelijk(r.data.veld, "webhook", "de melding wijst het juiste vak aan");
    const ftp = await rauw("api/inst", { method:"PUT",
      body: Object.assign({}, huidig, { webhook: "ftp://ergens/haak" }) });
    eisGelijk(ftp.status, 400, "alleen http en https");
    const leeg = await vraag("api/inst", { method:"PUT",
      body: Object.assign({}, huidig, { webhook: "" }) });
    eisGelijk(leeg.inst.webhook, "", "leeg laten mag: dan staat hij uit");

    /* ntfy krijgt gewone tekst, de rest json — dat wordt aan het adres gezien */
    const webhook = require("../webhook.js");
    eisGelijk(webhook.isNtfy("https://ntfy.sh/mijn-magazijn"), true, "ntfy.sh herkend");
    eisGelijk(webhook.isNtfy("https://ntfy.example.org/x"), false, "eigen ntfy-server op een ander adres niet");
    eisGelijk(webhook.isNtfy("https://hooks.slack.com/services/x"), false, "slack is geen ntfy");
    eisGelijk(webhook.geldigAdres("  https://x.nl/haak  "), "https://x.nl/haak", "spaties eromheen mogen");
  });

  await test("de rol alleen boeken mag kijken en boeken, en verder niets", async () => {
    /* de beheerder maakt de gebruiker aan */
    const lijst = await vraag("api/gebruikers", { method:"POST",
      body:{ naam:"Bram", pincode:"4321", rol:"boeker" } });
    eisGelijk((lijst.gebruikers.find(g => g.naam === "Bram") || {}).rol, "boeker", "de rol is bewaard");

    const beheerKoekje = koekje;
    koekje = "";
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Bram", pincode:"4321" } });
    const ik = await vraag("api/sessie");
    eisGelijk(ik.gebruiker.rol, "boeker", "Bram is ingelogd als boeker");

    /* kijken mag, maar zonder prijzen */
    const st = await vraag("api/state");
    eis(st.artikelen.length > 0, "hij ziet de artikelen wel");
    eis(st.artikelen.every(a => a.inkoop === "" && a.verkoop === ""),
        "geen enkele inkoop- of verkoopprijs komt mee");

    /* boeken mag */
    const doel = st.artikelen.find(a => a.aantal > 2 && !a.gearchiveerd);
    const geboekt = await vraag("api/boekingen", { method:"POST",
      body:{ artikelId: doel.id, type:"uit", aantal:1 } });
    eisGelijk(geboekt.mutatie.door, "Bram", "de boeking staat op zijn naam");

    /* de rest niet */
    for(const [pad, opties] of [
      ["api/artikelen",        { method:"POST", body:{ sku:"NEE-1", naam:"Mag niet" } }],
      ["api/leveranciers",     { method:"POST", body:{ naam:"Mag ook niet" } }],
      ["api/bedrijven",        { method:"POST", body:{ naam:"Mag ook niet" } }],
      ["api/inst",             { method:"PUT",  body:{ bedrijf:"Gekaapt" } }],
      ["api/gebruikers",       { method:"POST", body:{ naam:"X", pincode:"1111" } }],
      ["api/backup.json",      {}],
      ["api/backup/laatste",   {}],
      ["api/waardeverloop",    {}],
      ["api/mutaties/x/terugdraaien", { method:"POST", body:{} }],
      /* de kassa gaat over geld en is dus helemaal dicht — ook het lezen */
      ["api/verkopen",         {}],
      ["api/verkopen",         { method:"POST", body:{ regels:[] } }],
      ["api/verkopen/x/retour", { method:"POST", body:{} }],
      ["api/verkopen/x/betaald", { method:"POST", body:{} }]
    ]){
      const r = await rauw(pad, opties);
      eisGelijk(r.status, 403, `${pad} is dicht voor een boeker (kreeg ${r.status})`);
    }
    eisGelijk(st.kassaTop, [], "en de kassacijfers komen niet mee");
    eisGelijk(st.bedrijven, [], "en de bedrijvenlijst ook niet — die hoort bij de kassa");

    /* zijn eigen pincode wijzigen moet wel, anders kan hij niets */
    const pc = await rauw("api/pincode", { method:"POST", body:{ oud:"4321", nieuw:"4322" } });
    eisGelijk(pc.status, 200, "zijn eigen pincode wijzigen mag");

    /* en zijn eigen taal ook: dat raakt alleen zijn eigen scherm */
    const tl = await rauw("api/taal", { method:"POST", body:{ taal:"en" } });
    eisGelijk(tl.status, 200, "zijn eigen taal kiezen mag");
    eisGelijk(tl.data.taal, "en", "de server bevestigt de keuze");
    eisGelijk(tl.data.gebruiker.taal, "en", "en geeft de bijgewerkte gebruiker terug");

    /* net als zijn eigen weergave (thema en menu) */
    const vk = await rauw("api/voorkeuren", { method:"POST",
      body:{ thema:"licht", menuInklappen:true, menuDicht:["magazijn","onzin"], gekaapt:"ja" } });
    eisGelijk(vk.status, 200, "zijn eigen weergave kiezen mag");
    eisGelijk(vk.data.voorkeuren, { thema:"licht", menuInklappen:true, menuDicht:["magazijn"] },
      "alleen bekende sleutels en groepen komen erdoor");
    eisGelijk(vk.data.gebruiker.voorkeuren.thema, "licht", "de sessie draagt de keuze mee");
    const vk2 = await vraag("api/voorkeuren", { method:"POST", body:{ thema:"paars" } });
    eisGelijk(vk2.voorkeuren.thema, "", "een onbekend thema betekent: zoals het bedrijf");
    eisGelijk(vk2.voorkeuren.menuInklappen, true, "wat niet meegestuurd is blijft staan");
    eis(!(await vraag("api/state")).gebruikers.some(g => g.voorkeuren),
        "de weergave van collega's gaat niet met de namenlijst mee");

    /* en de beheerder ziet de prijzen nog gewoon */
    await vraag("api/uitloggen", { method:"POST" });
    koekje = beheerKoekje;
    const stB = await vraag("api/state");
    eis(stB.artikelen.some(a => a.inkoop !== "" && a.inkoop != null),
        "de beheerder ziet de prijzen wel");
    const bk = await vraag("api/backup/laatste");
    eis(bk.aantal >= 1 && bk.laatste && bk.laatste.naam.endsWith(".db"),
        "de beheerder ziet wanneer de laatste back-up is gemaakt");
  });

  await test("de kassa rekent af, boekt de voorraad af en geeft de bon terug", async () => {
    const a = (await vraag("api/artikelen", { method:"POST",
      body:{ sku:"KAS-API-1", naam:"Koffie", aantal:6, verkoop:"12,95", btw:9, eenheid:"zak" } })).artikel;
    const r = await vraag("api/verkopen", { method:"POST",
      body:{ regels:[{ artikelId:a.id, aantal:2 }], betaalwijze:"contant", gegeven:"50" } });
    eisGelijk(r.verkoop.totaal, 28.23, "totaal inclusief 9% btw");
    eisGelijk(r.verkoop.door, "Jesse", "de bon staat op naam van wie is ingelogd");
    eisGelijk(r.verkoop.wisselgeld, 21.77, "wisselgeld");
    eis(r.versie > 0, "de server geeft het nieuwe versienummer mee");
    const st = await vraag("api/state");
    eisGelijk(st.artikelen.find(x => x.id === a.id).aantal, 4, "de voorraad is afgeboekt");
    eis(st.mutaties.some(m => m.artikelId === a.id && m.type === "uit" && /bon/.test(m.notitie)),
        "de uitboeking staat in de historie, met het bonnummer erbij");

    /* dezelfde dag terugkijken */
    const dag = new Date();
    dag.setHours(0, 0, 0, 0);
    const q = new URLSearchParams({ van: dag.toISOString(),
      tot: new Date(dag.getTime() + 86400000).toISOString() });
    const lijst = await vraag("api/verkopen?" + q);
    eis(lijst.verkopen.some(v => v.id === r.verkoop.id), "de bon staat in de daglijst");
    eis(lijst.totalen.omzet >= 28.23, "de dagomzet telt hem mee");

    /* en terugdraaien */
    const retour = await vraag("api/verkopen/" + r.verkoop.id + "/retour", { method:"POST", body:{} });
    eisGelijk(retour.verkoop.totaal, -28.23, "de retourbon spiegelt het bedrag");
    const st2 = await vraag("api/state");
    eisGelijk(st2.artikelen.find(x => x.id === a.id).aantal, 6, "de voorraad staat weer op 6");
  });

  await test("een bedrijf kan zakelijk kopen, ook op rekening", async () => {
    const bedrijf = (await vraag("api/bedrijven", { method:"POST",
      body:{ naam:"Zakelijke Klant BV", btwNummer:"NL111111111B01" } })).bedrijf;

    const a = (await vraag("api/artikelen", { method:"POST",
      body:{ sku:"KAS-API-3", naam:"Printerpapier", aantal:10, verkoop:"5,00", btw:21 } })).artikel;

    /* zonder bedrijf kan op rekening niet */
    const geweigerd = await rauw("api/verkopen", { method:"POST",
      body:{ regels:[{ artikelId:a.id, aantal:1 }], betaalwijze:"op_rekening" } });
    eisGelijk(geweigerd.status, 400, "op rekening zonder bedrijf wordt geweigerd");

    const r = await vraag("api/verkopen", { method:"POST",
      body:{ regels:[{ artikelId:a.id, aantal:2 }], betaalwijze:"op_rekening", bedrijfId: bedrijf.id } });
    eisGelijk(r.verkoop.betaald, false, "nog niet betaald");
    eisGelijk(r.verkoop.bedrijfNaam, "Zakelijke Klant BV", "de bedrijfsnaam staat op de bon");

    /* staat als openstaand in het overzicht */
    const open = await vraag("api/verkopen?openstaand=1");
    eis(open.verkopen.some(v => v.id === r.verkoop.id), "de bon staat in de openstaand-lijst");

    /* markeren als betaald */
    const betaald = await vraag("api/verkopen/" + r.verkoop.id + "/betaald", { method:"POST" });
    eisGelijk(betaald.verkoop.betaald, true, "staat nu als betaald");
    const nietMeerOpen = await vraag("api/verkopen?openstaand=1");
    eis(!nietMeerOpen.verkopen.some(v => v.id === r.verkoop.id), "en verdwijnt uit de openstaand-lijst");

    /* een bedrijf met een verkoop eraan kan niet verwijderd worden, alleen door een beheerder geprobeerd */
    const wegNiet = await rauw("api/bedrijven/" + bedrijf.id, { method:"DELETE" });
    eisGelijk(wegNiet.status, 409, "kan niet verwijderd worden zolang er een verkoop aan hangt");
  });

  await test("een bon die de voorraad overschrijdt wordt geweigerd", async () => {
    const a = (await vraag("api/artikelen", { method:"POST",
      body:{ sku:"KAS-API-2", naam:"Tape", aantal:2, verkoop:"3,00", btw:21 } })).artikel;
    const r = await rauw("api/verkopen", { method:"POST",
      body:{ regels:[{ artikelId:a.id, aantal:3 }] } });
    eisGelijk(r.status, 409, "409, kreeg " + r.status);
    eis(/liggen maar/.test(r.data.fout), "met uitleg: " + r.data.fout);
    const st = await vraag("api/state");
    eisGelijk(st.artikelen.find(x => x.id === a.id).aantal, 2, "en er is niets afgeboekt");
  });

  await test("onbekend adres geeft 404, geen crash", async () => {
    const r = await fetch(basisUrl + "api/bestaat-niet", { headers:{ Cookie: koekje } });
    eis(r.status === 404, "404");
  });

  await test("de taal hoort bij de ingelogde gebruiker", async () => {
    /* geen naam in het verzoek: de server pakt hem uit de sessie, dus je kunt
       de taal van een ander niet omzetten — ook niet als beheerder. */
    const ik = (await vraag("api/sessie")).gebruiker.naam;
    await vraag("api/taal", { method:"POST", body:{ taal:"en" } });
    eisGelijk((await db.gebruiker(ik)).taal, "en", "de keuze staat bij mijn eigen naam");
    eisGelijk((await db.gebruiker("Bram")).taal, "en", "die van Bram staat er los van");

    const terug = await vraag("api/taal", { method:"POST", body:{ taal:"klingon" } });
    eisGelijk(terug.taal, "nl", "een taal die we niet kennen valt terug op het Nederlands");

    /* zonder inloggen kan het helemaal niet */
    const oud = koekje;
    koekje = "";
    const dicht = await rauw("api/taal", { method:"POST", body:{ taal:"en" } });
    eisGelijk(dicht.status, 401, "zonder sessie geen taal zetten");
    koekje = oud;
    await vraag("api/taal", { method:"POST", body:{ taal:"nl" } });
  });

  await test("onleesbare invoer geeft een nette fout", async () => {
    const r = await fetch(basisUrl + "api/artikelen",
      { method:"POST", headers:{ "Content-Type":"application/json", Cookie: koekje }, body:"{kapot" });
    eis(r.status === 400, "400, kreeg " + r.status);
    const d = await r.json();
    eis(d.fout, "met uitleg");
  });

  await test("pad-truc naar bestanden buiten de map werkt niet", async () => {
    const r = await fetch(basisUrl + "../db.js");
    eis(r.status === 404 || r.status === 403, "geen toegang, kreeg " + r.status);
  });

  await test("een medewerker mag geen API-sleutels beheren, een beheerder wel", async () => {
    const baas = koekje;
    await vraag("api/gebruikers", { method:"POST", body:{ naam:"Piet", pincode:"3456", rol:"medewerker" } });
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Piet", pincode:"3456" } });
    eisGelijk((await rauw("api/api-sleutels")).status, 403, "medewerker mag niet kijken");
    koekje = baas;
    eisGelijk((await vraag("api/api-sleutels")).sleutels.length, 0, "beheerder mag kijken, nog geen sleutels");
  });

  let ruweSleutel = "";
  let sleutelId = "";
  await test("een beheerder maakt een API-sleutel aan; de ruwe sleutel komt maar één keer terug", async () => {
    const r = await vraag("api/api-sleutels", { method:"POST", body:{ naam:"Testkoppeling", schrijven:true } });
    eis(r.sleutel && r.sleutel.startsWith("sk_"), "een sleutel met herkenbaar voorvoegsel");
    eisGelijk(r.record.naam, "Testkoppeling");
    eis(r.record.schrijven, "mag boeken");
    eisGelijk(r.sleutels.length, 1, "staat in de lijst");
    ruweSleutel = r.sleutel;
    sleutelId = r.record.id;
    const lijst = await vraag("api/api-sleutels");
    eis(!("sleutel_hash" in lijst.sleutels[0]) && !("sleutelHash" in lijst.sleutels[0]),
        "de hash zelf komt nooit mee naar het scherm");
  });

  async function v1(pad, opties, sleutel){
    const o = Object.assign({}, opties || {});
    o.headers = Object.assign({}, o.headers, { Authorization: "Bearer " + (sleutel === undefined ? ruweSleutel : sleutel) });
    if(o.body !== undefined && typeof o.body !== "string"){
      o.body = JSON.stringify(o.body);
      o.headers["Content-Type"] = "application/json";
    }
    const r = await fetch(basisUrl + pad, o);
    let data = null;
    try{ data = await r.json(); }catch(e){}
    return { status: r.status, data };
  }

  await test("de v1-API weigert zonder of met een verkeerde sleutel", async () => {
    eisGelijk((await v1("api/v1/artikelen", {}, "")).status, 401, "geen sleutel");
    eisGelijk((await v1("api/v1/artikelen", {}, "sk_onzin")).status, 401, "verkeerde sleutel");
  });

  let v1ArtikelId = "";
  await test("de v1-API laat voorraad lezen zonder sessiekoekje, zonder prijzen", async () => {
    const a = await vraag("api/artikelen", { method:"POST",
      body:{ sku:"API-1", naam:"API-testartikel", min:2, inkoop:"3,50", verkoop:"7,00" } });
    v1ArtikelId = a.artikel.id;

    const oud = koekje; koekje = "";      // geen sessie — alleen de API-sleutel telt hier

    const lijst = await v1("api/v1/artikelen");
    eisGelijk(lijst.status, 200, "lezen mag");
    const gevonden = lijst.data.artikelen.find(x => x.sku === "API-1");
    eis(gevonden, "het artikel staat in de lijst");
    eis(!("inkoop" in gevonden) && !("verkoop" in gevonden), "geen prijzen via de API");

    const een = await v1("api/v1/artikelen/API-1");
    eisGelijk(een.status, 200, "opzoeken op sku werkt");
    eisGelijk(een.data.id, v1ArtikelId);

    const mis = await v1("api/v1/artikelen/bestaat-niet");
    eisGelijk(mis.status, 404, "onbekende sku geeft 404");
    koekje = oud;
  });

  await test("de v1-API kan boeken als de sleutel dat mag, en de historie noemt de sleutel", async () => {
    const r = await v1("api/v1/boekingen", { method:"POST", body:{ sku:"API-1", type:"in", aantal:5 } });
    eisGelijk(r.status, 200, "boeken lukt");
    eisGelijk(r.data.artikel.aantal, 5);
    eisGelijk(r.data.mutatie.door, "API: Testkoppeling", "de historie toont welke sleutel het deed");
  });

  await test("een alleen-lezen sleutel mag niet boeken", async () => {
    const lees = await vraag("api/api-sleutels", { method:"POST", body:{ naam:"Alleen lezen", schrijven:false } });
    const r = await v1("api/v1/boekingen", { method:"POST", body:{ sku:"API-1", type:"in", aantal:1 } }, lees.sleutel);
    eisGelijk(r.status, 403, "schrijven staat dicht");
    await vraag("api/api-sleutels/" + encodeURIComponent(lees.record.id), { method:"DELETE" });
  });

  await test("een ingetrokken sleutel werkt meteen niet meer", async () => {
    await vraag("api/api-sleutels/" + encodeURIComponent(sleutelId), { method:"DELETE" });
    const r = await v1("api/v1/artikelen");
    eisGelijk(r.status, 401, "de sleutel is ingetrokken");
  });

  await test("eigen AI-assistent: instellen, testen dat de sleutel gemaskeerd is, en chatten zonder sleutel", async () => {
    /* opnieuw inloggen als beheerder (Jesse) na de v1-tests hierboven */
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Jesse", pincode:"1234" } });

    const leeg = await vraag("api/mijn-ai");
    eisGelijk(leeg, { eindpunt:"", model:"", heeftSleutel:false, sleutelEinde:"" }, "nog niets ingesteld");

    /* zonder sleutel kan er niet gechat worden — duidelijke fout, geen crash */
    const geenSleutel = await rauw("api/chat", { method:"POST", body:{ berichten:[{ role:"user", content:"hoi" }] } });
    eisGelijk(geenSleutel.status, 400, "chatten zonder sleutel is dicht");
    eis(/AI-sleutel/.test(geenSleutel.data.fout), "de melding legt uit wat er ontbreekt");

    const r = await vraag("api/mijn-ai", { method:"PUT",
      body:{ eindpunt:"https://api.openai.com/v1/", model:"gpt-4o-mini", sleutel:"sk-test-secret-9999" } });
    eisGelijk(r.eindpunt, "https://api.openai.com/v1", "trailing slash eraf");
    eisGelijk(r.heeftSleutel, true);
    eisGelijk(r.sleutelEinde, "9999", "alleen de laatste tekens komen terug");
    eis(!("sleutel" in r), "de volledige sleutel komt nooit in het antwoord");

    /* nogmaals opvragen bevestigt dat er niets anders dan de maskering bewaard is */
    const nog = await vraag("api/mijn-ai");
    eisGelijk(nog, r, "hetzelfde bij opnieuw opvragen");

    /* een boeker mag zijn eigen sleutel net zo goed beheren */
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Bram", pincode:"4322" } });
    eisGelijk((await rauw("api/mijn-ai", { method:"PUT",
      body:{ eindpunt:"https://api.openai.com/v1", model:"x", sleutel:"sk-bram" } })).status, 200,
      "boeker mag zijn eigen AI-instellingen zetten");
    await vraag("api/mijn-ai", { method:"DELETE" });

    await vraag("api/inloggen", { method:"POST", body:{ naam:"Jesse", pincode:"1234" } });
    await vraag("api/mijn-ai", { method:"DELETE" });
  });

  await test("offerte → factuur → definitief → betaald via de API", async () => {
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Jesse", pincode:"1234" } });
    const b = (await vraag("api/bedrijven", { method:"POST", body:{ naam:"Klant API BV", email:"a@b.nl" } })).bedrijf;
    const o = (await vraag("api/documenten", { method:"POST", body:{ soort:"offerte", bedrijfId:b.id,
      regels:[{ omschrijving:"Werk", aantal:2, prijs:"50", btw:21 }] } })).document;
    eis(/^O\d{4}-\d{4}$/.test(o.nr), "offertenummer");
    eisGelijk(o.totaal, 121);
    eisGelijk((await vraag(`api/documenten/${o.id}/verzonden`, { method:"POST", body:{} })).document.status, "verzonden");
    const f = (await vraag(`api/documenten/${o.id}/factuur`, { method:"POST", body:{} })).factuur;
    eisGelijk(f.nr, "");
    const d = (await vraag(`api/documenten/${f.id}/definitief`, { method:"POST", body:{} })).document;
    eis(/^F\d{4}-\d{4}$/.test(d.nr), "factuurnummer");
    const lijst = await vraag("api/documenten?soort=facturen");
    eis(lijst.documenten.some(x => x.id === d.id), "staat in het overzicht");
    eisGelijk(lijst.totalen.openstaand, 121);
    eisGelijk((await vraag(`api/documenten/${d.id}/betaald`, { method:"POST" })).document.status, "betaald");
    eisGelijk((await rauw(`api/documenten/${d.id}`, { method:"DELETE" })).status, 409, "definitief kan niet weg");
    const c = await vraag(`api/documenten/${d.id}/crediteren`, { method:"POST", body:{} });
    eisGelijk(c.creditnota.totaal, -121);
  });

  await test("een boeker komt niet bij offertes en facturen, een medewerker wel", async () => {
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Bram", pincode:"4322" } });
    eisGelijk((await rauw("api/documenten")).status, 403, "lijst is dicht voor een boeker");
    eisGelijk((await rauw("api/documenten", { method:"POST", body:{ soort:"offerte" } })).status, 403, "aanmaken ook");
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Jesse", pincode:"1234" } });
    await vraag("api/gebruikers", { method:"POST", body:{ naam:"Mila", pincode:"1357", rol:"medewerker" } });
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Mila", pincode:"1357" } });
    eisGelijk((await rauw("api/documenten")).status, 200, "medewerker mag kijken");
    const n = await rauw("api/documenten", { method:"POST", body:{ soort:"factuur", regels:[] } });
    eisGelijk(n.status, 200, "en een concept maken");
    eisGelijk((await rauw(`api/documenten/${n.data.document.id}`, { method:"DELETE" })).status, 200, "en weggooien");
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Jesse", pincode:"1234" } });
  });

  await test("bijwerken: alleen een beheerder ziet en start het, en nooit buiten start.bat", async () => {
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Mila", pincode:"1357" } });
    eisGelijk((await rauw("api/update")).status, 403, "medewerker mag niet kijken");
    eisGelijk((await rauw("api/update/installeer", { method:"POST" })).status, 403, "en zeker niet installeren");
    await vraag("api/inloggen", { method:"POST", body:{ naam:"Jesse", pincode:"1234" } });
    const st = await vraag("api/update");
    eisGelijk(st.huidig, require("../package.json").version);
    eisGelijk(st.magHerstarten, false, "de test draait niet in de lus van start.bat");
    const r = await rauw("api/update/installeer", { method:"POST" });
    eisGelijk(r.status, 409);
    eis(/start\.bat/.test(r.data.fout), r.data.fout);
  });

  await rapport("Server");
  s.close();
  await db.sluit();
  fs.rmSync(map, { recursive:true, force:true });
  process.exit(process.exitCode || 0);
})();
