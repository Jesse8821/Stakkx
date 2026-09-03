"use strict";
/* =====================================================================
   Stakkx — opslag/postgres-driver.js
   Wrapt een pg.Client (via een eigen worker-thread, zie postgres-worker.js)
   tot iets dat aan opslag/driver.js's interface voldoet: prepare(sql) ->
   Statement{run/get/all} | exec(sql) | begin()/commit()/rollback() |
   close() — allemaal SYNCHROON aanroepbaar, precies zoals node:sqlite's
   DatabaseSync dat al is.

   Waarom synchroon, terwijl pg zelf een asynchrone netwerkverbinding is?
   db.js en opslag/sqlite-schema.js roepen db.prepare(sql).run/get/all()
   overal aan zónder await — dat is de bestaande, al geteste vorm uit
   Milestone 1 (~150 aanroepen in db.js) en dat blijft in déze mijlpaal
   bewust ongewijzigd: het herschrijven van al die aanroepen naar await
   hoort niet bij "postgres-driver + -schema, nog geen UI". Een pg.Client
   kan dat gat niet zelf dichten (een TCP-verbinding is in Node onvermijdelijk
   asynchroon), dus doet deze driver het via een kleine, in-process
   synchrone RPC-brug naar een worker-thread die de echte pg.Client bezit:

     1) elke opdracht (query/exec/close) gaat via een MessagePort naar de
        worker;
     2) het hoofdproces blokkeert daarna met Atomics.wait() op een
        SharedArrayBuffer — dit stopt alleen de eventloop van dít proces,
        niet die van de worker-thread (aparte V8-isolate, eigen loop), dus
        de worker kan intussen gewoon op de pg-verbinding wachten;
     3) zodra de worker klaar is zet hij het antwoord op de poort en wekt
        hij het hoofdproces met Atomics.notify();
     4) het hoofdproces haalt het antwoord synchroon op met
        receiveMessageOnPort() (leest een al klaarstaand bericht van de
        poort, zonder op een nieuwe eventloop-tick te hoeven wachten) en
        geeft het door aan de aanroeper.

   Dit is dezelfde soort blokkerende aanpak als SQLite zelf al heeft
   (node:sqlite is ook gewoon synchroon I/O) — past dus bij het bestaande
   "één verbinding, één plek, geen gelijktijdige transacties"-model uit het
   plan, in plaats van dat model open te breken.

   require("pg") gebeurt UITSLUITEND in postgres-worker.js, en die worker
   wordt pas gestart zodra openPostgres() hieronder daadwerkelijk aangeroepen
   wordt (dus alleen als config.type === "postgres" in db.js). Dit bestand
   zelf laadt "pg" nooit. */

const path = require("node:path");
const { Worker, MessageChannel, receiveMessageOnPort } = require("node:worker_threads");

/* ?-plaatshouders vertalen naar $1, $2, ... — eenmalig per prepare(), niet
   per aanroep (vandaar dat dit in maakStatement() zit en niet in query()).
   Tekst tussen enkele aanhalingstekens wordt overgeslagen zodat een
   letterlijk "?" in een SQL-stringliteral niet meetelt als plaatshouder.
   Gecontroleerd: geen enkele db.prepare(...)-aanroep in db.js bevat zo'n
   letterlijk vraagteken (alle SQL daar is met de hand nagelopen), maar
   deze functie is er toch veilig tegen bestand mocht dat ooit veranderen. */
function vertaalPlaatshouders(sql){
  let uit = "", n = 0, inTekst = false;
  for(let i = 0; i < sql.length; i++){
    const ch = sql[i];
    if(inTekst){
      uit += ch;
      if(ch === "'"){
        if(sql[i + 1] === "'"){ uit += sql[i + 1]; i++; }   // '' = ontsnapt aanhalingsteken
        else inTekst = false;
      }
      continue;
    }
    if(ch === "'"){ inTekst = true; uit += ch; continue; }
    if(ch === "?"){ n++; uit += "$" + n; continue; }
    uit += ch;
  }
  return uit;
}

const RPC_TIMEOUT_MS = 30000;

/**
 * @param {{host:string, port:number, database:string, user:string, password:string, ssl?:boolean|object}} cfg
 * @returns {Promise<import("./driver.js")>}
 */
async function openPostgres(cfg){
  const { host, port, database, user, password, ssl } = cfg || {};
  const worker = new Worker(path.join(__dirname, "postgres-worker.js"), {
    workerData: { host, port, database, user, password, ssl }
  });
  const { port1, port2 } = new MessageChannel();
  const sab = new SharedArrayBuffer(4);
  const sync = new Int32Array(sab);

  /* De verbinding zelf is een eenmalige, normale asynchrone stap (gebeurt
     maar één keer, bij het openen) — dáár mag heel gewoon op await gewacht
     worden. Lukt het niet, dan gooien we de fout van pg.Client#connect()
     door zoals hij binnenkwam (geen mooi-praterij, dat is aan de aanroeper
     — een latere mijlpaal met de "verbinding testen"-knop). */
  const verbonden = new Promise((resolve, reject) => {
    worker.once("message", (antwoord) => {
      if(antwoord && antwoord.ok) resolve();
      else reject(new Error((antwoord && antwoord.fout) || "Kon geen verbinding maken met Postgres."));
    });
    worker.once("error", reject);
  });
  worker.postMessage({ poort: port2, sab }, [port2]);
  try{
    await verbonden;
  }catch(e){
    try{ worker.terminate(); }catch(_){}
    throw e;
  }

  function rpc(opdracht){
    Atomics.store(sync, 0, 0);
    port1.postMessage(opdracht);
    const status = Atomics.wait(sync, 0, 0, RPC_TIMEOUT_MS);
    if(status === "timed-out")
      throw new Error(`Postgres-opdracht duurde te lang (> ${RPC_TIMEOUT_MS}ms).`);
    const bericht = receiveMessageOnPort(port1);
    const antwoord = bericht && bericht.message;
    if(!antwoord) throw new Error("Geen antwoord van de Postgres-worker gekregen.");
    if(!antwoord.ok) throw new Error(antwoord.fout || "Onbekende Postgres-fout.");
    return antwoord;
  }

  function query(sql, params){ return rpc({ actie: "query", sql, params: params || [] }); }
  function exec(sql){ rpc({ actie: "exec", sql }); }

  function maakStatement(sql){
    const vertaald = vertaalPlaatshouders(sql);
    return {
      run(...params){
        const r = query(vertaald, params);
        /* Geen lastInsertRowid nodig: elke tabel heeft een TEXT PRIMARY KEY
           die in JS met uid() gevuld wordt, nooit een auto-increment id
           die de database zelf teruggeeft (geverifieerd: geen enkele
           .lastInsertRowid-lezing in db.js). */
        return { changes: r.rowCount };
      },
      get(...params){
        const r = query(vertaald, params);
        return r.rows[0];
      },
      all(...params){
        const r = query(vertaald, params);
        return r.rows;
      }
    };
  }

  return {
    prepare(sql){ return maakStatement(sql); },
    exec(sql){ exec(sql); },
    begin(){ exec("BEGIN"); },     // Postgres kent geen IMMEDIATE; niet nodig, zie plan
    commit(){ exec("COMMIT"); },
    rollback(){ exec("ROLLBACK"); },
    close(){
      try{ rpc({ actie: "close" }); }
      finally{ worker.terminate(); }
    }
  };
}

module.exports = { openPostgres };
