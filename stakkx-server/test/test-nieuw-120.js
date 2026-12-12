"use strict";
/* Tests voor wat er in Stakkx 1.2.0 bij is gekomen. */
process.removeAllListeners("warning");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, eis, eisGelijk, eisFout, rapport } = require("./hulp.js");
const db = require("../db.js");

const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-120-"));
const basis = (v) => Object.assign({ sku:"A-1", naam:"Doos", aantal:0, min:0, eenheid:"stuks" }, v);

async function draai(){
  await db.open(path.join(map, "test.db"));

  /* ---------- Besteld-tag ---------- */
  let art;
  await test("de Besteld-tag onthoudt hoeveel er besteld is", async () => {
    art = (await db.nieuwArtikel(basis({ sku:"B-1", naam:"Tape", aantal:2, min:10, bestelaantal:24 }))).artikel;
    const a = await db.zetBesteld(art.id, true, { door:"Jesse", aantal: 20 });
    eis(a.besteld && a.besteld.aantal === 20, "20 besteld, kreeg " + JSON.stringify(a.besteld));
  });

  await test("een deellevering laat de tag staan met wat er nog komt", async () => {
    const r = await db.boek({ artikelId: art.id, type:"in", aantal: 8, door:"Jesse" });
    eis(r.artikel.besteld && r.artikel.besteld.aantal === 12, "nog 12 onderweg");
    eisGelijk(r.besteld, { rest: 12 });
  });

  await test("is alles binnen, dan verdwijnt de tag vanzelf", async () => {
    const r = await db.boek({ artikelId: art.id, type:"in", aantal: 12, door:"Jesse" });
    eis(!r.artikel.besteld, "geen tag meer");
    eisGelijk(r.besteld, { rest: 0 });
  });

  await test("uitboeken of een correctie raakt de tag niet aan", async () => {
    await db.zetBesteld(art.id, true, { door:"Jesse", aantal: 5 });
    const r = await db.boek({ artikelId: art.id, type:"uit", aantal: 1, door:"Jesse" });
    eis(r.artikel.besteld && r.artikel.besteld.aantal === 5, "tag staat er nog");
    eis(r.besteld === null, "en de boeking meldt niets over de tag");
  });

  await test("zonder aantal geldt het vaste bestelaantal; onbekend = eerste inboeking haalt hem weg", async () => {
    const a = await db.zetBesteld(art.id, true, { door:"Jesse" });
    eis(a.besteld.aantal === 24, "het bestelaantal van het artikel: " + a.besteld.aantal);
    const b = (await db.nieuwArtikel(basis({ sku:"B-2", naam:"Lijm" }))).artikel;
    await db.zetBesteld(b.id, true, { door:"Jesse" });
    const r = await db.boek({ artikelId: b.id, type:"in", aantal: 1, door:"Jesse" });
    eis(!r.artikel.besteld, "tag weg bij onbekend aantal");
  });

  await test("het bestelde aantal gaat mee in de back-up", async () => {
    const b = await db.backupJson({ metFotos:false });
    const x = b.artikelen.find(a => a.sku === "B-1");
    eis(x.besteld && x.besteld.aantal === 24, "in de back-up");
    await db.importeerBackup(b);
    const y = (await db.artikelen()).find(a => a.sku === "B-1");
    eis(y.besteld && y.besteld.aantal === 24, "en terug na het terugzetten");
  });


  /* ---------- Meerdere regels tegelijk ---------- */
  await test("een hele pakbon in één keer inboeken", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"P-1", naam:"Schroef", aantal:0 }))).artikel;
    const b = (await db.nieuwArtikel(basis({ sku:"P-2", naam:"Moer", aantal:5 }))).artikel;
    const r = await db.boekMeerdere({ type:"in", door:"Jesse", notitie:"pakbon 123",
      regels: [{ artikelId: a.id, aantal: 10 }, { artikelId: b.id, aantal: 3 }] });
    eis(r.boekingen.length === 2, "twee boekingen");
    eis((await db.artikel(a.id)).aantal === 10 && (await db.artikel(b.id)).aantal === 8, "beide bijgeteld");
  });

  await test("gaat één regel mis, dan wordt er niets geboekt", async () => {
    const a = (await db.artikelen()).find(x => x.sku === "P-1");
    const b = (await db.artikelen()).find(x => x.sku === "P-2");
    const voor = await db.mutatiesTotaal();
    await eisFout(() => db.boekMeerdere({ type:"uit", door:"Jesse",
      regels: [{ artikelId: a.id, aantal: 2 }, { artikelId: b.id, aantal: 999 }] }), "Regel 2 (Moer)");
    eis((await db.artikel(a.id)).aantal === 10, "regel 1 is teruggedraaid");
    eis((await db.mutatiesTotaal()) === voor, "geen halve mutaties");
    /* en daarna werkt een gewone boeking nog: de transactie is netjes dicht */
    await db.boek({ artikelId: a.id, type:"uit", aantal: 1, door:"Jesse" });
    eis((await db.artikel(a.id)).aantal === 9, "gewone boeking werkt weer");
  });


  /* ---------- Telrondes ---------- */
  await test("een telronde boekt alleen de verschillen, met boekingen tijdens het tellen meegerekend", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"T-1", naam:"Kabel", aantal:20, magazijn:"Z", stelling:"9" }))).artikel;
    const b = (await db.nieuwArtikel(basis({ sku:"T-2", naam:"Stekker", aantal:5, magazijn:"Z", stelling:"9" }))).artikel;
    await db.nieuwArtikel(basis({ sku:"T-3", naam:"Elders", aantal:5, magazijn:"Y" }));
    const t = await db.nieuweTelronde({ magazijn:"Z" }, "Jesse");
    eis(t.regels.length === 2, "alleen magazijn Z: " + t.regels.length);
    eis(t.regels[0].verwacht !== undefined, "de beheerdersversie kent het verwachte aantal");
    const blind = await db.telronde(t.id);
    eis(blind.regels.every(r => r.verwacht === undefined && r.verschil === undefined), "blind: geen verwacht aantal");
    await eisFout(() => db.nieuweTelronde({ magazijn:"Z" }, "Jesse"), "loopt al");
    await db.zetTelling(t.id, a.id, 18, "Anna");          // 2 kwijt
    await db.zetTelling(t.id, b.id, 5, "Anna");           // klopt
    await db.boek({ artikelId: a.id, type:"uit", aantal: 3, door:"Jesse" });   // tijdens het tellen
    const uit = await db.rondTelrondeAf(t.id, "Jesse");
    eis(uit.mutaties.length === 1, "één correctie");
    eis((await db.artikel(a.id)).aantal === 15, "20 − 3 − 2 = 15, kreeg " + (await db.artikel(a.id)).aantal);
    eis((await db.artikel(b.id)).aantal === 5, "Stekker onveranderd");
    eis(/Telronde #1/.test(uit.mutaties[0].notitie), "de notitie noemt de telronde");
    await eisFout(() => db.zetTelling(t.id, a.id, 1, "Anna"), "afgerond");
  });

  /* ---------- Inkooporders ---------- */
  await test("inkooporder: versturen zet de Besteld-tag, deels ontvangen boekt in en houdt de rest open", async () => {
    const lev = await db.nieuweLeverancier({ naam:"Alternate", email:"b2b@alternate.test", levertijd: 3 });
    const a = (await db.nieuwArtikel(basis({ sku:"I-1", naam:"SSD 1TB", aantal:0, inkoop: 55 }))).artikel;
    const o = await db.nieuweInkooporder({ leverancierId: lev.id, regels:[{ artikelId: a.id, aantal: 10 }] }, "Jesse");
    eis(/^I\d{4}-0001$/.test(o.nr), "nummer " + o.nr);
    eis(o.status === "concept" && o.regels[0].prijs === 55 && o.totaal === 550, "concept met inkoopprijs");
    eis(o.verwacht, "verwachte leverdatum uit de levertijd");
    const b = await db.bestelInkooporder(o.id, "Jesse");
    eis(b.status === "besteld", "besteld");
    eis((await db.artikel(a.id)).besteld.aantal === 10, "tag met 10");
    const r1 = await db.ontvangInkooporder(o.id, { regels:[{ regelId: o.regels[0].id, aantal: 4 }] }, "Anna");
    eis(r1.inkooporder.status === "deels" && r1.inkooporder.regels[0].open === 6, "deels, nog 6");
    eis((await db.artikel(a.id)).aantal === 4 && (await db.artikel(a.id)).besteld.aantal === 6, "4 binnen, tag 6");
    const r2 = await db.ontvangInkooporder(o.id, { regels:[{ regelId: o.regels[0].id, aantal: 6 }] }, "Anna");
    eis(r2.inkooporder.status === "ontvangen", "helemaal ontvangen");
    eis(!(await db.artikel(a.id)).besteld, "tag weg");
    await eisFout(() => db.verwijderInkooporder(o.id), "concept");
  });

  /* ---------- Reserveren ---------- */
  let klant;
  await test("een geaccepteerde offerte houdt voorraad vast voor de kassa", async () => {
    klant = await db.nieuwBedrijf({ naam:"Pc-klant BV" });
    const a = (await db.nieuwArtikel(basis({ sku:"R-1", naam:"Videokaart", aantal:3, verkoop: 500 }))).artikel;
    const o = await db.nieuwDocument({ soort:"offerte", bedrijfId: klant.id,
      regels:[{ artikelId: a.id, aantal: 2, prijs: 500, btw: 21 }] }, "Jesse");
    eis((await db.artikel(a.id)).gereserveerd === 0, "concept reserveert niets");
    await db.zetOfferteStatus(o.id, "geaccepteerd");
    eis((await db.artikel(a.id)).gereserveerd === 2, "2 gereserveerd");
    await db.nieuweVerkoop({ regels:[{ artikelId: a.id, aantal: 1 }], betaalwijze:"pin", door:"Anna" });
    await eisFout(() => db.nieuweVerkoop({ regels:[{ artikelId: a.id, aantal: 1 }], betaalwijze:"pin", door:"Anna" }),
                  o.nr);
    await db.nieuweVerkoop({ regels:[{ artikelId: a.id, aantal: 1 }], betaalwijze:"pin", door:"Jesse",
                             reserveringNegeren: true });
    eis((await db.artikel(a.id)).aantal === 1, "beheerder mocht doorzetten");
    const f = await db.offerteNaarFactuur(o.id, { voorraadAfboeken: true, door:"Jesse" });
    eis((await db.artikel(a.id)).gereserveerd === 2, "zolang de factuur concept is blijft het vast");
    eis(f, "factuur gemaakt");
  });

  /* ---------- Serienummers ---------- */
  await test("serienummer verplicht: de kassa wil er één per stuk, en de zoekbalk vindt de bon", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"S-1", naam:"Moederbord", aantal:5, verkoop: 150,
                                            serienummerVerplicht: true }))).artikel;
    eis(a.serienummerVerplicht, "vinkje staat");
    await eisFout(() => db.nieuweVerkoop({ regels:[{ artikelId: a.id, aantal: 2, serienummers: ["MB-001"] }],
                                           betaalwijze:"pin", door:"Anna" }), "2 serienummers");
    await eisFout(() => db.nieuweVerkoop({ regels:[{ artikelId: a.id, aantal: 2, serienummers: ["MB-001", "mb-001"] }],
                                           betaalwijze:"pin", door:"Anna" }), "dubbel");
    const v = await db.nieuweVerkoop({ regels:[{ artikelId: a.id, aantal: 2, serienummers: "MB-001\nMB-002" }],
                                       betaalwijze:"pin", door:"Anna" });
    const bon = v.verkoop || v;
    eisGelijk(bon.regels[0].serienummers, ["MB-001", "MB-002"]);
    const z = await db.zoekOveral("mb-002");
    eis(z.bonnen.some(x => x.id === bon.id), "gevonden via het serienummer");
  });

  /* ---------- Prijshistorie ---------- */
  await test("een prijswijziging komt in de prijshistorie en in het logboek", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"H-1", naam:"Voeding", inkoop: 40, verkoop: 70 }), "Jesse")).artikel;
    await db.wijzigArtikel(a.id, Object.assign({}, a, { inkoop: 45 }), "Jesse");
    await db.wijzigArtikel(a.id, Object.assign({}, a, { inkoop: 45, naam: "Voeding 650W" }), "Jesse");
    const h = await db.prijsHistorie(a.id);
    eis(h.length === 2 && h[0].inkoop === 45 && h[1].inkoop === 40, "twee regels: " + JSON.stringify(h));
    const log = await db.logboek({ actie: "prijs" });
    eis(log.regels.some(r => /40,00 → € 45,00/.test(r.details)), "logboek: " + JSON.stringify(log.regels));
  });

  /* ---------- Extra foto's ---------- */
  await test("meerdere foto's per artikel, en ze gaan mee in de back-up", async () => {
    const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
    const a = (await db.nieuwArtikel(basis({ sku:"F-1", naam:"Kast" }))).artikel;
    await db.voegExtraFotoToe(a.id, png);
    const b = await db.voegExtraFotoToe(a.id, png);
    eis(b.fotos.length === 2, "twee extra foto's");
    const f = await db.extraFoto(b.fotos[0].id);
    eis(f && f.mime === "image/png", "op te halen");
    const c = await db.verwijderExtraFoto(a.id, b.fotos[0].id);
    eis(c.fotos.length === 1, "één weg");
    const bk = await db.backupJson();
    eis(bk.extrafotos.length === 1, "in de back-up");
    await db.importeerBackup(bk);
    const terug = (await db.artikelen()).find(x => x.sku === "F-1");
    eis(terug.fotos.length === 1, "en weer terug");
  });

  /* ---------- Herinneringen en rapporten ---------- */
  await test("een herinnering wordt bijgehouden bij de factuur", async () => {
    const f = await db.nieuwDocument({ soort:"factuur", bedrijfId: klant.id, datum: "2026-01-02",
      regels:[{ omschrijving:"Reparatie", aantal:1, prijs: 80, btw: 21 }] }, "Jesse");
    await db.maakDefinitief(f.id, "Jesse");
    const d = await db.markeerHerinnering(f.id);
    eis(d.herinneringen === 1 && d.herinneringTijd, "één herinnering");
    eis(d.teLaat, "en hij is te laat");
  });

  await test("rapport: marge per artikel met de inkoopprijs van toen, en dode voorraad", async () => {
    const r = await db.rapport({ van: "2020-01-01", tot: "2099-12-31", dagen: 7 });
    const mb = r.perArtikel.find(x => x.sku === "S-1");
    eis(mb && mb.aantal === 2 && mb.omzet > 0, "het moederbord is verkocht: " + JSON.stringify(mb));
    eis(r.totaal.omzet > 0 && r.perKlant.length > 0, "totalen en klanten");
    eis(Array.isArray(r.dodeVoorraad), "lijst dode voorraad");
  });


  /* ---------- AI-chat: klanten, offertes en facturen ---------- */
  await test("de AI-chat kan klanten en documenten opzoeken, en een boeker niet", async () => {
    const chat = require("../chat.js");
    const beheer = { naam: "Jesse", rol: "beheerder" };
    const namen = chat._intern.toolsVoor("beheerder").map(t => t.function.name);
    eis(namen.includes("maak_offerte") && namen.includes("zoek_documenten"), "tools aangeboden");
    eis(!chat._intern.toolsVoor("boeker").some(t => t.function.name === "zoek_klanten"), "boeker krijgt ze niet");
    const k = await chat._intern.voerToolUit("zoek_klanten", { zoek: "pc-klant" }, beheer);
    eis(k.klanten.length === 1, "klant gevonden");
    const d = await chat._intern.voerToolUit("klant_details", { naam_of_id: "Pc-klant" }, beheer);
    eis(d.documenten.length >= 1 && typeof d.openstaand === "number", "met documenten");
    const z = await chat._intern.voerToolUit("zoek_documenten", { soort: "factuur", status: "te_laat" }, beheer);
    eis(z.documenten.length >= 1, "te late facturen gevonden");
    const det = await chat._intern.voerToolUit("document_details", { nummer_of_id: z.documenten[0].nummer }, beheer);
    eis(Array.isArray(det.regels), "met regels");
    const b = await chat._intern.voerToolUit("zoek_klanten", { zoek: "" }, { naam: "Bram", rol: "boeker" });
    eis(b.fout, "boeker geweigerd");
  });

  /* ---------- Niet waarschuwen (hoeft niet op voorraad) ---------- */
  await test("niet waarschuwen: telt voorraad, verkoopt door tot 0 en retour geeft alleen terug wat eraf ging", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"NW-1", naam:"Kabel", aantal:3, min:5, geenVoorraad:true, verkoop:1 }))).artikel;
    eisGelijk([a.aantal, a.min], [3, 0]);
    const nu = async () => (await db.artikel(a.id)).aantal;
    await db.boek({ artikelId: a.id, type:"in", aantal: 1, door:"Jesse" });
    eisGelijk(await nu(), 4);
    const bon = await db.nieuweVerkoop({ regels:[{ artikelId:a.id, aantal:3 }, { artikelId:a.id, aantal:3 }],
                                         betaalwijze:"pin", door:"Jesse" });
    eisGelijk(await nu(), 0);
    await db.nieuweVerkoop({ regels:[{ artikelId:a.id, aantal:2 }], betaalwijze:"pin", door:"Jesse" });
    eisGelijk(await nu(), 0);
    await db.retourneerVerkoop((bon.verkoop || bon.bon).id, { door:"Jesse" });
    eisGelijk(await nu(), 4);
    eis(!(await db.bestellijst()).some(r => r.sku === "NW-1"), "niet op de bestellijst");
  });

  await test("factuur met 1,5 uur arbeid en voorraad afboeken lukt; gewone artikelen blijven hele stuks", async () => {
    const uur = (await db.nieuwArtikel(basis({ sku:"NW-2", naam:"Arbeid", geenVoorraad:true }))).artikel;
    const gewoon = (await db.nieuwArtikel(basis({ sku:"NW-3", naam:"Lijm", aantal:5 }))).artikel;
    const klant = await db.nieuwBedrijf({ naam:"Komma BV" });
    const maak = art => db.nieuwDocument({ soort:"factuur", bedrijfId: klant.id, voorraadAfboeken:true,
      regels:[{ artikelId: art.id, omschrijving: art.naam, aantal:1.5, prijs:10 }] });
    await db.maakDefinitief((await maak(uur)).id, "Jesse");
    await eisFout(async () => db.maakDefinitief((await maak(gewoon)).id, "Jesse"), "komma");
    eisGelijk((await db.artikel(gewoon.id)).aantal, 5);
  });

  const goed = await rapport("Nieuw in 1.2.0");
  await db.sluit();
  fs.rmSync(map, { recursive:true, force:true });
  return goed;
}

draai();
