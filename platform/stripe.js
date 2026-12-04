"use strict";
/* =====================================================================
   Stakkx SaaS — Stripe-koppeling
   Alle aanraakpunten met Stripe op één plek. Draait in TEST MODE totdat
   er een echte sleutel in STRIPE_SECRET_KEY staat — zie docs/stripe-setup.md
   voor hoe je het echte account en de producten aanmaakt.
   ===================================================================== */

const Stripe = require("stripe");

const SECRET_KEY = process.env.STRIPE_SECRET_KEY || "";
const WEBHOOK_SECRET = process.env.STRIPE_WEBHOOK_SECRET || "";

if(!SECRET_KEY){
  console.warn("\n  Let op: STRIPE_SECRET_KEY is niet gezet — Checkout en de webhook werken niet " +
               "totdat je een (test)sleutel invult. Zie docs/stripe-setup.md.\n");
}

const stripe = SECRET_KEY ? new Stripe(SECRET_KEY) : null;

/* Prijs-id's per plan komen uit de omgeving, niet hardcoded: welk Stripe-
   product bij "starter" hoort is een configuratiekeuze, geen codewijziging.
   Zie docs/stripe-setup.md voor de stappen om deze aan te maken. */
const PLAN_PRIJZEN = {
  starter:      process.env.STRIPE_PRIJS_STARTER || "",
  team:         process.env.STRIPE_PRIJS_TEAM || "",
  onderneming:  process.env.STRIPE_PRIJS_ONDERNEMING || ""
};

function vereist(){
  if(!stripe) throw new Error("Stripe is niet geconfigureerd (STRIPE_SECRET_KEY ontbreekt).");
}

async function maakCheckoutSessie({ tenant, plan, successUrl, cancelUrl }){
  vereist();
  const prijsId = PLAN_PRIJZEN[plan];
  if(!prijsId) throw new Error(`Geen Stripe-prijs geconfigureerd voor plan "${plan}".`);

  const sessie = await stripe.checkout.sessions.create({
    mode: "subscription",
    line_items: [{ price: prijsId, quantity: 1 }],
    customer_email: tenant.email,
    client_reference_id: tenant.id,
    success_url: successUrl,
    cancel_url: cancelUrl,
    metadata: { tenantId: tenant.id, subdomein: tenant.subdomein }
  });
  return sessie;
}

/* De rauwe request-body (niet geparsed!) is nodig om de handtekening te
   controleren — vandaar dat platform/server.js voor dit adres geen JSON.parse
   doet voordat dit hier langskomt. */
function verifieerWebhook(rauweBody, handtekening){
  vereist();
  if(!WEBHOOK_SECRET) throw new Error("STRIPE_WEBHOOK_SECRET ontbreekt.");
  return stripe.webhooks.constructEvent(rauweBody, handtekening, WEBHOOK_SECRET);
}

module.exports = { maakCheckoutSessie, verifieerWebhook, PLAN_PRIJZEN };
