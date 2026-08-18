"use strict";
/* Piepklein testraamwerk — geen extra pakketten nodig. */
let goed = 0, fout = 0;
const fouten = [];
const lopend = [];

function test(naam, fn){
  let uit;
  try{
    uit = fn();
  }catch(e){ fout++; fouten.push([naam, e]); return; }
  if(uit && typeof uit.then === "function"){
    const p = uit.then(() => { goed++; }, e => { fout++; fouten.push([naam, e]); });
    lopend.push(p);
    return p;          // zo kun je tests netjes na elkaar draaien met await
  }
  goed++;
}

function eis(voorwaarde, melding){
  if(!voorwaarde) throw new Error(melding || "verwachting klopt niet");
}
function eisGelijk(a, b, melding){
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if(x !== y) throw new Error((melding ? melding + " — " : "") + `verwacht ${y}, kreeg ${x}`);
}
async function eisFout(fn, deel){
  let gebeurd = false;
  try{ await fn(); }catch(e){
    gebeurd = true;
    if(deel && !String(e.message).toLowerCase().includes(String(deel).toLowerCase()))
      throw new Error(`andere fout dan verwacht: ${e.message}`);
  }
  if(!gebeurd) throw new Error("er had een fout moeten komen" + (deel ? ` (${deel})` : ""));
}

async function rapport(titel){
  await Promise.all(lopend);
  console.log(`\n${titel}: ${goed} geslaagd, ${fout} mislukt`);
  fouten.forEach(([n, e]) => console.log(`  ✗ ${n}\n     ${e.message}`));
  if(fout) process.exitCode = 1;
  return fout === 0;
}

module.exports = { test, eis, eisGelijk, eisFout, rapport };
