"use strict";
/* Tests op de database zelf. */
process.removeAllListeners("warning");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, eis, eisGelijk, eisFout, rapport } = require("./hulp.js");
const db = require("../db.js");

const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-db-"));

const basis = (v) => Object.assign({ sku:"A-1", naam:"Doos", aantal:0, min:0, eenheid:"stuks" }, v);

/* Elke db-functie is nu async — een fout komt dus als een verworpen promise
   terug, niet als een synchrone throw. Deze hulpfunctie vangt hem op zodat de
   tests hieronder net zo leesbaar blijven als voorheen. */
async function foutMelding(fn){
  try{ await fn(); return ""; }catch(e){ return e.message; }
}

async function draai(){
  await db.open(path.join(map, "test.db"));

  await test("lege database heeft standaardinstellingen", async () => {
    const s = await db.state();
    eisGelijk(s.artikelen, []);
    eisGelijk(s.mutaties, []);
    eis(s.inst.bedrijf === "Stakkx", "standaard bedrijfsnaam");
    eis(s.versie >= 1, "versie begint bij 1");
  });

  let art;
  await test("artikel aanmaken met beginvoorraad logt een mutatie", async () => {
    const r = await db.nieuwArtikel(basis({ sku:"SF-1001", naam:"Kartonnen doos", aantal:10, min:5, inkoop:"0,85" }), "Jesse");
    art = r.artikel;
    eis(art.id, "krijgt een id");
    eis(art.aantal === 10, "aantal klopt");
    eis(art.inkoop === 0.85, "komma-bedrag wordt 0.85, kreeg " + art.inkoop);
    eis(r.mutatie && r.mutatie.type === "in" && r.mutatie.naar === 10, "beginvoorraad geboekt");
    eis((await db.mutatiesTotaal()) === 1, "één mutatie");
  });

  await test("dubbele SKU wordt geweigerd", async () =>
    eisFout(() => db.nieuwArtikel(basis({ sku:"sf-1001" })), "bestaat al"));

  await test("dubbele barcode wordt geweigerd", async () => {
    await db.nieuwArtikel(basis({ sku:"SF-1002", naam:"Tape", barcode:"123" }));
    return eisFout(() => db.nieuwArtikel(basis({ sku:"SF-1003", barcode:"123" })), "barcode");
  });

  await test("een artikel heeft een vrij notitieveld", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-1090", naam:"Krimpfolie",
      notitie:"Alleen per rol van 6 te bestellen.\nVervanger: SF-1091." }))).artikel;
    eis(a.notitie === "Alleen per rol van 6 te bestellen.\nVervanger: SF-1091.",
        "de notitie komt er ongeschonden uit, kreeg: " + JSON.stringify(a.notitie));
    const b = await db.wijzigArtikel(a.id, basis({ sku:"SF-1090", naam:"Krimpfolie", notitie:"" }));
    eisGelijk(b.notitie, "", "leeg maken mag ook");
    eis((await db.artikelen()).find(x => x.id === a.id).notitie === "", "en dat blijft zo in de lijst");
  });

  await test("een te lange notitie wordt geweigerd met de veldnaam erbij", async () => {
    const m = await foutMelding(() => db.nieuwArtikel(basis({ sku:"SF-1092", notitie:"x".repeat(2001) })));
    eis(/notitie/i.test(m), "de melding noemt het veld: " + m);
  });

  await test("een artikel kan een link hebben", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-1093", naam:"Met link",
      link:"https://www.voorbeeld.nl/product/1" }))).artikel;
    eisGelijk(a.link, "https://www.voorbeeld.nl/product/1", "de link komt er ongeschonden uit");
    const b = await db.wijzigArtikel(a.id, basis({ sku:"SF-1093", naam:"Met link", link:"www.leverancier.nl/x" }));
    eisGelijk(b.link, "https://www.leverancier.nl/x", "zonder https:// zetten we het er zelf voor");
    const c = await db.wijzigArtikel(a.id, basis({ sku:"SF-1093", naam:"Met link", link:"" }));
    eisGelijk(c.link, "", "leeg maken mag ook");
  });

  await test("een link die geen webadres is wordt geweigerd", async () => {
    const m = await foutMelding(() => db.nieuwArtikel(basis({ sku:"SF-1094", link:"javascript:alert(1)" })));
    eis(/link/i.test(m), "de melding noemt de link: " + m);
  });

  await test("lege prijs blijft leeg, geen 0", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-1004", naam:"Zonder prijs" }))).artikel;
    eisGelijk(a.inkoop, "");
    eisGelijk(a.verkoop, "");
  });

  await test("boeken telt op en af", async () => {
    await db.boek({ artikelId: art.id, type:"in", aantal:5, door:"Jesse" });
    eis((await db.artikel(art.id)).aantal === 15, "10 + 5 = 15");
    await db.boek({ artikelId: art.id, type:"uit", aantal:3, door:"Jesse" });
    eis((await db.artikel(art.id)).aantal === 12, "15 - 3 = 12");
    const r = await db.boek({ artikelId: art.id, type:"correctie", aantal:7, door:"Jesse" });
    eis((await db.artikel(art.id)).aantal === 7, "correctie zet op 7");
    eis(r.mutatie.aantal === 5, "correctie legt het verschil vast (12 -> 7)");
  });

  await test("meer uitboeken dan er ligt kan niet", async () =>
    eisFout(() => db.boek({ artikelId: art.id, type:"uit", aantal:999 }), "liggen maar"));

  await test("boeken op een verwijderd artikel geeft een nette fout", async () => {
    const weg = (await db.nieuwArtikel(basis({ sku:"SF-9999" }))).artikel;
    await db.verwijderArtikelen([weg.id]);
    return eisFout(() => db.boek({ artikelId: weg.id, type:"in", aantal:1 }), "bestaat niet meer");
  });

  await test("twee boekingen na elkaar gaan niet verloren", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-2000", aantal:100 }))).artikel;
    for(let i = 0; i < 50; i++) await db.boek({ artikelId: a.id, type:"uit", aantal:1, door:"A" });
    for(let i = 0; i < 20; i++) await db.boek({ artikelId: a.id, type:"in",  aantal:2, door:"B" });
    eis((await db.artikel(a.id)).aantal === 100 - 50 + 40, "100 - 50 + 40 = 90, kreeg " + (await db.artikel(a.id)).aantal);
  });

  await test("versienummer loopt op bij elke wijziging", async () => {
    const v = await db.versie();
    await db.boek({ artikelId: art.id, type:"in", aantal:1 });
    eis((await db.versie()) > v, "versie omhoog");
  });

  await test("mislukte actie verandert niets (transactie draait terug)", async () => {
    const voor = await db.state();
    try{ await db.nieuwArtikel(basis({ sku:"SF-1001", naam:"botsing" })); }catch(e){}
    const na = await db.state();
    eis(voor.artikelen.length === na.artikelen.length, "geen half aangemaakt artikel");
  });

  await test("foto's worden apart bewaard en het artikel houdt een adres", async () => {
    const kleinste = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
    const a = (await db.nieuwArtikel(basis({ sku:"SF-3000", foto: kleinste }))).artikel;
    eis(/^api\/foto\//.test(a.foto), "foto is een adres, geen data-url: " + a.foto);
    const f = await db.foto(a.id);
    eis(f && f.data.length > 20, "foto staat in de database");
    const b = await db.wijzigArtikel(a.id, basis({ sku:"SF-3000", foto: kleinste }));
    eis(b.foto !== a.foto, "nieuwe foto krijgt een nieuw versienummer");
    const c = await db.wijzigArtikel(a.id, basis({ sku:"SF-3000", foto: b.foto }));
    eisGelijk(c.foto, b.foto, "ongewijzigde foto blijft gelijk");
    const d = await db.wijzigArtikel(a.id, basis({ sku:"SF-3000", foto: "" }));
    eisGelijk(d.foto, "", "foto weggehaald");
    eis((await db.foto(a.id)) === null, "foto ook uit de database");
  });

  await test("een artikel met historie kan niet verwijderd worden", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-4000", aantal:3 }))).artikel;
    const m = await foutMelding(() => db.verwijderArtikelen([a.id]));
    eis(m.includes("kan daarom niet verwijderd worden"), "duidelijke melding, kreeg: " + m);
    eis((await db.artikel(a.id)) !== null, "het artikel staat er nog");
  });

  await test("een artikel zonder historie mag wel echt weg", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-4001", aantal:0 }))).artikel;
    eisGelijk((await db.mutatiesVanArtikel(a.id)).totaal, 0, "geen mutaties (beginvoorraad was 0)");
    eisGelijk(await db.verwijderArtikelen([a.id]), 1, "verwijderd");
    eisGelijk(await db.artikel(a.id), null, "artikel is weg");
  });

  await test("archiveren haalt het artikel uit beeld maar laat de historie staan", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-4002", aantal:5 }))).artikel;
    const voor = await db.mutatiesTotaal();
    await db.zetArchief([a.id], true);
    eis((await db.artikel(a.id)).gearchiveerd, "staat op gearchiveerd");
    eisGelijk(await db.mutatiesTotaal(), voor, "historie blijft compleet");
    eis((await foutMelding(() => db.boek({ artikelId:a.id, type:"in", aantal:1, door:"test" }))).includes("gearchiveerd"),
        "boeken op een gearchiveerd artikel wordt geweigerd");
    await db.zetArchief([a.id], false);
    eis(!(await db.artikel(a.id)).gearchiveerd, "weer actief");
    eis((await db.boek({ artikelId:a.id, type:"in", aantal:1, door:"test" })).artikel.aantal === 6, "en er kan weer op geboekt worden");
  });

  await test("een boeking terugdraaien maakt een tegenboeking", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-4100", aantal:100 }))).artikel;
    const b = await db.boek({ artikelId:a.id, type:"uit", aantal:30, door:"jesse" });
    eisGelijk(b.artikel.aantal, 70, "eerst 70");
    const t = await db.draaiTerug(b.mutatie.id, { door:"anke", notitie:"verkeerd gescand" });
    eisGelijk(t.artikel.aantal, 100, "voorraad staat weer op 100");
    eisGelijk(t.mutatie.type, "correctie", "de tegenboeking is een correctie");
    eis(t.mutatie.notitie.includes("Terugdraaiing van mutatie #" + b.mutatie.nr), "verwijst naar het nummer: " + t.mutatie.notitie);
    eis(t.mutatie.notitie.includes("verkeerd gescand"), "de reden staat erbij");
    eisGelijk(t.mutatie.terugdraaiingVan, b.mutatie.id, "verwijst naar de oorspronkelijke mutatie");
    eisGelijk(t.origineel.teruggedraaidDoor, t.mutatie.id, "en andersom");
    eis((await db.mutatie(b.mutatie.id)) !== null, "de oorspronkelijke regel blijft in de historie staan");
    eis((await foutMelding(() => db.draaiTerug(b.mutatie.id, { door:"anke" }))).includes("al teruggedraaid"),
        "een tweede keer terugdraaien wordt geweigerd");
    eis((await foutMelding(() => db.draaiTerug(t.mutatie.id, { door:"anke" }))).includes("niet nog eens"),
        "een terugdraaiing kun je niet terugdraaien");
  });

  await test("terugdraaien houdt rekening met wat er daarna geboekt is", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-4101", aantal:50 }))).artikel;
    const b = await db.boek({ artikelId:a.id, type:"in", aantal:10, door:"jesse" });   // 60
    await db.boek({ artikelId:a.id, type:"uit", aantal:20, door:"jesse" });            // 40
    const t = await db.draaiTerug(b.mutatie.id, { door:"jesse" });
    eisGelijk(t.artikel.aantal, 30, "de latere uitboeking blijft meetellen");
  });

  await test("terugdraaien dat de voorraad negatief zou maken wordt geweigerd", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-4102", aantal:0 }))).artikel;
    const b = await db.boek({ artikelId:a.id, type:"in", aantal:10, door:"jesse" });
    await db.boek({ artikelId:a.id, type:"uit", aantal:10, door:"jesse" });
    const m = await foutMelding(() => db.draaiTerug(b.mutatie.id, { door:"jesse" }));
    eis(m.includes("Terugdraaien kan niet"), "duidelijke melding, kreeg: " + m);
  });

  await test("mutaties krijgen oplopende nummers", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"SF-4200", aantal:1 }))).artikel;
    const b = await db.boek({ artikelId:a.id, type:"in", aantal:1, door:"jesse" });
    const c = await db.boek({ artikelId:a.id, type:"in", aantal:1, door:"jesse" });
    eis(c.mutatie.nr === b.mutatie.nr + 1, `${b.mutatie.nr} dan ${c.mutatie.nr}`);
  });

  await test("besteld-tag aan en uit", async () => {
    const a = await db.zetBesteld(art.id, true, { door:"Jesse", notitie:"bij leverancier" });
    eis(a.besteld && a.besteld.notitie === "bij leverancier", "tag staat aan");
    const b = await db.zetBesteld(art.id, false);
    eis(!b.besteld, "tag staat uit");
  });

  const namen = async () => (await db.gebruikers()).map(g => g.naam);

  await test("gebruikers toevoegen, hernoemen en verwijderen", async () => {
    await db.voegGebruikerToe("Jesse", "1234", "beheerder");
    await db.voegGebruikerToe("Anna", "5678");
    eisGelijk(await namen(), ["Anna","Jesse"], "alfabetisch");
    const r = await db.hernoemGebruiker("Jesse", "Jesse Walter");
    eis(r.aangepast > 0, "mutaties meegenomen: " + r.aangepast);
    eis((await namen()).includes("Jesse Walter"), "nieuwe naam staat er");
    await db.verwijderGebruiker("Anna");
    eis(!(await namen()).includes("Anna"), "Anna weg");
  });

  await test("naam met apostrof werkt", async () => {
    await db.voegGebruikerToe("O'Brien", "1111");
    eis((await namen()).includes("O'Brien"), "O'Brien toegevoegd");
    return eisFout(() => db.voegGebruikerToe("o'brien", "2222"), "staat al");
  });

  await test("een pincode wordt versleuteld bewaard en is te controleren", async () => {
    await db.voegGebruikerToe("Pino", "246810");
    const rij = await db.gebruiker("Pino");
    eis(!String(rij.pincode).includes("246810"), "de pincode staat niet leesbaar in de database");
    eis(db.pincodeKlopt("246810", rij.pincode), "de juiste pincode wordt herkend");
    eis(!db.pincodeKlopt("246811", rij.pincode), "een verkeerde pincode wordt geweigerd");
    eisGelijk(db.hashPincode("1234") === db.hashPincode("1234"), false,
      "twee keer dezelfde pincode levert een andere versleutelde tekst op (eigen zoutje)");
  });

  await test("inloggen, sessie en uitloggen", async () => {
    await db.voegGebruikerToe("Sanne", "4321");
    const s = await db.inloggen("Sanne", "4321");
    eisGelijk((await db.sessie(s.token)).naam, "Sanne", "sessie hoort bij Sanne");
    await db.uitloggen(s.token);
    eisGelijk(await db.sessie(s.token), null, "na uitloggen is de sleutel niets meer waard");
    eisGelijk(await db.sessie("verzonnen-sleutel"), null, "een verzonnen sleutel werkt niet");
  });

  await test("een verkeerde pincode wordt geweigerd", async () =>
    eisFout(() => db.inloggen("Sanne", "0000"), "klopt niet"));

  await test("een pincode moet 4 tot 6 cijfers hebben", async () => {
    await eisFout(() => db.voegGebruikerToe("Kort", "123"), "4 tot 6 cijfers");
    await eisFout(() => db.voegGebruikerToe("Lang", "1234567"), "4 tot 6 cijfers");
    await eisFout(() => db.voegGebruikerToe("Letters", "abcd"), "4 tot 6 cijfers");
  });

  await test("iemand zonder pincode kan inloggen met alleen zijn naam", async () => {
    await db.voegGebruikerToe("Nabij", "", "medewerker", true);
    const rij = await db.gebruiker("Nabij");
    eis(rij.zonder_pincode === 1, "staat aangevinkt in de database");
    const s = await db.inloggen("Nabij", "");
    eisGelijk(s.gebruiker.naam, "Nabij", "inloggen lukt zonder pincode");
    eis(s.gebruiker.zonderPincode, "de sessie laat dat ook zien");
    const s2 = await db.inloggen("Nabij", "wat-dan-ook");
    eisGelijk(s2.gebruiker.naam, "Nabij", "een meegestuurde pincode wordt genegeerd");
  });

  await test("een beheerder kan dit per collega aan- en uitzetten", async () => {
    await db.voegGebruikerToe("Wisselaar", "135790");
    await eisFout(() => db.inloggen("Wisselaar", ""), "klopt niet");

    await db.zetZonderPincode("Wisselaar", true);
    eis((await db.gebruiker("Wisselaar")).zonder_pincode === 1, "nu uit");
    eis((await db.inloggen("Wisselaar", "")).gebruiker.naam === "Wisselaar", "inloggen kan nu zonder pincode");

    const uit = await db.zetZonderPincode("Wisselaar", false);
    eis((await db.gebruiker("Wisselaar")).zonder_pincode === 0, "weer verplicht");
    eis(/^[0-9]{6}$/.test(uit.pincode), "er komt een verse tijdelijke pincode terug, kreeg: " + uit.pincode);
    eisGelijk((await db.inloggen("Wisselaar", uit.pincode)).gebruiker.naam, "Wisselaar",
      "de nieuwe pincode werkt meteen");
    return eisFout(() => db.inloggen("Wisselaar", ""), "klopt niet");
  });

  await test("de laatste beheerder blijft beheerder", async () => {
    await eisFout(() => db.zetRol("Jesse Walter", "medewerker"), "minstens één beheerder");
  });

  await test("eigen AI-assistent: nog niets ingesteld", async () => {
    await db.voegGebruikerToe("AiGebruiker", "246810");
    const a = await db.mijnAi("AiGebruiker");
    eis(a.eindpunt === "" && a.model === "" && a.heeftSleutel === false && a.sleutelEinde === "",
      "helemaal leeg voor een verse gebruiker");
    eis((await db.aiVoorGebruiker("AiGebruiker")) === null, "de interne opvraagfunctie geeft null zonder sleutel");
  });

  await test("eigen AI-assistent: opslaan en de sleutel komt nooit heel terug", async () => {
    const a = await db.zetMijnAi("AiGebruiker",
      { eindpunt: "https://api.openai.com/v1/", model: "gpt-4o-mini", sleutel: "sk-geheim-1234" });
    eis(a.eindpunt === "https://api.openai.com/v1", "de trailing slash gaat eraf");
    eis(a.model === "gpt-4o-mini", "het model komt terug");
    eis(a.heeftSleutel === true && a.sleutelEinde === "1234", "alleen de laatste tekens, niet de hele sleutel");
    eisGelijk(Object.keys(a).sort(), ["eindpunt", "heeftSleutel", "model", "sleutelEinde"], "geen 'sleutel'-veld in het antwoord");

    const intern = await db.aiVoorGebruiker("AiGebruiker");
    eis(intern.sleutel === "sk-geheim-1234", "intern is de echte sleutel wel op te vragen (voor de chat-route)");
  });

  await test("eigen AI-assistent: eindpunt/model bijwerken zonder de sleutel opnieuw in te typen", async () => {
    const a = await db.zetMijnAi("AiGebruiker", { eindpunt: "https://api.openai.com/v1", model: "gpt-4o", sleutel: "" });
    eis(a.model === "gpt-4o", "het model is bijgewerkt");
    eis(a.heeftSleutel === true && a.sleutelEinde === "1234", "de bestaande sleutel bleef staan");
  });

  await test("eigen AI-assistent: een ongeldig eindpunt wordt geweigerd", async () =>
    eisFout(() => db.zetMijnAi("AiGebruiker", { eindpunt: "niet-een-url", model: "x", sleutel: "" }),
      "geldig API-eindpunt"));

  await test("eigen AI-assistent: back-up en herstel nemen de sleutel bewust niet mee", async () => {
    const b = await db.backupJson({ metFotos:false });
    const g = b.gebruikers.find(x => x.naam === "AiGebruiker");
    eis(g && !("aiSleutel" in g) && !("ai_sleutel" in g), "de sleutel zit niet in de back-up");
  });

  await test("eigen AI-assistent: verwijderen", async () => {
    const a = await db.wisMijnAi("AiGebruiker");
    eis(a.eindpunt === "" && a.model === "" && a.heeftSleutel === false, "alles weer leeg");
  });

  await test("de bestellijst rekent uit wat dringend is", async () => {
    const l = await db.nieuweLeverancier({ naam:"Snelle Sjaak", levertijd: 3 });
    const traag = await db.nieuweLeverancier({ naam:"Trage Trui", levertijd: 60 });
    const a = (await db.nieuwArtikel(basis({ sku:"DR-1", naam:"Snel weg", aantal:100, min:200,
                                      leverancierId: l.id }), "test")).artikel;
    const b = (await db.nieuwArtikel(basis({ sku:"DR-2", naam:"Ook snel weg", aantal:100, min:200,
                                      leverancierId: traag.id }), "test")).artikel;
    /* twintig per dag eruit gedurende tien dagen; over 90 dagen gemeten is dat
       ruim twee per dag, dus met 100 op voorraad kom je een dag of 45 vooruit */
    const h = db.handle();
    await db.transactie(async () => {
      for(const art of [a, b]){
        let stand = 200;
        for(let d = 10; d >= 1; d--){
          h.prepare("INSERT INTO mutaties(id,nr,artikel_id,sku,naam,type,aantal,van,naar,door,notitie,tijd) " +
                    "VALUES(?,?,?,?,?,?,?,?,?,?,?,?)")
            .run("dr" + art.id + d, 9000 + d + (art.id === a.id ? 0 : 100), art.id, art.sku, art.naam,
                 "uit", 20, stand, stand - 20, "test", "",
                 new Date(Date.now() - d * 86400000).toISOString());
          stand -= 20;
        }
      }
    });
    const lijst = await db.bestellijst();
    const r1 = lijst.find(r => r.sku === "DR-1");
    const r2 = lijst.find(r => r.sku === "DR-2");
    eis(r1 && r2, "beide artikelen staan op de bestellijst");
    eis(r1.dagenVoorraad >= 30 && r1.dagenVoorraad <= 60, "ongeveer 45 dagen vooruit, kreeg " + r1.dagenVoorraad);
    eisGelijk(r1.dringend, false, "levertijd 3 dagen haal je makkelijk");
    eisGelijk(r2.dringend, true, "levertijd 60 dagen haal je niet");
    eis(lijst.indexOf(r2) < lijst.indexOf(r1), "het dringende artikel staat bovenaan");

    /* Het advies telt het tekort op bij wat er tijdens de levertijd nog weggaat
       (verbruik per dag x levertijd x 1,5). Beide artikelen hebben hetzelfde
       tekort van 100, dus het verschil komt puur van de levertijd. */
    eisGelijk(r1.tekort, 100, "tekort ten opzichte van het minimum");
    eis(r2.overbruggen > r1.overbruggen * 5,
        `een levertijd van 60 dagen vraagt veel meer dan die van 3 (${r1.overbruggen} vs ${r2.overbruggen})`);
    eisGelijk(r1.bestellen, r1.tekort + r1.overbruggen, "advies = tekort + wat er in de levertijd weggaat");
    eisGelijk(r2.bestellen, r2.tekort + r2.overbruggen, "en hetzelfde bij de trage leverancier");
    eis(r2.bestellen > r1.bestellen, "bij een langere levertijd bestel je meer");
  });

  await test("het besteladvies rondt af op hele verpakkingen", async () => {
    const l = await db.nieuweLeverancier({ naam:"Doosjes BV", levertijd: 7 });
    const a = (await db.nieuwArtikel(basis({ sku:"VP-1", naam:"Tape per doos", aantal:1, min:10,
                                      verpakking: 6, leverancierId: l.id }), "test")).artikel;
    const r = (await db.bestellijst()).find(x => x.sku === "VP-1");
    eis(r, "staat op de bestellijst");
    eisGelijk(r.verpakking, 6, "de verpakkingsgrootte gaat mee");
    eisGelijk(r.tekort, 9, "negen tekort");
    eisGelijk(r.bestellen, 12, "9 stuks tekort wordt 12: twee dozen van 6");
    eis(r.bestellen % 6 === 0, "altijd hele verpakkingen");
    await db.zetArchief(a.id, true);   // uit de bestellijst halen, de rest van de tests niet in de weg zitten
  });

  await test("instellingen bewaren en teruglezen", async () => {
    const i = await db.zetInst({ bedrijf:"Magazijn Jansen", thema:"licht", accent:"#ff00aa", skuPrefix:"MJ-", skuStart:500 });
    eisGelijk(i.bedrijf, "Magazijn Jansen");
    eisGelijk((await db.inst()).accent, "#ff00aa");
    eisGelijk((await db.zetInst({ accent:"paars" })).accent, "#3b9eff", "onzinnige kleur valt terug op standaard");
  });

  await test("volgende SKU slaat bestaande nummers over", async () => {
    await db.zetInst({ bedrijf:"X", skuPrefix:"ZZ-", skuStart:1 });
    const s1 = await db.volgendeSku();
    await db.nieuwArtikel(basis({ sku:s1, naam:"bezet" }));
    eis((await db.volgendeSku()) !== s1, "tweede voorstel is anders");
  });

  await test("CSV-rijen importeren: nieuw en bijwerken", async () => {
    const voor = (await db.artikelen()).length;
    const r = await db.importeerRijen([
      { sku:"CSV-1", naam:"Nieuw artikel", aantal:5, inkoop:"1,50" },
      { sku:"SF-1002", naam:"Tape bijgewerkt", aantal:99 }
    ]);
    eisGelijk(r, { nieuw:1, bij:1 });
    eis((await db.artikelen()).length === voor + 1, "één artikel erbij");
    const tape = (await db.artikelen()).find(a => a.sku === "SF-1002");
    eis(tape.naam === "Tape bijgewerkt" && tape.aantal === 99, "bijgewerkt");
  });

  await test("back-up maken en weer terugzetten geeft dezelfde gegevens", async () => {
    const back = await db.backupJson();
    const aantalVoor = back.artikelen.length;
    const mutVoor = back.mutaties.length;
    await db.wis("alles");
    eis((await db.artikelen()).length === 0, "leeg na wissen");
    const r = await db.importeerBackup(back);
    eis(r.artikelen === aantalVoor, `${aantalVoor} artikelen terug, kreeg ${r.artikelen}`);
    eis((await db.mutatiesTotaal()) === mutVoor, `${mutVoor} mutaties terug, kreeg ${await db.mutatiesTotaal()}`);
    eis((await db.inst()).bedrijf === back.inst.bedrijf, "instellingen terug");
  });

  await test("back-up van de oude losse versie (data-urls, gebruiker als tekst) werkt", async () => {
    const oud = {
      artikelen: [
        { id:"x1", sku:"OUD-1", naam:"Oud artikel", aantal:4, min:2, inkoop:1.25,
          foto:"data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==" },
        { id:"x2", sku:"OUD-1", naam:"Zelfde SKU", aantal:1 }
      ],
      mutaties: [{ id:"m1", artikelId:"x1", sku:"OUD-1", naam:"Oud artikel", type:"in",
                   aantal:4, van:0, naar:4, door:"Kees", notitie:"", tijd:new Date().toISOString() }],
      gebruiker: "Kees",
      volgnr: 3,
      inst: { bedrijf:"Oud BV" }
    };
    const r = await db.importeerBackup(oud);
    eis(r.artikelen === 2, "beide artikelen erin, ook de dubbele SKU");
    const skus = (await db.artikelen()).map(a => a.sku).sort();
    eisGelijk(skus, ["OUD-1","OUD-1-2"], "dubbele SKU krijgt een achtervoegsel");
    eis((await db.gebruikers()).some(g => g.naam === "Kees"), "gebruiker uit het oude veld overgenomen");
    eis((await db.tijdelijkePincodes())["Kees"], "Kees krijgt een tijdelijke pincode zodat hij kan inloggen");
    eis((await db.aantalBeheerders()) >= 1, "er is altijd een beheerder na het terugzetten van een back-up");
    eis((await db.artikelen()).find(a => a.sku === "OUD-1").foto !== "", "foto meegekomen");
  });

  await test("historie wissen laat de voorraad staan", async () => {
    const voor = (await db.artikelen()).length;
    await db.wis("historie");
    eis((await db.mutatiesTotaal()) === 0, "historie leeg");
    eis((await db.artikelen()).length === voor, "artikelen blijven");
  });

  await test("mutaties van één artikel opvragen", async () => {
    const a = (await db.nieuwArtikel(basis({ sku:"MUT-1", aantal:1 }))).artikel;
    await db.boek({ artikelId: a.id, type:"in", aantal:2 });
    await db.boek({ artikelId: a.id, type:"in", aantal:3 });
    const r = await db.mutatiesVanArtikel(a.id, 12);
    eis(r.totaal === 3, "drie mutaties, kreeg " + r.totaal);
    eis(r.mutaties[0].naar === 6, "nieuwste bovenaan");
  });

  /* ---------------- Taal per gebruiker ---------------- */

  await test("een nieuwe gebruiker heeft nog geen taal gekozen", async () => {
    await db.voegGebruikerToe("Taaltester", "1122", "medewerker");
    const g = (await db.gebruikers()).find(x => x.naam === "Taaltester");
    eis(g.taal === "nl", "zonder keuze geldt het Nederlands, kreeg " + g.taal);
    eis((await db.gebruiker("Taaltester")).taal === "", "in de database staat het veld nog leeg");
  });

  await test("de taal van een gebruiker wordt bewaard", async () => {
    eis((await db.zetEigenTaal("Taaltester", "en")) === "en", "en komt terug");
    eis((await db.gebruiker("Taaltester")).taal === "en", "en staat in de database");
    const g = (await db.gebruikers()).find(x => x.naam === "Taaltester");
    eis(g.taal === "en", "en komt in de lijst mee");
  });

  await test("een taal die we niet kennen valt terug op het Nederlands", async () => {
    eis((await db.zetEigenTaal("Taaltester", "klingon")) === "nl", "onbekende taal wordt nl");
    eis(db.taalVan("") === "nl" && db.taalVan(null) === "nl" && db.taalVan("EN") === "en",
        "taalVan() vangt leeg, niets en hoofdletters op");
    await db.zetEigenTaal("Taaltester", "en");
  });

  await test("de taal gaat mee in de back-up en komt er weer uit", async () => {
    const b = await db.backupJson({ metFotos:false });
    const g = b.gebruikers.find(x => x.naam === "Taaltester");
    eis(g && g.taal === "en", "de back-up kent de taal");
  });

  await test("de taal van een ander zetten kan alleen voor wie bestaat", async () => {
    let fout = null;
    try{ await db.zetEigenTaal("Bestaat Niet", "en"); }catch(e){ fout = e; }
    eis(fout && fout.code === 404, "onbekende naam geeft 404, kreeg " + (fout && fout.code));
  });

  /* ---------------- Kassa ---------------- */

  let kasA, kasB;
  await test("een verkoop boekt de voorraad af en schrijft een bon", async () => {
    kasA = (await db.nieuwArtikel(basis({ sku:"KAS-1", naam:"Koffie", aantal:10, verkoop:"12,95", btw:9, eenheid:"zak" }))).artikel;
    kasB = (await db.nieuwArtikel(basis({ sku:"KAS-2", naam:"Schroevendraaier", aantal:5, verkoop:"7,50", btw:21 }))).artikel;
    const r = await db.nieuweVerkoop({
      regels: [{ artikelId: kasA.id, aantal: 2 }, { artikelId: kasB.id, aantal: 1 }],
      betaalwijze: "contant", gegeven: 50, door: "Jesse"
    });
    const v = r.verkoop;
    eis(v.nr === 1, "de eerste bon krijgt nummer 1, kreeg " + v.nr);
    /* 2 x 12,95 = 25,90 excl + 9% = 28,23   |   7,50 excl + 21% = 9,08 */
    eis(v.totaal === 37.31, "totaal inclusief btw, kreeg " + v.totaal);
    eis(v.btw === 3.91, "btw-bedrag, kreeg " + v.btw);
    eis(v.subtotaal === 33.4, "subtotaal exclusief btw, kreeg " + v.subtotaal);
    eis(v.wisselgeld === 12.69, "wisselgeld, kreeg " + v.wisselgeld);
    eis((await db.artikel(kasA.id)).aantal === 8 && (await db.artikel(kasB.id)).aantal === 4, "voorraad is afgeboekt");
    eis(r.mutaties.length === 2 && r.mutaties.every(m => m.type === "uit" && /bon 1/.test(m.notitie)),
        "elke regel is ook een uitboeking met het bonnummer erbij");
  });

  await test("het halve-centje valt de goede kant op", async () => {
    /* 7,50 met 21% is 9,075. Met kommagetallen zou dat 9,07 worden; in centen
       gerekend is het 9,08 — en dat is wat de klant betaalt. */
    const r = await db.nieuweVerkoop({ regels:[{ artikelId: kasB.id, aantal: 1 }], betaalwijze:"pin", door:"Jesse" });
    eis(r.verkoop.totaal === 9.08, "9,075 wordt 9,08, kreeg " + r.verkoop.totaal);
  });

  await test("een korting schuift de btw evenredig mee", async () => {
    const r = await db.nieuweVerkoop({
      regels: [{ artikelId: kasB.id, aantal: 2 }],   // 15,00 excl + 3,15 btw = 18,15
      betaalwijze: "pin", korting: "1,15", door: "Jesse"
    });
    const v = r.verkoop;
    eis(v.korting === 1.15 && v.totaal === 17, "totaal na korting, kreeg " + v.totaal);
    eis(v.subtotaal + v.btw === v.totaal, "subtotaal plus btw is het totaal");
    eis(v.btw < 3.15, "over een korting draag je geen btw af, kreeg " + v.btw);
  });

  await test("meer verkopen dan er ligt kan niet", async () =>
    eisFout(() => db.nieuweVerkoop({ regels:[{ artikelId: kasA.id, aantal: 999 }], door:"Jesse" }),
            "liggen maar"));

  await test("twee regels van hetzelfde artikel tellen samen mee voor de voorraad", async () => {
    const voor = (await db.artikel(kasA.id)).aantal;
    const m = await foutMelding(() => db.nieuweVerkoop({
      regels:[{ artikelId: kasA.id, aantal: voor }, { artikelId: kasA.id, aantal: 1 }], door:"Jesse" }));
    eis(/liggen maar/.test(m), "de tweede regel telt mee bij de eerste: " + m);
    eis((await db.artikel(kasA.id)).aantal === voor, "en er is niets afgeboekt");
  });

  await test("zonder verkoopprijs gaat de bon niet door", async () => {
    const zonder = (await db.nieuwArtikel(basis({ sku:"KAS-9", naam:"Geen prijs", aantal:3 }))).artikel;
    const m = await foutMelding(() => db.nieuweVerkoop({ regels:[{ artikelId: zonder.id, aantal:1 }], door:"Jesse" }));
    eis(/verkoopprijs/.test(m), "de melding wijst naar de verkoopprijs: " + m);
    eis((await db.artikel(zonder.id)).aantal === 3, "en de voorraad blijft onaangeroerd");
  });

  await test("een lege bon en een gearchiveerd artikel worden geweigerd", async () => {
    eis(/niets op de bon/i.test(await foutMelding(() => db.nieuweVerkoop({ regels:[], door:"Jesse" }))), "lege bon");
    await db.zetArchief([kasB.id], true);
    eis(/gearchiveerd/i.test(await foutMelding(() =>
      db.nieuweVerkoop({ regels:[{ artikelId: kasB.id, aantal:1 }], door:"Jesse" }))), "gearchiveerd artikel");
    await db.zetArchief([kasB.id], false);
  });

  await test("een retour boekt de spullen terug en laat beide bonnen staan", async () => {
    const voor = (await db.artikel(kasA.id)).aantal;
    const bon = (await db.verkopen({})).find(v => v.nr === 1);
    const r = await db.retourneerVerkoop(bon.id, { door: "Jesse" });
    eis(r.verkoop.soort === "retour" && r.verkoop.retourVan === bon.id, "de retourbon wijst naar het origineel");
    eis(r.verkoop.totaal === -bon.totaal, "het bedrag is precies gespiegeld, kreeg " + r.verkoop.totaal);
    eis(r.origineel.geretourneerd === true, "het origineel staat als geretourneerd te boek");
    eis((await db.artikel(kasA.id)).aantal === voor + 2, "de voorraad is weer ingeboekt");
    eis((await db.verkoop(bon.id)) !== null, "de oorspronkelijke bon blijft bestaan");
  });

  await test("dezelfde bon twee keer retourneren kan niet", async () => {
    const bon = (await db.verkopen({})).find(v => v.nr === 1);
    return eisFout(() => db.retourneerVerkoop(bon.id, { door:"Jesse" }), "al geretourneerd");
  });

  await test("de dagtotalen tellen contant en pin apart", async () => {
    const t = await db.verkoopTotalen({});
    const lijst = await db.verkopen({});
    const som = lijst.reduce((s, v) => s + v.totaal, 0);
    eis(Math.abs(t.omzet - som) < 0.005, "de omzet is de som van de bonnen, kreeg " + t.omzet);
    eis(Math.abs(t.contant + t.pin - t.omzet) < 0.005, "contant plus pin is de omzet");
    eis(t.bonnen === lijst.length, "het aantal bonnen klopt");
    eis(t.retouren === 1, "de retourbon wordt apart geteld, kreeg " + t.retouren);
  });

  await test("een bon bewaart de prijs van dat moment", async () => {
    const bon = (await db.verkopen({})).find(v => v.nr === 1);
    const regel = bon.regels.find(r => r.sku === "KAS-1");
    await db.wijzigArtikel(kasA.id, basis({ sku:"KAS-1", naam:"Koffie", verkoop:"19,95", btw:9, eenheid:"zak" }));
    const opnieuw = (await db.verkoop(bon.id)).regels.find(r => r.sku === "KAS-1");
    eis(opnieuw.prijs === regel.prijs && regel.prijs === 12.95,
        "de bon houdt 12,95 aan, ook nu het artikel 19,95 kost: " + opnieuw.prijs);
  });

  await test("bonnen gaan mee in de back-up en komen er weer uit", async () => {
    const voor = await db.verkopen({});
    const b = await db.backupJson({ metFotos:false });
    eis(b.verkopen.length === voor.length, "de back-up bevat alle bonnen");
    const uit = await db.importeerBackup(b);
    eis(uit.verkopen === voor.length, "de import meldt hoeveel bonnen er terugkwamen");
    const na = await db.verkopen({});
    eisGelijk(na.map(v => [v.nr, v.totaal, v.soort]), voor.map(v => [v.nr, v.totaal, v.soort]),
              "dezelfde bonnen, dezelfde bedragen");
    eis(na[0].regels.length === voor[0].regels.length, "inclusief de bonregels");
  });

  await test("kassabonnen wissen laat de voorraad en de historie staan", async () => {
    const artikelen = (await db.artikelen()).length;
    const mutaties = await db.mutatiesTotaal();
    await db.wis("kassa");
    eis((await db.verkopen({})).length === 0, "de bonnen zijn weg");
    eis((await db.artikelen()).length === artikelen, "de artikelen staan er nog");
    eis((await db.mutatiesTotaal()) === mutaties, "de historie staat er nog");
    const kas1 = (await db.artikelen()).find(a => a.sku === "KAS-1");
    eis((await db.nieuweVerkoop({ regels:[{ artikelId: kas1.id, aantal:1 }],
                           door:"Jesse" })).verkoop.nr === 1, "de nummering begint weer bij 1");
  });

  /* ---------------- Bedrijven en zakelijke aankopen ---------------- */

  let bedrA;
  await test("een bedrijf aanmaken en bewerken", async () => {
    bedrA = await db.nieuwBedrijf({ naam:"Voorbeeld BV", email:"inkoop@voorbeeld.nl", kvkNummer:"12345678" });
    eis(bedrA.id, "krijgt een id");
    eis(bedrA.naam === "Voorbeeld BV" && bedrA.kvkNummer === "12345678", "velden komen terug");
    const gewijzigd = await db.wijzigBedrijf(bedrA.id, { naam:"Voorbeeld BV", btwNummer:"NL123456789B01" });
    eis(gewijzigd.btwNummer === "NL123456789B01", "btw-nummer is bijgewerkt");
  });

  await test("dubbele bedrijfsnaam wordt geweigerd", async () =>
    eisFout(() => db.nieuwBedrijf({ naam:"voorbeeld bv" }), "staat al"));

  await test("een bedrijf zonder naam kan niet", async () =>
    eisFout(() => db.nieuwBedrijf({ naam:"" }), "naam"));

  await test("op rekening kopen kan alleen met een bedrijf", async () => {
    const kas1 = (await db.artikelen()).find(a => a.sku === "KAS-1");
    return eisFout(() => db.nieuweVerkoop({
      regels:[{ artikelId: kas1.id, aantal:1 }],
      betaalwijze:"op_rekening", door:"Jesse"
    }), "op rekening");
  });

  let zakelijkeBon;
  await test("een zakelijke aankoop op rekening is nog niet betaald", async () => {
    const kasA2 = (await db.artikelen()).find(a => a.sku === "KAS-1");
    const r = await db.nieuweVerkoop({
      regels:[{ artikelId: kasA2.id, aantal: 1 }],
      betaalwijze:"op_rekening", bedrijfId: bedrA.id, door:"Jesse"
    });
    zakelijkeBon = r.verkoop;
    eis(zakelijkeBon.betaald === false, "nog niet betaald");
    eis(zakelijkeBon.gegeven === null && zakelijkeBon.wisselgeld === null, "geen contant bedrag bij op rekening");
    eis(zakelijkeBon.bedrijfNaam === "Voorbeeld BV", "de bedrijfsnaam staat op de bon");
    eis(zakelijkeBon.bedrijfBtw === "NL123456789B01", "en het btw-nummer van dat moment ook");
  });

  await test("die bon blijft kloppen ook als het bedrijf later verandert", async () => {
    await db.wijzigBedrijf(bedrA.id, { naam:"Voorbeeld BV", btwNummer:"NL999999999B01" });
    const opnieuw = await db.verkoop(zakelijkeBon.id);
    eis(opnieuw.bedrijfBtw === "NL123456789B01", "de bon houdt het oude btw-nummer aan: " + opnieuw.bedrijfBtw);
  });

  await test("een bedrijf met verkopen eraan kan niet verwijderd worden", async () =>
    eisFout(() => db.verwijderBedrijf(bedrA.id), "kan niet meer weg"));

  await test("een op-rekening-bon kan als betaald worden afgevinkt en weer terug", async () => {
    const betaald = await db.zetVerkoopBetaald(zakelijkeBon.id, true, "Jesse");
    eis(betaald.betaald === true && betaald.betaaldDoor === "Jesse", "staat nu als betaald");
    const terug = await db.zetVerkoopBetaald(zakelijkeBon.id, false);
    eis(terug.betaald === false && terug.betaaldTijd === null, "en weer terug naar openstaand");
  });

  await test("een gewone contante bon kan niet als 'op rekening' worden afgevinkt", async () => {
    const kas1 = (await db.artikelen()).find(a => a.sku === "KAS-1");
    const contant = (await db.nieuweVerkoop({
      regels:[{ artikelId: kas1.id, aantal:1 }],
      betaalwijze:"contant", door:"Jesse"
    })).verkoop;
    eis(contant.betaald === true, "een contante bon is meteen betaald");
    return eisFout(() => db.zetVerkoopBetaald(contant.id, false), "alleen een bon die op rekening ging");
  });

  await test("openstaand filtert los van de datum, en negeert wat al betaald is", async () => {
    await db.zetVerkoopBetaald(zakelijkeBon.id, false);
    const open = await db.verkopen({ openstaand: true });
    eis(open.length === 1 && open[0].id === zakelijkeBon.id, "precies de ene onbetaalde op-rekening-bon");
    await db.zetVerkoopBetaald(zakelijkeBon.id, true, "Jesse");
    eis((await db.verkopen({ openstaand: true })).length === 0, "en niets meer zodra hij betaald is");
  });

  await test("bedrijven en de zakelijke velden gaan mee in de back-up", async () => {
    await db.zetVerkoopBetaald(zakelijkeBon.id, false);
    const b = await db.backupJson({ metFotos:false });
    eis(b.bedrijven.some(x => x.id === bedrA.id), "het bedrijf staat in de back-up");
    const bon = b.verkopen.find(v => v.id === zakelijkeBon.id);
    eis(bon.bedrijfId === bedrA.id && bon.betaald === false, "de bon kent zijn bedrijf en betaalstatus");
    const uit = await db.importeerBackup(b);
    eis(uit.verkopen === b.verkopen.length, "en komt er bij het terugzetten weer helemaal in");
    const teruggezet = await db.verkoop(zakelijkeBon.id);
    eis(teruggezet.bedrijfNaam === "Voorbeeld BV" && teruggezet.betaald === false,
        "inclusief bedrijfsnaam en de openstaande status");
    await db.zetVerkoopBetaald(zakelijkeBon.id, true, "Jesse");
  });

  const goed = await rapport("Database");
  await db.sluit();
  fs.rmSync(map, { recursive:true, force:true });
  return goed;
}

draai();
