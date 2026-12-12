/* Stakkx — service worker.
   Alleen nodig om Stakkx als app te kunnen installeren op een tablet of
   telefoon. Hij bewaart bewust niets: de voorraad moet altijd vers van de
   server komen, en een oude kopie van het scherm na een update zou meer
   kwaad dan goed doen. Alles gaat dus gewoon door naar het netwerk. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", () => {});
