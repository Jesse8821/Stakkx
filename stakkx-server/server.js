"use strict";
/* =====================================================================
   Stakkx — server
   Draait op één computer in het magazijn. Collega's openen de app in hun
   browser via het netwerkadres dat hieronder in beeld komt.

   Starten:  node server.js
   Stoppen:  Ctrl + C
   ===================================================================== */

/* Node meldt dat de ingebouwde SQLite "experimenteel" is. Dat klopt formeel,
   maar het is dezelfde beproefde SQLite-bibliotheek. De melding zou de
   gebruiker alleen maar ongerust maken, dus die filteren we weg. */
process.removeAllListeners("warning");
process.on("warning", w => { if(w.name !== "ExperimentalWarning") console.warn(w); });

const http = require("node:http");
const path = require("node:path");
const fs   = require("node:fs");
const os   = require("node:os");
const db     = require("./db.js");
const backup = require("./backup.js");
const bestellijst = require("./bestellijst.js");
const webhook = require("./webhook.js");
const chat = require("./chat.js");
const updater = require("./updater.js");
const certificaat = require("./certificaat.js");

const MAP      = __dirname;
const DATA     = process.env.STAKKX_DATA || path.join(MAP, "data");
const DBFILE   = path.join(DATA, "stakkx.db");
const POORT    = Number(process.env.PORT) || 3000;
const MAX_BODY = 12 * 1024 * 1024;     // ruim genoeg voor een foto

/* De versie van het programma zelf (niet van de database). Komt uit
   package.json, zodat er maar één plek is om hem op te hogen. */
const VERSIE = require("./package.json").version;

/* Wordt in start() ingevuld; zie updater.js. */
let upd = null;

/* Merkje voor de notitie van een boeking die via de AI-assistent liep (zie
   /api/chat/boeken hieronder). Het scherm herkent dit voorvoegsel en zet er
   een badge bij in de historie — zie mutRij() in Stakkx.html. */
const AI_MERK = "AI-assistent";

/* ---------------- Hulp ---------------- */

function stuur(res, code, data, kop){
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(code, Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store"
  }, kop || {}));
  res.end(body);
}
function fout(res, e){
  const code = e && e.code >= 400 && e.code < 600 ? e.code : 500;
  if(code >= 500) console.error("[fout]", e);
  const uit = { fout: (e && e.message) || "Er ging iets mis op de server." };
  if(e && e.veld) uit.veld = e.veld;          // zodat het scherm de melding bij het juiste vak zet
  stuur(res, code, uit);
}

function lees(req){
  return new Promise((resolve, reject) => {
    let n = 0; const delen = [];
    req.on("data", d => {
      n += d.length;
      if(n > MAX_BODY){
        reject(new db.Fout("Het verzoek is te groot (max 12 MB).", 413));
        req.destroy();
        return;
      }
      delen.push(d);
    });
    req.on("end", () => {
      if(!delen.length) return resolve({});
      try{ resolve(JSON.parse(Buffer.concat(delen).toString("utf8"))); }
      catch(e){ reject(new db.Fout("Onleesbaar verzoek.", 400)); }
    });
    req.on("error", reject);
  });
}

/* ---------------- Inloggen bewaken ----------------
   Elke browser krijgt na het inloggen een sleutel in een koekje. Zonder
   geldige sleutel doet de server niets — het is dus niet genoeg om de
   knoppen in het scherm te verbergen. */

const KOEKJE = "stakkx_sessie";

function koekjes(req){
  const uit = {};
  const rauw = req.headers.cookie || "";
  for(const deel of rauw.split(";")){
    const i = deel.indexOf("=");
    if(i < 0) continue;
    uit[deel.slice(0, i).trim()] = decodeURIComponent(deel.slice(i + 1).trim());
  }
  return uit;
}

function zetKoekje(res, token, uren){
  const delen = [
    `${KOEKJE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    token ? `Max-Age=${Math.round(uren * 3600)}` : "Max-Age=0"
  ];
  res.setHeader("Set-Cookie", delen.join("; "));
}

/* Adressen waar je zonder inloggen bij mag: het inlogscherm zelf. */
const PUBLIEK = new Set(["/api/start", "/api/inloggen", "/api/eerste-beheerder"]);

/* Alles wat alleen een beheerder mag. Medewerkers krijgen deze knoppen niet
   te zien, maar dat is niet waar de beveiliging zit — die zit hier. */
function alleenBeheerder(p, m){
  if(p === "/api/inst" && m === "PUT") return true;
  if(p === "/api/wissen") return true;
  if(p.startsWith("/api/import/")) return true;
  if(p.startsWith("/api/backup")) return true;
  if(p === "/api/volgnr") return true;
  if(p === "/api/bestellijst/nu") return true;
  if(p === "/api/webhook/test") return true;
  if(p.startsWith("/api/gebruikers") && m !== "GET") return true;
  if(p.startsWith("/api/api-sleutels")) return true;
  /* Bijwerken naar een nieuwe versie — ook het bekijken ervan. */
  if(p === "/api/update" || p.startsWith("/api/update/")) return true;
  /* Echt verwijderen van artikelen is beheerderswerk; archiveren mag iedereen. */
  if(/^\/api\/artikelen\/[^/]+$/.test(p) && m === "DELETE") return true;
  if(p === "/api/artikelen/verwijder") return true;
  /* leveranciers aanmaken en bijwerken hoort bij het gewone werk;
     weggooien niet */
  if(p.startsWith("/api/leveranciers") && m === "DELETE") return true;
  /* zelfde voor bedrijven */
  if(p.startsWith("/api/bedrijven") && m === "DELETE") return true;
  /* Het logboek van beheeracties, en een telronde afronden of annuleren
     (dat boekt correcties). */
  if(p === "/api/logboek") return true;
  if(/^\/api\/telrondes\/[^/]+\/(afronden|annuleren)$/.test(p)) return true;
  return false;
}

/* ---------------- Wat mag de rol "alleen boeken"? ----------------
   Een boeker mag kijken en boeken, en verder niets. Alles wat gegevens
   verandert blijft dicht — behalve zijn eigen pincode wijzigen en uitloggen,
   want anders kan hij niet eens fatsoenlijk inloggen. Ook alles wat over geld
   gaat is dicht: de waardegrafiek, en de prijzen worden uit de gegevens
   gehaald voordat ze het scherm bereiken (zie zonderPrijzen).

   Dit staat hier op de server. De knoppen in het scherm volgen dezelfde
   regels, maar dat is gemak — dit is het slot. */

/* Ook wie alleen mag boeken kiest zijn eigen taal: dat verandert niets aan
   de gegevens, alleen aan zijn eigen scherm. */
/* Een boeker mag ook tellen bij een telronde en een inkooporder ontvangen:
   allebei gewoon magazijnwerk. Zie nietVoorBoeker. */
const BOEKER_MAG_SCHRIJVEN_PATROON = [/^\/api\/telrondes\/[^/]+\/telling$/, /^\/api\/inkooporders\/[^/]+\/ontvangen$/];
const BOEKER_MAG_SCHRIJVEN = new Set(["/api/boekingen", "/api/boekingen/meerdere", "/api/pincode", "/api/uitloggen", "/api/taal", "/api/voorkeuren",
  "/api/mijn-ai", "/api/mijn-ai/test", "/api/chat", "/api/chat/boeken"]);
const BOEKER_MAG_NIET_LEZEN = new Set(["/api/waardeverloop", "/api/gebruikers/tellingen"]);

function nietVoorBoeker(p, m){
  if(BOEKER_MAG_NIET_LEZEN.has(p)) return true;
  /* De kassa gaat over geld en is dus helemaal dicht — ook het lezen van de
     bonnen, dat anders onder de GET-regel hieronder door zou glippen. */
  if(p.startsWith("/api/verkopen")) return true;
  /* Offertes en facturen idem: daar staan prijzen en klanten in. */
  if(p.startsWith("/api/documenten")) return true;
  if(p.startsWith("/api/dashboard/geld")) return true;
  if(p.startsWith("/api/backup")) return true;
  /* Rapporten (marge!) en prijshistorie gaan over geld. */
  if(p.startsWith("/api/rapporten")) return true;
  if(/^\/api\/artikelen\/[^/]+\/prijshistorie$/.test(p)) return true;
  if(m === "GET" || m === "HEAD") return false;
  if(BOEKER_MAG_SCHRIJVEN_PATROON.some(r => r.test(p))) return false;
  return !BOEKER_MAG_SCHRIJVEN.has(p);
}

/* Prijzen eruit halen. Leeg in plaats van weg: de app kent "geen prijs
   bekend" al, dus dan hoeft er verder niets aangepast te worden. */
function zonderPrijzen(a){
  return Object.assign({}, a, { inkoop: "", verkoop: "" });
}

/* ---------------- Meeluisteren (server-sent events) ----------------
   Elke browser houdt één lijntje open. Verandert er iets — op welke
   computer dan ook — dan krijgt iedereen het nieuwe versienummer en
   haalt de app de verse gegevens op. */

const luisteraars = new Set();

/* Elk bericht draagt ook de programmaversie (app). Komt een browser na een
   update terug en is die anders, dan laadt hij zichzelf opnieuw. */
async function meld(extra){
  const v = await db.versie();
  const regel = `data: ${JSON.stringify(Object.assign({ versie: v, app: VERSIE }, extra || {}))}\n\n`;
  for(const res of luisteraars){
    try{ res.write(regel); }catch(e){ luisteraars.delete(res); }
  }
}

async function stream(req, res){
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no"
  });
  res.write("retry: 3000\n\n");
  res.write(`data: ${JSON.stringify({ versie: await db.versie(), app: VERSIE })}\n\n`);
  luisteraars.add(res);
  const klop = setInterval(() => { try{ res.write(": klop\n\n"); }catch(e){} }, 25000);
  req.on("close", () => { clearInterval(klop); luisteraars.delete(res); });
}

/* ---------------- De bestellijst als vaste pagina ----------------
   Een kale, printbare pagina op een vast adres (/bestellijst). Zo kun je er
   een bladwijzer of snelkoppeling van maken, of hem elke ochtend openen
   zonder door de app te klikken. */

function ontsnap(v){
  return String(v === null || v === undefined ? "" : v)
    .replace(/[&<>"']/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;", "'":"&#39;" }[c]));
}

async function bestelPagina(){
  const i = await db.inst();
  const rijen = await db.bestellijst();
  const nu = new Date().toLocaleString("nl-NL", { dateStyle:"full", timeStyle:"short" });

  /* per leverancier bij elkaar, net als in de app */
  const groepen = new Map();
  for(const r of rijen){
    const k = r.leverancier || "Zonder leverancier";
    if(!groepen.has(k)) groepen.set(k, []);
    groepen.get(k).push(r);
  }

  const inhoud = rijen.length
    ? [...groepen.entries()].map(([naam, rs]) => `
        <h2>${ontsnap(naam)}${rs[0] && rs[0].klantnummer ? ` <span class="klein">klantnr ${ontsnap(rs[0].klantnummer)}</span>` : ""}${
          rs[0] && rs[0].levertijd ? ` <span class="klein">levertijd ${rs[0].levertijd} dagen</span>` : ""}</h2>
        <table>
          <thead><tr><th>SKU</th><th>Artikel</th><th>Locatie</th><th class="r">Voorraad</th>
            <th class="r">Min.</th><th class="r">Bestellen</th><th>Status</th></tr></thead>
          <tbody>${rs.map(r => `<tr${r.besteld ? ' class="besteld"' : ""}>
            <td class="mono">${ontsnap(r.sku)}</td>
            <td>${ontsnap(r.naam)}${r.besteld ? ' <span class="klein">(al besteld)</span>' : ""}</td>
            <td class="mono">${ontsnap(r.locatie || "—")}</td>
            <td class="r">${r.aantal}</td>
            <td class="r">${r.min}</td>
            <td class="r"><strong>${r.bestellen}</strong> ${ontsnap(r.eenheid || "")}</td>
            <td>${ontsnap(r.status)}${r.dringend ? ' <strong class="dringend">dringend</strong>' : ""}${
              r.dagenVoorraad !== null ? `<div class="klein">nog ${r.dagenVoorraad} dag${r.dagenVoorraad === 1 ? "" : "en"} vooruit</div>` : ""}</td>
          </tr>`).join("")}</tbody>
        </table>`).join("")
    : `<p class="leeg">Niets te bestellen — alles is voldoende op voorraad.</p>`;

  return `<!DOCTYPE html>
<html lang="nl"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>Bestellijst — ${ontsnap(i.bedrijf || "Stakkx")}</title>
<style>
  body{font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;
       margin:0;padding:28px;background:#f4f6f9;color:#16202b;font-size:15px}
  .blad{max-width:900px;margin:0 auto;background:#fff;border:1px solid #d8dfe8;border-radius:12px;padding:26px 28px}
  h1{font-size:22px;margin:0 0 4px}
  .sub{color:#5b6b7e;font-size:13.5px;margin-bottom:20px}
  h2{font-size:15px;margin:22px 0 8px;padding-bottom:5px;border-bottom:1px solid #d8dfe8}
  .klein{font-weight:400;color:#5b6b7e;font-size:12.5px;margin-left:8px}
  table{width:100%;border-collapse:collapse;font-size:14px}
  th{text-align:left;font-size:11.5px;text-transform:uppercase;letter-spacing:.5px;color:#5b6b7e;
     padding:6px 8px;border-bottom:1px solid #e8edf3}
  td{padding:7px 8px;border-bottom:1px solid #eef2f6}
  .r{text-align:right}
  .mono{font-family:ui-monospace,Menlo,Consolas,monospace;font-size:12.5px}
  tr.besteld td{color:#7c8899}
  .dringend{color:#c53030}
  .leeg{color:#5b6b7e;padding:30px 0;text-align:center}
  .voet{margin-top:22px;font-size:12.5px;color:#5b6b7e;display:flex;gap:14px;flex-wrap:wrap}
  a{color:#286bad}
  @media print{ body{background:#fff;padding:0} .blad{border:0;border-radius:0} .voet{display:none} }
</style></head>
<body><div class="blad">
  <h1>Bestellijst — ${ontsnap(i.bedrijf || "Stakkx")}</h1>
  <div class="sub">${rijen.length} artikel${rijen.length === 1 ? "" : "en"} onder of op het minimum ·
    bijgewerkt ${ontsnap(nu)}</div>
  ${inhoud}
  <div class="voet">
    <a href="/">← terug naar Stakkx</a>
    <a href="/api/bestellijst.csv">download als CSV</a>
    <span>Deze pagina ververst zichzelf niet — laad hem opnieuw voor de nieuwste stand.</span>
  </div>
</div></body></html>`;
}

/* ---------------- Statische bestanden ---------------- */

const MIMES = {
  ".html":"text/html; charset=utf-8", ".js":"text/javascript; charset=utf-8",
  ".css":"text/css; charset=utf-8", ".png":"image/png", ".jpg":"image/jpeg",
  ".svg":"image/svg+xml", ".ico":"image/x-icon", ".json":"application/json; charset=utf-8",
  ".webmanifest":"application/manifest+json"
};

function bestand(res, naam){
  const veilig = path.normalize(naam).replace(/^(\.\.[\\/])+/, "");
  const p = path.join(MAP, "public", veilig);
  if(!p.startsWith(path.join(MAP, "public"))) return stuur(res, 403, { fout: "Niet toegestaan." });
  fs.readFile(p, (e, data) => {
    if(e) return stuur(res, 404, { fout: "Niet gevonden." });
    res.writeHead(200, {
      "Content-Type": MIMES[path.extname(p).toLowerCase()] || "application/octet-stream",
      "Content-Length": data.length,
      "Cache-Control": "no-cache"
    });
    res.end(data);
  });
}

/* ---------------- API voor derde partijen (v1) ----------------
   Een eigen, kleine deur naast de app: een webshop, boekhoudpakket of
   eigen script logt niet in als collega, maar stuurt een sleutel mee. Zo'n
   sleutel verloopt niet vanzelf (er zit niemand achter een scherm die na
   een paar uur opnieuw moet inloggen) — intrekken bij Instellingen is de
   enige manier om hem stop te zetten.

   Bewust een kleine, eigen vorm van het artikel in plaats van precies wat
   het scherm ziet: verandert er iets aan hoe de app zelf artikelen
   opslaat, dan hoeft dat niet meteen het contract met een derde partij te
   raken. Prijzen zitten er niet in — een sleutel is voor voorraad, niet
   voor de boekhouding. */

function apiSleutelUitHeader(req){
  const auth = String(req.headers["authorization"] || "");
  const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if(m) return m[1].trim();
  return String(req.headers["x-api-key"] || "").trim();
}

function v1Artikel(a){
  return {
    id: a.id, sku: a.sku, naam: a.naam, barcode: a.barcode,
    magazijn: a.magazijn, stelling: a.stelling, vak: a.vak,
    aantal: a.aantal, min: a.min, eenheid: a.eenheid,
    leverancier: a.leverancier, bestelaantal: a.bestelaantal, verpakking: a.verpakking,
    gearchiveerd: a.gearchiveerd
  };
}

async function v1VindArtikel(zoek){
  const w = String(zoek || "").trim().toLowerCase();
  if(!w) return null;
  const lijst = await db.artikelen();
  return lijst.find(a =>
    a.id === zoek || a.sku.toLowerCase() === w || (a.barcode && a.barcode.toLowerCase() === w)) || null;
}

async function routeV1(req, res, url, p, m){
  const wie = await db.apiWie(apiSleutelUitHeader(req));
  if(!wie)
    return stuur(res, 401, { fout:
      "Ongeldige of ontbrekende API-sleutel. Stuur hem mee als 'Authorization: Bearer <sleutel>'." });

  const deel = n => decodeURIComponent(p.split("/")[n] || "");

  if(p === "/api/v1/artikelen" && m === "GET")
    return stuur(res, 200, { artikelen: (await db.artikelen()).filter(a => !a.gearchiveerd).map(v1Artikel) });

  if(/^\/api\/v1\/artikelen\/[^/]+$/.test(p) && m === "GET"){
    const a = await v1VindArtikel(deel(4));
    if(!a) return stuur(res, 404, { fout: "Geen artikel met die SKU of barcode." });
    return stuur(res, 200, v1Artikel(a));
  }

  if(p === "/api/v1/bestellijst" && m === "GET")
    return stuur(res, 200, { bestellijst: await db.bestellijst() });

  if(p === "/api/v1/boekingen" && m === "POST"){
    if(!wie.schrijven)
      return stuur(res, 403, { fout: "Deze sleutel mag alleen lezen, niet boeken." });
    const body = await lees(req);
    const a = await v1VindArtikel(body.sku || body.barcode || body.artikelId);
    if(!a) throw new db.Fout("Geef sku, barcode of artikelId van een bestaand artikel op.", 404, "sku");
    const uit = await db.boek({
      artikelId: a.id, type: body.type, aantal: body.aantal, verpakkingen: body.verpakkingen,
      naarLocatie: body.naarLocatie, notitie: body.notitie, door: `API: ${wie.naam}`
    });
    await meld();
    webhook.bijBoeking(uit.artikel, uit.mutatie).catch(() => {});
    return stuur(res, 200, { artikel: v1Artikel(uit.artikel), mutatie: uit.mutatie });
  }

  return stuur(res, 404, { fout: "Onbekend adres." });
}

/* ---------------- Routes ---------------- */

async function route(req, res, url){
  const p = url.pathname;
  const m = req.method;
  const deel = n => decodeURIComponent(p.split("/")[n] || "");

  /* Het CA-certificaat van deze installatie, om op een tablet of telefoon te
     installeren. Zonder inloggen: op een nieuw apparaat kun je nog niet
     inloggen zonder eerst een waarschuwing weg te klikken, en dit bestand
     is openbaar van aard (er zit geen geheime sleutel in). */
  if(p === "/stakkx-ca.crt" && m === "GET"){
    let ca = null;
    try{ ca = fs.readFileSync(path.join(DATA, "https", "ca.crt")); }catch(e){}
    if(!ca) return stuur(res, 404, { fout: "Er is (nog) geen certificaat: https staat uit." });
    res.writeHead(200, { "Content-Type": "application/x-x509-ca-cert",
      "Content-Disposition": 'attachment; filename="stakkx-ca.crt"', "Content-Length": ca.length,
      "Cache-Control": "no-cache" });
    return res.end(ca);
  }

  /* --- app zelf: het scherm mag geladen worden, daarin staat het inlogscherm --- */
  if(p === "/" || p === "/index.html") return bestand(res, "Stakkx.html");
  /* De aparte v2 bestaat niet meer: oude snelkoppelingen naar Stakkx-v2.html
     (bv. een achtergebleven start-v2.bat) komen gewoon op het scherm uit. */
  if(p === "/Stakkx-v2.html"){ res.writeHead(302, { Location: "/" }); return res.end(); }
  if(!p.startsWith("/api/") && p !== "/bestellijst") return bestand(res, p.slice(1));

  /* Third-party services komen hier binnen met een eigen sleutel, niet met
     het sessiekoekje van een collega achter het scherm. Eigen weg, eigen
     regels — zie routeV1 hieronder. */
  if(p.startsWith("/api/v1/")) return routeV1(req, res, url, p, m);

  /* --- wie is dit? --- */
  const token = koekjes(req)[KOEKJE] || "";
  const wie = token ? await db.sessie(token) : null;

  /* Vaste link naar de bestellijst: handig als bladwijzer of snelkoppeling,
     en te printen. Wel eerst inloggen. */
  if(p === "/bestellijst" && m === "GET"){
    if(!wie){
      res.writeHead(302, { Location: "/" });
      return res.end();
    }
    const body = Buffer.from(await bestelPagina(), "utf8");
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8",
                         "Content-Length": body.length, "Cache-Control": "no-store" });
    return res.end(body);
  }

  if(p === "/api/start" && m === "GET"){
    const i = await db.inst();
    return stuur(res, 200, {
      bedrijf: i.bedrijf, ondertitel: i.ondertitel, thema: i.thema, accent: i.accent,
      gebruikers: await db.gebruikers(),
      tijdelijkePincodes: await db.tijdelijkePincodes(),
      ingelogd: wie,
      sessieUren: await db.sessieUren()
    });
  }

  /* Verse installatie: er is nog niemand, dus mag de eerste persoon zichzelf
     aanmelden als beheerder. Zodra er één gebruiker is, kan dit niet meer. */
  if(p === "/api/eerste-beheerder" && m === "POST"){
    if((await db.gebruikers()).length)
      throw new db.Fout("Er zijn al gebruikers — vraag een beheerder om je toe te voegen.", 409);
    const { naam, pincode } = await lees(req);
    await db.voegGebruikerToe(naam, pincode, "beheerder");
    const uit = await db.inloggen(naam, pincode);
    zetKoekje(res, uit.token, uit.uren);
    await meld();
    return stuur(res, 200, { gebruiker: uit.gebruiker, uren: uit.uren, versie: await db.versie() });
  }

  if(p === "/api/inloggen" && m === "POST"){
    const { naam, pincode } = await lees(req);
    const uit = await db.inloggen(naam, pincode);
    zetKoekje(res, uit.token, uit.uren);
    return stuur(res, 200, { gebruiker: uit.gebruiker, uren: uit.uren });
  }

  if(!PUBLIEK.has(p) && !wie)
    return stuur(res, 401, { fout: "Je bent niet (meer) ingelogd. Log opnieuw in met je pincode.", inloggen: true });

  if(alleenBeheerder(p, m) && wie.rol !== "beheerder")
    return stuur(res, 403, { fout: "Hier mag alleen een beheerder bij." });

  /* Ongedaan maken vanuit de melding na een boeking: dat mag een boeker ook,
     maar alleen voor zijn eigen boeking van de afgelopen twee minuten. */
  let eigenVerseBoeking = false;
  if(wie.rol === "boeker" && m === "POST" && /^\/api\/mutaties\/[^/]+\/terugdraaien$/.test(p)){
    const mu = await db.mutatie(deel(3));
    eigenVerseBoeking = !!mu && mu.door === wie.naam && !mu.terugdraaiingVan &&
      Date.now() - Date.parse(mu.tijd) < 2 * 60 * 1000;
  }
  if(wie.rol === "boeker" && !eigenVerseBoeking && nietVoorBoeker(p, m))
    return stuur(res, 403, { fout:
      "Met de rol \"alleen boeken\" kun je hier niet bij. Vraag een beheerder als je meer nodig hebt." });

  if(p === "/api/uitloggen" && m === "POST"){
    await db.uitloggen(token);
    zetKoekje(res, "", 0);
    return stuur(res, 200, { ok: true });
  }

  if(p === "/api/sessie" && m === "GET")
    return stuur(res, 200, { gebruiker: wie, uren: await db.sessieUren() });

  /* De taal hoort bij de persoon die is ingelogd, dus er hoeft geen naam mee:
     de server pakt die uit de sessie. Iedereen mag alleen zijn eigen taal
     zetten — ook een beheerder kan die van een ander niet omzetten. */
  if(p === "/api/taal" && m === "POST"){
    const { taal } = await lees(req);
    const gekozen = await db.zetEigenTaal(wie.naam, taal);
    return stuur(res, 200, { taal: gekozen, gebruiker: await db.sessie(token) });
  }

  /* Thema en menu: ook alleen voor jezelf, de naam komt uit de sessie. */
  if(p === "/api/voorkeuren" && m === "POST"){
    const wijziging = await lees(req);
    const voorkeuren = await db.zetEigenVoorkeuren(wie.naam, wijziging);
    return stuur(res, 200, { voorkeuren, gebruiker: await db.sessie(token) });
  }

  if(p === "/api/pincode" && m === "POST"){
    const { oud, nieuw } = await lees(req);
    const lijst = await db.wijzigEigenPincode(wie.naam, oud, nieuw);
    await meld();
    return stuur(res, 200, { gebruikers: lijst, gebruiker: await db.sessie(token), versie: await db.versie() });
  }

  /* --- eigen AI-assistent (bring-your-own-key, zie Instellingen › Mijn account) --- */
  if(p === "/api/mijn-ai" && m === "GET")
    return stuur(res, 200, await db.mijnAi(wie.naam));

  if(p === "/api/mijn-ai" && m === "PUT")
    return stuur(res, 200, await db.zetMijnAi(wie.naam, await lees(req)));

  if(p === "/api/mijn-ai" && m === "DELETE")
    return stuur(res, 200, await db.wisMijnAi(wie.naam));

  /* Testen vóór opslaan: gebruikt de waarden uit het (nog niet opgeslagen)
     formulier, net als /api/webhook/test hieronder. Het sleutelveld is om
     veiligheidsredenen na het opslaan altijd leeg (zie db.mijnAi) — laat je
     het bij het testen ook leeg, dan testen we de sleutel die al bewaard
     staat, in plaats van te doen alsof er nog niets is ingesteld. */
  if(p === "/api/mijn-ai/test" && m === "POST"){
    const body = await lees(req);
    const opgeslagen = await db.aiVoorGebruiker(wie.naam);
    const eindpunt = String(body.eindpunt || "").trim() || (opgeslagen && opgeslagen.eindpunt) || "";
    const model    = String(body.model || "").trim()    || (opgeslagen && opgeslagen.model) || "";
    const sleutel  = String(body.sleutel || "").trim()  || (opgeslagen && opgeslagen.sleutel) || "";
    if(!eindpunt || !model || !sleutel)
      throw new db.Fout("Vul eerst een eindpunt, model en sleutel in.", 400);
    await chat.testSleutel({ eindpunt: eindpunt.replace(/\/+$/, ""), model, sleutel });
    return stuur(res, 200, { ok: true });
  }

  /* --- chatten met de AI-assistent --- */
  if(p === "/api/chat" && m === "POST"){
    const ai = await db.aiVoorGebruiker(wie.naam);
    if(!ai)
      throw new db.Fout("Je hebt nog geen eigen AI-sleutel ingesteld. Ga naar Instellingen › Mijn account.", 400);
    const { berichten } = await lees(req);
    const i = await db.inst();
    const uit = await chat.chat({ wie, ai, berichten, bedrijf: i.bedrijf || "Stakkx" });
    return stuur(res, 200, uit);
  }

  /* Een boeking die de AI heeft voorgesteld, pas nu — na expliciete
     bevestiging door de gebruiker in het scherm — echt uitvoeren. Loopt
     verder exact hetzelfde pad als /api/boekingen, alleen krijgt de notitie
     er het merkje "AI-assistent" bij (zelfde manier als de kassa dat doet
     met "Kassa — bon 12"), zodat de historie laat zien dat dit via de
     AI-assistent van wie.naam liep in plaats van het gewone boekscherm. */
  if(p === "/api/chat/boeken" && m === "POST"){
    const body = await lees(req);
    const artikel = await v1VindArtikel(body.skuOfId);
    if(!artikel) throw new db.Fout("Dit artikel bestaat niet (meer).", 404);
    const naarLocatie = body.type === "verplaatsing"
      ? { magazijn: body.naarMagazijn, stelling: body.naarStelling, vak: body.naarVak }
      : undefined;
    const eigenNotitie = String(body.notitie || "").trim();
    const uit = await db.boek({
      artikelId: artikel.id, type: body.type, aantal: body.aantal,
      notitie: eigenNotitie ? `${AI_MERK} — ${eigenNotitie}` : AI_MERK,
      naarLocatie, door: wie.naam
    });
    await meld();
    webhook.bijBoeking(uit.artikel, uit.mutatie).catch(() => {});
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  /* Zelfde verhaal, maar dan voor een artikelwijziging (naam, prijzen,
     minimum, ...) die de AI heeft voorgesteld. Deze route staat expres niet
     in BOEKER_MAG_SCHRIJVEN: een boeker kan een artikel ook via het gewone
     scherm niet bewerken, dus wordt dit hier automatisch geweigerd (403) —
     ook als een grillig taalmodel de tool toch zou aanroepen. wijzigArtikel
     verwacht het hele artikel (geen gedeeltelijke update), dus vullen we de
     huidige waarden aan met alleen de velden die de AI heeft voorgesteld. */
  if(p === "/api/chat/artikel" && m === "POST"){
    const body = await lees(req);
    const artikel = await v1VindArtikel(body.skuOfId);
    if(!artikel) throw new db.Fout("Dit artikel bestaat niet (meer).", 404);
    const wijziging = body.wijziging && typeof body.wijziging === "object" ? body.wijziging : {};
    const a = await db.wijzigArtikel(artikel.id, Object.assign({}, artikel, wijziging), wie.naam + " (AI)");
    await meld();
    return stuur(res, 200, { artikel: a, versie: await db.versie() });
  }

  /* AI-voorstellen voor offertes en facturen, na bevestiging in het scherm.
     Niet voor een boeker (deze paden staan niet in BOEKER_MAG_SCHRIJVEN). */
  if(p === "/api/chat/offerte" && m === "POST"){
    const b = await lees(req);
    const d = await db.nieuwDocument({ soort: "offerte", bedrijfId: b.bedrijfId, referentie: b.referentie,
      opmerking: b.opmerking, regels: Array.isArray(b.regels) ? b.regels : [] }, wie.naam + " (AI)");
    await meld();
    return stuur(res, 200, { document: d, versie: await db.versie() });
  }
  if(p === "/api/chat/betaald" && m === "POST"){
    const b = await lees(req);
    const d = await db.zetDocumentBetaald(b.documentId, true, wie.naam + " (AI)");
    await meld();
    return stuur(res, 200, { document: d, versie: await db.versie() });
  }

  /* --- lezen --- */
  if(p === "/api/state" && m === "GET"){
    const st = await db.state();
    if(!db.magPrijzen(wie.rol)){
      st.artikelen = st.artikelen.map(zonderPrijzen);
      st.kassaTop = [];                 // de kassa bestaat niet voor een boeker
      st.bedrijven = [];                 // net zomin als de zakelijke kant ervan
    }
    return stuur(res, 200, st);
  }
  /* Beveiligde verbinding: draait https, op welke poort, voor welke namen? */
  if(p === "/api/https" && m === "GET"){
    return stuur(res, 200, Object.assign({ aan: httpsStatus.aan, poort: httpsStatus.poort,
      beveiligd: !!req.socket.encrypted, adres: lanAdres() }, certificaat.info(DATA) || {}));
  }

  /* Zoekbalk in de zijbalk: klanten, leveranciers, documenten en bonnen. */
  if(p === "/api/zoek" && m === "GET")
    return stuur(res, 200, await db.zoekOveral(url.searchParams.get("q"), { alles: db.magPrijzen(wie.rol) }));
  if(p === "/api/versie" && m === "GET")  return stuur(res, 200, { versie: await db.versie(), app: VERSIE });
  if(p === "/api/events" && m === "GET")  return stream(req, res);

  if(p === "/api/volgende-sku" && m === "GET")
    return stuur(res, 200, { sku: await db.volgendeSku(url.searchParams.get("prefix")) });

  if(p === "/api/mutaties" && m === "GET"){
    const v = url.searchParams;
    return stuur(res, 200, await db.zoekMutaties({
      zoek:     v.get("zoek"),
      type:     v.get("type"),
      door:     v.get("door"),
      sorteer:  v.get("sorteer"),
      aflopend: v.get("richting") !== "op",
      limiet:   v.get("limiet"),
      offset:   v.get("offset")
    }));
  }

  if(p === "/api/waardeverloop" && m === "GET")
    return stuur(res, 200, await db.waardeVerloop(url.searchParams.get("maanden")));

  if(/^\/api\/artikelen\/[^/]+\/verbruik$/.test(p) && m === "GET")
    return stuur(res, 200, await db.verbruik(deel(3), url.searchParams.get("maanden")));

  if(p === "/api/gebruikers/tellingen" && m === "GET")
    return stuur(res, 200, await db.mutatiesPerGebruiker());

  if(p.startsWith("/api/foto/") && m === "GET"){
    const f = await db.foto(deel(3));
    if(!f) return stuur(res, 404, { fout: "Geen foto." });
    const etag = `"f${f.versie}"`;
    if(req.headers["if-none-match"] === etag){ res.writeHead(304); return res.end(); }
    res.writeHead(200, {
      "Content-Type": f.mime, "Content-Length": f.data.length,
      "ETag": etag, "Cache-Control": "private, max-age=31536000"
    });
    return res.end(f.data);
  }

  if(p === "/api/bestellijst.csv" && m === "GET"){
    const naam = `bestellijst-${new Date().toISOString().slice(0,10)}.csv`;
    const body = Buffer.from(bestellijst.naarCsv(await db.bestellijst()), "utf8");
    res.writeHead(200, {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${naam}"`,
      "Content-Length": body.length
    });
    return res.end(body);
  }

  if(p === "/api/bestellijst/nu" && m === "POST"){
    const uit = await bestellijst.schrijf(DATA, "handmatig");
    return stuur(res, 200, { bestand: uit.bestand, regels: uit.regels, map: bestellijst.map(DATA) });
  }

  if(p === "/api/backup.json" && m === "GET"){
    const naam = `stakkx-backup-${new Date().toISOString().slice(0,10)}.json`;
    const body = Buffer.from(JSON.stringify(await db.backupJson(), null, 2));
    res.writeHead(200, {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${naam}"`,
      "Content-Length": body.length
    });
    return res.end(body);
  }

  /* --- schrijven --- */
  if(/^\/api\/artikelen\/[^/]+\/mutaties$/.test(p) && m === "GET")
    return stuur(res, 200, await db.mutatiesVanArtikel(deel(3), url.searchParams.get("limiet")));

  if(p === "/api/artikelen" && m === "POST"){
    const v = await lees(req);
    /* Wie het doet bepaalt de server aan de hand van de sessie. Anders zou
       iemand een andere naam kunnen meesturen en klopt de historie niet. */
    const uit = await db.nieuwArtikel(v, wie.naam);
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(/^\/api\/artikelen\/[^/]+$/.test(p) && m === "PUT"){
    const a = await db.wijzigArtikel(deel(3), await lees(req), wie.naam);
    await meld();
    return stuur(res, 200, { artikel: a, versie: await db.versie() });
  }

  if(/^\/api\/artikelen\/[^/]+$/.test(p) && m === "DELETE"){
    const n = await db.verwijderArtikelen([deel(3)]);
    await meld();
    return stuur(res, 200, { verwijderd: n, versie: await db.versie() });
  }

  if(p === "/api/artikelen/verwijder" && m === "POST"){
    const { ids } = await lees(req);
    const n = await db.verwijderArtikelen(ids);
    await meld();
    return stuur(res, 200, { verwijderd: n, versie: await db.versie() });
  }

  if(p === "/api/artikelen/bulk" && m === "POST"){
    const { ids, wijziging } = await lees(req);
    const uit = await db.bulkWijzig(ids, wijziging);
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(p === "/api/leveranciers" && m === "POST"){
    const l = await db.nieuweLeverancier(await lees(req));
    await meld();
    return stuur(res, 200, { leverancier: l, leveranciers: await db.leveranciers(), versie: await db.versie() });
  }

  if(/^\/api\/leveranciers\/[^/]+$/.test(p) && m === "PUT"){
    const l = await db.wijzigLeverancier(deel(3), await lees(req));
    await meld();
    return stuur(res, 200, { leverancier: l, leveranciers: await db.leveranciers(), versie: await db.versie() });
  }

  if(/^\/api\/leveranciers\/[^/]+$/.test(p) && m === "DELETE"){
    const lijst = await db.verwijderLeverancier(deel(3));
    await meld();
    return stuur(res, 200, { leveranciers: lijst, versie: await db.versie() });
  }

  if(p === "/api/bedrijven" && m === "POST"){
    const b = await db.nieuwBedrijf(await lees(req));
    await meld();
    return stuur(res, 200, { bedrijf: b, bedrijven: await db.bedrijven(), versie: await db.versie() });
  }

  if(/^\/api\/bedrijven\/[^/]+$/.test(p) && m === "PUT"){
    const b = await db.wijzigBedrijf(deel(3), await lees(req));
    await meld();
    return stuur(res, 200, { bedrijf: b, bedrijven: await db.bedrijven(), versie: await db.versie() });
  }

  if(/^\/api\/bedrijven\/[^/]+$/.test(p) && m === "DELETE"){
    const lijst = await db.verwijderBedrijf(deel(3));
    await meld();
    return stuur(res, 200, { bedrijven: lijst, versie: await db.versie() });
  }

  /* Archiveren mag iedereen die is ingelogd: het is geen verlies van gegevens,
     alleen opruimen. Terugzetten kan altijd. */
  if(p === "/api/artikelen/archiveren" && m === "POST"){
    const { ids, aan } = await lees(req);
    const uit = await db.zetArchief(ids, aan !== false);
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(/^\/api\/artikelen\/[^/]+\/besteld$/.test(p) && (m === "POST" || m === "DELETE")){
    const body = m === "POST" ? await lees(req) : {};
    const a = await db.zetBesteld(deel(3), m === "POST", Object.assign(body, { door: wie.naam }));
    await meld();
    return stuur(res, 200, { artikel: a, versie: await db.versie() });
  }

  /* Meerdere regels tegelijk (een hele pakbon): één transactie. */
  if(p === "/api/boekingen/meerdere" && m === "POST"){
    const uit = await db.boekMeerdere(Object.assign(await lees(req), { door: wie.naam }));
    await meld();
    for(const b of uit.boekingen) webhook.bijBoeking(b.artikel, b.mutatie).catch(() => {});
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(p === "/api/boekingen" && m === "POST"){
    const uit = await db.boek(Object.assign(await lees(req), { door: wie.naam }));
    await meld();
    /* Zakt het artikel hierdoor onder het minimum, dan gaat er een berichtje
       naar de webhook. Bewust niet afwachten: de boeking is al gelukt en de
       gebruiker hoeft niet te wachten op een server ergens anders. */
    webhook.bijBoeking(uit.artikel, uit.mutatie).catch(() => {});
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  /* --- kassa ---
     van en tot zijn tijdstippen (ISO). Het scherm rekent de gekozen dag
     daarnaar om, zodat een bon van half één 's nachts op de juiste dag valt
     ook al staat de tijd in de database in UTC. */
  if(p === "/api/verkopen" && m === "GET"){
    const v = url.searchParams;
    const bereik = { van: v.get("van"), tot: v.get("tot") };
    const openstaand = v.get("openstaand") === "1";
    return stuur(res, 200, {
      verkopen: await db.verkopen(Object.assign({ limiet: v.get("limiet"), openstaand }, bereik)),
      totalen:  await db.verkoopTotalen(bereik)
    });
  }

  if(p === "/api/verkopen" && m === "POST"){
    const v = await lees(req);
    /* Gereserveerde voorraad toch verkopen mag alleen een beheerder. */
    const negeren = !!v.reserveringNegeren && wie.rol === "beheerder";
    const uit = await db.nieuweVerkoop(Object.assign(v, { door: wie.naam, reserveringNegeren: negeren }));
    if(negeren) db.logBeheer(wie.naam, "reservering", `Bon ${uit.verkoop ? uit.verkoop.nr : ""}`,
      "Gereserveerde voorraad toch verkocht via de kassa");
    await meld();
    /* Een verkoop kan het laatste stuk van de plank halen; dan hoort de
       melding net zo goed te vertrekken als bij een gewone uitboeking. */
    for(const mut of uit.mutaties || []){
      const a = mut.artikelId ? await db.artikel(mut.artikelId) : null;
      if(a) webhook.bijBoeking(a, mut).catch(() => {});
    }
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(/^\/api\/verkopen\/[^/]+\/retour$/.test(p) && m === "POST"){
    const { notitie } = await lees(req);
    const uit = await db.retourneerVerkoop(deel(3), { door: wie.naam, notitie });
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  /* Een bon die op rekening ging (weer) op betaald zetten. */
  if(/^\/api\/verkopen\/[^/]+\/betaald$/.test(p) && (m === "POST" || m === "DELETE")){
    const uit = await db.zetVerkoopBetaald(deel(3), m === "POST", wie.naam);
    await meld();
    return stuur(res, 200, { verkoop: uit, versie: await db.versie() });
  }

  /* --- offertes en facturen ---
     Beheerder en medewerker; een boeker komt hier niet (zie nietVoorBoeker).
     Wat wel en niet mag met een definitieve factuur bewaakt db.js zelf. */
  /* Dashboard: omzet, openstaande en te late facturen, bijna verlopen
     offertes. Een boeker komt hier niet (zie nietVoorBoeker). */
  if(p === "/api/dashboard/geld" && m === "GET"){
    const v = url.searchParams;
    return stuur(res, 200, await db.dashboardGeld({ van: v.get("van"), tot: v.get("tot"), dag: v.get("dag") }));
  }

  if(p === "/api/documenten" && m === "GET"){
    const v = url.searchParams;
    return stuur(res, 200, {
      documenten: await db.documenten({ soort: v.get("soort"), status: v.get("status"),
                                        bedrijfId: v.get("bedrijf"), limiet: v.get("limiet") }),
      totalen: await db.documentTotalen()
    });
  }

  if(p === "/api/documenten" && m === "POST"){
    const d = await db.nieuwDocument(await lees(req), wie.naam);
    await meld();
    return stuur(res, 200, { document: d, versie: await db.versie() });
  }

  if(/^\/api\/documenten\/[^/]+$/.test(p) && m === "GET"){
    const d = await db.document(deel(3));
    if(!d) throw new db.Fout("Dit document bestaat niet (meer).", 404);
    return stuur(res, 200, { document: d });
  }

  if(/^\/api\/documenten\/[^/]+$/.test(p) && m === "PUT"){
    const d = await db.wijzigDocument(deel(3), await lees(req));
    await meld();
    return stuur(res, 200, { document: d, versie: await db.versie() });
  }

  if(/^\/api\/documenten\/[^/]+$/.test(p) && m === "DELETE"){
    await db.verwijderDocument(deel(3));
    await meld();
    return stuur(res, 200, { ok: true, versie: await db.versie() });
  }

  if(/^\/api\/documenten\/[^/]+\/definitief$/.test(p) && m === "POST"){
    const uit = await db.maakDefinitief(deel(3), wie.naam);
    await meld();
    /* Een factuur kan het laatste stuk van de plank halen; dan hoort de
       melding net zo goed te vertrekken als bij een gewone uitboeking. */
    for(const mut of uit.mutaties || []){
      const a = mut.artikelId ? await db.artikel(mut.artikelId) : null;
      if(a) webhook.bijBoeking(a, mut).catch(() => {});
    }
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(/^\/api\/documenten\/[^/]+\/status$/.test(p) && m === "POST"){
    const { status } = await lees(req);
    const d = await db.zetOfferteStatus(deel(3), status);
    await meld();
    return stuur(res, 200, { document: d, versie: await db.versie() });
  }

  if(/^\/api\/documenten\/[^/]+\/verzonden$/.test(p) && m === "POST"){
    const d = await db.markeerVerzonden(deel(3));
    await meld();
    return stuur(res, 200, { document: d, versie: await db.versie() });
  }

  if(/^\/api\/documenten\/[^/]+\/factuur$/.test(p) && m === "POST"){
    const body = await lees(req);
    const uit = await db.offerteNaarFactuur(deel(3), { voorraadAfboeken: body.voorraadAfboeken, door: wie.naam });
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  /* Een (verlopen) offerte opnieuw maken: kopie met nieuw nummer en datums. */
  if(/^\/api\/documenten\/[^/]+\/opnieuw$/.test(p) && m === "POST"){
    const d = await db.offerteOpnieuw(deel(3), wie.naam);
    await meld();
    return stuur(res, 200, { document: d, versie: await db.versie() });
  }

  if(/^\/api\/documenten\/[^/]+\/betaald$/.test(p) && (m === "POST" || m === "DELETE")){
    const d = await db.zetDocumentBetaald(deel(3), m === "POST", wie.naam);
    await meld();
    return stuur(res, 200, { document: d, versie: await db.versie() });
  }

  if(/^\/api\/documenten\/[^/]+\/crediteren$/.test(p) && m === "POST"){
    const { opmerking } = await lees(req);
    const uit = await db.crediteer(deel(3), { door: wie.naam, opmerking });
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  /* Het webhook-adres uitproberen vanuit de instellingen. Het adres uit het
     verzoek wordt gebruikt, zodat je kunt testen voordat je opslaat. */
  /* ======================= Nieuw in 1.2.0 ======================= */

  /* --- prijshistorie en reserveringen van één artikel --- */
  if(/^\/api\/artikelen\/[^/]+\/prijshistorie$/.test(p) && m === "GET")
    return stuur(res, 200, { historie: await db.prijsHistorie(deel(3)) });
  if(/^\/api\/artikelen\/[^/]+\/reserveringen$/.test(p) && m === "GET")
    return stuur(res, 200, { reserveringen: await db.reserveringen(deel(3)) });

  /* --- extra foto's --- */
  if(/^\/api\/artikelen\/[^/]+\/fotos$/.test(p) && m === "POST"){
    const { foto } = await lees(req);
    const a = await db.voegExtraFotoToe(deel(3), foto);
    await meld();
    return stuur(res, 200, { artikel: a, versie: await db.versie() });
  }
  if(/^\/api\/artikelen\/[^/]+\/fotos\/[^/]+$/.test(p) && m === "DELETE"){
    const a = await db.verwijderExtraFoto(deel(3), deel(5));
    await meld();
    return stuur(res, 200, { artikel: a, versie: await db.versie() });
  }
  if(p.startsWith("/api/extrafoto/") && m === "GET"){
    const f = await db.extraFoto(deel(3));
    if(!f) return stuur(res, 404, { fout: "Geen foto." });
    res.writeHead(200, { "Content-Type": f.mime, "Content-Length": f.data.length,
                         "Cache-Control": "private, max-age=31536000, immutable" });
    return res.end(f.data);
  }

  /* --- logboek van beheeracties (alleen beheerder) --- */
  if(p === "/api/logboek" && m === "GET"){
    const v = url.searchParams;
    return stuur(res, 200, await db.logboek({ limiet: v.get("limiet"), offset: v.get("offset"), actie: v.get("actie") }));
  }

  /* --- telrondes --- */
  if(p === "/api/telrondes" && m === "GET")
    return stuur(res, 200, { telrondes: await db.telrondes() });
  if(p === "/api/telrondes" && m === "POST"){
    const t = await db.nieuweTelronde(await lees(req), wie.naam);
    await meld();
    return stuur(res, 200, { telronde: wie.rol === "beheerder" ? t : await db.telronde(t.id), versie: await db.versie() });
  }
  if(/^\/api\/telrondes\/[^/]+$/.test(p) && m === "GET")
    /* Blind tellen: wat er volgens Stakkx zou moeten liggen ziet alleen de beheerder. */
    return stuur(res, 200, { telronde: await db.telronde(deel(3), { metVerwacht: wie.rol === "beheerder" }) });
  if(/^\/api\/telrondes\/[^/]+\/telling$/.test(p) && m === "PUT"){
    const { artikelId, geteld } = await lees(req);
    await db.zetTelling(deel(3), artikelId, geteld, wie.naam);
    await meld();
    return stuur(res, 200, { ok: true, versie: await db.versie() });
  }
  if(/^\/api\/telrondes\/[^/]+\/afronden$/.test(p) && m === "POST"){
    const uit = await db.rondTelrondeAf(deel(3), wie.naam);
    db.logBeheer(wie.naam, "telronde", `#${uit.telronde.nr} ${uit.telronde.naam}`,
      `afgerond, ${uit.mutaties.length} correctie${uit.mutaties.length === 1 ? "" : "s"} geboekt`);
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }
  if(/^\/api\/telrondes\/[^/]+\/annuleren$/.test(p) && m === "POST"){
    const t = await db.annuleerTelronde(deel(3), wie.naam);
    db.logBeheer(wie.naam, "telronde", `#${t.nr} ${t.naam}`, "geannuleerd");
    await meld();
    return stuur(res, 200, { telronde: t, versie: await db.versie() });
  }

  /* --- inkooporders --- */
  const inkoopVoor = o => db.magPrijzen(wie.rol) ? o
    : Object.assign({}, o, { totaal: null, regels: o.regels.map(r => Object.assign({}, r, { prijs: null })) });
  if(p === "/api/inkooporders" && m === "GET")
    return stuur(res, 200, { inkooporders: (await db.inkooporders({ status: url.searchParams.get("status") })).map(inkoopVoor) });
  if(p === "/api/inkooporders" && m === "POST"){
    const o = await db.nieuweInkooporder(await lees(req), wie.naam);
    await meld();
    return stuur(res, 200, { inkooporder: o, versie: await db.versie() });
  }
  if(/^\/api\/inkooporders\/[^/]+$/.test(p) && m === "GET")
    return stuur(res, 200, { inkooporder: inkoopVoor(await db.inkooporder(deel(3))) });
  if(/^\/api\/inkooporders\/[^/]+$/.test(p) && m === "PUT"){
    const o = await db.wijzigInkooporder(deel(3), await lees(req));
    await meld();
    return stuur(res, 200, { inkooporder: o, versie: await db.versie() });
  }
  if(/^\/api\/inkooporders\/[^/]+$/.test(p) && m === "DELETE"){
    await db.verwijderInkooporder(deel(3));
    await meld();
    return stuur(res, 200, { ok: true, versie: await db.versie() });
  }
  if(/^\/api\/inkooporders\/[^/]+\/bestellen$/.test(p) && m === "POST"){
    const o = await db.bestelInkooporder(deel(3), wie.naam);
    await meld();
    return stuur(res, 200, { inkooporder: o, versie: await db.versie() });
  }
  if(/^\/api\/inkooporders\/[^/]+\/ontvangen$/.test(p) && m === "POST"){
    const uit = await db.ontvangInkooporder(deel(3), await lees(req), wie.naam);
    await meld();
    return stuur(res, 200, { inkooporder: inkoopVoor(uit.inkooporder), mutaties: uit.mutaties, versie: await db.versie() });
  }
  if(/^\/api\/inkooporders\/[^/]+\/annuleren$/.test(p) && m === "POST"){
    const o = await db.annuleerInkooporder(deel(3), wie.naam);
    await meld();
    return stuur(res, 200, { inkooporder: o, versie: await db.versie() });
  }

  /* --- betaalherinnering voor een te late factuur --- */
  if(/^\/api\/documenten\/[^/]+\/herinnering$/.test(p) && m === "POST"){
    const d = await db.markeerHerinnering(deel(3));
    await meld();
    return stuur(res, 200, { document: d, versie: await db.versie() });
  }

  /* --- rapporten --- */
  if(p === "/api/rapporten" && m === "GET"){
    const v = url.searchParams;
    return stuur(res, 200, await db.rapport({ van: v.get("van"), tot: v.get("tot"), dagen: v.get("dagen") }));
  }

  if(p === "/api/webhook/test" && m === "POST"){
    const { webhook: url } = await lees(req);
    const uit = await webhook.proef(url);
    if(!uit.ok) throw new db.Fout("Het testbericht kwam niet aan — " + uit.fout, 400, "webhook");
    return stuur(res, 200, { ok: true });
  }

  /* Mutaties verwijderen bestaat niet meer: terugdraaien maakt een
     tegengestelde regel, zodat de historie blijft kloppen met de voorraad. */
  if(/^\/api\/mutaties\/[^/]+\/terugdraaien$/.test(p) && m === "POST"){
    const { notitie } = await lees(req);
    const uit = await db.draaiTerug(deel(3), { door: wie.naam, notitie });
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(p === "/api/gebruikers" && m === "POST"){
    const { naam, pincode, rol, zonderPincode } = await lees(req);
    const lijst = await db.voegGebruikerToe(naam, pincode, rol, zonderPincode);
    db.logBeheer(wie.naam, "gebruiker", naam, `toegevoegd als ${rol || "medewerker"}${zonderPincode ? ", zonder pincode" : ""}`);
    await meld();
    return stuur(res, 200, { gebruikers: lijst, versie: await db.versie() });
  }

  if(/^\/api\/gebruikers\/[^/]+$/.test(p) && m === "PUT"){
    const { naam } = await lees(req);
    const uit = await db.hernoemGebruiker(deel(3), naam);
    db.logBeheer(wie.naam, "gebruiker", deel(3), `hernoemd naar ${naam}`);
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(/^\/api\/gebruikers\/[^/]+\/rol$/.test(p) && m === "PUT"){
    const { rol } = await lees(req);
    const voor = (await db.gebruikers()).find(g => g.naam === deel(3));
    const lijst = await db.zetRol(deel(3), rol);
    db.logBeheer(wie.naam, "rol", deel(3), `${voor ? voor.rol : "?"} → ${rol}`);
    await meld();
    return stuur(res, 200, { gebruikers: lijst, versie: await db.versie() });
  }

  /* Beheerder zet een pincode voor een collega. Zonder pincode in het verzoek
     maakt de server er zelf een en geeft hem terug, zodat hij voorgelezen kan
     worden. In beide gevallen moet de collega hem bij het inloggen wijzigen. */
  if(/^\/api\/gebruikers\/[^/]+\/pincode$/.test(p) && m === "POST"){
    const { pincode } = await lees(req);
    const naam = deel(3);
    let code = null;
    if(pincode){ await db.zetPincode(naam, pincode, { tijdelijk: true }); code = String(pincode); }
    else code = await db.resetPincode(naam);
    db.logBeheer(wie.naam, "pincode", naam, pincode ? "tijdelijke pincode gezet" : "pincode gereset");
    await meld();
    return stuur(res, 200, { gebruikers: await db.gebruikers(), pincode: code, versie: await db.versie() });
  }

  /* Beheerder zet aan of uit dat iemand zonder pincode mag inloggen. Uitzetten
     geeft er, net als hierboven, een verse tijdelijke pincode bij terug. */
  if(/^\/api\/gebruikers\/[^/]+\/zonder-pincode$/.test(p) && m === "PUT"){
    const { zonderPincode } = await lees(req);
    const uit = await db.zetZonderPincode(deel(3), zonderPincode);
    db.logBeheer(wie.naam, "pincode", deel(3), zonderPincode ? "inloggen zonder pincode aangezet" : "inloggen zonder pincode uitgezet");
    await meld();
    return stuur(res, 200, { gebruikers: uit.gebruikers, pincode: uit.pincode, versie: await db.versie() });
  }

  if(/^\/api\/gebruikers\/[^/]+$/.test(p) && m === "DELETE"){
    const lijst = await db.verwijderGebruiker(deel(3));
    db.logBeheer(wie.naam, "gebruiker", deel(3), "verwijderd");
    await meld();
    return stuur(res, 200, { gebruikers: lijst, versie: await db.versie() });
  }

  /* --- API-sleutels voor derde partijen (beheer, niet de sleutel zelf gebruiken) --- */
  if(p === "/api/api-sleutels" && m === "GET")
    return stuur(res, 200, { sleutels: await db.apiSleutels() });

  if(p === "/api/api-sleutels" && m === "POST"){
    const { naam, schrijven } = await lees(req);
    const uit = await db.nieuweApiSleutel(naam, schrijven, wie.naam);
    db.logBeheer(wie.naam, "api-sleutel", naam, schrijven ? "aangemaakt (lezen en schrijven)" : "aangemaakt (alleen lezen)");
    /* De ruwe sleutel komt hier één keer mee terug — de app moet hem nu tonen,
       want opnieuw opvragen kan niet meer. */
    return stuur(res, 200, { sleutel: uit.sleutel, record: uit.record, sleutels: await db.apiSleutels() });
  }

  if(/^\/api\/api-sleutels\/[^/]+$/.test(p) && m === "DELETE"){
    const weg = (await db.apiSleutels()).find(k => k.id === deel(3));
    const sleutels = await db.verwijderApiSleutel(deel(3));
    db.logBeheer(wie.naam, "api-sleutel", weg ? weg.naam : deel(3), "ingetrokken");
    return stuur(res, 200, { sleutels });
  }

  if(p === "/api/volgnr" && m === "POST"){
    const { volgend } = await lees(req);
    const uit = await db.zetVolgendNummer(volgend);
    db.logBeheer(wie.naam, "instellingen", "artikelnummer", `volgende nummer op ${volgend} gezet`);
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(p === "/api/inst" && m === "PUT"){
    const oud = await db.inst();
    const i = await db.zetInst(await lees(req));
    const verschil = db.instVerschil(oud, i);
    if(verschil) db.logBeheer(wie.naam, "instellingen", "bedrijfsinstellingen", verschil);
    await meld();
    return stuur(res, 200, { inst: i, versie: await db.versie() });
  }

  if(p === "/api/import/backup" && m === "POST"){
    const body = await lees(req);
    backup.maak(DBFILE, DATA, "voor-import");   // eerst de huidige stand veiligstellen
    const uit = await db.importeerBackup(body);
    db.logBeheer(wie.naam, "database", "back-up teruggezet",
      `${uit.artikelen} artikelen, ${uit.mutaties} mutaties, ${uit.verkopen} bonnen, ${uit.documenten} documenten`);
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(p === "/api/import/rijen" && m === "POST"){
    const { rijen } = await lees(req);
    const uit = await db.importeerRijen(rijen);
    db.logBeheer(wie.naam, "database", "CSV geïmporteerd", `${uit.nieuw} nieuw, ${uit.bij} bijgewerkt`);
    await meld();
    return stuur(res, 200, Object.assign(uit, { versie: await db.versie() }));
  }

  if(p === "/api/wissen" && m === "POST"){
    const { wat } = await lees(req);
    backup.maak(DBFILE, DATA, "voor-wissen");
    await db.wis(wat);
    db.logBeheer(wie.naam, "database", "gewist", String(wat));
    await meld();
    return stuur(res, 200, { ok: true, versie: await db.versie() });
  }

  if(p === "/api/backup/laatste" && m === "GET")
    return stuur(res, 200, backup.laatste(DATA));

  if(p === "/api/backup/nu" && m === "POST"){
    const naam = backup.maak(DBFILE, DATA, "handmatig");
    return stuur(res, 200, { bestand: naam });
  }

  /* --- bijwerken (alleen beheerder, zie alleenBeheerder) --- */
  if(p === "/api/update" && m === "GET")
    return stuur(res, 200, upd ? upd.status() : { huidig: VERSIE, uit: true });

  if(p === "/api/update/controleer" && m === "POST"){
    if(!upd) throw new db.Fout("Bijwerken staat uit op deze installatie.", 409);
    return stuur(res, 200, await upd.controleer());
  }

  /* Het installeren loopt op de achtergrond; het scherm vraagt de voortgang
     op via GET /api/update. Aan het eind stopt de server zichzelf en start
     start.bat hem opnieuw. */
  if(p === "/api/update/installeer" && m === "POST"){
    if(!upd) throw new db.Fout("Bijwerken staat uit op deze installatie.", 409);
    const s = upd.status();
    if(s.bezig) throw new db.Fout("Er wordt al bijgewerkt.", 409);
    if(!s.magHerstarten)
      throw new db.Fout("Bijwerken kan alleen als Stakkx via start.bat is gestart — die start de server daarna vanzelf opnieuw.", 409);
    if(!s.beschikbaar) throw new db.Fout("Er is geen nieuwere versie beschikbaar. Controleer eerst op updates.", 409);
    db.logBeheer(wie.naam, "update", `Stakkx ${VERSIE} → ${s.beschikbaar.versie}`, "bijwerken gestart");
    console.log(`\n  ${wie.naam} werkt Stakkx bij van ${VERSIE} naar ${s.beschikbaar.versie}.`);
    upd.installeer().catch(e => console.error("  Bijwerken mislukt: " + e.message));
    return stuur(res, 202, upd.status());
  }

  return stuur(res, 404, { fout: "Onbekend adres." });
}

/* ---------------- Starten ---------------- */

/* Draait https, en op welke poort? Het instellingenscherm laat het zien. */
const httpsStatus = { aan: false, poort: 0 };

function lanAdres(){
  const netten = os.networkInterfaces();
  for(const naam of Object.keys(netten)){
    for(const n of netten[naam] || []){
      if(n.family === "IPv4" && !n.internal) return n.address;
    }
  }
  return "localhost";
}

async function start(poort, opties){
  const o = opties || {};
  await db.open(DBFILE);
  backup.plan(DBFILE, DATA);
  bestellijst.plan(DATA);

  /* start.bat zet STAKKX_LUS=1: dan draait de server in een lus die hem na
     een update (code 42) meteen opnieuw start. Zonder die lus zou bijwerken
     de server alleen maar stoppen, dus dan mag het niet. */
  let stop = () => {};
  upd = updater.maakUpdater({
    map: MAP, data: DATA, versie: VERSIE,
    bron: process.env.STAKKX_UPDATE_URL || o.updateBron || undefined,
    sleutel: o.updateSleutel || undefined,
    ophalen: o.ophalen || undefined,
    magHerstarten: o.magHerstarten !== undefined ? o.magHerstarten : process.env.STAKKX_LUS === "1",
    dbBestand: db.actieveDriver().type === "sqlite" ? DBFILE : null,
    backup: () => db.actieveDriver().type === "sqlite" ? backup.maak(DBFILE, DATA, "voor-update") : null,
    herstart: o.herstart || (async () => {
      await meld({ herstart: true });
      setTimeout(() => stop(updater.HERSTART_CODE), 300);
    }),
    log: m => console.log(m)
  });

  const verwerk = (req, res) => {
    const url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
    Promise.resolve()
      .then(() => route(req, res, url))
      .catch(e => { if(!res.headersSent) fout(res, e); else try{ res.end(); }catch(_){} });
  };
  const server = http.createServer(verwerk);

  /* https naast http: de camera-scanner, de installeerbare app en gebruik
     buiten het eigen netwerk willen een beveiligde verbinding. Het
     certificaat maakt Stakkx zelf (zie certificaat.js). Bij het starten
     vanuit start.bat staat het aan; de tests starten zonder. */
  const httpsAan = o.https !== undefined ? !!o.https
    : (require.main === module && process.env.STAKKX_HTTPS !== "uit");
  let beveiligd = null;
  if(httpsAan){
    try{
      const bedrijf = (await db.inst()).bedrijf;
      const c = certificaat.zorgVoorCertificaat(DATA, { bedrijf });
      beveiligd = require("node:https").createServer({ key: c.key, cert: c.cert }, verwerk);
      const httpsPoort = o.httpsPoort !== undefined ? o.httpsPoort
        : (Number(process.env.HTTPS_PORT) || (poort ? poort + 443 : 0));
      beveiligd.on("error", e => {
        console.error(`  https kon niet starten (${e.code || e.message}); Stakkx werkt gewoon verder via http.`);
        httpsStatus.aan = false;
      });
      beveiligd.listen(httpsPoort, "0.0.0.0", () => {
        httpsStatus.aan = true;
        httpsStatus.poort = beveiligd.address().port;
      });
      /* Elke dag even kijken: nieuw netwerkadres of bijna verlopen? Dan
         een nieuw servercertificaat, zonder herstart. */
      setInterval(() => {
        try{
          const n = certificaat.zorgVoorCertificaat(DATA, { bedrijf });
          if(n.vernieuwd) beveiligd.setSecureContext({ key: n.key, cert: n.cert });
        }catch(e){}
      }, 86400000).unref();
    }catch(e){
      console.error("  https kon niet starten: " + e.message + " — Stakkx werkt gewoon verder via http.");
    }
  }

  server.on("error", e => {
    if(e.code === "EADDRINUSE"){
      console.error(`\n  Poort ${poort} is al in gebruik.`);
      console.error(`  Draait Stakkx misschien al? Anders: start met een andere poort,`);
      console.error(`  bijvoorbeeld  set PORT=3001 && node server.js\n`);
      process.exit(1);
    }
    throw e;
  });

  server.listen(poort, "0.0.0.0", async () => {
    const ip = lanAdres();
    const i = await db.inst();
    console.log("");
    console.log("  " + (i.bedrijf || "Stakkx") + " draait.");
    console.log("");
    console.log("  Op deze computer :  http://localhost:" + poort);
    console.log("  Voor collega's   :  http://" + ip + ":" + poort);
    if(beveiligd){
      const hp = (o.httpsPoort !== undefined ? o.httpsPoort : (Number(process.env.HTTPS_PORT) || poort + 443));
      console.log("  Beveiligd (https):  https://" + ip + ":" + hp + "   (camera en app)");
    }
    console.log("");
    console.log("  Gegevens  : " + DBFILE);
    console.log("  Back-ups  : " + path.join(DATA, "backups"));
    console.log("");
    const tp = await db.tijdelijkePincodes();
    const namen = Object.keys(tp);
    if(namen.length){
      console.log("  LET OP — deze medewerkers moeten nog een eigen pincode kiezen:");
      namen.forEach(n => console.log(`     ${n}: ${tp[n]}`));
      console.log("  Deze codes staan ook op het inlogscherm en verdwijnen zodra ze gewijzigd zijn.");
      console.log("");
    }
    console.log("  Stakkx-versie : " + VERSIE);
    const vorige = upd.naStart();
    if(vorige && vorige.fase === "gelukt" && vorige.gestart && Date.now() - Date.parse(vorige.gestart) < 5000){
      console.log(`  Bijgewerkt van ${vorige.van} naar ${vorige.naar}.`);
    }else if(vorige && vorige.fase === "teruggezet" && vorige.teruggezet && Date.now() - Date.parse(vorige.teruggezet) < 60000){
      console.log(`  LET OP — de update naar ${vorige.naar} is mislukt en teruggedraaid.`);
    }
    if(o.updatesPlannen !== false && process.env.STAKKX_UPDATES !== "uit" && process.env.STAKKX_LUS === "1") upd.plan();
    console.log("");
    console.log("  Laat dit venster open staan. Stoppen: Ctrl + C");
    console.log("");
  });

  stop = (code) => {
    const c = typeof code === "number" ? code : 0;
    console.log(c === updater.HERSTART_CODE
      ? "\n  Stakkx wordt bijgewerkt — de server start zo opnieuw..."
      : "\n  Afsluiten — laatste back-up maken...");
    try{
      const kopie = backup.maak(DBFILE, DATA, c === updater.HERSTART_CODE ? "voor-herstart" : "afsluiten");
      /* Bij een update: als de nieuwe versie niet opstart, zet herstel.js deze
         kopie terug — die is van na de laatste boeking, dus er gaat niets verloren. */
      if(c === updater.HERSTART_CODE) upd.zetDbKopie(kopie);
    }catch(e){}
    for(const res of luisteraars){ try{ res.end(); }catch(e){} }
    if(beveiligd) try{ beveiligd.close(); }catch(e){}
    server.close(async () => { await db.sluit(); process.exit(c); });
    setTimeout(() => process.exit(c), 1500).unref();
  };
  process.on("SIGINT", () => stop(0));
  process.on("SIGTERM", () => stop(0));

  return server;
}

if(require.main === module){
  start(POORT).catch(e => { console.error(e); process.exit(1); });
}

module.exports = { start, route, meld };
