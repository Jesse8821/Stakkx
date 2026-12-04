"use strict";
/* =====================================================================
   Stakkx SaaS — tenant-register
   Eén klein, eigen SQLite-bestand (platform/data/platform.db) met daarin
   welke klanten er zijn, op welke poort hun eigen Stakkx-proces draait, en
   wat hun Stripe/abonnementsstatus is. Dit bestand kent de inhoud van een
   tenant niet — dat staat in het eigen stakkx.db van die tenant, zie
   docs/saas-architectuur.md.
   ===================================================================== */

const path = require("node:path");
const fs   = require("node:fs");
const crypto = require("node:crypto");
let DatabaseSync;
({ DatabaseSync } = require("node:sqlite"));

const DATA   = process.env.STAKKX_PLATFORM_DATA || path.join(__dirname, "data");
const DBFILE = path.join(DATA, "platform.db");

fs.mkdirSync(DATA, { recursive: true });
const db = new DatabaseSync(DBFILE);
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");

db.exec(`
  CREATE TABLE IF NOT EXISTS tenants(
    id               TEXT PRIMARY KEY,
    subdomein        TEXT UNIQUE NOT NULL,
    bedrijfsnaam     TEXT NOT NULL,
    email            TEXT NOT NULL,
    plan             TEXT NOT NULL DEFAULT 'starter',
    status           TEXT NOT NULL DEFAULT 'nieuw',
    poort            INTEGER,
    data_map         TEXT NOT NULL,
    stripe_customer_id      TEXT,
    stripe_subscription_id  TEXT,
    aangemaakt       TEXT NOT NULL,
    bijgewerkt       TEXT NOT NULL
  );
`);

/* Status is er altijd één van:
   - nieuw       aangemeld, nog niet (of niet meer) betaald
   - actief      abonnement loopt, proces hoort te draaien
   - geschorst   betaling mislukt / opgezegd, proces gestopt, data blijft staan
*/
const STATUSSEN = ["nieuw", "actief", "geschorst"];

function nu(){ return new Date().toISOString(); }
function uid(){ return crypto.randomBytes(9).toString("base64url"); }

/* Subdomeinen zijn de publieke identiteit van een tenant (in de URL), dus
   strikt: alleen kleine letters/cijfers/streepjes, geen "www"/"api"/etc. */
const VERBODEN_SUBDOMEINEN = new Set(["www", "api", "app", "admin", "mail", "stakkx"]);
function geldigSubdomein(s){
  const v = String(s || "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{1,30}[a-z0-9]$/.test(v) && !VERBODEN_SUBDOMEINEN.has(v) ? v : null;
}

function rijNaarTenant(r){
  if(!r) return null;
  return {
    id: r.id, subdomein: r.subdomein, bedrijfsnaam: r.bedrijfsnaam, email: r.email,
    plan: r.plan, status: r.status, poort: r.poort, dataMap: r.data_map,
    stripeCustomerId: r.stripe_customer_id, stripeSubscriptionId: r.stripe_subscription_id,
    aangemaakt: r.aangemaakt, bijgewerkt: r.bijgewerkt
  };
}

function alleTenants(){
  return db.prepare("SELECT * FROM tenants ORDER BY aangemaakt DESC").all().map(rijNaarTenant);
}
function tenantById(id){
  return rijNaarTenant(db.prepare("SELECT * FROM tenants WHERE id = ?").get(id));
}
function tenantBySubdomein(sub){
  return rijNaarTenant(db.prepare("SELECT * FROM tenants WHERE subdomein = ?").get(String(sub || "").toLowerCase()));
}
function tenantByStripeCustomer(customerId){
  return rijNaarTenant(db.prepare("SELECT * FROM tenants WHERE stripe_customer_id = ?").get(customerId));
}

/* Nieuwe tenant aanmaken. Gooit een fout met .veld als het subdomein al
   bezet of ongeldig is, zodat het aanmeldformulier dat kan tonen. */
function nieuweTenant({ subdomein, bedrijfsnaam, email, plan }){
  const sub = geldigSubdomein(subdomein);
  if(!sub){
    const e = new Error("Kies een subdomein van 2-32 tekens: alleen kleine letters, cijfers en streepjes.");
    e.veld = "subdomein"; throw e;
  }
  if(tenantBySubdomein(sub)){
    const e = new Error(`Het subdomein "${sub}" is al in gebruik. Kies een andere naam.`);
    e.veld = "subdomein"; throw e;
  }
  const naam = String(bedrijfsnaam || "").trim();
  if(!naam){ const e = new Error("Vul een bedrijfsnaam in."); e.veld = "bedrijfsnaam"; throw e; }
  const mail = String(email || "").trim();
  if(!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)){
    const e = new Error("Vul een geldig e-mailadres in."); e.veld = "email"; throw e;
  }

  const id = uid();
  const dataMap = path.join(DATA, "tenants", id);
  const t = nu();
  db.prepare(`INSERT INTO tenants
    (id, subdomein, bedrijfsnaam, email, plan, status, poort, data_map, aangemaakt, bijgewerkt)
    VALUES (?,?,?,?,?, 'nieuw', NULL, ?, ?, ?)`)
    .run(id, sub, naam, mail, plan || "starter", dataMap, t, t);
  return tenantById(id);
}

function zetStatus(id, status, extra){
  if(!STATUSSEN.includes(status)) throw new Error("Onbekende status: " + status);
  const t = tenantById(id);
  if(!t) throw new Error("Tenant bestaat niet (meer).");
  const poort = extra && extra.poort !== undefined ? extra.poort : t.poort;
  const stripeCustomerId = extra && extra.stripeCustomerId !== undefined ? extra.stripeCustomerId : t.stripeCustomerId;
  const stripeSubscriptionId = extra && extra.stripeSubscriptionId !== undefined ? extra.stripeSubscriptionId : t.stripeSubscriptionId;
  db.prepare(`UPDATE tenants SET status = ?, poort = ?, stripe_customer_id = ?,
              stripe_subscription_id = ?, bijgewerkt = ? WHERE id = ?`)
    .run(status, poort, stripeCustomerId, stripeSubscriptionId, nu(), id);
  return tenantById(id);
}

function zetStripeCustomer(id, stripeCustomerId){
  db.prepare("UPDATE tenants SET stripe_customer_id = ?, bijgewerkt = ? WHERE id = ?")
    .run(stripeCustomerId, nu(), id);
  return tenantById(id);
}

module.exports = {
  DATA, geldigSubdomein, alleTenants, tenantById, tenantBySubdomein,
  tenantByStripeCustomer, nieuweTenant, zetStatus, zetStripeCustomer, STATUSSEN
};
