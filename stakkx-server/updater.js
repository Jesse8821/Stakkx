"use strict";
/* =====================================================================
   Stakkx — zelf bijwerken
   Stakkx draait bij klanten op hun eigen computer of server. Deze module
   kijkt of er een nieuwere versie is, en zet die op verzoek van een
   beheerder neer:

     1. latest.json ophalen en de handtekening controleren
        (alleen wat met onze eigen sleutel is ondertekend wordt vertrouwd)
     2. de zip downloaden en het controlegetal (sha256) nalopen
     3. een back-up van de database maken
     4. de programmabestanden vervangen; de oude gaan naar _vorige-versie
     5. de server stopt met code 42, start.bat start hem meteen opnieuw

   Wat nooit wordt aangeraakt: data/ (database, back-ups, instellingen),
   node_modules/ en de hulpmappen _vorige-versie/ en _update/.

   Start de nieuwe versie niet op, dan zet herstel.js (aangeroepen door
   start.bat) de oude bestanden en de database van vlak voor de update
   terug. Zie ook LEES-MIJ.txt, hoofdstuk "Bijwerken".
   ===================================================================== */

const fs     = require("node:fs");
const path   = require("node:path");
const crypto = require("node:crypto");
const zip    = require("./zip.js");

const HERSTART_CODE = 42;
const STD_BRON = "https://github.com/Jesse8821/Stakkx/releases/latest/download/latest.json";
const SLEUTEL_NAAM = "update-sleutel.pem";
const STATUS_NAAM  = "update.json";
const MAX_DOWNLOAD = 300 * 1024 * 1024;

/* Mappen bovenin de programmamap waar een update nooit iets in schrijft. */
const NOOIT_AANRAKEN = new Set(["data", "node_modules", "_vorige-versie", "_update", ".git"]);

/* ---------------- Hulp ---------------- */

/* "2.10.1" > "2.9" — op getal, niet als tekst. */
function vergelijk(a, b){
  const x = String(a || "0").split(/[.-]/).map(n => parseInt(n, 10) || 0);
  const y = String(b || "0").split(/[.-]/).map(n => parseInt(n, 10) || 0);
  for(let i = 0; i < Math.max(x.length, y.length); i++){
    const d = (x[i] || 0) - (y[i] || 0);
    if(d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/* Vaste volgorde van de sleutels, zodat ondertekenen en controleren
   precies dezelfde tekst gebruiken. */
function vast(v){
  if(Array.isArray(v)) return "[" + v.map(vast).join(",") + "]";
  if(v && typeof v === "object")
    return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + vast(v[k])).join(",") + "}";
  return JSON.stringify(v);
}

function onderteken(manifest, priveSleutel){
  return crypto.sign(null, Buffer.from(vast(manifest), "utf8"), priveSleutel).toString("base64");
}

function klopt(manifest, handtekening, publiekeSleutel){
  try{
    return crypto.verify(null, Buffer.from(vast(manifest), "utf8"), publiekeSleutel,
                         Buffer.from(String(handtekening || ""), "base64"));
  }catch(e){ return false; }
}

function sha256(buf){ return crypto.createHash("sha256").update(buf).digest("hex"); }

/* Een pad uit de zip mag nergens anders heen dan de programmamap, en niet in
   de mappen die van de klant zijn. */
function veiligPad(naam){
  const n = String(naam).replace(/\\/g, "/");
  if(!n || n.startsWith("/") || /^[a-zA-Z]:/.test(n)) return null;
  const delen = n.split("/");
  if(delen.some(d => d === ".." || d === "." || d === "")) return null;
  if(NOOIT_AANRAKEN.has(delen[0].toLowerCase())) return null;
  return delen.join("/");
}

/* Een .bat-bestand mag niet overschreven worden terwijl Windows het uitvoert:
   cmd leest een batchbestand regel voor regel van schijf, dus een nieuw
   bestand halverwege levert onzin op. Die gaan als .nieuw naast het oude;
   start.bat wisselt ze zelf om bij het herstarten. */
function isBat(naam){ return /\.(bat|cmd)$/i.test(naam); }

function leesJson(bestand){
  try{ return JSON.parse(fs.readFileSync(bestand, "utf8")); }catch(e){ return null; }
}
function schrijfJson(bestand, data){
  fs.mkdirSync(path.dirname(bestand), { recursive: true });
  const tmp = bestand + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, bestand);
}

/* ---------------- De updater ---------------- */

/* opties:
     map       programmamap (waar server.js staat)
     data      gegevensmap (database, back-ups, update.json)
     versie    huidige versie, bv. "2.5.0"
     bron      adres van latest.json
     sleutel   pad naar de publieke sleutel (pem); standaard map/update-sleutel.pem
     backup    () => pad van een databasekopie, of null (bv. bij PostgreSQL)
     dbBestand pad van de database (voor herstel.js), of null
     herstart  async () => ... stopt de server met HERSTART_CODE
     magHerstarten  draait de server in de lus van start.bat?
     ophalen   vervanging voor fetch (tests) */
function maakUpdater(o){
  const map = o.map;
  const data = o.data;
  const versie = o.versie;
  const bron = o.bron || STD_BRON;
  const sleutelPad = o.sleutel || path.join(map, SLEUTEL_NAAM);
  const ophalen = o.ophalen || fetch;
  const statusBestand = path.join(data, STATUS_NAAM);

  const staat = {
    laatsteControle: null,   // iso-tijd
    beschikbaar: null,       // manifest van een nieuwere versie
    fout: null,              // tekst van de laatste mislukte controle of installatie
    bezig: null              // { fase, sinds } tijdens installeren
  };

  function publiekeSleutel(){
    try{ return fs.readFileSync(sleutelPad, "utf8"); }catch(e){ return null; }
  }

  async function haal(url, ms, max){
    const r = await ophalen(url, { signal: AbortSignal.timeout(ms), redirect: "follow",
                                   headers: { "User-Agent": "Stakkx/" + versie } });
    if(!r.ok) throw new Error(`De updateserver antwoordde met ${r.status}.`);
    const buf = Buffer.from(await r.arrayBuffer());
    if(buf.length > max) throw new Error("Het bestand van de updateserver is te groot.");
    return buf;
  }

  /* Kijkt of er iets nieuws is. Gooit nooit: de fout komt in staat.fout. */
  async function controleer(){
    staat.laatsteControle = new Date().toISOString();
    const sleutel = publiekeSleutel();
    if(!sleutel){
      staat.fout = "Er staat geen update-sleutel in de programmamap (" + SLEUTEL_NAAM + ").";
      staat.beschikbaar = null;
      return status();
    }
    try{
      const ruw = await haal(bron, 15000, 1024 * 1024);
      let pakket;
      try{ pakket = JSON.parse(ruw.toString("utf8")); }
      catch(e){ throw new Error("latest.json is geen geldige JSON."); }
      const m = pakket && pakket.manifest;
      if(!m || typeof m !== "object") throw new Error("latest.json mist het manifest.");
      if(!klopt(m, pakket.handtekening, sleutel))
        throw new Error("De handtekening van de update klopt niet — de update wordt niet vertrouwd.");
      if(!/^\d+(\.\d+){0,2}$/.test(String(m.versie || "")) || !m.bestand || !/^[0-9a-f]{64}$/.test(String(m.sha256 || "")))
        throw new Error("Het manifest is onvolledig.");
      staat.beschikbaar = vergelijk(m.versie, versie) > 0 ? m : null;
      staat.fout = null;
    }catch(e){
      staat.fout = e.name === "TimeoutError" || e.name === "AbortError"
        ? "De updateserver reageerde niet op tijd." : (e.message || String(e));
    }
    return status();
  }

  function zetFase(fase){
    staat.bezig = { fase, sinds: (staat.bezig && staat.bezig.sinds) || new Date().toISOString() };
    if(o.log) o.log("  Bijwerken: " + fase);
  }

  /* Bestanden van de nieuwe versie neerzetten. Gaat er halverwege iets mis,
     dan wordt alles wat al vervangen was meteen teruggezet. */
  function plaats(bestanden, vorigeMap){
    const toegevoegd = [];
    const vervangen = [];
    const bats = [];
    try{
      for(const b of bestanden){
        let doel = path.join(map, ...b.naam.split("/"));
        if(isBat(b.naam)){
          doel += ".nieuw";
          bats.push(b.naam + ".nieuw");
          fs.mkdirSync(path.dirname(doel), { recursive: true });
          fs.writeFileSync(doel, b.data);
          continue;
        }
        if(fs.existsSync(doel)){
          const oud = fs.readFileSync(doel);
          if(oud.equals(b.data)) continue;                 // niets veranderd
          const kopie = path.join(vorigeMap, ...b.naam.split("/"));
          fs.mkdirSync(path.dirname(kopie), { recursive: true });
          fs.writeFileSync(kopie, oud);
          vervangen.push(b.naam);
        }else{
          toegevoegd.push(b.naam);
        }
        fs.mkdirSync(path.dirname(doel), { recursive: true });
        const tmp = doel + ".stakkx-tmp";
        fs.writeFileSync(tmp, b.data);
        fs.renameSync(tmp, doel);
      }
    }catch(e){
      terugzetten({ vorigeMap, toegevoegd, vervangen, bats }, map);
      throw new Error("Bestanden vervangen lukte niet (" + e.message + "). Er is niets veranderd.");
    }
    return { toegevoegd, vervangen, bats };
  }

  async function installeer(){
    if(staat.bezig) throw fout("Er wordt al bijgewerkt.", 409);
    if(!o.magHerstarten)
      throw fout("Bijwerken kan alleen als Stakkx via start.bat is gestart — die start de server daarna vanzelf opnieuw.", 409);
    const m = staat.beschikbaar;
    if(!m) throw fout("Er is geen nieuwere versie beschikbaar. Controleer eerst op updates.", 409);

    zetFase("downloaden");
    try{
      const url = new URL(m.bestand, bron).toString();
      const buf = await haal(url, 10 * 60 * 1000, MAX_DOWNLOAD);
      if(sha256(buf) !== m.sha256) throw new Error("Het controlegetal van de download klopt niet.");

      zetFase("controleren");
      const bestanden = zip.lees(buf).map(b => {
        const naam = veiligPad(b.naam);
        if(!naam) throw new Error(`De update bevat een bestand op een plek waar het niet mag: ${b.naam}`);
        return { naam, data: b.data };
      });
      const pkg = bestanden.find(b => b.naam === "package.json");
      if(!pkg || !bestanden.some(b => b.naam === "server.js"))
        throw new Error("De update is onvolledig (server.js of package.json ontbreekt).");
      let pv;
      try{ pv = JSON.parse(pkg.data.toString("utf8")).version; }catch(e){}
      if(vergelijk(pv, m.versie) !== 0)
        throw new Error(`De versie in de update (${pv}) is niet de aangekondigde ${m.versie}.`);
      const nodeNodig = m.node || (JSON.parse(pkg.data.toString("utf8")).engines || {}).node;
      if(nodeNodig){
        const min = String(nodeNodig).replace(/[^\d.]/g, "");
        if(min && vergelijk(process.versions.node, min) < 0)
          throw new Error(`Deze update heeft Node.js ${min} of nieuwer nodig; hier draait ${process.versions.node}.`);
      }

      zetFase("back-up");
      const dbKopie = o.backup ? o.backup() : null;

      zetFase("plaatsen");
      const vorigeMap = path.join(map, "_vorige-versie", versie);
      fs.rmSync(vorigeMap, { recursive: true, force: true });
      fs.mkdirSync(vorigeMap, { recursive: true });
      const wat = plaats(bestanden, vorigeMap);

      schrijfJson(statusBestand, {
        van: versie, naar: m.versie, fase: "geinstalleerd",
        tijd: new Date().toISOString(),
        vorigeMap, dbKopie, dbBestand: o.dbBestand || null,
        toegevoegd: wat.toegevoegd, vervangen: wat.vervangen, bats: wat.bats
      });

      zetFase("herstarten");
      if(o.herstart) await o.herstart();
      return { ok: true, naar: m.versie };
    }catch(e){
      staat.bezig = null;
      staat.fout = e.message || String(e);
      throw fout(staat.fout, e.code >= 400 ? e.code : 500);
    }
  }

  /* Na het opstarten: was er net bijgewerkt, dan is dat nu gelukt. */
  function naStart(){
    const s = leesJson(statusBestand);
    if(!s) return null;
    if(s.fase === "geinstalleerd"){
      s.fase = vergelijk(s.naar, versie) === 0 ? "gelukt" : "onbekend";
      s.gestart = new Date().toISOString();
      schrijfJson(statusBestand, s);
    }
    return s;
  }

  function vorige(){
    const s = leesJson(statusBestand);
    if(!s) return null;
    return { van: s.van, naar: s.naar, fase: s.fase, tijd: s.tijd, reden: s.reden || null };
  }

  function status(){
    return {
      huidig: versie,
      bron,
      sleutel: !!publiekeSleutel(),
      magHerstarten: !!o.magHerstarten,
      laatsteControle: staat.laatsteControle,
      beschikbaar: staat.beschikbaar ? {
        versie: staat.beschikbaar.versie,
        datum: staat.beschikbaar.datum || null,
        notities: staat.beschikbaar.notities || null,
        grootte: staat.beschikbaar.grootte || null
      } : null,
      fout: staat.fout,
      bezig: staat.bezig,
      vorige: vorige()
    };
  }

  /* Vanzelf kijken: kort na het starten, en daarna twee keer per dag.
     Installeren gebeurt nooit vanzelf — dat beslist een beheerder. */
  function plan(){
    const doe = () => controleer().then(s => {
      if(s.beschikbaar && o.log) o.log(`  Er is een nieuwe versie van Stakkx: ${s.beschikbaar.versie}. Bijwerken kan bij Instellingen › Mijn account.`);
    }).catch(() => {});
    const t1 = setTimeout(doe, 60 * 1000);
    const t2 = setInterval(doe, 12 * 60 * 60 * 1000);
    t1.unref && t1.unref(); t2.unref && t2.unref();
    return () => { clearTimeout(t1); clearInterval(t2); };
  }

  /* De server maakt bij het stoppen nog een laatste kopie; die is verser dan
     de kopie van vóór het plaatsen, dus die gebruikt herstel.js dan. */
  function zetDbKopie(pad){
    const s = leesJson(statusBestand);
    if(s && s.fase === "geinstalleerd" && pad){ s.dbKopie = pad; schrijfJson(statusBestand, s); }
  }

  return { controleer, installeer, naStart, status, plan, zetDbKopie, staat, statusBestand };
}

function fout(tekst, code){
  const e = new Error(tekst);
  e.code = code || 500;
  return e;
}

/* ---------------- Terugzetten ----------------
   Gebruikt bij een mislukte plaatsing (hierboven) en door herstel.js als de
   nieuwe versie niet wil opstarten. Alleen fs: dit moet altijd werken. */
function terugzetten(s, map){
  for(const naam of s.vervangen || []){
    const van = path.join(s.vorigeMap, ...naam.split("/"));
    const naar = path.join(map, ...naam.split("/"));
    try{ fs.mkdirSync(path.dirname(naar), { recursive: true }); fs.copyFileSync(van, naar); }catch(e){}
  }
  for(const naam of s.toegevoegd || []){
    try{ fs.unlinkSync(path.join(map, ...naam.split("/"))); }catch(e){}
  }
  for(const naam of s.bats || []){
    try{ fs.unlinkSync(path.join(map, ...naam.split("/"))); }catch(e){}
  }
}

module.exports = {
  maakUpdater, terugzetten, vergelijk, vast, onderteken, klopt, sha256, veiligPad,
  HERSTART_CODE, STD_BRON, SLEUTEL_NAAM, STATUS_NAAM, NOOIT_AANRAKEN
};
