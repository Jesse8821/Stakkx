# -*- coding: utf-8 -*-
"""Bouwt de netwerkversie van Stakkx.html uit het originele losse bestand.
Elke aanpassing wordt gecontroleerd: klopt de brontekst niet, dan stopt het script."""
import sys, io

src = io.open('ontwikkeling/origineel-Stakkx.html', encoding='utf-8').read()
teller = {'n': 0}

def rep(old, new, n=1):
    global src
    c = src.count(old)
    if c != n:
        raise SystemExit("VERWACHT %d, GEVONDEN %d voor:\n%r" % (n, c, old[:160]))
    src = src.replace(old, new)
    teller['n'] += 1

def blok(start, eind, new):
    """Vervangt alles vanaf 'start' tot (niet inclusief) 'eind'."""
    global src
    i = src.index(start)
    j = src.index(eind, i)
    src = src[:i] + new + src[j:]
    teller['n'] += 1

# =====================================================================
# 1. Extra opmaak (verbindingslampje)
# =====================================================================
rep("""</style>""", """
/* --- verbinding met de server --- */
.verb{display:flex;align-items:center;gap:7px;font-size:11.5px;color:var(--text-dim);
  padding:6px 2px 2px;letter-spacing:.2px}
.verb .lamp{width:8px;height:8px;border-radius:50%;background:var(--ok);flex:0 0 auto;
  box-shadow:0 0 0 3px color-mix(in srgb, var(--ok) 22%, transparent)}
.verb.weg .lamp{background:var(--danger);box-shadow:0 0 0 3px color-mix(in srgb, var(--danger) 22%, transparent)}
.verb.weg{color:var(--danger);font-weight:600}
.startfout{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;
  background:var(--bg);padding:24px}
.startfout .kaart{max-width:520px;background:var(--card);border:1px solid var(--lijn);
  border-radius:14px;padding:26px 28px}
.startfout h2{font-size:19px;margin-bottom:10px}
.startfout p{color:var(--text-dim);font-size:14px;line-height:1.65;margin-bottom:10px}
.startfout code{font-family:ui-monospace,monospace;background:var(--bg2);padding:2px 6px;border-radius:5px}
</style>""", 1)

# =====================================================================
# 2. Zijbalk: verbindingslampje
# =====================================================================
rep("""      <button class="nav-btn" data-page="instellingen" style="margin-top:2px"><span class="ic">&#9881;</span>Instellingen</button>
    </div>""".replace('&#9881;', '⚙'),
"""      <button class="nav-btn" data-page="instellingen" style="margin-top:2px"><span class="ic">⚙</span>Instellingen</button>
      <div class="verb" id="verbinding"><span class="lamp"></span><span id="verbTekst">Verbonden</span></div>
    </div>""")

# =====================================================================
# 3. Back-upsectie: tekst en knoppen
# =====================================================================
rep("""        <p style="color:var(--text-dim);font-size:13.5px;margin-bottom:12px">
          Je gegevens staan in deze browser op deze computer. Maak regelmatig een back-up — daarmee kun je ook naar een andere computer verhuizen.
        </p>
        <div style="display:flex;gap:9px;flex-wrap:wrap">
          <button class="btn primary" id="btnExportJson">↓ Back-up downloaden</button>
          <button class="btn" id="btnImportJson">↑ Back-up terugzetten</button>
          <input type="file" id="fileJson" accept=".json,application/json" style="display:none">
        </div>""",
"""        <p style="color:var(--text-dim);font-size:13.5px;margin-bottom:12px">
          Je gegevens staan in de database op de magazijncomputer. De server maakt daar
          <strong>elke dag automatisch een kopie</strong> (en ook bij het starten, bij het afsluiten en
          vlak voor het importeren of wissen). Die kopieën staan in de map <span class="mono">data\\backups</span>.
          Hieronder haal je daarnaast een back-up naar je eigen computer — handig om buiten de deur te bewaren.
        </p>
        <div style="display:flex;gap:9px;flex-wrap:wrap">
          <button class="btn primary" id="btnExportJson">↓ Back-up downloaden</button>
          <button class="btn" id="btnBackupNu">Kopie op de server maken</button>
          <button class="btn" id="btnImportJson">↑ Back-up terugzetten</button>
          <input type="file" id="fileJson" accept=".json,application/json" style="display:none">
        </div>""")

# =====================================================================
# 4. Kern: opslag vervangen door de server
# =====================================================================
blok("""/* =====================================================================
   Stakkx — magazijnbeheer
   Alles in één bestand. Gegevens in localStorage van deze browser.
   ===================================================================== */

const KEY = "stockflow.v1";""",
"""const $  = s => document.querySelector(s);""",
"""/* =====================================================================
   Stakkx — magazijnbeheer (netwerkversie)

   Deze pagina is het scherm. De gegevens staan in een database op de
   magazijncomputer, zodat iedereen dezelfde voorraad ziet en niemand
   elkaars wijzigingen overschrijft.
   ===================================================================== */

""")

blok("""let db = { artikelen: [], mutaties: [], gebruikers: [], gebruiker: "", volgnr: 1,
           inst: Object.assign({}, STD_INST) };""",
"""/* ---------------- Helpers ---------------- */""",
r'''/* ---------------- Praten met de server ---------------- */

class Fout extends Error {}

const OFFLINE = "Geen verbinding met de Stakkx-server. Staat de magazijncomputer aan?";

async function api(pad, opties){
  const o = Object.assign({}, opties || {});
  o.headers = Object.assign({}, o.headers);
  if(o.body !== undefined && typeof o.body !== "string"){
    o.body = JSON.stringify(o.body);
    o.headers["Content-Type"] = "application/json";
  }
  let r;
  try{
    r = await fetch(pad, o);
  }catch(e){
    zetVerbinding(false);
    throw new Fout(OFFLINE);
  }
  zetVerbinding(true);
  let data = null;
  try{ data = await r.json(); }catch(e){ /* niet elk antwoord is json */ }
  if(!r.ok) throw new Fout((data && data.fout) || ("Er ging iets mis (" + r.status + ")."));
  return data || {};
}

/* Fouten netjes tonen in plaats van in de console laten verdwijnen. */
function meldFout(e){
  toast((e && e.message) || "Er ging iets mis.", "err", 6000);
}

/* ---------------- Gegevens in het scherm ---------------- */
/* db is hier een kopie van wat de server weet, puur om te tekenen.
   Wijzigen gebeurt altijd via de server. */

let db = { artikelen: [], mutaties: [], mutatiesTotaal: 0, mutatieVenster: 2000,
           gebruikers: [], gebruiker: "", volgnr: 1, inst: Object.assign({}, STD_INST) };

let bekendeVersie = 0;

function verwerkState(s){
  db.artikelen      = Array.isArray(s.artikelen) ? s.artikelen : [];
  db.mutaties       = Array.isArray(s.mutaties)  ? s.mutaties  : [];
  db.mutatiesTotaal = Number(s.mutatiesTotaal) || db.mutaties.length;
  db.mutatieVenster = Number(s.mutatieVenster) || 2000;
  db.gebruikers     = Array.isArray(s.gebruikers) ? s.gebruikers : [];
  db.volgnr         = Number(s.volgnr) || 1;
  db.inst           = Object.assign({}, STD_INST, (s.inst && typeof s.inst === "object") ? s.inst : {});
  if(Number(s.versie)) bekendeVersie = Number(s.versie);
  kiesLokaleGebruiker();
}

/* Wie er werkt, is een keuze van DEZE computer. Zo kan je collega op de
   andere pc als zichzelf boeken zonder jouw keuze te veranderen. */
const KEY_LOKAAL = "stockflow.gebruiker";

function kiesLokaleGebruiker(){
  let opgeslagen = "";
  try{ opgeslagen = localStorage.getItem(KEY_LOKAAL) || ""; }catch(e){}
  const gevonden = db.gebruikers.find(g => g.toLowerCase() === opgeslagen.toLowerCase());
  db.gebruiker = gevonden || db.gebruikers[0] || "";
}
function bewaarLokaleGebruiker(){
  try{ localStorage.setItem(KEY_LOKAAL, db.gebruiker || ""); }catch(e){}
}

/* Antwoord van de server in het scherm verwerken. */
function zetArtikel(a){
  if(!a) return;
  const i = db.artikelen.findIndex(x => x.id === a.id);
  if(i >= 0) db.artikelen[i] = a; else db.artikelen.push(a);
}
function haalArtikelenWeg(ids){
  const set = new Set(Array.isArray(ids) ? ids : [ids]);
  db.artikelen = db.artikelen.filter(a => !set.has(a.id));
}
function zetMutatie(m){
  if(!m) return;
  db.mutaties.unshift(m);
  db.mutatiesTotaal++;
  if(db.mutaties.length > db.mutatieVenster) db.mutaties.length = db.mutatieVenster;
}
function naSchrijven(r){
  if(r && Number(r.versie)) bekendeVersie = Number(r.versie);
  return r;
}

/* ---------------- Bijblijven met andere computers ---------------- */
/* De server stuurt een seintje zodra er iets verandert — waar dan ook.
   Dan halen we de verse gegevens op en tekenen het scherm opnieuw. */

let verbindingOk = true;
let verversNodig = false;
let peilTimer = null;

function zetVerbinding(ok){
  if(ok === verbindingOk) return;
  verbindingOk = ok;
  const el = document.getElementById("verbinding");
  if(el){
    el.classList.toggle("weg", !ok);
    const t = document.getElementById("verbTekst");
    if(t) t.textContent = ok ? "Verbonden" : "Geen verbinding";
  }
  if(!ok) toast("De verbinding met de server is weg. Je wijzigingen worden niet opgeslagen.", "err", 8000);
  else    toast("Weer verbonden met de server.", "ok");
}

async function synchroniseer(){
  let s;
  try{ s = await api("api/state"); }catch(e){ return false; }
  const oudeInst = JSON.stringify(db.inst);
  verwerkState(s);
  if(document.querySelectorAll(".overlay.open").length){ verversNodig = true; return true; }
  if(JSON.stringify(db.inst) !== oudeInst){ pasInstellingenToe(); vulInstFormulier(); }
  alles();
  return true;
}

/* Na het sluiten van een venster alsnog bijwerken. */
function verversAlsNodig(){
  if(!verversNodig) return;
  verversNodig = false;
  pasInstellingenToe();
  alles();
}

function volgWijzigingen(){
  if(typeof EventSource === "undefined") return startPeilen();
  let bron;
  try{ bron = new EventSource("api/events"); }
  catch(e){ return startPeilen(); }
  bron.onmessage = e => {
    let d = null;
    try{ d = JSON.parse(e.data); }catch(ex){ return; }
    zetVerbinding(true);
    if(Number(d.versie) > bekendeVersie) synchroniseer();
  };
  bron.onerror = () => {
    zetVerbinding(false);
    startPeilen();          // vangnet zolang het lijntje weg is
  };
}

/* Vangnet: elke 5 seconden vragen of er iets veranderd is. */
function startPeilen(){
  if(peilTimer) return;
  peilTimer = setInterval(async () => {
    try{
      const r = await api("api/versie");
      if(Number(r.versie) > bekendeVersie) await synchroniseer();
    }catch(e){ /* blijft proberen */ }
  }, 5000);
}

''')

# =====================================================================
# 5. Foto's mogen groter: ze gaan naar de database, niet naar de browser
# =====================================================================
rep("""/* Verkleint de foto zodat hij in de browseropslag past (max ~500 px, JPEG). */""",
    """/* Verkleint de foto tot een nette webgrootte. De database kan meer aan dan
   de browseropslag vroeger, dus dit mag ruimer dan in de losse versie. */""")
rep("""        const MAX = 500;
        let { width:w, height:h } = img;""",
    """        const MAX = 900;
        let { width:w, height:h } = img;""")
rep("""        let kwal = 0.72, data = c.toDataURL("image/jpeg", kwal);
        // blijf verkleinen tot ongeveer 120 kB, anders loopt de opslag vol
        while(data.length > 120000 && kwal > 0.35){
          kwal -= 0.12;
          data = c.toDataURL("image/jpeg", kwal);
        }""",
    """        let kwal = 0.82, data = c.toDataURL("image/jpeg", kwal);
        while(data.length > 500000 && kwal > 0.4){
          kwal -= 0.1;
          data = c.toDataURL("image/jpeg", kwal);
        }""")
rep("""  const MAX = 500;
  let w = v.videoWidth, h = v.videoHeight;""",
    """  const MAX = 900;
  let w = v.videoWidth, h = v.videoHeight;""")
rep("""  let kwal = 0.72, data = c.toDataURL("image/jpeg", kwal);
  while(data.length > 120000 && kwal > 0.35){
    kwal -= 0.12;
    data = c.toDataURL("image/jpeg", kwal);
  }
  fotoTijdelijk = data;""",
    """  let kwal = 0.82, data = c.toDataURL("image/jpeg", kwal);
  while(data.length > 500000 && kwal > 0.4){
    kwal -= 0.1;
    data = c.toDataURL("image/jpeg", kwal);
  }
  fotoTijdelijk = data;""")

# =====================================================================
# 6. Nieuw artikel: artikelnummer bij de server opvragen
# =====================================================================
rep("""function openArtikel(id){
  const a = id ? db.artikelen.find(x => x.id === id) : null;
  $("#artTitel").textContent = a ? "Artikel bewerken" : "Nieuw artikel";
  $("#artId").value      = a ? a.id : "";
  $("#artSku").value     = a ? a.sku : vrijeSku();""",
"""function openArtikel(id){
  const a = id ? db.artikelen.find(x => x.id === id) : null;
  $("#artTitel").textContent = a ? "Artikel bewerken" : "Nieuw artikel";
  $("#artId").value      = a ? a.id : "";
  $("#artSku").value     = a ? a.sku : vrijeSku();
  /* Bij een nieuw artikel weet de server het eerstvolgende vrije nummer beter
     dan wij: een collega kan net iets hebben aangemaakt. */
  if(!a){
    const voorstel = $("#artSku").value;
    api("api/volgende-sku").then(r => {
      if(r.sku && $("#artId").value === "" && $("#artSku").value === voorstel)
        $("#artSku").value = r.sku;
    }).catch(() => {});
  }""")

# =====================================================================
# 7. Artikel opslaan gaat naar de server
# =====================================================================
blok("""$("#btnArtOpslaan").addEventListener("click", () => {""",
     """function verwijderArtikel(id){""",
r'''$("#btnArtOpslaan").addEventListener("click", async () => {
  const knop = $("#btnArtOpslaan");
  const id  = $("#artId").value;
  const sku = $("#artSku").value.trim();
  const naam = $("#artNaam").value.trim();
  const bc  = $("#artBarcode").value.trim();
  const fout = m => { const e = $("#artErr"); e.textContent = m; e.classList.add("show"); };

  // snelle controle hier; de server controleert het nog een keer echt
  if(!sku)  return fout("Vul een SKU / artikelnummer in.");
  if(!naam) return fout("Vul een omschrijving in.");
  if(db.artikelen.some(a => a.id !== id && a.sku.toLowerCase() === sku.toLowerCase()))
    return fout("Er bestaat al een artikel met SKU " + sku + ".");
  if(bc && db.artikelen.some(a => a.id !== id && (a.barcode||"").trim() === bc))
    return fout("Deze barcode is al gekoppeld aan een ander artikel.");

  const velden = {
    sku, naam, barcode: bc,
    magazijn:  $("#artMag").value.trim(),
    stelling:  $("#artStel").value.trim(),
    vak:       $("#artVak").value.trim(),
    min:       Math.max(0, Math.floor(Number($("#artMin").value)||0)),
    eenheid:   $("#artEenheid").value.trim() || "stuks",
    leverancier:  $("#artLev").value.trim(),
    bestelaantal: Math.max(0, Math.floor(Number($("#artBestel").value)||0)),
    inkoop:   prijsUit("#artInkoop"),
    verkoop:  prijsUit("#artVerkoop"),
    btw:      Number($("#artBtw").value),
    /* "" = foto weghalen, "data:..." = nieuwe foto,
       "api/foto/..." = laat staan zoals het is */
    foto:     fotoTijdelijk
  };

  knop.disabled = true;
  try{
    let melding;
    if(id){
      const r = naSchrijven(await api("api/artikelen/" + encodeURIComponent(id),
        { method:"PUT", body: velden }));
      zetArtikel(r.artikel);
      melding = "Artikel bijgewerkt";
    }else{
      velden.aantal = Math.max(0, Math.floor(Number($("#artAantal").value)||0));
      velden.door = db.gebruiker || "—";
      const r = naSchrijven(await api("api/artikelen", { method:"POST", body: velden }));
      zetArtikel(r.artikel);
      zetMutatie(r.mutatie);
      db.volgnr++;
      melding = "Artikel toegevoegd";
    }
    sluit("#ovArtikel"); alles();
    toast(melding, "ok");
  }catch(e){
    fout(e.message);
  }finally{
    knop.disabled = false;
  }
});

''')

# =====================================================================
# 8. Verwijderen via de server
# =====================================================================
rep("""    () => {
      db.artikelen = db.artikelen.filter(x => x.id !== id);
      bewaar(); alles();
      toast("Artikel verwijderd", "ok");
    });""",
"""    async () => {
      try{
        naSchrijven(await api("api/artikelen/" + encodeURIComponent(id), { method:"DELETE" }));
        haalArtikelenWeg(id);
        alles();
        toast("Artikel verwijderd", "ok");
      }catch(e){ meldFout(e); }
    });""")

rep("""    () => {
      db.artikelen = db.artikelen.filter(a => !gekozenArt.has(a.id));
      gekozenArt.clear();
      bewaar(); alles();
      toast(`${n} artikel${n===1?"":"en"} verwijderd`, "ok");
    });""",
"""    async () => {
      const ids = [...gekozenArt];
      try{
        naSchrijven(await api("api/artikelen/verwijder", { method:"POST", body:{ ids } }));
        haalArtikelenWeg(ids);
        gekozenArt.clear();
        alles();
        toast(`${n} artikel${n===1?"":"en"} verwijderd`, "ok");
      }catch(e){ meldFout(e); }
    });""")

# =====================================================================
# 9. Detailscherm: mutaties van dit artikel bij de server ophalen
#    (de historie kan langer zijn dan wat het scherm in het geheugen heeft)
# =====================================================================
rep("""function openDetail(id){
  const a = db.artikelen.find(x => x.id === id);
  if(!a) return;
  detailId = id;
  const t = btwVan(a);
  const m = marge(a);
  const w = waardeVan(a);
  const mut = db.mutaties.filter(x => x.artikelId === id);""",
"""async function openDetail(id){
  const a = db.artikelen.find(x => x.id === id);
  if(!a) return;
  detailId = id;
  const t = btwVan(a);
  const m = marge(a);
  const w = waardeVan(a);
  /* De volledige historie staat in de database. Hier halen we alleen de
     mutaties van dit ene artikel op — snel, ook bij tienduizenden regels. */
  let mut = db.mutaties.filter(x => x.artikelId === id);
  let mutTotaal = mut.length;
  try{
    const r = await api("api/artikelen/" + encodeURIComponent(id) + "/mutaties?limiet=12");
    if(Array.isArray(r.mutaties)){ mut = r.mutaties; mutTotaal = Number(r.totaal) || r.mutaties.length; }
  }catch(e){ /* geen verbinding: dan tonen we wat we hebben */ }""")

rep("""      <h4>Mutaties van dit artikel${mut.length ? ` (${mut.length})` : ""}</h4>
      ${mut.length""",
"""      <h4>Mutaties van dit artikel${mutTotaal ? ` (${mutTotaal})` : ""}</h4>
      ${mut.length""")

rep("""            <tbody>${mut.slice(0,12).map(x =>
              mutRij(x, ["wanneer","type","aantal","naar","door","notitie"])).join("")}</tbody>
          </table></div>${mut.length > 12
            ? `<div style="font-size:12.5px;color:var(--text-dim);margin-top:8px">Eerste 12 getoond — bekijk alles bij Historie.</div>` : ""}`""",
"""            <tbody>${mut.slice(0,12).map(x =>
              mutRij(x, ["wanneer","type","aantal","naar","door","notitie"])).join("")}</tbody>
          </table></div>${mutTotaal > 12
            ? `<div style="font-size:12.5px;color:var(--text-dim);margin-top:8px">Laatste 12 getoond — bekijk alles bij Historie.</div>` : ""}`""")

# =====================================================================
# 10. Boeken: de server rekent, niet de browser
# =====================================================================
blok("""$("#btnBoek").addEventListener("click", () => {""",
     """function mutRij(m, kolommen){""",
r'''$("#btnBoek").addEventListener("click", async () => {
  const e = $("#boekErr");
  const fout = m => { e.textContent = m; e.classList.add("show"); };
  e.classList.remove("show");

  const a = db.artikelen.find(x => x.id === $("#boekArtikel").value);
  if(!a) return fout("Kies eerst een artikel.");
  const n = Math.floor(Number($("#boekAantal").value));
  if(!Number.isFinite(n) || n < 0) return fout("Vul een geldig aantal in.");
  const t = boekType();
  if(t !== "correctie" && n === 0) return fout("Het aantal moet groter dan 0 zijn.");
  if(t === "uit" && n > a.aantal)
    return fout(`Er liggen maar ${a.aantal} ${a.eenheid||"stuks"} van dit artikel. Gebruik een correctie als de telling niet klopt.`);

  if(!db.gebruikers.length)
    return fout("Voeg eerst een gebruiker toe bij Instellingen, zodat vastligt wie de mutatie boekt.");

  /* Het nieuwe aantal wordt op de server uitgerekend. Boekt een collega op
     hetzelfde moment, dan tellen beide boekingen mee. */
  const knop = $("#btnBoek");
  knop.disabled = true;
  let r;
  try{
    r = naSchrijven(await api("api/boekingen", { method:"POST", body: {
      artikelId: a.id, type: t, aantal: n,
      door: $("#boekDoor").value || db.gebruiker || "—",
      notitie: $("#boekNotitie").value.trim()
    }}));
  }catch(ex){
    knop.disabled = false;
    // voorraad kan intussen veranderd zijn door een collega: scherm bijwerken
    synchroniseer();
    return fout(ex.message);
  }
  knop.disabled = false;

  zetArtikel(r.artikel);
  zetMutatie(r.mutatie);
  const bij = r.artikel;

  const woord = t === "in" ? "ingeboekt" : t === "uit" ? "uitgeboekt" : "gecorrigeerd";
  toast(`${bij.naam} ${woord} — nieuwe voorraad ${bij.aantal}`, "ok");
  if(status(bij) === "out")      toast(`Let op: ${bij.naam} is nu niet meer op voorraad.`, "err", 5000);
  else if(status(bij) === "low") toast(`Let op: ${bij.naam} zit onder de minimumvoorraad (${bij.min}).`, "warn", 5000);

  $("#boekAantal").value = 1;
  $("#boekNotitie").value = "";
  alles(); vulBoekSelect(bij.id); tekenBoekPreview();
});

''')

# =====================================================================
# 11. Snel +1 / -1
# =====================================================================
blok("""function snelBoekEen(id, type){""",
     """/* ---------------- Export / import ---------------- */""",
r'''async function snelBoekEen(id, type){
  const a = db.artikelen.find(x => x.id === id);
  if(!a) return;
  if(type === "uit" && a.aantal <= 0) return toast("Voorraad is al 0", "err");
  if(!db.gebruikers.length)
    return toast("Voeg eerst een gebruiker toe bij Instellingen", "err", 4500);

  let r;
  try{
    r = naSchrijven(await api("api/boekingen", { method:"POST", body: {
      artikelId: id, type, aantal: 1, door: db.gebruiker || "—", notitie: "Snel geboekt"
    }}));
  }catch(e){
    synchroniseer();
    return meldFout(e);
  }

  zetArtikel(r.artikel);
  zetMutatie(r.mutatie);
  const bij = r.artikel;
  toast(`${bij.naam}: ${r.mutatie.van} → ${bij.aantal}`, "ok");
  if(status(bij) === "out")      toast(`${bij.naam} is nu niet meer op voorraad.`, "err", 5000);
  else if(status(bij) === "low") toast(`${bij.naam} zit onder het minimum (${bij.min}).`, "warn", 5000);
  alles();
  // staat het detailscherm open voor dit artikel? Dan meteen bijwerken.
  if(detailId === id && $("#ovDetail").classList.contains("open")) openDetail(id);
}

''')

# =====================================================================
# 12. Besteld-tag via de server
# =====================================================================
rep("""function zetBesteld(id, aan){
  const a = db.artikelen.find(x => x.id === id);
  if(!a) return;
  if(!aan){
    delete a.besteld;
    bewaar(); alles();
    toast(`${a.naam}: markering weggehaald`, "ok");
    return;
  }""",
"""async function zetBesteld(id, aan){
  const a = db.artikelen.find(x => x.id === id);
  if(!a) return;
  if(!aan){
    try{
      const r = naSchrijven(await api("api/artikelen/" + encodeURIComponent(id) + "/besteld",
        { method:"DELETE" }));
      zetArtikel(r.artikel); alles();
      toast(`${a.naam}: markering weggehaald`, "ok");
    }catch(e){ meldFout(e); }
    return;
  }""")

rep("""$("#btOk").addEventListener("click", () => {
  const a = db.artikelen.find(x => x.id === $("#btId").value);
  if(!a) return sluit("#ovBesteldTag");
  a.besteld = {
    notitie: $("#btNotitie").value.trim(),
    door: db.gebruiker || "—",
    tijd: new Date().toISOString()
  };
  bewaar(); sluit("#ovBesteldTag"); alles();
  toast(`${a.naam} gemarkeerd als besteld`, "ok");
});""",
"""$("#btOk").addEventListener("click", async () => {
  const a = db.artikelen.find(x => x.id === $("#btId").value);
  if(!a) return sluit("#ovBesteldTag");
  try{
    const r = naSchrijven(await api("api/artikelen/" + encodeURIComponent(a.id) + "/besteld",
      { method:"POST", body: { notitie: $("#btNotitie").value.trim(), door: db.gebruiker || "—" } }));
    zetArtikel(r.artikel);
    sluit("#ovBesteldTag"); alles();
    toast(`${a.naam} gemarkeerd als besteld`, "ok");
  }catch(e){ meldFout(e); }
});""")

# =====================================================================
# 13. Historie: regels verwijderen en exporteren
# =====================================================================
rep("""    () => {
      db.mutaties = db.mutaties.filter(x => x.id !== id);
      gekozenMut.delete(id);
      bewaar(); alles();
      toast("Regel verwijderd", "ok");
    });""",
"""    async () => {
      try{
        naSchrijven(await api("api/mutaties/" + encodeURIComponent(id), { method:"DELETE" }));
        db.mutaties = db.mutaties.filter(x => x.id !== id);
        db.mutatiesTotaal = Math.max(0, db.mutatiesTotaal - 1);
        gekozenMut.delete(id);
        alles();
        toast("Regel verwijderd", "ok");
      }catch(e){ meldFout(e); }
    });""")

rep("""    () => {
      db.mutaties = db.mutaties.filter(m => !gekozenMut.has(m.id));
      gekozenMut.clear();
      bewaar(); alles();
      toast(`${n} regel${n===1?"":"s"} verwijderd`, "ok");
    });""",
"""    async () => {
      const ids = [...gekozenMut];
      try{
        const r = naSchrijven(await api("api/mutaties/verwijder", { method:"POST", body:{ ids } }));
        db.mutaties = db.mutaties.filter(m => !gekozenMut.has(m.id));
        db.mutatiesTotaal = Math.max(0, db.mutatiesTotaal - (Number(r.verwijderd) || ids.length));
        gekozenMut.clear();
        alles();
        toast(`${n} regel${n===1?"":"s"} verwijderd`, "ok");
      }catch(e){ meldFout(e); }
    });""")

# historie-ondertitel: eerlijk zijn over wat er in beeld is
rep("""  $("#histSub").textContent = db.mutaties.length
    ? `${lijst.length} van ${db.mutaties.length} mutaties${lijst.length > 400 ? " (eerste 400 getoond)" : ""}`
    : "Nog geen mutaties";""",
"""  const meer = db.mutatiesTotaal > db.mutaties.length;
  $("#histSub").textContent = db.mutatiesTotaal
    ? `${lijst.length} van ${db.mutatiesTotaal} mutaties` +
      (lijst.length > 400 ? " · eerste 400 in beeld" : "") +
      (meer ? ` · de laatste ${db.mutaties.length} zijn doorzoekbaar, exporteer voor alles` : "")
    : "Nog geen mutaties";""")

# export haalt de volledige historie bij de server op
rep("""$("#btnHistCsv").addEventListener("click", () => {
  const lijst = histLijst();
  if(!lijst.length) return toast("Geen mutaties om te exporteren", "warn");
  download(`historie-${new Date().toISOString().slice(0,10)}.csv`,""",
"""$("#btnHistCsv").addEventListener("click", async () => {
  let lijst = histLijst();
  /* De database bewaart meer dan er in beeld past. Voor de export halen we
     de volledige historie op en passen dezelfde filters toe. */
  if(db.mutatiesTotaal > db.mutaties.length){
    try{
      toast("Volledige historie ophalen...", "", 2000);
      const r = await api("api/mutaties?limiet=1000000");
      if(Array.isArray(r.mutaties)) lijst = filterMutaties(r.mutaties);
    }catch(e){ meldFout(e); }
  }
  if(!lijst.length) return toast("Geen mutaties om te exporteren", "warn");
  download(`historie-${new Date().toISOString().slice(0,10)}.csv`,""")

# histLijst opsplitsen zodat de filter herbruikbaar is
rep("""function histLijst(){
  const q = $("#histZoek").value.trim().toLowerCase();
  const t = $("#histType").value;
  const d = $("#histDoor").value;
  return db.mutaties.filter(m => {
    if(t && m.type !== t) return false;
    if(d && String(m.door||"").trim() !== d) return false;
    if(!q) return true;
    return [m.sku,m.naam,m.door,m.notitie].some(v => String(v||"").toLowerCase().includes(q));
  });
}""",
"""function filterMutaties(bron){
  const q = $("#histZoek").value.trim().toLowerCase();
  const t = $("#histType").value;
  const d = $("#histDoor").value;
  return bron.filter(m => {
    if(t && m.type !== t) return false;
    if(d && String(m.door||"").trim() !== d) return false;
    if(!q) return true;
    return [m.sku,m.naam,m.door,m.notitie].some(v => String(v||"").toLowerCase().includes(q));
  });
}
function histLijst(){ return filterMutaties(db.mutaties); }""")

# =====================================================================
# 14. Back-up en importeren
# =====================================================================
rep("""function backup(){
  download(`stakkx-backup-${new Date().toISOString().slice(0,10)}.json`,
    JSON.stringify(db, null, 2), "application/json");
  toast("Back-up gedownload", "ok");
}
$("#btnExportJson").addEventListener("click", backup);""",
"""/* De server stelt de back-up samen — inclusief de volledige historie en
   alle foto's, die niet allemaal in het scherm zitten. */
function backup(){
  toast("Back-up wordt klaargezet...", "", 2500);
  window.location.href = "api/backup.json";
}
$("#btnExportJson").addEventListener("click", backup);

$("#btnBackupNu").addEventListener("click", async () => {
  const knop = $("#btnBackupNu");
  knop.disabled = true;
  try{
    const r = await api("api/backup/nu", { method:"POST" });
    const naam = String(r.bestand||"").split(/[\\\\/]/).pop();
    toast("Kopie gemaakt op de server: " + naam, "ok", 6000);
  }catch(e){ meldFout(e); }
  finally{ knop.disabled = false; }
});""")

rep("""    bevestig("Back-up terugzetten",
      `Dit vervangt je huidige gegevens (${db.artikelen.length} artikelen) door de back-up (${p.artikelen.length} artikelen). Doorgaan?`,
      () => {
        db.artikelen  = p.artikelen;
        db.mutaties   = Array.isArray(p.mutaties) ? p.mutaties : [];
        db.gebruikers = Array.isArray(p.gebruikers) ? p.gebruikers.filter(g => typeof g === "string" && g.trim()) : [];
        db.gebruiker  = p.gebruiker || "";
        db.volgnr     = Number(p.volgnr) || db.artikelen.length + 1;
        db.inst       = Object.assign({}, STD_INST, (p.inst && typeof p.inst === "object") ? p.inst : {});
        migreerGebruikers();   // ook oudere back-ups zonder gebruikerslijst werken
        bewaar(); pasInstellingenToe(); vulInstFormulier(); alles();
        toast(`Back-up teruggezet — ${db.artikelen.length} artikelen`, "ok");
      });""",
"""    bevestig("Back-up terugzetten",
      `Dit vervangt de gegevens van iedereen (${db.artikelen.length} artikelen) door de back-up ` +
      `(${p.artikelen.length} artikelen). De server bewaart eerst een kopie van de huidige stand. Doorgaan?`,
      async () => {
        try{
          toast("Back-up wordt teruggezet...", "", 4000);
          const r = naSchrijven(await api("api/import/backup", { method:"POST", body: p }));
          await synchroniseer();
          pasInstellingenToe(); vulInstFormulier();
          toast(`Back-up teruggezet — ${r.artikelen} artikelen`, "ok", 5000);
        }catch(ex){ meldFout(ex); }
      });""")

# CSV-import: de rijen gaan naar de server
blok("""    let nieuw = 0, bij = 0;
    rijen.slice(1).forEach(rij => {""",
     """$("#btnTemplate").addEventListener("click", () => {""",
r'''    const uit = [];
    rijen.slice(1).forEach(rij => {
      const sku = (rij[iSku]||"").trim();
      if(!sku) return;
      uit.push({
        sku,
        naam:        (rij[iNaam]||"").trim() || sku,
        magazijn:    idx("magazijn") > -1 ? (rij[idx("magazijn")]||"").trim() : ((rij[idx("locatie")]||"").split("-")[0]||"").trim(),
        stelling:    idx("stelling") > -1 ? (rij[idx("stelling")]||"").trim() : ((rij[idx("locatie")]||"").split("-")[1]||"").trim(),
        vak:         idx("vak")      > -1 ? (rij[idx("vak")]||"").trim()      : ((rij[idx("locatie")]||"").split("-")[2]||"").trim(),
        aantal:      getal(rij[idx("aantal")]),
        min:         getal(rij[idx("min")]),
        eenheid:     (rij[idx("eenheid")]||"stuks").trim() || "stuks",
        barcode:     (rij[idx("barcode")]||"").trim(),
        leverancier: (rij[idx("leverancier")]||"").trim(),
        bestelaantal:getal(rij[idx("bestelaantal")]),
        inkoop:      bedrag(rij[idx("inkoop")]),
        verkoop:     bedrag(rij[idx("verkoop")]),
        btw:         [0,9,21].includes(Number(rij[idx("btw")])) ? Number(rij[idx("btw")]) : BTW_STD
      });
    });
    if(!uit.length) return toast("Geen bruikbare rijen gevonden", "err");

    (async () => {
      try{
        const r = naSchrijven(await api("api/import/rijen", { method:"POST", body: { rijen: uit } }));
        await synchroniseer();
        toast(`Import klaar — ${r.nieuw} nieuw, ${r.bij} bijgewerkt`, "ok", 4500);
      }catch(ex){ meldFout(ex); }
    })();
  };
  r.readAsText(f);
  e.target.value = "";
});

''')

# =====================================================================
# 15. Gebruikers
# =====================================================================
rep("""function tekenGebruikers(){""",
"""/* Hoeveel mutaties er per persoon in de database staan. Het scherm heeft
   maar een deel van de historie, dus dit vragen we aan de server. */
let mutTellingen = null;
function haalTellingen(){
  api("api/gebruikers/tellingen").then(t => {
    mutTellingen = t;
    if($("#page-instellingen").classList.contains("active")) tekenGebruikers();
  }).catch(() => {});
}

function tekenGebruikers(){""")

rep("""      const n = db.mutaties.filter(m => String(m.door||"").trim().toLowerCase() === g.toLowerCase()).length;""",
"""      const n = mutTellingen
        ? (mutTellingen[g] || 0)
        : db.mutaties.filter(m => String(m.door||"").trim().toLowerCase() === g.toLowerCase()).length;""")

rep("""  const namen = [...new Set([...db.gebruikers, ...inHist])].sort((a,b)=>a.localeCompare(b,"nl"));""",
"""  const namen = [...new Set([...db.gebruikers, ...inHist,
    ...(mutTellingen ? Object.keys(mutTellingen).filter(x => x && x !== "—") : [])])]
    .sort((a,b)=>a.localeCompare(b,"nl"));""")

blok("""function voegGebruikerToe(naam){""",
     """$("#btnAddUser").addEventListener("click", () => {""",
r'''async function voegGebruikerToe(naam){
  const n = String(naam||"").trim();
  const err = $("#userErr");
  const fout = m => { err.textContent = m; err.classList.add("show"); return false; };
  err.classList.remove("show");
  if(!n) return fout("Vul een naam in.");
  if(n.length > 40) return fout("Die naam is wel erg lang — houd het onder de 40 tekens.");
  if(db.gebruikers.some(g => g.toLowerCase() === n.toLowerCase()))
    return fout(`${n} staat al in de lijst.`);
  try{
    const r = naSchrijven(await api("api/gebruikers", { method:"POST", body:{ naam: n } }));
    db.gebruikers = r.gebruikers;
    if(!db.gebruiker){ db.gebruiker = n; bewaarLokaleGebruiker(); resetBoekDoor = true; }
    tekenGebruikers();
    toast(`${n} toegevoegd`, "ok");
    return true;
  }catch(e){
    return fout(e.message);
  }
}

''')

rep("""$("#btnAddUser").addEventListener("click", () => {
  if(voegGebruikerToe($("#nieuwGebruiker").value)) $("#nieuwGebruiker").value = "";
});""",
"""$("#btnAddUser").addEventListener("click", async () => {
  if(await voegGebruikerToe($("#nieuwGebruiker").value)) $("#nieuwGebruiker").value = "";
});""")

# Actieve gebruiker is een keuze van deze computer, niet van het hele bedrijf
rep("""function kiesGebruiker(naam){
  if(!db.gebruikers.includes(naam)) return;
  db.gebruiker = naam;
  resetBoekDoor = true;
  bewaar(); tekenGebruikers();
  toast(`Je werkt nu als ${naam}`, "ok");
}""",
"""/* Alleen op deze computer: je collega blijft op zijn pc gewoon zichzelf. */
function kiesGebruiker(naam){
  if(!db.gebruikers.includes(naam)) return;
  db.gebruiker = naam;
  bewaarLokaleGebruiker();
  resetBoekDoor = true;
  tekenGebruikers();
  toast(`Je werkt op deze computer nu als ${naam}`, "ok");
}""")

blok("""function hernoemGebruiker(oud){""",
     """function verwijderGebruiker(naam){""",
r'''async function hernoemGebruiker(oud){
  const nieuw = prompt(`Nieuwe naam voor ${oud}:`, oud);
  if(nieuw === null) return;
  const n = nieuw.trim();
  if(!n) return toast("De naam mag niet leeg zijn", "err");
  if(n === oud) return;
  try{
    const r = naSchrijven(await api("api/gebruikers/" + encodeURIComponent(oud),
      { method:"PUT", body:{ naam: n } }));
    db.gebruikers = r.gebruikers;
    if(db.gebruiker === oud){ db.gebruiker = n; bewaarLokaleGebruiker(); }
    mutTellingen = null;
    haalTellingen();
    await synchroniseer();
    toast(`Hernoemd naar ${n}${r.aangepast ? ` — ${r.aangepast} mutaties bijgewerkt` : ""}`, "ok");
  }catch(e){ meldFout(e); }
}

''')

rep("""    () => {
      db.gebruikers = db.gebruikers.filter(g => g !== naam);
      if(db.gebruiker === naam) db.gebruiker = db.gebruikers[0] || "";
      bewaar(); alles();
      toast(`${naam} verwijderd`, "ok");
    });""",
"""    async () => {
      try{
        const r = naSchrijven(await api("api/gebruikers/" + encodeURIComponent(naam),
          { method:"DELETE" }));
        db.gebruikers = r.gebruikers;
        if(db.gebruiker === naam){ kiesLokaleGebruiker(); bewaarLokaleGebruiker(); }
        alles();
        toast(`${naam} verwijderd`, "ok");
      }catch(e){ meldFout(e); }
    });""")

rep("""function verwijderGebruiker(naam){
  const n = db.mutaties.filter(m => String(m.door||"").trim() === naam).length;""",
"""async function verwijderGebruiker(naam){
  const n = mutTellingen
    ? (mutTellingen[naam] || 0)
    : db.mutaties.filter(m => String(m.door||"").trim() === naam).length;""")

# =====================================================================
# 16. Instellingen opslaan
# =====================================================================
blok("""$("#btnInstOpslaan").addEventListener("click", () => {""",
     """$("#setOnder").addEventListener("input",""",
r'''$("#btnInstOpslaan").addEventListener("click", async () => {
  const start = Number($("#setStart").value);
  const nieuw = {
    bedrijf:    $("#setBedrijf").value.trim() || STD_INST.bedrijf,
    ondertitel: $("#setOnder").value.trim() || STD_INST.ondertitel,
    thema:      (document.querySelector('input[name="thema"]:checked')||{}).value || "donker",
    accent:     kleurKeuze,
    skuPrefix:  $("#setPrefix").value.trim() || STD_INST.skuPrefix,
    skuStart:   Number.isFinite(start) && start > 0 ? Math.floor(start) : (db.inst.skuStart || STD_INST.skuStart),
    lbMagazijn: $("#setLbMag").value.trim()  || STD_INST.lbMagazijn,
    lbStelling: $("#setLbStel").value.trim() || STD_INST.lbStelling,
    lbVak:      $("#setLbVak").value.trim()  || STD_INST.lbVak
  };
  // leeg ondertitelveld betekent: verbergen
  if($("#setOnder").value.trim() === "" && $("#setOnder").dataset.gewist === "1") nieuw.ondertitel = "";

  const knop = $("#btnInstOpslaan");
  knop.disabled = true;
  try{
    const r = naSchrijven(await api("api/inst", { method:"PUT", body: nieuw }));
    db.inst = r.inst;
    pasInstellingenToe(); alles(); vulInstFormulier();
    toast("Instellingen opgeslagen", "ok");
  }catch(e){ meldFout(e); }
  finally{ knop.disabled = false; }
});
''')

rep("""    () => {
      db.inst = Object.assign({}, STD_INST);
      bewaar(); pasInstellingenToe(); alles(); vulInstFormulier();
      toast("Standaardinstellingen hersteld", "ok");
    });""",
"""    async () => {
      try{
        const r = naSchrijven(await api("api/inst", { method:"PUT", body: STD_INST }));
        db.inst = r.inst;
        pasInstellingenToe(); alles(); vulInstFormulier();
        toast("Standaardinstellingen hersteld", "ok");
      }catch(e){ meldFout(e); }
    });""")

# =====================================================================
# 17. Gegevens wissen
# =====================================================================
rep("""function tekenWisSub(){
  $("#wisSub").textContent =
    `Je hebt ${db.artikelen.length} artikelen en ${db.mutaties.length} mutaties. Dit kan niet ongedaan gemaakt worden — maak eerst een back-up.`;
}
$("#btnWisHist").addEventListener("click", () => bevestig("Historie wissen",
  `Alle ${db.mutaties.length} mutaties worden gewist. Je artikelen en voorraadaantallen blijven staan.`,
  () => { db.mutaties = []; bewaar(); alles(); toast("Historie gewist", "ok"); }));
$("#btnWisAlles").addEventListener("click", () => bevestig("Alles wissen",
  "Alle artikelen én de complete historie worden gewist. Je gebruikerslijst blijft staan. Dit kan niet ongedaan gemaakt worden.",
  () => { db.artikelen = []; db.mutaties = []; db.volgnr = 1; bewaar(); alles(); toast("Artikelen en historie gewist", "ok"); }));""",
"""function tekenWisSub(){
  $("#wisSub").textContent =
    `Je hebt ${db.artikelen.length} artikelen en ${db.mutatiesTotaal} mutaties. Dit geldt voor iedereen die met ` +
    `deze server werkt. De server maakt eerst automatisch een kopie, maar dit kan niet zomaar ongedaan gemaakt worden.`;
}

async function wisGegevens(wat, melding){
  try{
    naSchrijven(await api("api/wissen", { method:"POST", body:{ wat } }));
    mutTellingen = null;
    await synchroniseer();
    haalTellingen();
    toast(melding, "ok");
  }catch(e){ meldFout(e); }
}

$("#btnWisHist").addEventListener("click", () => bevestig("Historie wissen",
  `Alle ${db.mutatiesTotaal} mutaties worden gewist. Je artikelen en voorraadaantallen blijven staan.`,
  () => wisGegevens("historie", "Historie gewist")));
$("#btnWisAlles").addEventListener("click", () => bevestig("Alles wissen",
  "Alle artikelen én de complete historie worden gewist. Je gebruikerslijst blijft staan. Dit kan niet ongedaan gemaakt worden.",
  () => wisGegevens("alles", "Artikelen en historie gewist")));""")

# =====================================================================
# 18. Instellingenpagina: tellingen ophalen
# =====================================================================
rep("""  if(bijInst){ tekenGebruikers(); tekenWisSub(); vulInstFormulier(); toonInstSectie(instSectie); }""",
"""  if(bijInst){ haalTellingen(); tekenGebruikers(); tekenWisSub(); vulInstFormulier(); toonInstSectie(instSectie); }""")

# =====================================================================
# 19. Na het sluiten van een venster alsnog bijwerken
# =====================================================================
rep("""function sluitOverlay(o){
  o.classList.remove("open");
  // camera nooit laten doorlopen als het artikelvenster dichtgaat
  if(o.id === "ovArtikel" && typeof stopFotoCam === "function") stopFotoCam();
}""",
"""function sluitOverlay(o){
  o.classList.remove("open");
  // camera nooit laten doorlopen als het artikelvenster dichtgaat
  if(o.id === "ovArtikel" && typeof stopFotoCam === "function") stopFotoCam();
  // is er intussen iets veranderd op een andere computer? Nu bijwerken.
  if(!document.querySelectorAll(".overlay.open").length) verversAlsNodig();
}""")

# =====================================================================
# 20. Opstarten
# =====================================================================
blok("""/* ---------------- Start ---------------- */
laad();
pasInstellingenToe();
vulInstFormulier();
alles();""",
     """window.openArtikel = openArtikel;""",
r'''/* ---------------- Start ---------------- */

function toonStartFout(melding){
  const el = document.createElement("div");
  el.className = "startfout";
  el.innerHTML = `<div class="kaart">
    <h2>Geen verbinding met Stakkx</h2>
    <p>${esc(melding)}</p>
    <p>Controleer of de magazijncomputer aan staat en of het venster met
       <code>Stakkx-server</code> daar open staat.</p>
    <p>Werk je op de magazijncomputer zelf? Start dan <code>start.bat</code>.</p>
    <button class="btn primary" onclick="location.reload()">Opnieuw proberen</button>
  </div>`;
  document.body.appendChild(el);
}

/* Eenmalig: gegevens die nog in de browser van deze computer staan
   (de losse-bestandsversie) naar de server tillen. */
async function misschienOvernemen(){
  if(db.artikelen.length || db.mutatiesTotaal) return;
  let oud = null;
  try{
    const raw = localStorage.getItem("stockflow.v1");
    if(!raw) return;
    oud = JSON.parse(raw);
  }catch(e){ return; }
  if(!oud || !Array.isArray(oud.artikelen) || !oud.artikelen.length) return;

  bevestig("Gegevens overnemen?",
    `Op deze computer staan nog ${oud.artikelen.length} artikelen uit de oude versie van Stakkx. ` +
    `Wil je die overzetten naar de server, zodat iedereen ze ziet?`,
    async () => {
      try{
        toast("Overzetten...", "", 4000);
        const r = naSchrijven(await api("api/import/backup", { method:"POST", body: oud }));
        await synchroniseer();
        pasInstellingenToe(); vulInstFormulier();
        toast(`${r.artikelen} artikelen overgezet naar de server`, "ok", 6000);
      }catch(e){ meldFout(e); }
    });
}

(async function begin(){
  try{
    verwerkState(await api("api/state"));
  }catch(e){
    return toonStartFout(e.message || "Onbekende fout.");
  }
  pasInstellingenToe();
  vulInstFormulier();
  alles();
  volgWijzigingen();
  misschienOvernemen();
})();

''')

# =====================================================================
# 21. Grote magazijnen: niet alles tegelijk tekenen
#     De database kan tienduizenden regels aan; een tabel met tienduizend
#     rijen tekenen duurt seconden. Daarom tonen we een stapel tegelijk.
# =====================================================================

rep("""let gekozenArt = new Set();

function tekenVoorraad(){
  const lijst = gefilterd();
  const tb = $("#tbodyVoorraad");
  const KOL = 9;""",
"""let gekozenArt = new Set();

/* Hoeveel rijen er in beeld staan. De rest is één klik weg. */
const VRD_STAP = 300;
let vrdLimiet = VRD_STAP;

function tekenVoorraad(){
  const lijst = gefilterd();
  const toon = lijst.slice(0, vrdLimiet);
  const tb = $("#tbodyVoorraad");
  const KOL = 9;""")

rep("""  }else{
    tb.innerHTML = lijst.map(a => `<tr class="klikbaar${gekozenArt.has(a.id)?" gekozen":""}" onclick="openDetail('${a.id}')">""",
"""  }else{
    tb.innerHTML = toon.map(a => `<tr class="klikbaar${gekozenArt.has(a.id)?" gekozen":""}" onclick="openDetail('${a.id}')">""")

rep("""      <td>${statPill(a)}</td>
    </tr>`).join("");

    $$(".kiesArt").forEach(c => c.addEventListener("change", () => {
      if(c.checked) gekozenArt.add(c.dataset.id); else gekozenArt.delete(c.dataset.id);
      tekenVrdBalk();
      c.closest("tr").classList.toggle("gekozen", c.checked);
      const zicht = lijst.map(a => a.id);
      $("#vrdAlles").checked = zicht.length > 0 && zicht.every(id => gekozenArt.has(id));
    }));
  }

  const zichtbaar = lijst.map(a => a.id);""",
"""      <td>${statPill(a)}</td>
    </tr>`).join("");

    if(lijst.length > toon.length){
      const rest = lijst.length - toon.length;
      tb.insertAdjacentHTML("beforeend", `<tr><td colspan="${KOL}" style="text-align:center;padding:14px">
        <button class="btn sm" id="vrdMeer">Nog ${rest.toLocaleString("nl-NL")} artikel${rest===1?"":"en"} — toon ${Math.min(rest, VRD_STAP)} meer</button>
        ${rest > VRD_STAP ? `<button class="btn sm" id="vrdAllesTonen" style="margin-left:8px">Toon alles</button>` : ""}
      </td></tr>`);
      $("#vrdMeer").addEventListener("click", () => { vrdLimiet += VRD_STAP; tekenVoorraad(); });
      const alle = $("#vrdAllesTonen");
      if(alle) alle.addEventListener("click", () => { vrdLimiet = lijst.length; tekenVoorraad(); });
    }

    $$(".kiesArt").forEach(c => c.addEventListener("change", () => {
      if(c.checked) gekozenArt.add(c.dataset.id); else gekozenArt.delete(c.dataset.id);
      tekenVrdBalk();
      c.closest("tr").classList.toggle("gekozen", c.checked);
      const zicht = toon.map(a => a.id);
      $("#vrdAlles").checked = zicht.length > 0 && zicht.every(id => gekozenArt.has(id));
    }));
  }

  const zichtbaar = toon.map(a => a.id);""")

rep("""  const w = totaleWaarde();
  $("#voorraadSub").textContent =
    db.artikelen.length
      ? `${lijst.length} van ${db.artikelen.length} artikel${db.artikelen.length===1?"":"en"} · ` +""",
"""  const w = totaleWaarde();
  $("#voorraadSub").textContent =
    db.artikelen.length
      ? `${lijst.length} van ${db.artikelen.length} artikel${db.artikelen.length===1?"":"en"}` +
        (lijst.length > toon.length ? ` · ${toon.length} in beeld` : "") + ` · ` +""")

# selectievakje "alles" werkt op wat er in beeld staat
rep("""$("#vrdAlles").addEventListener("change", e => {
  const zicht = gefilterd().map(a => a.id);""",
"""$("#vrdAlles").addEventListener("change", e => {
  const zicht = gefilterd().slice(0, vrdLimiet).map(a => a.id);""")

# bij een nieuwe zoekopdracht weer bovenaan beginnen
rep("""["#zoek","#filtLoc","#filtStat"].forEach(s => $(s).addEventListener("input", tekenVoorraad));""",
"""["#zoek","#filtLoc","#filtStat"].forEach(s =>
  $(s).addEventListener("input", () => { vrdLimiet = VRD_STAP; tekenVoorraad(); }));""")

# bestellijst: ook begrenzen
rep("""function tekenBestel(){
  const lijst = bestelLijst();
  $("#tbodyBestel").innerHTML = lijst.length
    ? lijst.map(({a, bestellen}) =>""",
"""function tekenBestel(){
  const lijst = bestelLijst();
  const toon = lijst.slice(0, 400);
  $("#tbodyBestel").innerHTML = lijst.length
    ? toon.map(({a, bestellen}) =>""")

rep("""  const nBesteld = lijst.filter(r => r.a.besteld).length;
  $("#bestelSub").textContent = lijst.length
    ? `${lijst.length} artikel${lijst.length===1?"":"en"} onder of op het minimum` +
      (nBesteld ? ` · ${nBesteld} al besteld` : "")
    : "Alles op voorraad";""",
"""  const nBesteld = lijst.filter(r => r.a.besteld).length;
  $("#bestelSub").textContent = lijst.length
    ? `${lijst.length} artikel${lijst.length===1?"":"en"} onder of op het minimum` +
      (lijst.length > toon.length ? ` · eerste ${toon.length} in beeld` : "") +
      (nBesteld ? ` · ${nBesteld} al besteld` : "")
    : "Alles op voorraad";""")

# =====================================================================
# 22. Alleen het scherm bijwerken waar je naar kijkt
# =====================================================================
rep("""function alles(){
  vulLocFilter();
  tekenGebruikers();
  tekenVoorraad();
  tekenDash();
  tekenBestel();
  tekenHist();
  tekenBoekRecent();
  tekenWisSub();
}""",
"""/* Vroeger tekende dit alle zes de schermen opnieuw. Bij een paar honderd
   artikelen merk je dat niet; bij tienduizend duurt het seconden. Nu werken
   we bij wat je ziet — de rest wordt getekend zodra je erheen gaat. */
function alles(){
  vulLocFilter();
  tekenGebruikers();
  tekenBadge();
  const p = ($(".page.active") || {}).id || "";
  if(p === "page-dashboard")    tekenDash();
  if(p === "page-voorraad")     tekenVoorraad();
  if(p === "page-bestellijst")  tekenBestel();
  if(p === "page-historie")     tekenHist();
  if(p === "page-boeken")       tekenBoekRecent();
  if(p === "page-instellingen") tekenWisSub();
}

/* Het cijfertje bij Bestellijst: telt wat nog besteld moet worden. */
function tekenBadge(){
  const teBestellen = db.artikelen.filter(a => status(a) !== "ok" && !a.besteld).length;
  $("#navBadge").textContent = teBestellen ? teBestellen : "";
}""")

rep("""  // badge telt wat nog besteld moet worden (bestelde artikelen tellen niet mee)
  const badge = $("#navBadge");
  const teBestellen = arts.filter(a => status(a) !== "ok" && !a.besteld).length;
  badge.textContent = teBestellen ? teBestellen : "";""",
"""  tekenBadge();""")

# voorraadscherm ook tekenen als je ernaartoe gaat
rep("""  if(pagina === "boeken")      vulBoekSelect();""",
"""  if(pagina === "voorraad")    tekenVoorraad();
  if(pagina === "boeken")      vulBoekSelect();""")

io.open('public/Stakkx.html', 'w', encoding='utf-8').write(src)
print("deel 1 klaar — %d aanpassingen" % teller['n'])
