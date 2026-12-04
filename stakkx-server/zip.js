"use strict";
/* =====================================================================
   Stakkx — kleine zip-lezer en -schrijver
   Voor de updates: een nieuwe versie komt als één zip-bestand binnen.
   Node kan zelf (de)comprimeren (zlib) maar heeft geen zip-lezer, en we
   willen geen pakketten nodig hebben. Een zip is gelukkig simpel: per
   bestand een kopje met de gegevens erachter, en aan het eind een
   inhoudsopgave. Alleen "opgeslagen" (0) en "deflate" (8) worden gebruikt;
   meer heeft een release niet nodig.
   ===================================================================== */

const zlib = require("node:zlib");

const MAX_BESTAND = 200 * 1024 * 1024;    // grens per uitgepakt bestand

function crc(buf){ return zlib.crc32(buf) >>> 0; }

/* Datum en tijd in het oude DOS-formaat dat zip gebruikt. */
function dosTijd(d){
  const t = (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2);
  const j = ((Math.max(1980, d.getFullYear()) - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { t, j };
}

/* bestanden: [{ naam: "map/bestand.js", data: Buffer }] → Buffer */
function maak(bestanden){
  const delen = [];
  const centraal = [];
  let positie = 0;
  const { t, j } = dosTijd(new Date());

  for(const b of bestanden){
    const naam = Buffer.from(String(b.naam).replace(/\\/g, "/"), "utf8");
    const ruw = Buffer.isBuffer(b.data) ? b.data : Buffer.from(b.data);
    const ingepakt = zlib.deflateRawSync(ruw, { level: 9 });
    const methode = ingepakt.length < ruw.length ? 8 : 0;
    const inhoud = methode === 8 ? ingepakt : ruw;
    const c = crc(ruw);

    const kop = Buffer.alloc(30);
    kop.writeUInt32LE(0x04034b50, 0);
    kop.writeUInt16LE(20, 4);            // versie nodig
    kop.writeUInt16LE(0x0800, 6);        // namen in utf-8
    kop.writeUInt16LE(methode, 8);
    kop.writeUInt16LE(t, 10);
    kop.writeUInt16LE(j, 12);
    kop.writeUInt32LE(c, 14);
    kop.writeUInt32LE(inhoud.length, 18);
    kop.writeUInt32LE(ruw.length, 22);
    kop.writeUInt16LE(naam.length, 26);
    kop.writeUInt16LE(0, 28);
    delen.push(kop, naam, inhoud);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(methode, 10);
    cd.writeUInt16LE(t, 12);
    cd.writeUInt16LE(j, 14);
    cd.writeUInt32LE(c, 16);
    cd.writeUInt32LE(inhoud.length, 20);
    cd.writeUInt32LE(ruw.length, 24);
    cd.writeUInt16LE(naam.length, 28);
    cd.writeUInt32LE(positie, 42);
    centraal.push(cd, naam);

    positie += kop.length + naam.length + inhoud.length;
  }

  const cdBuf = Buffer.concat(centraal);
  const eind = Buffer.alloc(22);
  eind.writeUInt32LE(0x06054b50, 0);
  eind.writeUInt16LE(bestanden.length, 8);
  eind.writeUInt16LE(bestanden.length, 10);
  eind.writeUInt32LE(cdBuf.length, 12);
  eind.writeUInt32LE(positie, 16);
  return Buffer.concat([...delen, cdBuf, eind]);
}

/* Buffer → [{ naam, data }]. Gooit een fout bij alles wat niet klopt:
   een kapotte download moet nooit half geïnstalleerd worden. */
function lees(buf){
  if(!Buffer.isBuffer(buf) || buf.length < 22) throw new Error("Geen geldig zip-bestand.");

  /* De inhoudsopgave staat aan het eind; daarachter kan nog een opmerking
     van hoogstens 65535 tekens staan. */
  let e = -1;
  for(let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--){
    if(buf.readUInt32LE(i) === 0x06054b50){ e = i; break; }
  }
  if(e < 0) throw new Error("Geen geldig zip-bestand (inhoudsopgave ontbreekt).");

  const aantal = buf.readUInt16LE(e + 10);
  const cdGrootte = buf.readUInt32LE(e + 12);
  let p = buf.readUInt32LE(e + 16);
  if(aantal === 0xffff || p === 0xffffffff) throw new Error("Zip64 wordt niet ondersteund.");
  if(p + cdGrootte > e) throw new Error("Zip-bestand is beschadigd.");

  const uit = [];
  for(let n = 0; n < aantal; n++){
    if(buf.readUInt32LE(p) !== 0x02014b50) throw new Error("Zip-bestand is beschadigd.");
    const vlaggen  = buf.readUInt16LE(p + 8);
    const methode  = buf.readUInt16LE(p + 10);
    const c        = buf.readUInt32LE(p + 16);
    const ingepakt = buf.readUInt32LE(p + 20);
    const grootte  = buf.readUInt32LE(p + 24);
    const nLen     = buf.readUInt16LE(p + 28);
    const xLen     = buf.readUInt16LE(p + 30);
    const oLen     = buf.readUInt16LE(p + 32);
    const lokaal   = buf.readUInt32LE(p + 42);
    const naam = buf.slice(p + 46, p + 46 + nLen).toString(vlaggen & 0x0800 ? "utf8" : "latin1");
    p += 46 + nLen + xLen + oLen;

    if(naam.endsWith("/")) continue;                       // een map, geen bestand
    if(vlaggen & 0x0001) throw new Error("Versleutelde zip-bestanden worden niet ondersteund.");
    if(grootte > MAX_BESTAND) throw new Error(`Bestand te groot in zip: ${naam}`);
    if(buf.readUInt32LE(lokaal) !== 0x04034b50) throw new Error("Zip-bestand is beschadigd.");

    const start = lokaal + 30 + buf.readUInt16LE(lokaal + 26) + buf.readUInt16LE(lokaal + 28);
    const inhoud = buf.slice(start, start + ingepakt);
    if(inhoud.length !== ingepakt) throw new Error("Zip-bestand is afgekapt.");

    let data;
    if(methode === 0) data = Buffer.from(inhoud);
    else if(methode === 8) data = zlib.inflateRawSync(inhoud, { maxOutputLength: MAX_BESTAND });
    else throw new Error(`Onbekende inpakmethode ${methode} voor ${naam}`);

    if(data.length !== grootte || crc(data) !== c)
      throw new Error(`Controle mislukt voor ${naam} — de download is beschadigd.`);
    uit.push({ naam, data });
  }
  return uit;
}

module.exports = { maak, lees };
