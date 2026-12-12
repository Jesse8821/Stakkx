"use strict";
/* =====================================================================
   Stakkx — AI-assistent (chat.js)

   Elke collega kan in Instellingen › Mijn account zijn eigen AI-API
   koppelen (bring-your-own-key, OpenAI-compatible: OpenAI zelf, OpenRouter,
   Groq, Azure, een lokaal model via Ollama/LM Studio, ...). Dit bestand
   bouwt het gesprek: een systeemprompt met de rol en het bedrijf erin, een
   handvol "tools" die de AI mag aanroepen om echte magazijngegevens op te
   zoeken, en de lus die met de AI-dienst praat.

   Belangrijk: de muterende tools ("boek_voorraad" en "wijzig_artikel")
   wijzigen nooit rechtstreeks iets. Zodra de AI er een wil aanroepen, stopt
   de lus en geeft server.js een voorstel terug aan het scherm — pas als de
   gebruiker daar expliciet op bevestigt, voert server.js (POST
   /api/chat/boeken resp. /api/chat/artikel) de wijziging echt uit via
   db.boek() resp. db.wijzigArtikel(), op precies dezelfde manier als een
   gewone boeking of bewerking in de app.

   "wijzig_artikel" wordt alleen aan de AI aangeboden voor rollen die
   artikelen mogen bewerken (dus niet voor "boeker" — die kan dat via het
   gewone scherm ook al niet, zie alleenBeheerder/nietVoorBoeker in
   server.js). Zie toolsVoor() hieronder. */

const db = require("./db.js");

const TIJD_UIT           = 30000;  // een taalmodel mag langer duren dan de webhook
const MAX_STAPPEN        = 4;      // hoeveel keer de lus hoogstens heen-en-weer mag met de AI
const MAX_ZOEKRESULTATEN = 15;
const MAX_MUTATIES       = 100;

function tekst(v){ return v === null || v === undefined ? "" : String(v); }
function geheel(v){ const n = Math.floor(Number(v)); return Number.isFinite(n) ? n : 0; }

/* ---------------- Systeemprompt ---------------- */

function systeemPrompt({ bedrijf, rol, taal }){
  const nu = new Date().toLocaleString(taal === "en" ? "en-GB" : "nl-NL",
    { dateStyle: "full", timeStyle: "short" });

  if(taal === "en"){
    return [
      `You are the warehouse assistant for "${bedrijf}", part of the Stakkx inventory app.`,
      `Current date and time: ${nu}.`,
      `The person you are talking to has the role "${rol}".`,
      rol === "boeker"
        ? "This role never sees purchase or sale prices — never mention a price, even one you happen to know, and don't apologize for it, just leave it out."
        : "",
      "Use the available tools to look up real warehouse data before answering — never guess stock levels, locations or article numbers.",
      "To book stock in or out, correct a count, or move an article, call the boek_voorraad tool as soon as the user asks for it. It never runs automatically: the app always shows the user an explicit confirm/cancel step afterwards, so you don't need to ask for confirmation yourself first.",
      "To change an article's fixed data (SKU, name, barcode, purchase or sale price, VAT rate, minimum stock, reorder quantity, units per package, unit, supplier or note), call the wijzig_artikel tool as soon as the user asks for it — same as booking, this never runs automatically and only fills in the fields that actually need to change. For location or stock quantity, use boek_voorraad instead, since that keeps a proper history.",
      rol !== "boeker" ? "You can also look up customers, quotes and invoices (zoek_klanten, klant_details, zoek_documenten, document_details). To create a draft quote call maak_offerte, to mark an invoice as paid call zet_factuur_betaald — like booking, these never run automatically; the user confirms them in the app." : "",
      "Answer briefly and concretely, in English."
    ].filter(Boolean).join("\n");
  }
  return [
    `Je bent de magazijn-assistent van "${bedrijf}", onderdeel van de Stakkx-voorraadapp.`,
    `Huidige datum en tijd: ${nu}.`,
    `Degene met wie je praat heeft de rol "${rol}".`,
    rol === "boeker"
      ? "Deze rol ziet nooit inkoop- of verkoopprijzen — noem nooit een prijs, ook niet als je die toevallig weet, en verontschuldig je er niet voor, laat het gewoon weg."
      : "",
    "Gebruik de beschikbare tools om echte magazijngegevens op te zoeken voordat je antwoordt — verzin nooit voorraadaantallen, locaties of artikelnummers.",
    "Om voorraad in of uit te boeken, te corrigeren naar een vast aantal, of te verplaatsen, roep je de tool boek_voorraad aan zodra de gebruiker daarom vraagt. Die wordt nooit automatisch uitgevoerd: de app laat de gebruiker dit daarna altijd zelf bevestigen of annuleren, dus hoef jij daar zelf niet nog eens om te vragen.",
    "Om vaste artikelgegevens te wijzigen (SKU, naam, barcode, inkoop- of verkoopprijs, btw-tarief, minimumvoorraad, besteladvies-aantal, aantal per verpakking, eenheid, leverancier of notitie), roep je de tool wijzig_artikel aan zodra de gebruiker daarom vraagt — net als bij boeken wordt dit nooit automatisch uitgevoerd, en vul je alleen de velden in die echt moeten veranderen. Voor de locatie of de voorraadhoeveelheid gebruik je juist boek_voorraad, want dat houdt een nette geschiedenis bij.",
    rol !== "boeker" ? "Je kunt ook klanten, offertes en facturen opzoeken (zoek_klanten, klant_details, zoek_documenten, document_details). Voor een nieuwe conceptofferte roep je maak_offerte aan, om een factuur op betaald te zetten zet_factuur_betaald — net als bij boeken wordt dat nooit automatisch uitgevoerd; de gebruiker bevestigt het in de app." : "",
    "Antwoord kort en concreet, in het Nederlands."
  ].filter(Boolean).join("\n");
}

/* ---------------- Tools (JSON-schema voor de AI) ---------------- */

const TOOLS = [
  {
    type: "function",
    function: {
      name: "zoek_artikelen",
      description: "Zoek artikelen in het magazijn op (een deel van) naam, SKU of barcode. Geeft hoogstens 15 resultaten terug.",
      parameters: {
        type: "object",
        properties: { zoek: { type: "string", description: "Zoekterm." } },
        required: ["zoek"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "artikel_details",
      description: "Haal de details van precies één artikel op, aan de hand van het artikel-id, de SKU of de barcode.",
      parameters: {
        type: "object",
        properties: { sku_of_id: { type: "string", description: "Artikel-id, SKU of barcode." } },
        required: ["sku_of_id"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "bestellijst",
      description: "Geeft de artikelen die op of onder hun minimum zitten en dus besteld moeten worden.",
      parameters: { type: "object", properties: {} }
    }
  },
  {
    type: "function",
    function: {
      name: "recente_mutaties",
      description: "Doorzoekt de geschiedenis van boekingen (in/uit/correctie/verplaatsing).",
      parameters: {
        type: "object",
        properties: {
          zoek:   { type: "string",  description: "Optioneel: zoekterm op SKU, artikelnaam, wie de boeking deed, of notitie." },
          limiet: { type: "integer", description: "Optioneel: maximum aantal resultaten (standaard 20, hoogstens 100)." }
        }
      }
    }
  },
  {
    type: "function",
    function: {
      name: "boek_voorraad",
      description: "Stelt een voorraadboeking voor: inboeken, uitboeken, corrigeren naar een vast aantal, of verplaatsen naar een andere locatie. Voert nooit meteen iets uit — de gebruiker bevestigt dit altijd zelf in de app. Roep deze tool gewoon aan zodra er om een boeking gevraagd wordt.",
      parameters: {
        type: "object",
        properties: {
          sku_of_id:    { type: "string",  description: "Artikel-id, SKU of barcode van het artikel." },
          type:         { type: "string",  enum: ["in", "uit", "correctie", "verplaatsing"],
                           description: "in = erbij boeken, uit = eraf boeken, correctie = aantal op een vaste waarde zetten, verplaatsing = alleen de locatie wijzigt (aantal blijft gelijk)." },
          aantal:       { type: "integer", description: "Aantal stuks (bij correctie: het nieuwe totaal). Niet nodig bij verplaatsing." },
          notitie:      { type: "string",  description: "Optionele notitie bij de boeking." },
          naar_magazijn:{ type: "string",  description: "Alleen bij type=verplaatsing: het nieuwe magazijn." },
          naar_stelling:{ type: "string",  description: "Alleen bij type=verplaatsing: de nieuwe stelling." },
          naar_vak:     { type: "string",  description: "Alleen bij type=verplaatsing: het nieuwe vak." }
        },
        required: ["sku_of_id", "type"]
      }
    }
  },
  {
    type: "function",
    function: {
      name: "wijzig_artikel",
      description: "Stelt een wijziging voor van alle vaste gegevens van een artikel: SKU, naam, barcode, inkoop-/verkoopprijs, btw-tarief, minimumvoorraad, bestelaantal, aantal per verpakking, eenheid, leverancier of notitie. Voert nooit meteen iets uit — de gebruiker bevestigt dit altijd zelf in de app. Roep deze tool aan zodra er om zo'n wijziging gevraagd wordt en vul alleen de velden in die daadwerkelijk moeten veranderen. Voor de locatie (magazijn/stelling/vak) of de voorraadhoeveelheid gebruik je in plaats hiervan boek_voorraad — dat houdt een nette geschiedenis bij, dit niet.",
      parameters: {
        type: "object",
        properties: {
          sku_of_id:    { type: "string",  description: "Artikel-id, SKU of barcode van het artikel dat je bedoelt." },
          nieuwe_sku:   { type: "string",  description: "Nieuwe SKU / artikelnummer." },
          naam:         { type: "string",  description: "Nieuwe omschrijving." },
          barcode:      { type: "string",  description: "Nieuwe barcode." },
          inkoopprijs:  { type: "number",  description: "Nieuwe inkoopprijs in euro's, bijv. 0.50." },
          verkoopprijs: { type: "number",  description: "Nieuwe verkoopprijs in euro's, bijv. 1." },
          btw:          { type: "integer", enum: [0, 9, 21], description: "Nieuw btw-tarief: 0, 9 of 21 (procent)." },
          minimum:      { type: "integer", description: "Nieuwe minimumvoorraad." },
          bestelaantal: { type: "integer", description: "Nieuw standaard besteladvies-aantal." },
          verpakking:   { type: "integer", description: "Nieuw aantal stuks per verpakking (0 = niet van toepassing)." },
          eenheid:      { type: "string",  description: "Nieuwe eenheid, bijv. stuks, doos, liter." },
          leverancier:  { type: "string",  description: "Nieuwe leverancier (naam)." },
          notitie:      { type: "string",  description: "Nieuwe vrije notitie bij het artikel." }
        },
        required: ["sku_of_id"]
      }
    }
  }
];

/* Sinds 1.2.0: klanten, offertes en facturen. Alleen voor wie prijzen mag
   zien (de boeker komt sowieso niet in de chat, maar dubbel is veilig). */
const DOC_TOOLS = [
  { type: "function", function: {
    name: "zoek_klanten",
    description: "Zoek klanten (bedrijven en particulieren) op (een deel van) naam, contactpersoon, e-mail of telefoon. Hoogstens 15 resultaten.",
    parameters: { type: "object", properties: { zoek: { type: "string", description: "Zoekterm; leeg = de eerste 15." } } } } },
  { type: "function", function: {
    name: "klant_details",
    description: "Gegevens van één klant met zijn recente offertes, facturen en openstaand bedrag.",
    parameters: { type: "object", properties: { naam_of_id: { type: "string", description: "Klant-id of (een deel van) de naam." } },
                  required: ["naam_of_id"] } } },
  { type: "function", function: {
    name: "zoek_documenten",
    description: "Zoek offertes, facturen en creditnota's op nummer, klantnaam of referentie, eventueel gefilterd op soort en status. Hoogstens 20 resultaten, nieuwste eerst.",
    parameters: { type: "object", properties: {
      zoek: { type: "string", description: "Nummer, klantnaam of referentie (mag leeg)." },
      soort: { type: "string", enum: ["offerte", "factuur", "creditnota"] },
      status: { type: "string", description: "bv. concept, verzonden, geaccepteerd, afgewezen, open, betaald, gecrediteerd; 'te_laat' voor facturen over de vervaldatum." } } } } },
  { type: "function", function: {
    name: "document_details",
    description: "Alle gegevens van één offerte of factuur, met de regels.",
    parameters: { type: "object", properties: { nummer_of_id: { type: "string", description: "Documentnummer (bv. F2026-0012) of id." } },
                  required: ["nummer_of_id"] } } },
  { type: "function", function: {
    name: "maak_offerte",
    description: "Stelt een nieuwe conceptofferte voor een klant voor. Regels met een SKU of artikel-id gebruiken het artikel uit het magazijn (prijs van het artikel, tenzij je een prijs meegeeft); andere regels zijn losse omschrijvingen met een prijs. Voert nooit meteen iets uit — de gebruiker bevestigt dit in de app.",
    parameters: { type: "object", properties: {
      klant: { type: "string", description: "Klant-id of naam (moet bestaan; zoek eerst met zoek_klanten)." },
      regels: { type: "array", items: { type: "object", properties: {
        sku_of_id: { type: "string", description: "SKU of artikel-id (leeg voor een losse regel)." },
        omschrijving: { type: "string", description: "Omschrijving voor een losse regel (of om de artikelnaam te vervangen)." },
        aantal: { type: "number" },
        prijs: { type: "number", description: "Prijs per stuk exclusief btw (optioneel bij een artikel)." } },
        required: ["aantal"] } },
      referentie: { type: "string" }, opmerking: { type: "string" } },
      required: ["klant", "regels"] } } },
  { type: "function", function: {
    name: "zet_factuur_betaald",
    description: "Stelt voor een openstaande factuur als betaald te markeren. Voert nooit meteen iets uit — de gebruiker bevestigt dit in de app.",
    parameters: { type: "object", properties: { nummer: { type: "string", description: "Factuurnummer, bv. F2026-0012." } },
                  required: ["nummer"] } } }
];

/* De tool om artikelgegevens (dus ook prijzen) te wijzigen bieden we alleen
   aan wie dat ook via het gewone scherm mag — een boeker kan een artikel
   niet bewerken (server.js blokkeert /api/artikelen/:id daar sowieso al
   voor), dus krijgt zijn AI die tool niet eens aangeboden. */
function toolsVoor(rol){
  return db.magPrijzen(rol) ? TOOLS.concat(DOC_TOOLS) : TOOLS.filter(t => t.function.name !== "wijzig_artikel");
}

const MUTERENDE_TOOLS = new Set(["boek_voorraad", "wijzig_artikel", "maak_offerte", "zet_factuur_betaald"]);

/* Kort en leesbaar voor de AI. */
function vertaalDoc(d, metRegels){
  const uit = { id: d.id, soort: d.soort, nummer: d.nr || "(concept, nog geen nummer)", status: d.status,
    datum: d.datum, vervaldatum: d.vervaldatum, klant: d.bedrijfNaam, totaalInclBtw: d.totaal,
    teLaat: !!d.teLaat, referentie: d.referentie || "" };
  if(d.herinneringen) uit.herinneringenGestuurd = d.herinneringen;
  if(metRegels) uit.regels = (d.regels || []).map(r => ({ omschrijving: r.omschrijving, sku: r.sku || "",
    aantal: r.aantal, prijsExclBtw: r.prijs, korting: r.korting || 0, btw: r.btw, bedrag: r.regel,
    serienummers: r.serienummers && r.serienummers.length ? r.serienummers : undefined }));
  return uit;
}
async function vindKlant(zoek){
  const z = tekst(zoek).trim().toLowerCase();
  if(!z) return null;
  const lijst = await db.bedrijven();
  return lijst.find(b => b.id === zoek) || lijst.find(b => b.naam.toLowerCase() === z) ||
         lijst.filter(b => b.naam.toLowerCase().includes(z)).sort((a, b) => a.naam.length - b.naam.length)[0] || null;
}
async function vindDocument(zoek){
  const z = tekst(zoek).trim().toLowerCase();
  if(!z) return null;
  const lijst = await db.documenten({ limiet: 5000 });
  return lijst.find(d => d.id === zoek || (d.nr && d.nr.toLowerCase() === z)) || null;
}

/* ---------------- Leesbare, beknopte artikelweergave ----------------
   Dezelfde prijs-verberging als zonderPrijzen() in server.js, maar dan voor
   wat de AI te zien krijgt — een boeker mag via de chat niet alsnog aan
   prijzen komen. */

function vertaalArtikel(a, rol){
  const out = {
    id: a.id, sku: a.sku, naam: a.naam,
    locatie: [a.magazijn, a.stelling, a.vak].filter(x => tekst(x).trim() !== "").join("-") || "onbekend",
    aantal: a.aantal, minimum: a.min, eenheid: a.eenheid,
    leverancier: a.leverancier || "", gearchiveerd: !!a.gearchiveerd
  };
  if(a.barcode) out.barcode = a.barcode;
  if(db.magPrijzen(rol)){
    out.inkoopprijs = a.inkoop || "";
    out.verkoopprijs = a.verkoop || "";
  }
  return out;
}

/* ---------------- Tool-uitvoering (alleen de lezende tools) ----------------
   boek_voorraad zit hier expres niet bij — die vangt chat() hieronder af
   vóórdat hij ooit bij voerToolUit terechtkomt. */

async function voerToolUit(naam, argumenten, wie){
  if(naam === "zoek_artikelen"){
    const zoek = tekst(argumenten && argumenten.zoek).trim().toLowerCase();
    const lijst = (await db.artikelen()).filter(a => !a.gearchiveerd);
    const gefilterd = (zoek
      ? lijst.filter(a => a.naam.toLowerCase().includes(zoek) || a.sku.toLowerCase().includes(zoek) ||
                          (a.barcode && a.barcode.toLowerCase().includes(zoek)))
      : lijst
    ).slice(0, MAX_ZOEKRESULTATEN);
    return { artikelen: gefilterd.map(a => vertaalArtikel(a, wie.rol)), aantalGevonden: gefilterd.length };
  }

  if(naam === "artikel_details"){
    const zoek = tekst(argumenten && argumenten.sku_of_id).trim();
    if(!zoek) return { fout: "Geef een artikel-id, SKU of barcode op." };
    const w = zoek.toLowerCase();
    const a = (await db.artikelen()).find(x =>
      x.id === zoek || x.sku.toLowerCase() === w || (x.barcode && x.barcode.toLowerCase() === w));
    if(!a) return { fout: "Geen artikel gevonden met dat id, die SKU of barcode." };
    return vertaalArtikel(a, wie.rol);
  }

  if(naam === "bestellijst"){
    const rijen = await db.bestellijst();
    return { artikelen: rijen.slice(0, 40) };
  }

  if(naam === "recente_mutaties"){
    const limiet = Math.min(Math.max(geheel(argumenten && argumenten.limiet) || 20, 1), MAX_MUTATIES);
    const zoek = tekst(argumenten && argumenten.zoek).trim();
    const r = await db.zoekMutaties({ zoek, limiet, aflopend: true });
    return { mutaties: r.mutaties, totaalGevonden: r.totaal };
  }

  /* ---- klanten, offertes en facturen ---- */
  if(!db.magPrijzen(wie.rol) && ["zoek_klanten","klant_details","zoek_documenten","document_details"].includes(naam))
    return { fout: "Deze rol mag geen klanten, offertes of facturen inzien." };

  if(naam === "zoek_klanten"){
    const z = tekst(argumenten && argumenten.zoek).trim().toLowerCase();
    const lijst = (await db.bedrijven()).filter(b => !z ||
      [b.naam, b.contactpersoon, b.email, b.telefoon].some(v => tekst(v).toLowerCase().includes(z)));
    return { klanten: lijst.slice(0, MAX_ZOEKRESULTATEN).map(b => ({ id: b.id, naam: b.naam, soort: b.soort,
      contactpersoon: b.contactpersoon || "", email: b.email || "", telefoon: b.telefoon || "" })),
      aantalGevonden: lijst.length };
  }
  if(naam === "klant_details"){
    const b = await vindKlant(argumenten && argumenten.naam_of_id);
    if(!b) return { fout: "Geen klant gevonden met die naam of dat id." };
    const docs = await db.documenten({ bedrijfId: b.id, limiet: 30 });
    const open = docs.filter(d => d.soort === "factuur" && d.status === "open");
    return { klant: { id: b.id, naam: b.naam, soort: b.soort, contactpersoon: b.contactpersoon || "", email: b.email || "",
                      telefoon: b.telefoon || "", adres: b.adres || "", kvk: b.kvkNummer || "", btwNummer: b.btwNummer || "" },
             openstaand: Math.round(open.reduce((t, d) => t + d.totaal, 0) * 100) / 100,
             documenten: docs.slice(0, 15).map(d => vertaalDoc(d)) };
  }
  if(naam === "zoek_documenten"){
    const z = tekst(argumenten && argumenten.zoek).trim().toLowerCase();
    const soort = ["offerte", "factuur", "creditnota"].includes(argumenten && argumenten.soort) ? argumenten.soort : "";
    const status = tekst(argumenten && argumenten.status).trim();
    const lijst = (await db.documenten({ limiet: 5000 })).filter(d =>
      (!soort || d.soort === soort) &&
      (!status || (status === "te_laat" ? d.teLaat : d.status === status)) &&
      (!z || [d.nr, d.bedrijfNaam, d.referentie].some(v => tekst(v).toLowerCase().includes(z))));
    return { documenten: lijst.slice(0, 20).map(d => vertaalDoc(d)), aantalGevonden: lijst.length };
  }
  if(naam === "document_details"){
    const d = await vindDocument(argumenten && argumenten.nummer_of_id);
    if(!d) return { fout: "Geen offerte of factuur gevonden met dat nummer." };
    return vertaalDoc(d, true);
  }

  return { fout: `Onbekende tool "${naam}".` };
}

/* ---------------- De AI-dienst aanroepen ----------------
   Zelfde stijl als webhook.js: nooit ongevangen gooien, altijd een
   Nederlandse melding, een ruime timeout omdat een taalmodel trager is dan
   een gewone webhook. */

const AI_HERPOGINGEN = 2; // extra pogingen bij een tijdelijke 503 ("model overbelast") van de AI-dienst zelf

function wacht(ms){ return new Promise(r => setTimeout(r, ms)); }

async function vraagAi({ eindpunt, model, sleutel }, berichten, tools){
  const body = { model, messages: berichten };
  if(tools && tools.length){ body.tools = tools; body.tool_choice = "auto"; }

  for(let poging = 0; ; poging++){
    let r;
    try{
      r = await fetch(`${eindpunt}/chat/completions`, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8", "Authorization": `Bearer ${sleutel}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIJD_UIT)
      });
    }catch(e){
      const m = e && e.name === "TimeoutError"
        ? `geen antwoord binnen ${TIJD_UIT / 1000} seconden`
        : (e && e.message) || String(e);
      throw new db.Fout("Kon de AI-dienst niet bereiken: " + m, 502);
    }

    let data = null;
    try{ data = await r.json(); }catch(e){ /* niet elk antwoord is json */ }

    if(!r.ok){
      /* 503 betekent bij zowel OpenAI als Gemini vrijwel altijd "het model
         is tijdelijk overbelast bij de dienst zelf" — niets mis met de
         sleutel of het eindpunt, en het lost zich meestal binnen een paar
         seconden vanzelf op. Daarom eerst stilletjes nog een paar keer
         opnieuw proberen voordat we de gebruiker met een foutmelding
         lastigvallen. */
      if(r.status === 503 && poging < AI_HERPOGINGEN){
        await wacht(750 * (poging + 1));
        continue;
      }
      const m = (data && data.error && data.error.message) || `${r.status} ${r.statusText || ""}`.trim();
      throw new db.Fout("De AI-dienst antwoordde met een fout: " + m, 502);
    }
    const keuze = data && Array.isArray(data.choices) && data.choices[0];
    if(!keuze || !keuze.message)
      throw new db.Fout("De AI-dienst gaf een antwoord terug dat de app niet begrijpt.", 502);
    return keuze.message;
  }
}

/* Eén korte testvraag — voor de "Testen"-knop bij Instellingen › Mijn
   account, zodat je een sleutel kunt controleren vóór je hem opslaat. */
async function testSleutel(ai){
  const bericht = await vraagAi(ai, [
    { role: "system", content: "Dit is een verbindingstest." },
    { role: "user", content: "Antwoord met alleen het woord ok." }
  ], []);
  return { ok: true };
}

/* ---------------- Het gesprek ----------------
   berichten = de transcript zoals het scherm hem bijhoudt (user/assistant/
   tool-berichten, exact het OpenAI-berichtformaat). De server is verder
   stateless: bij elk verzoek wordt er een verse systeemprompt vóór gezet en
   het resultaat geeft de volledige, bijgewerkte transcript terug (zonder
   het systeembericht — dat maakt het scherm niet uit) zodat het scherm hem
   bij het volgende bericht gewoon weer meestuurt. */

async function chat({ wie, ai, berichten, bedrijf }){
  const stelsel = { role: "system", content: systeemPrompt({ bedrijf, rol: wie.rol, taal: wie.taal }) };
  const tools = toolsVoor(wie.rol);
  let lopend = [stelsel].concat(Array.isArray(berichten) ? berichten : []);

  for(let stap = 0; stap < MAX_STAPPEN; stap++){
    const antwoord = await vraagAi(ai, lopend, tools);
    const assistentBericht = { role: "assistant", content: antwoord.content || null };
    if(antwoord.tool_calls && antwoord.tool_calls.length) assistentBericht.tool_calls = antwoord.tool_calls;
    lopend = lopend.concat([assistentBericht]);

    const toolCalls = antwoord.tool_calls || [];
    if(!toolCalls.length)
      return { type: "antwoord", tekst: antwoord.content || "", berichten: lopend.slice(1) };

    /* Een muterende tool zetten we nooit meteen door — ook niet als hij
       (bijvoorbeeld door een grillig model) toch werd aangeroepen terwijl
       hij voor deze rol niet was aangeboden: de uitvoerende route in
       server.js controleert de rol zelf nog een keer. */
    const voorstelCall = toolCalls.find(tc => tc.function && MUTERENDE_TOOLS.has(tc.function.name));
    if(voorstelCall){
      let a = {};
      try{ a = JSON.parse(voorstelCall.function.arguments || "{}"); }catch(e){}

      /* Offerte voorstellen: we zoeken klant en artikelen nu al op, zodat de
         gebruiker in de bevestigkaart precies ziet wat er gemaakt wordt. Kan
         dat niet, dan krijgt de AI de fout terug en mag hij het opnieuw doen. */
      if(voorstelCall.function.name === "maak_offerte" || voorstelCall.function.name === "zet_factuur_betaald"){
        let actie = null, fout = null;
        if(!db.magPrijzen(wie.rol)) fout = "Deze rol mag geen offertes of facturen bewerken.";
        else if(voorstelCall.function.name === "maak_offerte"){
          const klant = await vindKlant(a.klant);
          if(!klant) fout = `Geen klant gevonden voor "${tekst(a.klant)}". Zoek eerst met zoek_klanten of vraag de gebruiker de klant eerst aan te maken.`;
          else{
            const regels = [];
            const arts = await db.artikelen();
            for(const r of (Array.isArray(a.regels) ? a.regels : [])){
              const z = tekst(r && r.sku_of_id).trim().toLowerCase();
              const art = z ? arts.find(x => x.id === r.sku_of_id || x.sku.toLowerCase() === z || (x.barcode && x.barcode.toLowerCase() === z)) : null;
              if(z && !art){ fout = `Geen artikel met SKU of id "${tekst(r.sku_of_id)}".`; break; }
              const prijs = r.prijs !== undefined && r.prijs !== null && r.prijs !== "" ? Number(r.prijs)
                          : art && art.verkoop !== "" && art.verkoop !== null ? Number(art.verkoop) : null;
              if(prijs === null || !Number.isFinite(prijs)){ fout = `Geef een prijs voor "${tekst(r.omschrijving || (art && art.naam) || "regel")}".`; break; }
              const aantal = Number(r.aantal);
              if(!(aantal > 0)){ fout = "Elk aantal moet groter dan 0 zijn."; break; }
              regels.push({ artikelId: art ? art.id : null, sku: art ? art.sku : "",
                omschrijving: tekst(r.omschrijving).trim() || (art ? art.naam : ""), aantal, prijs,
                eenheid: art ? (art.eenheid || "") : "", btw: art ? art.btw : 21 });
            }
            if(!fout && !regels.length) fout = "Een offerte heeft minstens één regel nodig.";
            if(!fout) actie = { soort: "offerte", tool_call_id: voorstelCall.id, skuOfId: klant.naam,
              bedrijfId: klant.id, klant: klant.naam, regels, referentie: tekst(a.referentie), opmerking: tekst(a.opmerking) };
          }
        }else{
          const d = await vindDocument(a.nummer);
          if(!d || d.soort !== "factuur") fout = `Geen factuur met nummer "${tekst(a.nummer)}".`;
          else if(d.status !== "open") fout = `Factuur ${d.nr} staat niet open (status: ${d.status}).`;
          else actie = { soort: "betaald", tool_call_id: voorstelCall.id, skuOfId: d.nr, documentId: d.id,
                         klant: d.bedrijfNaam, totaal: d.totaal };
        }
        if(fout){
          lopend = lopend.concat([{ role: "tool", tool_call_id: voorstelCall.id, content: JSON.stringify({ fout }) }]);
          for(const tc of toolCalls) if(tc.id !== voorstelCall.id)
            lopend = lopend.concat([{ role: "tool", tool_call_id: tc.id, content: JSON.stringify({ fout: "Niet uitgevoerd." }) }]);
          continue;
        }
        return { type: "actie_voorstel", tekst: antwoord.content || "", actie, berichten: lopend.slice(1) };
      }

      if(voorstelCall.function.name === "wijzig_artikel"){
        const wijziging = {};
        if(a.nieuwe_sku !== undefined)   wijziging.sku = tekst(a.nieuwe_sku);
        if(a.naam !== undefined)         wijziging.naam = tekst(a.naam);
        if(a.barcode !== undefined)      wijziging.barcode = tekst(a.barcode);
        if(a.inkoopprijs !== undefined)  wijziging.inkoop = a.inkoopprijs;
        if(a.verkoopprijs !== undefined) wijziging.verkoop = a.verkoopprijs;
        if(a.btw !== undefined)          wijziging.btw = a.btw;
        if(a.minimum !== undefined)      wijziging.min = a.minimum;
        if(a.bestelaantal !== undefined) wijziging.bestelaantal = a.bestelaantal;
        if(a.verpakking !== undefined)   wijziging.verpakking = a.verpakking;
        if(a.eenheid !== undefined)      wijziging.eenheid = tekst(a.eenheid);
        if(a.leverancier !== undefined)  wijziging.leverancier = tekst(a.leverancier);
        if(a.notitie !== undefined)      wijziging.notitie = tekst(a.notitie);
        return {
          type: "actie_voorstel",
          tekst: antwoord.content || "",
          actie: { soort: "artikelwijziging", tool_call_id: voorstelCall.id, skuOfId: tekst(a.sku_of_id), wijziging },
          berichten: lopend.slice(1)
        };
      }

      return {
        type: "actie_voorstel",
        tekst: antwoord.content || "",
        actie: {
          soort: "boeking",
          tool_call_id: voorstelCall.id,
          skuOfId: tekst(a.sku_of_id),
          type: db.BOEK_TYPES.includes(a.type) ? a.type : "in",
          aantal: a.aantal,
          notitie: tekst(a.notitie),
          naarMagazijn: tekst(a.naar_magazijn),
          naarStelling: tekst(a.naar_stelling),
          naarVak: tekst(a.naar_vak)
        },
        berichten: lopend.slice(1)
      };
    }

    for(const tc of toolCalls){
      let a = {};
      try{ a = JSON.parse(tc.function.arguments || "{}"); }catch(e){}
      let resultaat;
      try{ resultaat = await voerToolUit(tc.function.name, a, wie); }
      catch(e){ resultaat = { fout: (e && e.message) || "Onbekende fout." }; }
      lopend = lopend.concat([{ role: "tool", tool_call_id: tc.id, content: JSON.stringify(resultaat) }]);
    }
  }

  return {
    type: "antwoord",
    tekst: "Ik kom er binnen deze stappen niet helemaal uit — probeer het opnieuw of stel een specifiekere vraag.",
    berichten: lopend.slice(1)
  };
}

module.exports = { chat, testSleutel, vertaalArtikel, _intern: { voerToolUit, toolsVoor } };
