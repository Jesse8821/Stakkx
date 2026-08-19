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
