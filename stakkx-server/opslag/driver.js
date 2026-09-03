"use strict";
/* =====================================================================
   Stakkx — opslag/driver.js
   Alleen een interfacebeschrijving (JSDoc), geen runtime-code. Dit is de
   ene bron van waarheid voor de vorm die elke driver (SQLite, straks ook
   Postgres) moet bieden aan db.js. db.js praat zelf nooit rechtstreeks met
   node:sqlite of pg — alleen met een object van deze vorm.

   Verandert deze vorm ooit, dan moet dat op alle drivers tegelijk
   doorgevoerd worden (vandaag: sqlite-driver.js; straks ook
   postgres-driver.js).
   ===================================================================== */

/**
 * @typedef {object} Statement
 * @property {(...params: any[]) => { changes: number }} run
 *   Een schrijfopdracht uitvoeren (INSERT/UPDATE/DELETE). Geeft terug
 *   hoeveel rijen er zijn veranderd.
 * @property {(...params: any[]) => (object|undefined)} get
 *   Eén rij ophalen, of undefined als er niets is gevonden.
 * @property {(...params: any[]) => object[]} all
 *   Alle rijen ophalen als een gewone array.
 */

/**
 * @typedef {object} Driver
 * @property {(sql: string) => Statement} prepare
 *   Een SQL-opdracht met `?`-plaatshouders klaarzetten voor hergebruik.
 * @property {(sql: string) => void} exec
 *   Eén of meer SQL-opdrachten zonder parameters uitvoeren (schema/DDL,
 *   of meerdere losse DELETE's achter elkaar). Geen plaatshouders.
 * @property {() => void} begin
 *   Een transactie starten.
 * @property {() => void} commit
 *   De lopende transactie bevestigen.
 * @property {() => void} rollback
 *   De lopende transactie terugdraaien.
 * @property {() => void} close
 *   De verbinding sluiten.
 */

module.exports = {};
