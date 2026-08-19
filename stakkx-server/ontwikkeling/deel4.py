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
