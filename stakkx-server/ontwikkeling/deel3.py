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
