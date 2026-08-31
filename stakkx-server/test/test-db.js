"use strict";
/* Tests op de database zelf. */
process.removeAllListeners("warning");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { test, eis, eisGelijk, eisFout, rapport } = require("./hulp.js");
const db = require("../db.js");

const map = fs.mkdtempSync(path.join(os.tmpdir(), "sf-db-"));
db.open(path.join(map, "test.db"));

const basis = (v) => Object.assign({ sku:"A-1", naam:"Doos", aantal:0, min:0, eenheid:"stuks" }, v);

/* De database werkt zonder wachten, dus fouten vangen we hier direct op. Dat
   houdt de tests in volgorde: een test met await zou verderop pas afronden. */
function foutMelding(fn){
  try{ fn(); return ""; }catch(e){ return e.message; }
}

test("lege database heeft standaardinstellingen", () => {
  const s = db.state();
  eisGelijk(s.artikelen, []);
  eisGelijk(s.mutaties, []);
  eis(s.inst.bedrijf === "Stakkx", "standaard bedrijfsnaam");
  eis(s.versie >= 1, "versie begint bij 1");
});

let art;
test("artikel aanmaken met beginvoorraad logt een mutatie", () => {
  const r = db.nieuwArtikel(basis({ sku:"SF-1001", naam:"Kartonnen doos", aantal:10, min:5, inkoop:"0,85" }), "Jesse");
  art = r.artikel;
  eis(art.id, "krijgt een id");
  eis(art.aantal === 10, "aantal klopt");
  eis(art.inkoop === 0.85, "komma-bedrag wordt 0.85, kreeg " + art.inkoop);
  eis(r.mutatie && r.mutatie.type === "in" && r.mutatie.naar === 10, "beginvoorraad geboekt");
  eis(db.mutatiesTotaal() === 1, "één mutatie");
});

test("dubbele SKU wordt geweigerd", () =>
  eisFout(() => db.nieuwArtikel(basis({ sku:"sf-1001" })), "bestaat al"));

test("dubbele barcode wordt geweigerd", () => {
  db.nieuwArtikel(basis({ sku:"SF-1002", naam:"Tape", barcode:"123" }));
  return eisFout(() => db.nieuwArtikel(basis({ sku:"SF-1003", barcode:"123" })), "barcode");
});

test("een artikel heeft een vrij notitieveld", () => {
  const a = db.nieuwArtikel(basis({ sku:"SF-1090", naam:"Krimpfolie",
    notitie:"Alleen per rol van 6 te bestellen.\nVervanger: SF-1091." })).artikel;
  eis(a.notitie === "Alleen per rol van 6 te bestellen.\nVervanger: SF-1091.",
      "de notitie komt er ongeschonden uit, kreeg: " + JSON.stringify(a.notitie));
  const b = db.wijzigArtikel(a.id, basis({ sku:"SF-1090", naam:"Krimpfolie", notitie:"" }));
  eisGelijk(b.notitie, "", "leeg maken mag ook");
  eis(db.artikelen().find(x => x.id === a.id).notitie === "", "en dat blijft zo in de lijst");
});

test("een te lange notitie wordt geweigerd met de veldnaam erbij", () => {
  const m = foutMelding(() => db.nieuwArtikel(basis({ sku:"SF-1092", notitie:"x".repeat(2001) })));
  eis(/notitie/i.test(m), "de melding noemt het veld: " + m);
});

test("lege prijs blijft leeg, geen 0", () => {
  const a = db.nieuwArtikel(basis({ sku:"SF-1004", naam:"Zonder prijs" })).artikel;
  eisGelijk(a.inkoop, "");
  eisGelijk(a.verkoop, "");
});

test("boeken telt op en af", () => {
  db.boek({ artikelId: art.id, type:"in", aantal:5, door:"Jesse" });
  eis(db.artikel(art.id).aantal === 15, "10 + 5 = 15");
  db.boek({ artikelId: art.id, type:"uit", aantal:3, door:"Jesse" });
  eis(db.artikel(art.id).aantal === 12, "15 - 3 = 12");
  const r = db.boek({ artikelId: art.id, type:"correctie", aantal:7, door:"Jesse" });
  eis(db.artikel(art.id).aantal === 7, "correctie zet op 7");
  eis(r.mutatie.aantal === 5, "correctie legt het verschil vast (12 -> 7)");
});

test("meer uitboeken dan er ligt kan niet", () =>
  eisFout(() => db.boek({ artikelId: art.id, type:"uit", aantal:999 }), "liggen maar"));

test("boeken op een verwijderd artikel geeft een nette fout", () => {
  const weg = db.nieuwArtikel(basis({ sku:"SF-9999" })).artikel;
  db.verwijderArtikelen([weg.id]);
  return eisFout(() => db.boek({ artikelId: weg.id, type:"in", aantal:1 }), "bestaat niet meer");
});

test("twee boekingen na elkaar gaan niet verloren", () => {
  const a = db.nieuwArtikel(basis({ sku:"SF-2000", aantal:100 })).artikel;
  for(let i = 0; i < 50; i++) db.boek({ artikelId: a.id, type:"uit", aantal:1, door:"A" });
  for(let i = 0; i < 20; i++) db.boek({ artikelId: a.id, type:"in",  aantal:2, door:"B" });
  eis(db.artikel(a.id).aantal === 100 - 50 + 40, "100 - 50 + 40 = 90, kreeg " + db.artikel(a.id).aantal);
});

test("versienummer loopt op bij elke wijziging", () => {
  const v = db.versie();
  db.boek({ artikelId: art.id, type:"in", aantal:1 });
  eis(db.versie() > v, "versie omhoog");
});

test("mislukte actie verandert niets (transactie draait terug)", () => {
  const voor = db.state();
  try{ db.nieuwArtikel(basis({ sku:"SF-1001", naam:"botsing" })); }catch(e){}
  const na = db.state();
  eis(voor.artikelen.length === na.artikelen.length, "geen half aangemaakt artikel");
});

test("foto's worden apart bewaard en het artikel houdt een adres", () => {
  const kleinste = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
  const a = db.nieuwArtikel(basis({ sku:"SF-3000", foto: kleinste })).artikel;
  eis(/^api\/foto\//.test(a.foto), "foto is een adres, geen data-url: " + a.foto);
  const f = db.foto(a.id);
  eis(f && f.data.length > 20, "foto staat in de database");
  const b = db.wijzigArtikel(a.id, basis({ sku:"SF-3000", foto: kleinste }));
  eis(b.foto !== a.foto, "nieuwe foto krijgt een nieuw versienummer");
  const c = db.wijzigArtikel(a.id, basis({ sku:"SF-3000", foto: b.foto }));
  eisGelijk(c.foto, b.foto, "ongewijzigde foto blijft gelijk");
  const d = db.wijzigArtikel(a.id, basis({ sku:"SF-3000", foto: "" }));
  eisGelijk(d.foto, "", "foto weggehaald");
  eis(db.foto(a.id) === null, "foto ook uit de database");
});

test("een artikel met historie kan niet verwijderd worden", () => {
  const a = db.nieuwArtikel(basis({ sku:"SF-4000", aantal:3 })).artikel;
  const m = foutMelding(() => db.verwijderArtikelen([a.id]));
  eis(m.includes("kan daarom niet verwijderd worden"), "duidelijke melding, kreeg: " + m);
  eis(db.artikel(a.id) !== null, "het artikel staat er nog");
});

test("een artikel zonder historie mag wel echt weg", () => {
  const a = db.nieuwArtikel(basis({ sku:"SF-4001", aantal:0 })).artikel;
  eisGelijk(db.mutatiesVanArtikel(a.id).totaal, 0, "geen mutaties (beginvoorraad was 0)");
  eisGelijk(db.verwijderArtikelen([a.id]), 1, "verwijderd");
  eisGelijk(db.artikel(a.id), null, "artikel is weg");
});

test("archiveren haalt het artikel uit beeld maar laat de historie staan", () => {
  const a = db.nieuwArtikel(basis({ sku:"SF-4002", aantal:5 })).artikel;
  const voor = db.mutatiesTotaal();
  db.zetArchief([a.id], true);
  eis(db.artikel(a.id).gearchiveerd, "staat op gearchiveerd");
  eisGelijk(db.mutatiesTotaal(), voor, "historie blijft compleet");
  eis(foutMelding(() => db.boek({ artikelId:a.id, type:"in", aantal:1, door:"test" })).includes("gearchiveerd"),
      "boeken op een gearchiveerd artikel wordt geweigerd");
  db.zetArchief([a.id], false);
  eis(!db.artikel(a.id).gearchiveerd, "weer actief");
  eis(db.boek({ artikelId:a.id, type:"in", aantal:1, door:"test" }).artikel.aantal === 6, "en er kan weer op geboekt worden");
});

test("een boeking terugdraaien maakt een tegenboeking", () => {
  const a = db.nieuwArtikel(basis({ sku:"SF-4100", aantal:100 })).artikel;
  const b = db.boek({ artikelId:a.id, type:"uit", aantal:30, door:"jesse" });
  eisGelijk(b.artikel.aantal, 70, "eerst 70");
  const t = db.draaiTerug(b.mutatie.id, { door:"anke", notitie:"verkeerd gescand" });
  eisGelijk(t.artikel.aantal, 100, "voorraad staat weer op 100");
  eisGelijk(t.mutatie.type, "correctie", "de tegenboeking is een correctie");
  eis(t.mutatie.notitie.includes("Terugdraaiing van mutatie #" + b.mutatie.nr), "verwijst naar het nummer: " + t.mutatie.notitie);
  eis(t.mutatie.notitie.includes("verkeerd gescand"), "de reden staat erbij");
  eisGelijk(t.mutatie.terugdraaiingVan, b.mutatie.id, "verwijst naar de oorspronkelijke mutatie");
  eisGelijk(t.origineel.teruggedraaidDoor, t.mutatie.id, "en andersom");
  eis(db.mutatie(b.mutatie.id) !== null, "de oorspronkelijke regel blijft in de historie staan");
  eis(foutMelding(() => db.draaiTerug(b.mutatie.id, { door:"anke" })).includes("al teruggedraaid"),
      "een tweede keer terugdraaien wordt geweigerd");
  eis(foutMelding(() => db.draaiTerug(t.mutatie.id, { door:"anke" })).includes("niet nog eens"),
      "een terugdraaiing kun je niet terugdraaien");
});

test("terugdraaien houdt rekening met wat er daarna geboekt is", () => {
  const a = db.nieuwArtikel(basis({ sku:"SF-4101", aantal:50 })).artikel;
  const b = db.boek({ artikelId:a.id, type:"in", aantal:10, door:"jesse" });   // 60
  db.boek({ artikelId:a.id, type:"uit", aantal:20, door:"jesse" });            // 40
  const t = db.draaiTerug(b.mutatie.id, { door:"jesse" });
  eisGelijk(t.artikel.aantal, 30, "de latere uitboeking blijft meetellen");
});

test("terugdraaien dat de voorraad negatief zou maken wordt geweigerd", () => {
  const a = db.nieuwArtikel(basis({ sku:"SF-4102", aantal:0 })).artikel;
  const b = db.boek({ artikelId:a.id, type:"in", aantal:10, door:"jesse" });
  db.boek({ artikelId:a.id, type:"uit", aantal:10, door:"jesse" });
  const m = foutMelding(() => db.draaiTerug(b.mutatie.id, { door:"jesse" }));
  eis(m.includes("Terugdraaien kan niet"), "duidelijke melding, kreeg: " + m);
});

test("mutaties krijgen oplopende nummers", () => {
  const a = db.nieuwArtikel(basis({ sku:"SF-4200", aantal:1 })).artikel;
  const b = db.boek({ artikelId:a.id, type:"in", aantal:1, door:"jesse" });
  const c = db.boek({ artikelId:a.id, type:"in", aantal:1, door:"jesse" });
  eis(c.mutatie.nr === b.mutatie.nr + 1, `${b.mutatie.nr} dan ${c.mutatie.nr}`);
});

test("besteld-tag aan en uit", () => {
  const a = db.zetBesteld(art.id, true, { door:"Jesse", notitie:"bij leverancier" });
  eis(a.besteld && a.besteld.notitie === "bij leverancier", "tag staat aan");
  const b = db.zetBesteld(art.id, false);
  eis(!b.besteld, "tag staat uit");
});

const namen = () => db.gebruikers().map(g => g.naam);

test("gebruikers toevoegen, hernoemen en verwijderen", () => {
  db.voegGebruikerToe("Jesse", "1234", "beheerder");
  db.voegGebruikerToe("Anna", "5678");
  eisGelijk(namen(), ["Anna","Jesse"], "alfabetisch");
  const r = db.hernoemGebruiker("Jesse", "Jesse Walter");
  eis(r.aangepast > 0, "mutaties meegenomen: " + r.aangepast);
  eis(namen().includes("Jesse Walter"), "nieuwe naam staat er");
  db.verwijderGebruiker("Anna");
  eis(!namen().includes("Anna"), "Anna weg");
});

test("naam met apostrof werkt", () => {
  db.voegGebruikerToe("O'Brien", "1111");
  eis(namen().includes("O'Brien"), "O'Brien toegevoegd");
  return eisFout(() => db.voegGebruikerToe("o'brien", "2222"), "staat al");
});

test("een pincode wordt versleuteld bewaard en is te controleren", () => {
  db.voegGebruikerToe("Pino", "246810");
  const rij = db.gebruiker("Pino");
  eis(!String(rij.pincode).includes("246810"), "de pincode staat niet leesbaar in de database");
  eis(db.pincodeKlopt("246810", rij.pincode), "de juiste pincode wordt herkend");
  eis(!db.pincodeKlopt("246811", rij.pincode), "een verkeerde pincode wordt geweigerd");
  eisGelijk(db.hashPincode("1234") === db.hashPincode("1234"), false,
    "twee keer dezelfde pincode levert een andere versleutelde tekst op (eigen zoutje)");
});

test("inloggen, sessie en uitloggen", () => {
  db.voegGebruikerToe("Sanne", "4321");
  const s = db.inloggen("Sanne", "4321");
  eisGelijk(db.sessie(s.token).naam, "Sanne", "sessie hoort bij Sanne");
  db.uitloggen(s.token);
  eisGelijk(db.sessie(s.token), null, "na uitloggen is de sleutel niets meer waard");
  eisGelijk(db.sessie("verzonnen-sleutel"), null, "een verzonnen sleutel werkt niet");
});

test("een verkeerde pincode wordt geweigerd", () =>
  eisFout(() => db.inloggen("Sanne", "0000"), "klopt niet"));

test("een pincode moet 4 tot 6 cijfers hebben", async () => {
  await eisFout(() => db.voegGebruikerToe("Kort", "123"), "4 tot 6 cijfers");
  await eisFout(() => db.voegGebruikerToe("Lang", "1234567"), "4 tot 6 cijfers");
  await eisFout(() => db.voegGebruikerToe("Letters", "abcd"), "4 tot 6 cijfers");
});

test("iemand zonder pincode kan inloggen met alleen zijn naam", () => {
  db.voegGebruikerToe("Nabij", "", "medewerker", true);
  const rij = db.gebruiker("Nabij");
  eis(rij.zonder_pincode === 1, "staat aangevinkt in de database");
  const s = db.inloggen("Nabij", "");
  eisGelijk(s.gebruiker.naam, "Nabij", "inloggen lukt zonder pincode");
  eis(s.gebruiker.zonderPincode, "de sessie laat dat ook zien");
  const s2 = db.inloggen("Nabij", "wat-dan-ook");
  eisGelijk(s2.gebruiker.naam, "Nabij", "een meegestuurde pincode wordt genegeerd");
});

test("een beheerder kan dit per collega aan- en uitzetten", () => {
  db.voegGebruikerToe("Wisselaar", "135790");
  eisFout(() => db.inloggen("Wisselaar", ""), "klopt niet");

  db.zetZonderPincode("Wisselaar", true);
  eis(db.gebruiker("Wisselaar").zonder_pincode === 1, "nu uit");
  eis(db.inloggen("Wisselaar", "").gebruiker.naam === "Wisselaar", "inloggen kan nu zonder pincode");

  const uit = db.zetZonderPincode("Wisselaar", false);
  eis(db.gebruiker("Wisselaar").zonder_pincode === 0, "weer verplicht");
  eis(/^[0-9]{6}$/.test(uit.pincode), "er komt een verse tijdelijke pincode terug, kreeg: " + uit.pincode);
  eisGelijk(db.inloggen("Wisselaar", uit.pincode).gebruiker.naam, "Wisselaar",
    "de nieuwe pincode werkt meteen");
  return eisFout(() => db.inloggen("Wisselaar", ""), "klopt niet");
});

test("de laatste beheerder blijft beheerder", async () => {
  await eisFout(() => db.zetRol("Jesse Walter", "medewerker"), "minstens één beheerder");
});

test("de bestellijst rekent uit wat dringend is", () => {
  const l = db.nieuweLeverancier({ naam:"Snelle Sjaak", levertijd: 3 });
  const traag = db.nieuweLeverancier({ naam:"Trage Trui", levertijd: 60 });
  const a = db.nieuwArtikel(basis({ sku:"DR-1", naam:"Snel weg", aantal:100, min:200,
                                    leverancierId: l.id }), "test").artikel;
  const b = db.nieuwArtikel(basis({ sku:"DR-2", naam:"Ook snel weg", aantal:100, min:200,
                                    leverancierId: traag.id }), "test").artikel;
  /* twintig per dag eruit gedurende tien dagen; over 90 dagen gemeten is dat
     ruim twee per dag, dus met 100 op voorraad kom je een dag of 45 vooruit */
  const h = db.handle();
  db.transactie(() => {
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
  const lijst = db.bestellijst();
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

test("het besteladvies rondt af op hele verpakkingen", () => {
  const l = db.nieuweLeverancier({ naam:"Doosjes BV", levertijd: 7 });
  const a = db.nieuwArtikel(basis({ sku:"VP-1", naam:"Tape per doos", aantal:1, min:10,
                                    verpakking: 6, leverancierId: l.id }), "test").artikel;
  const r = db.bestellijst().find(x => x.sku === "VP-1");
  eis(r, "staat op de bestellijst");
  eisGelijk(r.verpakking, 6, "de verpakkingsgrootte gaat mee");
  eisGelijk(r.tekort, 9, "negen tekort");
  eisGelijk(r.bestellen, 12, "9 stuks tekort wordt 12: twee dozen van 6");
  eis(r.bestellen % 6 === 0, "altijd hele verpakkingen");
  db.zetArchief(a.id, true);   // uit de bestellijst halen, de rest van de tests niet in de weg zitten
});

test("instellingen bewaren en teruglezen", () => {
  const i = db.zetInst({ bedrijf:"Magazijn Jansen", thema:"licht", accent:"#ff00aa", skuPrefix:"MJ-", skuStart:500 });
  eisGelijk(i.bedrijf, "Magazijn Jansen");
  eisGelijk(db.inst().accent, "#ff00aa");
  eisGelijk(db.zetInst({ accent:"paars" }).accent, "#3b9eff", "onzinnige kleur valt terug op standaard");
});

test("volgende SKU slaat bestaande nummers over", () => {
  db.zetInst({ bedrijf:"X", skuPrefix:"ZZ-", skuStart:1 });
  const s1 = db.volgendeSku();
  db.nieuwArtikel(basis({ sku:s1, naam:"bezet" }));
  eis(db.volgendeSku() !== s1, "tweede voorstel is anders");
});

test("CSV-rijen importeren: nieuw en bijwerken", () => {
  const voor = db.artikelen().length;
  const r = db.importeerRijen([
    { sku:"CSV-1", naam:"Nieuw artikel", aantal:5, inkoop:"1,50" },
    { sku:"SF-1002", naam:"Tape bijgewerkt", aantal:99 }
  ]);
  eisGelijk(r, { nieuw:1, bij:1 });
  eis(db.artikelen().length === voor + 1, "één artikel erbij");
  const tape = db.artikelen().find(a => a.sku === "SF-1002");
  eis(tape.naam === "Tape bijgewerkt" && tape.aantal === 99, "bijgewerkt");
});

test("back-up maken en weer terugzetten geeft dezelfde gegevens", () => {
  const back = db.backupJson();
  const aantalVoor = back.artikelen.length;
  const mutVoor = back.mutaties.length;
  db.wis("alles");
  eis(db.artikelen().length === 0, "leeg na wissen");
  const r = db.importeerBackup(back);
  eis(r.artikelen === aantalVoor, `${aantalVoor} artikelen terug, kreeg ${r.artikelen}`);
  eis(db.mutatiesTotaal() === mutVoor, `${mutVoor} mutaties terug, kreeg ${db.mutatiesTotaal()}`);
  eis(db.inst().bedrijf === back.inst.bedrijf, "instellingen terug");
});

test("back-up van de oude losse versie (data-urls, gebruiker als tekst) werkt", () => {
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
  const r = db.importeerBackup(oud);
  eis(r.artikelen === 2, "beide artikelen erin, ook de dubbele SKU");
  const skus = db.artikelen().map(a => a.sku).sort();
  eisGelijk(skus, ["OUD-1","OUD-1-2"], "dubbele SKU krijgt een achtervoegsel");
  eis(db.gebruikers().some(g => g.naam === "Kees"), "gebruiker uit het oude veld overgenomen");
  eis(db.tijdelijkePincodes()["Kees"], "Kees krijgt een tijdelijke pincode zodat hij kan inloggen");
  eis(db.aantalBeheerders() >= 1, "er is altijd een beheerder na het terugzetten van een back-up");
  eis(db.artikelen().find(a => a.sku === "OUD-1").foto !== "", "foto meegekomen");
});

test("historie wissen laat de voorraad staan", () => {
  const voor = db.artikelen().length;
  db.wis("historie");
  eis(db.mutatiesTotaal() === 0, "historie leeg");
  eis(db.artikelen().length === voor, "artikelen blijven");
});

test("mutaties van één artikel opvragen", () => {
  const a = db.nieuwArtikel(basis({ sku:"MUT-1", aantal:1 })).artikel;
  db.boek({ artikelId: a.id, type:"in", aantal:2 });
  db.boek({ artikelId: a.id, type:"in", aantal:3 });
  const r = db.mutatiesVanArtikel(a.id, 12);
  eis(r.totaal === 3, "drie mutaties, kreeg " + r.totaal);
  eis(r.mutaties[0].naar === 6, "nieuwste bovenaan");
});

/* ---------------- Taal per gebruiker ---------------- */

test("een nieuwe gebruiker heeft nog geen taal gekozen", () => {
  db.voegGebruikerToe("Taaltester", "1122", "medewerker");
  const g = db.gebruikers().find(x => x.naam === "Taaltester");
  eis(g.taal === "nl", "zonder keuze geldt het Nederlands, kreeg " + g.taal);
  eis(db.gebruiker("Taaltester").taal === "", "in de database staat het veld nog leeg");
});

test("de taal van een gebruiker wordt bewaard", () => {
  eis(db.zetEigenTaal("Taaltester", "en") === "en", "en komt terug");
  eis(db.gebruiker("Taaltester").taal === "en", "en staat in de database");
  const g = db.gebruikers().find(x => x.naam === "Taaltester");
  eis(g.taal === "en", "en komt in de lijst mee");
});

test("een taal die we niet kennen valt terug op het Nederlands", () => {
  eis(db.zetEigenTaal("Taaltester", "klingon") === "nl", "onbekende taal wordt nl");
  eis(db.taalVan("") === "nl" && db.taalVan(null) === "nl" && db.taalVan("EN") === "en",
      "taalVan() vangt leeg, niets en hoofdletters op");
  db.zetEigenTaal("Taaltester", "en");
});

test("de taal gaat mee in de back-up en komt er weer uit", () => {
  const b = db.backupJson({ metFotos:false });
  const g = b.gebruikers.find(x => x.naam === "Taaltester");
  eis(g && g.taal === "en", "de back-up kent de taal");
});

test("de taal van een ander zetten kan alleen voor wie bestaat", () => {
  let fout = null;
  try{ db.zetEigenTaal("Bestaat Niet", "en"); }catch(e){ fout = e; }
  eis(fout && fout.code === 404, "onbekende naam geeft 404, kreeg " + (fout && fout.code));
});

/* ---------------- Kassa ---------------- */

let kasA, kasB;
test("een verkoop boekt de voorraad af en schrijft een bon", () => {
  kasA = db.nieuwArtikel(basis({ sku:"KAS-1", naam:"Koffie", aantal:10, verkoop:"12,95", btw:9, eenheid:"zak" })).artikel;
  kasB = db.nieuwArtikel(basis({ sku:"KAS-2", naam:"Schroevendraaier", aantal:5, verkoop:"7,50", btw:21 })).artikel;
  const r = db.nieuweVerkoop({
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
  eis(db.artikel(kasA.id).aantal === 8 && db.artikel(kasB.id).aantal === 4, "voorraad is afgeboekt");
  eis(r.mutaties.length === 2 && r.mutaties.every(m => m.type === "uit" && /bon 1/.test(m.notitie)),
      "elke regel is ook een uitboeking met het bonnummer erbij");
});

test("het halve-centje valt de goede kant op", () => {
  /* 7,50 met 21% is 9,075. Met kommagetallen zou dat 9,07 worden; in centen
     gerekend is het 9,08 — en dat is wat de klant betaalt. */
  const r = db.nieuweVerkoop({ regels:[{ artikelId: kasB.id, aantal: 1 }], betaalwijze:"pin", door:"Jesse" });
  eis(r.verkoop.totaal === 9.08, "9,075 wordt 9,08, kreeg " + r.verkoop.totaal);
});

test("een korting schuift de btw evenredig mee", () => {
  const r = db.nieuweVerkoop({
    regels: [{ artikelId: kasB.id, aantal: 2 }],   // 15,00 excl + 3,15 btw = 18,15
    betaalwijze: "pin", korting: "1,15", door: "Jesse"
  });
  const v = r.verkoop;
  eis(v.korting === 1.15 && v.totaal === 17, "totaal na korting, kreeg " + v.totaal);
  eis(v.subtotaal + v.btw === v.totaal, "subtotaal plus btw is het totaal");
  eis(v.btw < 3.15, "over een korting draag je geen btw af, kreeg " + v.btw);
});

test("meer verkopen dan er ligt kan niet", () =>
  eisFout(() => db.nieuweVerkoop({ regels:[{ artikelId: kasA.id, aantal: 999 }], door:"Jesse" }),
          "liggen maar"));

test("twee regels van hetzelfde artikel tellen samen mee voor de voorraad", () => {
  const voor = db.artikel(kasA.id).aantal;
  const m = foutMelding(() => db.nieuweVerkoop({
    regels:[{ artikelId: kasA.id, aantal: voor }, { artikelId: kasA.id, aantal: 1 }], door:"Jesse" }));
  eis(/liggen maar/.test(m), "de tweede regel telt mee bij de eerste: " + m);
  eis(db.artikel(kasA.id).aantal === voor, "en er is niets afgeboekt");
});

test("zonder verkoopprijs gaat de bon niet door", () => {
  const zonder = db.nieuwArtikel(basis({ sku:"KAS-9", naam:"Geen prijs", aantal:3 })).artikel;
  const m = foutMelding(() => db.nieuweVerkoop({ regels:[{ artikelId: zonder.id, aantal:1 }], door:"Jesse" }));
  eis(/verkoopprijs/.test(m), "de melding wijst naar de verkoopprijs: " + m);
  eis(db.artikel(zonder.id).aantal === 3, "en de voorraad blijft onaangeroerd");
});

test("een lege bon en een gearchiveerd artikel worden geweigerd", () => {
  eis(/niets op de bon/i.test(foutMelding(() => db.nieuweVerkoop({ regels:[], door:"Jesse" }))), "lege bon");
  db.zetArchief([kasB.id], true);
  eis(/gearchiveerd/i.test(foutMelding(() =>
    db.nieuweVerkoop({ regels:[{ artikelId: kasB.id, aantal:1 }], door:"Jesse" }))), "gearchiveerd artikel");
  db.zetArchief([kasB.id], false);
});

test("een retour boekt de spullen terug en laat beide bonnen staan", () => {
  const voor = db.artikel(kasA.id).aantal;
  const bon = db.verkopen({}).find(v => v.nr === 1);
  const r = db.retourneerVerkoop(bon.id, { door: "Jesse" });
  eis(r.verkoop.soort === "retour" && r.verkoop.retourVan === bon.id, "de retourbon wijst naar het origineel");
  eis(r.verkoop.totaal === -bon.totaal, "het bedrag is precies gespiegeld, kreeg " + r.verkoop.totaal);
  eis(r.origineel.geretourneerd === true, "het origineel staat als geretourneerd te boek");
  eis(db.artikel(kasA.id).aantal === voor + 2, "de voorraad is weer ingeboekt");
  eis(db.verkoop(bon.id) !== null, "de oorspronkelijke bon blijft bestaan");
});

test("dezelfde bon twee keer retourneren kan niet", () => {
  const bon = db.verkopen({}).find(v => v.nr === 1);
  return eisFout(() => db.retourneerVerkoop(bon.id, { door:"Jesse" }), "al geretourneerd");
});

test("de dagtotalen tellen contant en pin apart", () => {
  const t = db.verkoopTotalen({});
  const lijst = db.verkopen({});
  const som = lijst.reduce((s, v) => s + v.totaal, 0);
  eis(Math.abs(t.omzet - som) < 0.005, "de omzet is de som van de bonnen, kreeg " + t.omzet);
  eis(Math.abs(t.contant + t.pin - t.omzet) < 0.005, "contant plus pin is de omzet");
  eis(t.bonnen === lijst.length, "het aantal bonnen klopt");
  eis(t.retouren === 1, "de retourbon wordt apart geteld, kreeg " + t.retouren);
});

test("een bon bewaart de prijs van dat moment", () => {
  const bon = db.verkopen({}).find(v => v.nr === 1);
  const regel = bon.regels.find(r => r.sku === "KAS-1");
  db.wijzigArtikel(kasA.id, basis({ sku:"KAS-1", naam:"Koffie", verkoop:"19,95", btw:9, eenheid:"zak" }));
  const opnieuw = db.verkoop(bon.id).regels.find(r => r.sku === "KAS-1");
  eis(opnieuw.prijs === regel.prijs && regel.prijs === 12.95,
      "de bon houdt 12,95 aan, ook nu het artikel 19,95 kost: " + opnieuw.prijs);
});

test("bonnen gaan mee in de back-up en komen er weer uit", () => {
  const voor = db.verkopen({});
  const b = db.backupJson({ metFotos:false });
  eis(b.verkopen.length === voor.length, "de back-up bevat alle bonnen");
  const uit = db.importeerBackup(b);
  eis(uit.verkopen === voor.length, "de import meldt hoeveel bonnen er terugkwamen");
  const na = db.verkopen({});
  eisGelijk(na.map(v => [v.nr, v.totaal, v.soort]), voor.map(v => [v.nr, v.totaal, v.soort]),
            "dezelfde bonnen, dezelfde bedragen");
  eis(na[0].regels.length === voor[0].regels.length, "inclusief de bonregels");
});

test("kassabonnen wissen laat de voorraad en de historie staan", () => {
  const artikelen = db.artikelen().length;
  const mutaties = db.mutatiesTotaal();
  db.wis("kassa");
  eis(db.verkopen({}).length === 0, "de bonnen zijn weg");
  eis(db.artikelen().length === artikelen, "de artikelen staan er nog");
  eis(db.mutatiesTotaal() === mutaties, "de historie staat er nog");
  eis(db.nieuweVerkoop({ regels:[{ artikelId: db.artikelen().find(a => a.sku === "KAS-1").id, aantal:1 }],
                         door:"Jesse" }).verkoop.nr === 1, "de nummering begint weer bij 1");
});

/* ---------------- Bedrijven en zakelijke aankopen ---------------- */

let bedrA;
test("een bedrijf aanmaken en bewerken", () => {
  bedrA = db.nieuwBedrijf({ naam:"Voorbeeld BV", email:"inkoop@voorbeeld.nl", kvkNummer:"12345678" });
  eis(bedrA.id, "krijgt een id");
  eis(bedrA.naam === "Voorbeeld BV" && bedrA.kvkNummer === "12345678", "velden komen terug");
  const gewijzigd = db.wijzigBedrijf(bedrA.id, { naam:"Voorbeeld BV", btwNummer:"NL123456789B01" });
  eis(gewijzigd.btwNummer === "NL123456789B01", "btw-nummer is bijgewerkt");
});

test("dubbele bedrijfsnaam wordt geweigerd", () =>
  eisFout(() => db.nieuwBedrijf({ naam:"voorbeeld bv" }), "staat al"));

test("een bedrijf zonder naam kan niet", () =>
  eisFout(() => db.nieuwBedrijf({ naam:"" }), "naam"));

test("op rekening kopen kan alleen met een bedrijf", () =>
  eisFout(() => db.nieuweVerkoop({
    regels:[{ artikelId: db.artikelen().find(a => a.sku === "KAS-1").id, aantal:1 }],
    betaalwijze:"op_rekening", door:"Jesse"
  }), "op rekening"));

let zakelijkeBon;
test("een zakelijke aankoop op rekening is nog niet betaald", () => {
  const kasA2 = db.artikelen().find(a => a.sku === "KAS-1");
  const r = db.nieuweVerkoop({
    regels:[{ artikelId: kasA2.id, aantal: 1 }],
    betaalwijze:"op_rekening", bedrijfId: bedrA.id, door:"Jesse"
  });
  zakelijkeBon = r.verkoop;
  eis(zakelijkeBon.betaald === false, "nog niet betaald");
  eis(zakelijkeBon.gegeven === null && zakelijkeBon.wisselgeld === null, "geen contant bedrag bij op rekening");
  eis(zakelijkeBon.bedrijfNaam === "Voorbeeld BV", "de bedrijfsnaam staat op de bon");
  eis(zakelijkeBon.bedrijfBtw === "NL123456789B01", "en het btw-nummer van dat moment ook");
});

test("die bon blijft kloppen ook als het bedrijf later verandert", () => {
  db.wijzigBedrijf(bedrA.id, { naam:"Voorbeeld BV", btwNummer:"NL999999999B01" });
  const opnieuw = db.verkoop(zakelijkeBon.id);
  eis(opnieuw.bedrijfBtw === "NL123456789B01", "de bon houdt het oude btw-nummer aan: " + opnieuw.bedrijfBtw);
});

test("een bedrijf met verkopen eraan kan niet verwijderd worden", () =>
  eisFout(() => db.verwijderBedrijf(bedrA.id), "kan niet meer weg"));

test("een op-rekening-bon kan als betaald worden afgevinkt en weer terug", () => {
  const betaald = db.zetVerkoopBetaald(zakelijkeBon.id, true, "Jesse");
  eis(betaald.betaald === true && betaald.betaaldDoor === "Jesse", "staat nu als betaald");
  const terug = db.zetVerkoopBetaald(zakelijkeBon.id, false);
  eis(terug.betaald === false && terug.betaaldTijd === null, "en weer terug naar openstaand");
});

test("een gewone contante bon kan niet als 'op rekening' worden afgevinkt", () => {
  const contant = db.nieuweVerkoop({
    regels:[{ artikelId: db.artikelen().find(a => a.sku === "KAS-1").id, aantal:1 }],
    betaalwijze:"contant", door:"Jesse"
  }).verkoop;
  eis(contant.betaald === true, "een contante bon is meteen betaald");
  return eisFout(() => db.zetVerkoopBetaald(contant.id, false), "alleen een bon die op rekening ging");
});

test("openstaand filtert los van de datum, en negeert wat al betaald is", () => {
  db.zetVerkoopBetaald(zakelijkeBon.id, false);
  const open = db.verkopen({ openstaand: true });
  eis(open.length === 1 && open[0].id === zakelijkeBon.id, "precies de ene onbetaalde op-rekening-bon");
  db.zetVerkoopBetaald(zakelijkeBon.id, true, "Jesse");
  eis(db.verkopen({ openstaand: true }).length === 0, "en niets meer zodra hij betaald is");
});

test("bedrijven en de zakelijke velden gaan mee in de back-up", () => {
  db.zetVerkoopBetaald(zakelijkeBon.id, false);
  const b = db.backupJson({ metFotos:false });
  eis(b.bedrijven.some(x => x.id === bedrA.id), "het bedrijf staat in de back-up");
  const bon = b.verkopen.find(v => v.id === zakelijkeBon.id);
  eis(bon.bedrijfId === bedrA.id && bon.betaald === false, "de bon kent zijn bedrijf en betaalstatus");
  const uit = db.importeerBackup(b);
  eis(uit.verkopen === b.verkopen.length, "en komt er bij het terugzetten weer helemaal in");
  const teruggezet = db.verkoop(zakelijkeBon.id);
  eis(teruggezet.bedrijfNaam === "Voorbeeld BV" && teruggezet.betaald === false,
      "inclusief bedrijfsnaam en de openstaande status");
  db.zetVerkoopBetaald(zakelijkeBon.id, true, "Jesse");
});

rapport("Database").then(() => {
  db.sluit();
  fs.rmSync(map, { recursive:true, force:true });
});
