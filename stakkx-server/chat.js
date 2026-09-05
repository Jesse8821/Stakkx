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

/* De tool om artikelgegevens (dus ook prijzen) te wijzigen bieden we alleen
   aan wie dat ook via het gewone scherm mag — een boeker kan een artikel
   niet bewerken (server.js blokkeert /api/artikelen/:id daar sowieso al
   voor), dus krijgt zijn AI die tool niet eens aangeboden. */
function toolsVoor(rol){
  return db.magPrijzen(rol) ? TOOLS : TOOLS.filter(t => t.function.name !== "wijzig_artikel");
}

const MUTERENDE_TOOLS = new Set(["boek_voorraad", "wijzig_artikel"]);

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

module.exports = { chat, testSleutel, vertaalArtikel };
