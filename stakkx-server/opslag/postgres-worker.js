"use strict";
/* =====================================================================
   Stakkx — opslag/postgres-worker.js
   Draait in een eigen worker-thread, gestart door opslag/postgres-driver.js.
   Alleen híer wordt "pg" geladen — dus alleen wanneer er echt voor Postgres
   gekozen is (postgres-driver.js spawnt deze worker pas in zijn open-
   factory), nooit bij een gewone SQLite-only opstart.

   Waarom een aparte worker-thread in plaats van gewoon een async pg.Client
   in postgres-driver.js? Omdat db.js en opslag/sqlite-schema.js overal
   db.prepare(sql).run/get/all() aanroepen zónder await (zie opslag/
   driver.js — de interface is bewust synchroon, hetzelfde als node:sqlite
   al biedt) — dat is zo voor alle ~150 aanroepen in db.js, niet iets wat
   deze mijlpaal mag herschrijven. Een netwerkverbinding naar Postgres is
   in Node onvermijdelijk asynchroon, dus moet die asynchrone kant ergens
   anders wonen dan de aanroepende code. Deze worker is dat "ergens
   anders": hij voert de echte pg-aanroepen asynchroon uit, en
   postgres-driver.js praat er synchroon mee via Atomics.wait() +
   receiveMessageOnPort() (zie de uitleg daar). */
const { parentPort, workerData } = require("node:worker_threads");
const { Client, types } = require("pg");

/* pg geeft BIGINT (o.a. wat count(*) en sum(integer-kolom) opleveren) van
   zichzelf terug als STRING, niet als getal — dat is bewust zo om geen
   precisie te verliezen boven Number.MAX_SAFE_INTEGER. db.js verwacht overal
   gewone getallen terug van dit soort tellingen (n === 0, n > 0, optellen,
   ===-vergelijkingen zoals in mutatiesTotaal()/verkoopTotalen()/
   aantalBeheerders()) — precies zoals SQLite dat al teruggeeft. Voor de
   aantallen in dit warenhuis (nooit in de buurt van 2^53) is dat veilig, dus
   zet de parser hier om naar een gewoon getal. OID 20 = int8/bigint. */
types.setTypeParser(20, (waarde) => parseInt(waarde, 10));

let client = null;

async function connecteer(){
  client = new Client({
    host: workerData.host,
    port: workerData.port,
    database: workerData.database,
    user: workerData.user,
    password: workerData.password,
    /* Eenvoudige aan/uit-knop, geen certificaatopties — dat is meer dan
       deze mijlpaal nodig heeft (zie de opdracht). true = vertrouw de
       standaard-CA's; een object mag ook rechtstreeks doorgegeven worden
       voor wie zelf iets fijnmaziger wil. */
    ssl: !workerData.ssl ? false : (workerData.ssl === true ? { rejectUnauthorized: true } : workerData.ssl)
  });
  await client.connect();
}

async function verwerkOpdracht(opdracht){
  try{
    if(opdracht.actie === "query"){
      // parameters -> altijd het extended query protocol (één opdracht per aanroep)
      const r = await client.query(opdracht.sql, opdracht.params);
      return { ok: true, rows: r.rows, rowCount: r.rowCount };
    }
    if(opdracht.actie === "exec"){
      /* Geen params-argument: pg gebruikt dan het simple query protocol,
         dat (in tegenstelling tot het extended protocol) meerdere
         ;-gescheiden opdrachten in één aanroep toestaat — nodig voor
         schema-DDL en voor db.js's wis()-functie. */
      await client.query(opdracht.sql);
      return { ok: true };
    }
    if(opdracht.actie === "close"){
      await client.end();
      return { ok: true };
    }
    return { ok: false, fout: "Onbekende opdracht: " + opdracht.actie };
  }catch(e){
    return { ok: false, fout: e.message };
  }
}

/* Eerste bericht van het hoofdproces: de synchrone RPC-poort (MessagePort)
   plus het gedeelde geheugen (SharedArrayBuffer) waarop het hoofdproces
   straks met Atomics.wait() gaat wachten. Pas daarna proberen we te
   verbinden — lukt dat niet, dan hoort het hoofdproces dat via hetzelfde
   antwoord en gaat verder geen opdrachten meer sturen. */
parentPort.once("message", async ({ poort, sab }) => {
  const sync = new Int32Array(sab);
  let verbindFout = null;
  try{ await connecteer(); }
  catch(e){ verbindFout = e.message; }
  parentPort.postMessage({ ok: !verbindFout, fout: verbindFout });
  if(verbindFout) return;

  poort.on("message", async (opdracht) => {
    const antwoord = await verwerkOpdracht(opdracht);
    poort.postMessage(antwoord);
    /* Pas ná het klaarzetten van het antwoord het hoofdproces wekken —
       zo staat het antwoord al klaar zodra Atomics.wait() terugkeert. */
    Atomics.store(sync, 0, 1);
    Atomics.notify(sync, 0);
  });
});
