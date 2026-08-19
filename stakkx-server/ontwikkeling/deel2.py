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
