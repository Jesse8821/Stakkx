"use strict";
/* Tests op offertes, facturen en creditnota's (db.js). */
process.removeAllListeners("warning");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, eis, eisGelijk, eisFout, rapport } = require("./hulp.js");
const db = require("../db.js");

const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-doc-"));
const basis = (v) => Object.assign({ sku:"A-1", naam:"Doos", aantal:0, min:0, eenheid:"stuks" }, v);

async function draai(){
  await db.open(path.join(map, "test.db"));

  const kabel = (await db.nieuwArtikel(basis({ sku:"SF-1", naam:"Kabel", aantal:10, verkoop:"5", btw:21 }), "Jesse")).artikel;
  const boek  = (await db.nieuwArtikel(basis({ sku:"SF-2", naam:"Handboek", aantal:3, verkoop:"20", btw:9 }), "Jesse")).artikel;
  const klant = await db.nieuwBedrijf({ naam:"Bouwbedrijf Jansen", adres:"Dorpsstraat 1, 6137 AA Sittard",
                                        email:"inkoop@jansen.nl", btwNummer:"NL001234567B01" });

  let offerte;
  await test("een offerte krijgt meteen een nummer en rekent de btw per tarief", async () => {
    offerte = await db.nieuwDocument({ soort:"offerte", bedrijfId: klant.id, datum:"2026-12-01", regels:[
      { artikelId: kabel.id, aantal: 4, prijs: 5, btw: 21 },
      { artikelId: boek.id,  aantal: 1, prijs: 20, btw: 9 },
      { omschrijving: "Montage", aantal: "1,5", eenheid: "uur", prijs: "45", btw: 21, korting: 10 }
    ]}, "Jesse");
    eis(/^O2026-0001$/.test(offerte.nr), "nummer O2026-0001, kreeg " + offerte.nr);
    eisGelijk(offerte.status, "concept");
    eisGelijk(offerte.vervaldatum, "2026-12-31", "30 dagen geldig");
    eisGelijk(offerte.regels[0].omschrijving, "Kabel", "omschrijving komt uit het artikel");
    eisGelijk(offerte.regels[2].regel, 60.75, "1,5 × 45 − 10%");
    eisGelijk(offerte.subtotaal, 100.75);
    // 21%: (20 + 60,75) = 80,75 → 16,96 · 9%: 20 → 1,80
    eisGelijk(offerte.btw, 18.76);
    eisGelijk(offerte.totaal, 119.51);
    eisGelijk(offerte.btwRegels.map(b => b.tarief), [9, 21]);
    eisGelijk(offerte.bedrijfNaam, "Bouwbedrijf Jansen", "klant als momentopname");
  });

  await test("een regel zonder omschrijving of met een gek aantal wordt geweigerd", async () => {
    await eisFout(() => db.nieuwDocument({ soort:"offerte", regels:[{ aantal:1, prijs:1 }] }), "omschrijving");
    await eisFout(() => db.nieuwDocument({ soort:"offerte", regels:[{ omschrijving:"x", aantal:0, prijs:1 }] }), "aantal");
    await eisFout(() => db.nieuwDocument({ soort:"offerte", regels:[{ omschrijving:"x", aantal:1, prijs:"abc" }] }), "prijs");
    await eisFout(() => db.nieuwDocument({ soort:"bon" }), "offerte of factuur");
  });

  await test("een offerte bewerken, op verzonden zetten en weer bewerken mag", async () => {
    const o2 = await db.wijzigDocument(offerte.id, { bedrijfId: klant.id, datum:"2026-12-01",
      referentie:"Project schuur", regels: offerte.regels.map(r => Object.assign({}, r)) });
    eisGelijk(o2.referentie, "Project schuur");
    const o3 = await db.markeerVerzonden(offerte.id);
    eisGelijk(o3.status, "verzonden");
    eis(o3.verzondenTijd, "verzendtijd staat erop");
  });

  let factuur;
  await test("offerte omzetten geeft een conceptfactuur zonder nummer met dezelfde regels", async () => {
    const r = await db.offerteNaarFactuur(offerte.id, { door:"Jesse" });
    factuur = r.factuur;
    eisGelijk(factuur.soort, "factuur");
    eisGelijk(factuur.nr, "", "concept heeft nog geen nummer");
    eisGelijk(factuur.regels.length, 3);
    eisGelijk(factuur.totaal, offerte.totaal);
    eis(factuur.voorraadAfboeken, "met artikelen staat afboeken standaard aan");
    eisGelijk(r.offerte.status, "geaccepteerd");
    eisGelijk(r.offerte.factuurId, factuur.id);
    await eisFout(() => db.offerteNaarFactuur(offerte.id, {}), "al een factuur");
    await eisFout(() => db.wijzigDocument(offerte.id, { regels: [] }), "ligt vast");
  });

  await test("definitief maken met te weinig voorraad doet niets", async () => {
    const regels = factuur.regels.map(r => Object.assign({}, r));
    regels[1].aantal = 5;   // er liggen maar 3 handboeken
    await db.wijzigDocument(factuur.id, Object.assign({}, factuur, { regels }));
    await eisFout(() => db.maakDefinitief(factuur.id, "Jesse"), "Handboek");
    eisGelijk((await db.artikel(kabel.id)).aantal, 10, "kabel niet half afgeboekt");
    eisGelijk((await db.document(factuur.id)).nr, "", "en er is geen nummer verbruikt");
  });

  await test("definitief maken geeft een nummer en boekt de voorraad af", async () => {
    const regels = factuur.regels.map(r => Object.assign({}, r));
    regels[1].aantal = 1;
    await db.wijzigDocument(factuur.id, Object.assign({}, factuur, { regels }));
    const r = await db.maakDefinitief(factuur.id, "Jesse");
    eisGelijk(r.document.nr, "F" + r.document.datum.slice(0,4) + "-0001");
    eisGelijk(r.document.status, "open");
    eis(r.document.afgeboekt, "afgeboekt");
    eisGelijk(r.mutaties.length, 2, "twee artikelen, montage is geen artikel");
    eisGelijk((await db.artikel(kabel.id)).aantal, 6);
    eisGelijk((await db.artikel(boek.id)).aantal, 2);
    eis(r.mutaties[0].notitie.includes(r.document.nr), "de mutatie noemt het factuurnummer");
    factuur = r.document;
  });

  await test("een definitieve factuur kan niet meer veranderen of weg", async () => {
    await eisFout(() => db.wijzigDocument(factuur.id, factuur), "creditnota");
    await eisFout(() => db.verwijderDocument(factuur.id), "administratie");
    await eisFout(() => db.maakDefinitief(factuur.id), "al definitief");
  });

  await test("betaald afvinken en weer terugzetten", async () => {
    eisGelijk((await db.documentTotalen()).openstaand, factuur.totaal);
    eisGelijk((await db.zetDocumentBetaald(factuur.id, true, "Jesse")).status, "betaald");
    eisGelijk((await db.documentTotalen()).openstaand, 0);
    eisGelijk((await db.zetDocumentBetaald(factuur.id, false)).status, "open");
    await eisFout(() => db.zetDocumentBetaald(offerte.id, true), "offerte");
  });

  await test("crediteren maakt een creditnota in de factuurreeks en boekt terug", async () => {
    const r = await db.crediteer(factuur.id, { door:"Jesse" });
    eisGelijk(r.creditnota.soort, "creditnota");
    eis(/^F\d{4}-0002$/.test(r.creditnota.nr), "volgend factuurnummer, kreeg " + r.creditnota.nr);
    eisGelijk(r.creditnota.totaal, -factuur.totaal);
    eisGelijk(r.factuur.status, "gecrediteerd");
    eisGelijk((await db.artikel(kabel.id)).aantal, 10, "kabel terug");
    eisGelijk((await db.artikel(boek.id)).aantal, 3, "handboek terug");
    await eisFout(() => db.crediteer(factuur.id, {}), "al gecrediteerd");
    await eisFout(() => db.verwijderDocument(r.creditnota.id), "administratie");
  });

  await test("een factuur zonder voorraad afboeken laat de voorraad met rust", async () => {
    const f = await db.nieuwDocument({ soort:"factuur", bedrijfId: klant.id, voorraadAfboeken:false,
      regels:[{ artikelId: kabel.id, aantal: 50, prijs: 5, btw: 21 }] }, "Jesse");
    const r = await db.maakDefinitief(f.id, "Jesse");
    eisGelijk(r.mutaties.length, 0);
    eisGelijk((await db.artikel(kabel.id)).aantal, 10);
    eis(!r.document.afgeboekt, "niet afgeboekt");
  });

  await test("een factuur zonder klant kan geen nummer krijgen", async () => {
    const f = await db.nieuwDocument({ soort:"factuur", regels:[{ omschrijving:"x", aantal:1, prijs:1 }] });
    await eisFout(() => db.maakDefinitief(f.id), "voor wie");
    eis(await db.verwijderDocument(f.id), "een concept mag weg");
  });

  await test("een conceptfactuur uit een offerte weggooien geeft de offerte weer vrij", async () => {
    const o = await db.nieuwDocument({ soort:"offerte", bedrijfId: klant.id, regels:[{ omschrijving:"Advies", aantal:1, prijs:100 }] });
    const r = await db.offerteNaarFactuur(o.id, {});
    eis(!r.factuur.voorraadAfboeken, "zonder artikelen staat afboeken uit");
    await db.verwijderDocument(r.factuur.id);
    eisGelijk((await db.document(o.id)).factuurId, null);
  });

  await test("een bedrijf met offertes of facturen kan niet weg", async () =>
    eisFout(() => db.verwijderBedrijf(klant.id), "offerte"));

  await test("het adres op een definitieve factuur verandert niet mee met het bedrijf", async () => {
    await db.wijzigBedrijf(klant.id, Object.assign({}, klant, { adres:"Nieuwe weg 9" }));
    eisGelijk((await db.document(factuur.id)).bedrijfAdres, "Dorpsstraat 1, 6137 AA Sittard");
  });

  await test("de te laat-markering volgt uit de vervaldatum", async () => {
    const f = await db.nieuwDocument({ soort:"factuur", bedrijfId: klant.id, datum:"2025-01-01", vervaldatum:"2025-01-15",
      regels:[{ omschrijving:"Oud werk", aantal:1, prijs:10 }] });
    const d = (await db.maakDefinitief(f.id)).document;
    eis(d.teLaat, "te laat");
    eis(/^F2025-0001$/.test(d.nr), "nummer volgt het jaar van de factuurdatum, kreeg " + d.nr);
    eis((await db.documentTotalen()).nTeLaat >= 1, "telt mee bij te laat");
  });

  await test("een verwijderd artikel laat de regel als tekstregel staan", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-9", naam:"Proefstuk" }))).artikel;
    const o = await db.nieuwDocument({ soort:"offerte", regels:[{ artikelId:a.id, aantal:1, prijs:1 }] });
    await db.verwijderArtikelen([a.id]);
    const na = await db.document(o.id);
    eisGelijk(na.regels[0].artikelId, null);
    eisGelijk(na.regels[0].omschrijving, "Proefstuk");
    await db.wijzigDocument(o.id, na);   // en bewerken lukt dan nog steeds
  });

  await test("back-up en terugzetten houden offertes en facturen en de nummering heel", async () => {
    const voor = await db.documenten({});
    const b = await db.backupJson({ metFotos:false });
    eisGelijk(b.documenten.length, voor.length);
    await db.importeerBackup(JSON.parse(JSON.stringify(b)));
    const na = await db.documenten({});
    eisGelijk(na.length, voor.length);
    eisGelijk(na.map(d => d.nr).sort(), voor.map(d => d.nr).sort());
    const f = await db.nieuwDocument({ soort:"factuur", bedrijfId: klant.id, regels:[{ omschrijving:"x", aantal:1, prijs:1 }] });
    const nr = (await db.maakDefinitief(f.id)).document.nr;
    eis(!voor.some(d => d.nr === nr), "nieuw nummer botst niet na terugzetten: " + nr);
  });

  await test("een oudere back-up zonder documenten laat ze staan", async () => {
    const n = (await db.documenten({})).length;
    const b = await db.backupJson({ metFotos:false });
    delete b.documenten;
    await db.importeerBackup(b);
    eisGelijk((await db.documenten({})).length, n);
  });

  await test("bewaarplicht: met definitieve facturen kan Alles wissen niet", async () => {
    eis((await db.definitieveDocumenten()).length > 0, "er zijn al definitieve facturen");
    const n = (await db.documenten({})).length;
    await eisFout(() => db.wis("alles"), "7 jaar bewaren");
    eisGelijk((await db.documenten({})).length, n, "alles staat er nog");
    await db.wis("historie");   // wat geen documenten raakt mag nog wel
  });

  await test("bewaarplicht: een back-up terugzetten kan alleen als elke definitieve factuur erin zit", async () => {
    const oud = await db.backupJson({ metFotos:false });
    const f = await db.nieuwDocument({ soort:"factuur", bedrijfId: klant.id, regels:[{ omschrijving:"Testdienst", aantal:1, prijs:25 }] });
    const def = (await db.maakDefinitief(f.id)).document;
    await eisFout(() => db.importeerBackup(JSON.parse(JSON.stringify(oud))), def.nr);
    eisGelijk((await db.document(f.id)).nr, def.nr, "de factuur staat er nog");

    const nieuw = await db.backupJson({ metFotos:false });
    const geknoeid = JSON.parse(JSON.stringify(nieuw));
    geknoeid.documenten.find(d => d.id === f.id).totaal = 1;
    await eisFout(() => db.importeerBackup(geknoeid), "7 jaar");
    const ander = JSON.parse(JSON.stringify(nieuw));
    ander.documenten.find(d => d.id === f.id).nr = "F1999-0001";
    await eisFout(() => db.importeerBackup(ander), "7 jaar");

    await db.importeerBackup(JSON.parse(JSON.stringify(nieuw)));   // compleet: mag
    eisGelijk((await db.document(f.id)).totaal, def.totaal);
    /* een concept mag wel ontbreken */
    const c = await db.nieuwDocument({ soort:"factuur", bedrijfId: klant.id, regels:[{ omschrijving:"Testconcept", aantal:1, prijs:5 }] });
    await db.importeerBackup(JSON.parse(JSON.stringify(nieuw)));
    eisGelijk(await db.document(c.id).catch(() => null), null, "het concept is weg, zoals de back-up zegt");
  });

  await test("instellingen voor facturen worden bewaard", async () => {
    const i = await db.inst();
    const w = await db.zetInst(Object.assign({}, i, { bedrijfIban:"nl91 abna 0417 1643 00", factuurTermijn: 30, factuurVoet:"Graag binnen 30 dagen." }));
    eisGelijk(w.bedrijfIban, "NL91 ABNA 0417 1643 00");
    eisGelijk(w.factuurTermijn, 30);
    const f = await db.nieuwDocument({ soort:"factuur", datum:"2026-12-01", regels:[] });
    eisGelijk(f.vervaldatum, "2026-12-31");
    const w2 = await db.zetInst(Object.assign({}, w, { factuurTermijn: 0 }));
    eisGelijk(w2.factuurTermijn, 0, "direct betalen (0 dagen) mag ook");
  });

  /* ---------------- Klanten: particulier of zakelijk ---------------- */

  let particulier;
  await test("een particuliere klant: naam, telefoon, e-mail en adres, geen KVK of btw", async () => {
    particulier = await db.nieuwBedrijf({ soort:"particulier", naam:"Test Klant", telefoon:"0600000000",
      email:"test@example.com", adres:"Teststraat 1, 0000 AA Teststad", kvkNummer:"123", btwNummer:"NL0" });
    eisGelijk(particulier.soort, "particulier");
    eisGelijk(particulier.kvkNummer, "", "een particulier heeft geen KVK-nummer");
    eisGelijk(particulier.btwNummer, "", "en geen btw-nummer");
    eisGelijk(klant.soort, "zakelijk", "zonder soort is een klant zakelijk, net als vroeger");
    const o = await db.nieuwDocument({ soort:"offerte", bedrijfId: particulier.id,
      regels:[{ omschrijving:"Windows opnieuw installeren", aantal:1, prijs:50 }] });
    eisGelijk(o.bedrijfSoort, "particulier", "soort staat als momentopname op het document");
    eisGelijk(o.bedrijfTelefoon, "0600000000", "telefoon ook");
  });

  await test("twee particulieren mogen dezelfde naam hebben, twee bedrijven niet", async () => {
    const tweede = await db.nieuwBedrijf({ soort:"particulier", naam:"Test Klant", telefoon:"0611111111" });
    eis(tweede.id !== particulier.id, "een tweede Test Klant");
    await eisFout(() => db.nieuwBedrijf({ soort:"zakelijk", naam:"Bouwbedrijf Jansen" }), "staat al");
    /* een particulier met de naam van een bedrijf is ook geen botsing */
    const p2 = await db.nieuwBedrijf({ soort:"particulier", naam:"Bouwbedrijf Jansen" });
    eisGelijk(p2.soort, "particulier");
    /* zakelijk maken van een dubbele naam lukt dan weer niet */
    await eisFout(() => db.wijzigBedrijf(p2.id, Object.assign({}, p2, { soort:"zakelijk" })), "staat al");
    /* bewerken zonder soort laat de soort staan */
    const p3 = await db.wijzigBedrijf(tweede.id, { naam:"Test Klant", telefoon:"0622222222" });
    eisGelijk(p3.soort, "particulier");
    await db.verwijderBedrijf(p2.id);
    await db.verwijderBedrijf(tweede.id);
  });

  /* ---------------- KOR, vaste regels en "inbegrepen" ---------------- */

  await test("KOR: een nieuw document krijgt 0% btw, een oud document verandert niet", async () => {
    const zonder = await db.nieuwDocument({ soort:"factuur", bedrijfId: particulier.id,
      regels:[{ omschrijving:"Reparatie", aantal:1, prijs:100, btw:21 }] });
    eisGelijk(zonder.kor, false);
    eisGelijk(zonder.totaal, 121, "zonder KOR gewoon 21% btw");
    await db.zetInst(Object.assign({}, await db.inst(), { btwKor: true }));
    const met = await db.nieuwDocument({ soort:"factuur", bedrijfId: particulier.id,
      regels:[{ omschrijving:"Reparatie", aantal:1, prijs:100, btw:21 }] });
    eisGelijk(met.kor, true, "KOR staat als momentopname op het document");
    eisGelijk(met.regels[0].btw, 0, "onder de KOR geen btw op de regel");
    eisGelijk(met.totaal, 100, "het bedrag is zonder btw");
    /* het oude concept bewerken houdt zijn eigen KOR (uit) */
    const zonder2 = await db.wijzigDocument(zonder.id, Object.assign({}, zonder, { bedrijfId: particulier.id }));
    eisGelijk(zonder2.kor, false);
    eisGelijk(zonder2.totaal, 121);
    const def = (await db.maakDefinitief(met.id, "Jesse")).document;
    /* KOR later weer uit: de definitieve factuur blijft KOR */
    await db.zetInst(Object.assign({}, await db.inst(), { btwKor: false }));
    eisGelijk((await db.document(def.id)).kor, true, "definitieve factuur blijft KOR");
    const credit = (await db.crediteer(def.id, { door:"Jesse" })).creditnota;
    eisGelijk(credit.kor, true, "de creditnota spiegelt de KOR van de factuur");
    eisGelijk(credit.totaal, -100);
    await db.verwijderDocument(zonder.id);
  });

  await test("vaste regels en soorten werk: standaard leeg, bewaard en gecontroleerd", async () => {
    eisGelijk(db.STD_INST.vasteRegels, [], "standaard geen vaste regels");
    eisGelijk(db.STD_INST.werksoorten, [], "standaard geen soorten werk");
    eisGelijk([db.STD_INST.pdfDelen, db.STD_INST.pcppPlakken], [true, false], "PDF delen aan, plakken uit");
    eisGelijk(db.STD_INST.btwKor, false, "KOR staat standaard uit");
    eis(!("rigFuncties" in db.STD_INST), "geen aparte RigRevival-schakelaar meer");
    const w = await db.zetInst(Object.assign({}, await db.inst(), {
      werksoorten: [{ id:"build", naam:"Build", budget:true }, { naam:"Reparatie aan huis" }, { id:"FOUT ID!", naam:"Dienst" }],
      vasteRegels: [
        { omschrijving:"Testlicentie", prijs:"100", btw:21, voor:"build" },
        { omschrijving:"Testdiagnose", prijs:"25,00", btw:21, voor:"dienst" },
        { omschrijving:"Testoptimalisatie", prijs:0, btw:21, voor:"bestaat-niet" },
        { omschrijving:"Testvoorrij", prijs:15, btw:21, voor:"beide" }
      ] }));
    eisGelijk(w.werksoorten, [{ id:"build", naam:"Build", budget:true }, { id:"reparatie-aan-huis", naam:"Reparatie aan huis", budget:false },
                              { id:"dienst", naam:"Dienst", budget:false }], "een id wordt gemaakt uit de naam");
    eisGelijk(w.vasteRegels.map(r => r.prijs), [100, 25, 0, 15]);
    eisGelijk(w.vasteRegels.map(r => r.voor), ["build", "dienst", "", ""], "onbekende soort en 'beide' worden: alle soorten");
    eisGelijk((await db.inst()).vasteRegels.length, 4, "bewaard");
    await eisFout(() => db.zetInst(Object.assign({}, w, { vasteRegels:[{ omschrijving:"", prijs:1 }] })), "omschrijving");
    await eisFout(() => db.zetInst(Object.assign({}, w, { vasteRegels:[{ omschrijving:"x", prijs:"abc" }] })), "getal");
    await eisFout(() => db.zetInst(Object.assign({}, w, { werksoorten:[{ naam:"Build" }, { naam:"build" }] })), "twee keer");
    await eisFout(() => db.zetInst(Object.assign({}, w, { werksoorten:[{ naam:"" }] })), "naam");
    /* andere instellingen opslaan zonder de lijsten laat ze staan */
    const zonderLijst = Object.assign({}, w); delete zonderLijst.vasteRegels; delete zonderLijst.werksoorten;
    const na = await db.zetInst(zonderLijst);
    eisGelijk([na.vasteRegels.length, na.werksoorten.length], [4, 3]);
    /* een soort weghalen: zijn vaste regels gelden weer voor alle soorten */
    const zonderBuild = await db.zetInst(Object.assign({}, na, { werksoorten: na.werksoorten.slice(1) }));
    eisGelijk(zonderBuild.vasteRegels[0].voor, "");
    /* de knoppen uitzetten */
    const uit = await db.zetInst(Object.assign({}, zonderBuild, { pdfDelen:false, pcppPlakken:true }));
    eisGelijk([uit.pdfDelen, uit.pcppPlakken], [false, true]);
  });

  await test("een instelling uit de tussenversie (RigRevival-functies aan) wordt Build en Dienst", async () => {
    const h = db.handle();
    const bewaar = h.prepare("SELECT waarde FROM meta WHERE sleutel = 'inst'").get().waarde;
    const oud = JSON.parse(bewaar);
    delete oud.werksoorten; delete oud.pdfDelen; delete oud.pcppPlakken;
    oud.rigFuncties = true;
    oud.vasteRegels = [{ omschrijving:"Testlicentie", prijs:100, btw:21, voor:"build" }, { omschrijving:"Testvoorrij", prijs:5, btw:21, voor:"beide" }];
    h.prepare("UPDATE meta SET waarde = ? WHERE sleutel = 'inst'").run(JSON.stringify(oud));
    const i = await db.inst();
    eisGelijk(i.werksoorten, [{ id:"build", naam:"Build", budget:true }, { id:"dienst", naam:"Dienst", budget:false }]);
    eisGelijk([i.pdfDelen, i.pcppPlakken, "rigFuncties" in i], [true, true, false]);
    eisGelijk(i.vasteRegels.map(r => r.voor), ["build", ""]);
    /* stond hij uit, dan geen soorten en geen plakvak */
    oud.rigFuncties = false;
    h.prepare("UPDATE meta SET waarde = ? WHERE sleutel = 'inst'").run(JSON.stringify(oud));
    const j = await db.inst();
    eisGelijk([j.werksoorten, j.pcppPlakken, j.pdfDelen], [[], false, true]);
    h.prepare("UPDATE meta SET waarde = ? WHERE sleutel = 'inst'").run(bewaar);
  });

  await test("een regel van €0 mag (komt op de offerte als 'inbegrepen')", async () => {
    const o = await db.nieuwDocument({ soort:"offerte", bedrijfId: particulier.id, regels:[
      { omschrijving:"Testonderdeel", aantal:1, prijs:"199,00", btw:21 },
      { omschrijving:"Testoptimalisatie", aantal:1, prijs:0, btw:21 }
    ] });
    eisGelijk(o.regels[1].prijs, 0);
    eisGelijk(o.regels[1].regel, 0);
    eisGelijk(o.subtotaal, 199);
  });

  await test("soort werk en budget worden bewaard; het budget is alleen voor intern gebruik", async () => {
    const o = await db.nieuwDocument({ soort:"offerte", bedrijfId: particulier.id, werksoort:"build", budget:"1.200",
      regels:[{ omschrijving:"Testonderdeel", aantal:1, prijs:1000, btw:21 }] });
    eisGelijk(o.werksoort, "build");
    eisGelijk(o.budget, 1.2, "1.200 met een punt is hier 1,2 (de editor stuurt 1200 of 1200,00)");
    const o2 = await db.wijzigDocument(o.id, Object.assign({}, o, { bedrijfId: particulier.id, budget:"1200,00" }));
    eisGelijk(o2.budget, 1200);
    const o3 = await db.wijzigDocument(o.id, Object.assign({}, o2, { bedrijfId: particulier.id, werksoort: undefined, budget: undefined }));
    eisGelijk([o3.werksoort, o3.budget], ["build", 1200], "zonder werksoort/budget in het verzoek blijft het staan");
    await eisFout(() => db.wijzigDocument(o.id, Object.assign({}, o3, { budget:"-5" })), "minstens");
    const d = await db.nieuwDocument({ soort:"offerte", werksoort:"dienst", regels:[] });
    eisGelijk([d.werksoort, d.budget], ["dienst", null]);
    const raar = await db.nieuwDocument({ soort:"offerte", werksoort:"<raar>", regels:[] });
    eisGelijk(raar.werksoort, "", "alleen een geldig id wordt bewaard");
    const eigen = await db.nieuwDocument({ soort:"offerte", werksoort:"reparatie-aan-huis", regels:[] });
    eisGelijk(eigen.werksoort, "reparatie-aan-huis", "een eigen soort mag");
    /* factuur uit de offerte neemt de soort werk mee */
    const f = (await db.offerteNaarFactuur(o.id, { door:"Jesse" })).factuur;
    eisGelijk(f.werksoort, "build");
  });

  await test("Opnieuw: een verlopen offerte wordt een nieuwe conceptofferte met nieuw nummer en datums", async () => {
    const oud = await db.nieuwDocument({ soort:"offerte", bedrijfId: particulier.id, datum:"2026-01-05",
      vervaldatum:"2026-01-08", werksoort:"build", budget: 900, referentie:"Testbuild",
      regels:[{ omschrijving:"Testonderdeel", aantal:2, prijs:"10,50", btw:21 }, { omschrijving:"Testoptimalisatie", aantal:1, prijs:0, btw:21 }] });
    eisGelijk(oud.verlopen, true, "de oude offerte is verlopen");
    const nieuw = await db.offerteOpnieuw(oud.id, "Jesse");
    eis(nieuw.id !== oud.id && nieuw.nr && nieuw.nr !== oud.nr, "nieuw nummer: " + nieuw.nr);
    eisGelijk(nieuw.status, "concept");
    const n = new Date(), dag = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, "0")}-${String(n.getDate()).padStart(2, "0")}`;
    eisGelijk(nieuw.datum, dag, "datum is vandaag");
    eis(nieuw.vervaldatum > nieuw.datum, "nieuwe geldigheid");
    eisGelijk(nieuw.verlopen, false);
    eisGelijk(nieuw.regels.map(r => [r.omschrijving, r.aantal, r.prijs]), [["Testonderdeel", 2, 10.5], ["Testoptimalisatie", 1, 0]]);
    eisGelijk([nieuw.bedrijfId, nieuw.werksoort, nieuw.budget, nieuw.referentie], [particulier.id, "build", 900, "Testbuild"]);
    eisGelijk(nieuw.totaal, oud.totaal);
    const oudNa = await db.document(oud.id);
    eisGelijk([oudNa.nr, oudNa.status], [oud.nr, oud.status], "de oude offerte blijft zoals hij was");
    await eisFout(() => db.offerteOpnieuw("bestaat-niet", "Jesse"), "bestaat niet");
  });

  await db.sluit();
  rapport("Offertes en facturen");
}

draai().catch(e => { console.error(e); process.exit(1); });
