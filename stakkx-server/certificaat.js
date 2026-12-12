"use strict";
/* =====================================================================
   Stakkx — certificaat.js
   Een eigen https-certificaat, zonder extra pakketten en zonder internet.

   Bij de eerste start maakt Stakkx twee dingen in data/https/:
     - een eigen "certificaatautoriteit" (CA): Stakkx lokaal — <bedrijf>.
       Die installeer je één keer op elk apparaat (tablet, telefoon, pc),
       daarna vertrouwt dat apparaat de verbinding.
     - een servercertificaat voor deze computer, ondertekend door die CA,
       geldig voor localhost, de computernaam en de netwerkadressen.

   Verandert het netwerkadres, of loopt het servercertificaat bijna af, dan
   maakt Stakkx een nieuw servercertificaat met dezelfde CA. De apparaten
   hoeven dan niets opnieuw te doen.

   Node kan sleutels maken en ondertekenen, maar geen certificaat in elkaar
   zetten. Dat doen we hier zelf in DER (de binaire vorm van X.509). Het is
   een vaste, kleine structuur; crypto.X509Certificate leest het resultaat
   na, zodat een fout hier meteen opvalt in plaats van in de browser.
   ===================================================================== */

const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");

/* ---------------- DER: de bouwstenen ---------------- */

function lengte(n){
  if(n < 0x80) return Buffer.from([n]);
  const bytes = [];
  while(n > 0){ bytes.unshift(n & 0xff); n >>= 8; }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}
function tlv(tag, inhoud){
  const b = Buffer.isBuffer(inhoud) ? inhoud : Buffer.concat(inhoud);
  return Buffer.concat([Buffer.from([tag]), lengte(b.length), b]);
}
const seq = (...d) => tlv(0x30, d);
const set = (...d) => tlv(0x31, d);
const nul = () => Buffer.from([0x05, 0x00]);
const bool = v => tlv(0x01, Buffer.from([v ? 0xff : 0x00]));
const octet = b => tlv(0x04, b);
const utf8 = t => tlv(0x0c, Buffer.from(String(t), "utf8"));
const bitstring = b => tlv(0x03, Buffer.concat([Buffer.from([0]), b]));
const expliciet = (nr, inhoud) => tlv(0xa0 + nr, inhoud);

function geheel(buf){
  /* Positief geheel getal: een voorloopbyte >= 0x80 zou negatief lezen. */
  let b = Buffer.from(buf);
  while(b.length > 1 && b[0] === 0 && b[1] < 0x80) b = b.subarray(1);
  if(b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return tlv(0x02, b);
}
function oid(tekst){
  const d = tekst.split(".").map(Number);
  const uit = [d[0] * 40 + d[1]];
  for(const n of d.slice(2)){
    const stukken = [n & 0x7f];
    let r = Math.floor(n / 128);
    while(r > 0){ stukken.unshift((r & 0x7f) | 0x80); r = Math.floor(r / 128); }
    uit.push(...stukken);
  }
  return tlv(0x06, Buffer.from(uit));
}
function tijd(d){
  /* Tot 2049 UTCTime, daarna GeneralizedTime (zo wil X.509 het). */
  const z = d.toISOString().replace(/[-:T]/g, "").slice(0, 14) + "Z";
  return d.getUTCFullYear() < 2050
    ? tlv(0x17, Buffer.from(z.slice(2), "ascii"))
    : tlv(0x18, Buffer.from(z, "ascii"));
}

const OID = {
  sha256RSA:       "1.2.840.113549.1.1.11",
  naam:            "2.5.4.3",
  organisatie:     "2.5.4.10",
  basisBeperking:  "2.5.29.19",
  sleutelGebruik:  "2.5.29.15",
  uitgebreidGebr:  "2.5.29.37",
  serverAuth:      "1.3.6.1.5.5.7.3.1",
  alternatieven:   "2.5.29.17",
  onderwerpSleutel:"2.5.29.14",
  uitgeverSleutel: "2.5.29.35"
};

function naam(cn, org){
  return seq(
    set(seq(oid(OID.organisatie), utf8(org))),
    set(seq(oid(OID.naam), utf8(cn))));
}
function extensie(id, kritiek, waarde){
  return kritiek ? seq(oid(id), bool(true), octet(waarde)) : seq(oid(id), octet(waarde));
}
function sleutelId(publiek){
  /* Zoals gebruikelijk: SHA-1 over de publieke sleutel (alleen als kenmerk). */
  return crypto.createHash("sha1").update(publiek.export({ type:"spki", format:"der" })).digest();
}
/* keyUsage als BIT STRING: bit 0 = digitalSignature, 2 = keyEncipherment,
   5 = keyCertSign, 6 = cRLSign. */
function gebruiksbits(bits){
  let v = 0;
  for(const b of bits) v |= 0x80 >> b;
  const ongebruikt = (() => { let n = 0; while(n < 7 && !(v & (1 << n))) n++; return n; })();
  return tlv(0x03, Buffer.from([ongebruikt, v]));
}

/* Eén certificaat in elkaar zetten en ondertekenen. */
function maakCertificaat({ onderwerp, uitgever, publiek, ondertekenaar, uitgeverPubliek,
                           van, tot, ca, namen }){
  const ext = [
    extensie(OID.basisBeperking, true, ca ? seq(bool(true), geheel(Buffer.from([0]))) : seq()),
    extensie(OID.sleutelGebruik, true, ca ? gebruiksbits([0, 5, 6]) : gebruiksbits([0, 2])),
    extensie(OID.onderwerpSleutel, false, octet(sleutelId(publiek))),
    extensie(OID.uitgeverSleutel, false, seq(tlv(0x80, sleutelId(uitgeverPubliek))))
  ];
  if(!ca){
    ext.push(extensie(OID.uitgebreidGebr, false, seq(oid(OID.serverAuth))));
    ext.push(extensie(OID.alternatieven, false, seq(...namen.map(n => {
      if(net.isIPv4(n)) return tlv(0x87, Buffer.from(n.split(".").map(Number)));
      if(net.isIPv6(n)) return tlv(0x87, ipv6Bytes(n));
      return tlv(0x82, Buffer.from(n, "ascii"));
    }))));
  }
  const algoritme = seq(oid(OID.sha256RSA), nul());
  const tbs = seq(
    expliciet(0, geheel(Buffer.from([2]))),                    // versie 3
    geheel(Buffer.concat([Buffer.from([0x01]), crypto.randomBytes(15)])),
    algoritme,
    uitgever,
    seq(tijd(van), tijd(tot)),
    onderwerp,
    publiek.export({ type:"spki", format:"der" }),
    expliciet(3, seq(...ext)));
  const handtekening = crypto.sign("sha256", tbs, ondertekenaar);
  const der = seq(tbs, algoritme, bitstring(handtekening));
  return "-----BEGIN CERTIFICATE-----\n" +
    der.toString("base64").match(/.{1,64}/g).join("\n") + "\n-----END CERTIFICATE-----\n";
}

function ipv6Bytes(adres){
  const [links, rechts] = adres.split("::");
  const l = links ? links.split(":") : [];
  const r = rechts !== undefined && rechts ? rechts.split(":") : [];
  const nullen = adres.includes("::") ? 8 - l.length - r.length : 0;
  const delen = [...l, ...Array(nullen).fill("0"), ...r];
  const b = Buffer.alloc(16);
  delen.forEach((d, i) => b.writeUInt16BE(parseInt(d || "0", 16), i * 2));
  return b;
}

/* ---------------- Welke namen moet het certificaat dekken? ---------------- */

function eigenNamen(){
  const namen = new Set(["localhost", "127.0.0.1"]);
  const host = os.hostname();
  if(host && /^[a-z0-9.-]+$/i.test(host)){
    namen.add(host.toLowerCase());
    if(!host.includes(".")) namen.add(host.toLowerCase() + ".local");
  }
  for(const lijst of Object.values(os.networkInterfaces())){
    for(const n of lijst || []){
      if(n.family === "IPv4" && !n.internal) namen.add(n.address);
    }
  }
  return [...namen];
}

/* ---------------- Opslaan, inlezen en zo nodig vernieuwen ---------------- */

const DAG = 86400000;

function lees(p){ try{ return fs.readFileSync(p, "utf8"); }catch(e){ return null; } }
function schrijf(p, inhoud, geheim){
  fs.writeFileSync(p, inhoud, geheim ? { mode: 0o600 } : undefined);
}

/* Geeft { key, cert, ca, namen, vernieuwd } terug. `bedrijf` komt in de
   naam van de CA, zodat je op een tablet ziet van wie hij is. */
function zorgVoorCertificaat(dataMap, { bedrijf = "Stakkx", namen = eigenNamen(), nu = new Date() } = {}){
  const map = path.join(dataMap, "https");
  fs.mkdirSync(map, { recursive: true });
  const pad = n => path.join(map, n);
  let vernieuwd = false;

  /* 1. De CA: tien jaar geldig, wordt alleen gemaakt als hij er niet is. */
  let caKey = lees(pad("ca.key")), caCert = lees(pad("ca.crt"));
  let caGoed = false;
  if(caKey && caCert){
    try{
      const x = new crypto.X509Certificate(caCert);
      caGoed = x.ca && Date.parse(x.validTo) - nu.getTime() > 30 * DAG &&
               x.checkPrivateKey(crypto.createPrivateKey(caKey));
    }catch(e){ caGoed = false; }
  }
  if(!caGoed){
    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const cn = ("Stakkx lokaal — " + String(bedrijf || "Stakkx")).slice(0, 60);
    const nm = naam(cn, "Stakkx");
    caCert = maakCertificaat({
      onderwerp: nm, uitgever: nm, publiek: publicKey, ondertekenaar: privateKey,
      uitgeverPubliek: publicKey, ca: true,
      van: new Date(nu.getTime() - DAG), tot: new Date(nu.getTime() + 3650 * DAG)
    });
    caKey = privateKey.export({ type:"pkcs8", format:"pem" });
    schrijf(pad("ca.key"), caKey, true);
    schrijf(pad("ca.crt"), caCert);
    /* Een nieuwe CA maakt het oude servercertificaat waardeloos. */
    try{ fs.unlinkSync(pad("server.crt")); }catch(e){}
    vernieuwd = true;
  }

  /* 2. Het servercertificaat: 397 dagen (zo lang als browsers toestaan),
     opnieuw bij nieuwe namen of als het binnen 30 dagen afloopt. */
  const gewenst = [...new Set(namen)].sort();
  let key = lees(pad("server.key")), cert = lees(pad("server.crt"));
  let serverGoed = false;
  if(key && cert){
    try{
      const x = new crypto.X509Certificate(cert);
      const ca = new crypto.X509Certificate(caCert);
      const heeft = String(x.subjectAltName || "").split(/,\s*/)
        .map(d => d.replace(/^(DNS|IP Address):/, "").toLowerCase()).sort();
      serverGoed = x.verify(ca.publicKey) && x.checkPrivateKey(crypto.createPrivateKey(key)) &&
                   Date.parse(x.validTo) - nu.getTime() > 30 * DAG &&
                   gewenst.every(n => heeft.includes(n.toLowerCase()));
    }catch(e){ serverGoed = false; }
  }
  if(!serverGoed){
    const ca = new crypto.X509Certificate(caCert);
    const caPriv = crypto.createPrivateKey(caKey);
    const { privateKey, publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    cert = maakCertificaat({
      onderwerp: naam(gewenst.find(n => !net.isIP(n) && n !== "localhost") || "localhost", "Stakkx"),
      uitgever: uitgeverVan(ca),
      publiek: publicKey, ondertekenaar: caPriv, uitgeverPubliek: ca.publicKey, ca: false,
      van: new Date(nu.getTime() - DAG), tot: new Date(nu.getTime() + 397 * DAG),
      namen: gewenst
    });
    key = privateKey.export({ type:"pkcs8", format:"pem" });
    schrijf(pad("server.key"), key, true);
    schrijf(pad("server.crt"), cert);
    vernieuwd = true;
  }

  return { key, cert, ca: caCert, namen: gewenst, vernieuwd, map };
}

/* Het onderwerp van de CA, letterlijk zoals het in zijn eigen certificaat
   staat: de uitgever in het servercertificaat moet daar byte voor byte mee
   overeenkomen, anders vindt de browser de keten niet. */
function uitgeverVan(caX509){
  const der = caX509.raw;
  /* Certificate ::= SEQ { tbs SEQ { [0] versie, serie, algoritme, uitgever, geldigheid, onderwerp, ... } } */
  const lees = (b, o) => {
    const tag = b[o]; let l = b[o + 1], kop = 2;
    if(l & 0x80){ const n = l & 0x7f; l = 0; for(let i = 0; i < n; i++) l = l * 256 + b[o + 2 + i]; kop = 2 + n; }
    return { tag, start: o, kop, eind: o + kop + l };
  };
  const cert = lees(der, 0);
  const tbs = lees(der, cert.start + cert.kop);
  let o = tbs.start + tbs.kop;
  const delen = [];
  while(o < tbs.eind && delen.length < 6){ const d = lees(der, o); delen.push(d); o = d.eind; }
  const onderwerp = delen[5];               // versie, serie, algoritme, uitgever, geldigheid, onderwerp
  return Buffer.from(der.subarray(onderwerp.start, onderwerp.eind));
}

/* Korte samenvatting voor het instellingenscherm. */
function info(dataMap){
  const map = path.join(dataMap, "https");
  const ca = lees(path.join(map, "ca.crt")), cert = lees(path.join(map, "server.crt"));
  if(!ca || !cert) return null;
  try{
    const x = new crypto.X509Certificate(cert), c = new crypto.X509Certificate(ca);
    return {
      namen: String(x.subjectAltName || "").split(/,\s*/).map(d => d.replace(/^(DNS|IP Address):/, "")),
      geldigTot: new Date(x.validTo).toISOString(),
      caNaam: (/CN=([^\n]+)/.exec(c.subject) || [])[1] || "Stakkx",
      caVingerafdruk: c.fingerprint256
    };
  }catch(e){ return null; }
}

module.exports = { zorgVoorCertificaat, eigenNamen, info, _intern: { maakCertificaat, uitgeverVan } };
