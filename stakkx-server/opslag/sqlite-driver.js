"use strict";
/* =====================================================================
   Stakkx — opslag/sqlite-driver.js
   Dunne wrapper rond node:sqlite's DatabaseSync. prepare()/exec()/close()
   voldoen al aan de driver-interface (zie driver.js) en gaan ongewijzigd
   door; deze wrapper voegt alleen begin()/commit()/rollback() toe, zodat
   db.js's transactie() nooit meer letterlijke SQL-strings hoeft te kennen
   en later ook tegen een Postgres-driver kan praten (die geen "BEGIN
   IMMEDIATE" kent, maar gewone "BEGIN").
   ===================================================================== */

function wrapSqlite(databaseSyncInstance){
  const ruw = databaseSyncInstance;
  return {
    prepare(sql){ return ruw.prepare(sql); },
    exec(sql){ return ruw.exec(sql); },
    close(){ return ruw.close(); },
    begin(){ this.exec("BEGIN IMMEDIATE"); },
    commit(){ this.exec("COMMIT"); },
    rollback(){ this.exec("ROLLBACK"); }
  };
}

module.exports = { wrapSqlite };
