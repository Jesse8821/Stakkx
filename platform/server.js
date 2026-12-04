"use strict";
/* =====================================================================
   Stakkx SaaS — control-plane server
   Het enige proces dat van buiten bereikbaar is. Draait achter een HTTPS-
   reverse-proxy (zie docs/hosting-deploy.md). Op basis van de Host-header:

     stakkx.app / www.stakkx.app   → prijspagina, aanmelden, Stripe-webhook
     <sub>.stakkx.app              → doorgezet naar het Stakkx-proces van
                                      die tenant (of geschorst.html)

   Zie docs/saas-architectuur.md voor het volledige ontwerp.
   ===================================================================== */

const http = require("node:http");
const path = require("node:path");
const fs   = require("node:fs");

const tenants      = require("./tenants.js");
const poorten       = require("./poorten.js");
const procesBeheer  = require("./proces-beheer.js");
const stripeApi     = require("./stripe.js");

const POORT        = Number(process.env.PLATFORM_PORT) || 8080;
const BASISDOMEIN   = process.env.STAKKX_BASISDOMEIN || "localhost";
const ADMIN_SLEUTEL = process.env.PLATFORM_ADMIN_KEY || "";
const PUBLIC        = path.join(__dirname, "public");

/* ---------------- Hulp ---------------- */

function stuurJson(res, code, data){
  const body = Buffer.from(JSON.stringify(data));
  res.writeHead(code, { "Content-Type": "application/json; charset=utf-8", "Content-Length": body.length });
  res.end(body);
}
function stuurBestand(res, bestand, code){
  const volledigPad = path.join(PUBLIC, bestand);
  fs.readFile(volledigPad, (err, data) => {
    if(err){ res.writeHead(404); res.end("Niet gevonden"); return; }
    res.writeHead(code || 200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(data);
  });
}
function leesJsonBody(req){
  return new Promise((resolve, reject) => {
    let n = 0; const delen = [];
    req.on("data", d => { n += d.length; if(n > 1024 * 1024) req.destroy(); else delen.push(d); });
    req.on("end", () => {
      if(!delen.length) return resolve({});
      try{ resolve(JSON.parse(Buffer.concat(delen).toString("utf8"))); }
      catch(e){ reject(new Error("Onleesbaar verzoek.")); }
    });
    req.on("error", reject);
  });
}
function leesRauweBody(req){
  return new Promise((resolve, reject) => {
    const delen = [];
    req.on("data", d => delen.push(d));
    req.on("end", () => resolve(Buffer.concat(delen)));
    req.on("error", reject);
  });
}

/* Welk deel van de Host-header is het subdomein, als dat aan de orde is?
   Retourneert null voor het hoofddomein zelf of voor "www". */
function tenantSubdomeinVan(hostHeader){
  const host = String(hostHeader || "").split(":")[0].toLowerCase();
  if(host === BASISDOMEIN || host === "www." + BASISDOMEIN) return null;
  if(!host.endsWith("." + BASISDOMEIN)) return null;
  const sub = host.slice(0, -("." + BASISDOMEIN).length);
  return sub.includes(".") ? null : sub;   // geen geneste subdomeinen
}

/* ---------------- Reverse proxy naar het tenant-proces ---------------- */

function proxyNaarTenant(req, res, tenant){
  const doel = http.request({
    hostname: "127.0.0.1",
    port: tenant.poort,
    path: req.url,
    method: req.method,
    headers: req.headers,
    timeout: 30000
  }, (doelRes) => {
    res.writeHead(doelRes.statusCode, doelRes.headers);
    doelRes.pipe(res);
  });
  doel.on("error", () => {
    /* Meest waarschijnlijke oorzaak: het proces is nog aan het opstarten
       (net gestart na betaling) of onverwacht gestopt. */
    if(!res.headersSent) stuurJson(res, 502, { fout: "De omgeving van deze klant is nu niet bereikbaar. Probeer over een moment opnieuw." });
  });
  req.pipe(doel);
}

/* ---------------- Stripe-webhook ----------------
   checkout.session.completed  → tenant wordt actief, proces start
   customer.subscription.updated (status past/unpaid/canceled) → geschorst
   customer.subscription.deleted → geschorst (data blijft staan)
*/
async function verwerkStripeWebhook(req, res){
  let event;
  try{
    const rauw = await leesRauweBody(req);
    event = stripeApi.verifieerWebhook(rauw, req.headers["stripe-signature"]);
  }catch(e){
    console.error("[stripe webhook] ongeldig:", e.message);
    res.writeHead(400); res.end("Ongeldige webhook"); return;
  }

  try{
    if(event.type === "checkout.session.completed"){
      const sessie = event.data.object;
      const tenantId = sessie.client_reference_id;
      const tenant = tenants.tenantById(tenantId);
      if(tenant){
        tenants.zetStripeCustomer(tenant.id, sessie.customer);
        const poort = tenant.poort || poorten.volgendeVrijePoort(tenants.alleTenants());
        const bijgewerkt = tenants.zetStatus(tenant.id, "actief", {
          poort, stripeCustomerId: sessie.customer, stripeSubscriptionId: sessie.subscription
        });
        procesBeheer.start(bijgewerkt);
        console.log(`[tenant ${tenant.subdomein}] actief, proces gestart op poort ${poort}.`);
      }
    }else if(event.type === "customer.subscription.deleted" ||
             (event.type === "customer.subscription.updated" &&
              ["canceled", "unpaid", "past_due"].includes(event.data.object.status))){
      const sub = event.data.object;
      const tenant = tenants.tenantByStripeCustomer(sub.customer);
      if(tenant && tenant.status === "actief"){
        tenants.zetStatus(tenant.id, "geschorst");
        procesBeheer.stop(tenant.id);
        console.log(`[tenant ${tenant.subdomein}] geschorst (${sub.status || event.type}).`);
      }
    }
  }catch(e){
    console.error("[stripe webhook] verwerken mislukt:", e);
    /* Toch 200 teruggeven: Stripe blijft anders dit event eindeloos
       herhalen. De fout staat in de log voor handmatig nakijken. */
  }
  res.writeHead(200); res.end("ok");
}

/* ---------------- Aanmelden ---------------- */

async function verwerkAanmelden(req, res){
  let v;
  try{ v = await leesJsonBody(req); }
  catch(e){ return stuurJson(res, 400, { fout: e.message }); }

  let tenant;
  try{
    tenant = tenants.nieuweTenant({
      subdomein: v.subdomein, bedrijfsnaam: v.bedrijfsnaam, email: v.email, plan: v.plan
    });
  }catch(e){
    return stuurJson(res, 400, { fout: e.message, veld: e.veld });
  }

  try{
    const basis = `https://${tenant.subdomein}.${BASISDOMEIN}`;
    const sessie = await stripeApi.maakCheckoutSessie({
      tenant, plan: tenant.plan,
      successUrl: `https://${BASISDOMEIN}/aanmelden?status=gelukt&naar=${encodeURIComponent(basis)}`,
      cancelUrl: `https://${BASISDOMEIN}/aanmelden?status=geannuleerd`
    });
    stuurJson(res, 200, { checkoutUrl: sessie.url });
  }catch(e){
    stuurJson(res, 500, { fout: "Aanmelden lukte nu niet: " + e.message });
  }
}

/* ---------------- Admin (alleen met sleutel) ---------------- */

function isAdmin(req){
  return !!ADMIN_SLEUTEL && req.headers["x-platform-key"] === ADMIN_SLEUTEL;
}

/* ---------------- Server ---------------- */

const server = http.createServer(async (req, res) => {
  try{
    const sub = tenantSubdomeinVan(req.headers.host);

    if(sub){
      const tenant = tenants.tenantBySubdomein(sub);
      if(!tenant) return stuurBestand(res, "niet-gevonden.html", 404);
      if(tenant.status !== "actief") return stuurBestand(res, "geschorst.html", 402);
      return proxyNaarTenant(req, res, tenant);
    }

    const url = req.url.split("?")[0];

    if(url === "/webhook/stripe" && req.method === "POST") return verwerkStripeWebhook(req, res);
    if(url === "/api/aanmelden" && req.method === "POST") return verwerkAanmelden(req, res);

    if(url === "/api/tenants" && req.method === "GET"){
      if(!isAdmin(req)) return stuurJson(res, 401, { fout: "Niet geautoriseerd." });
      return stuurJson(res, 200, tenants.alleTenants());
    }

    if(url === "/" || url === "/index.html") return stuurBestand(res, "pricing.html");
    if(url === "/aanmelden") return stuurBestand(res, "aanmelden.html");

    return stuurBestand(res, "niet-gevonden.html", 404);
  }catch(e){
    console.error("[fout]", e);
    if(!res.headersSent) stuurJson(res, 500, { fout: "Er ging iets mis." });
  }
});

server.listen(POORT, () => {
  console.log(`Stakkx SaaS control-plane luistert op poort ${POORT} (basisdomein: ${BASISDOMEIN}).`);
  /* Alle tenants die volgens het register actief horen te zijn, weer
     opstarten (bijv. na een herstart van deze machine). */
  for(const tenant of tenants.alleTenants()){
    if(tenant.status === "actief" && tenant.poort) procesBeheer.start(tenant);
  }
});
