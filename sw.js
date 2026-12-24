// sw.js : le « service worker ». Le navigateur le fait tourner à côté de la page.
// Il garde une copie des fichiers de l'appli pour qu'elle s'ouvre hors ligne.
// Il ne touche pas aux livres, qui sont dans IndexedDB.

const COPIE = "bibliotheque-fichiers";
const FICHIERS = [
  "./", "index.html", "style.css", "isbn.js", "db.js", "transfert.js", "scanner.js", "app.js",
  "config.js", "drive.js", "synchro.js",
  "manifest.webmanifest", "icone-192.png", "icone-512.png",
];

// À l'installation : tout copier.
self.addEventListener("install", (evenement) => {
  evenement.waitUntil(
    caches.open(COPIE).then((copie) => copie.addAll(FICHIERS.map((f) => new Request(f, { cache: "reload" }))))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (evenement) => evenement.waitUntil(self.clients.claim()));

// À chaque demande de fichier : Internet d'abord, pour avoir la dernière version,
// et la copie seulement si le réseau ne répond pas.
self.addEventListener("fetch", (evenement) => {
  const { request } = evenement;
  // Les demandes aux catalogues (BnF, DNB...) passent sans être interceptées.
  if (request.method !== "GET" || new URL(request.url).origin !== location.origin) return;

  evenement.respondWith((async () => {
    const copie = await caches.open(COPIE);
    try {
      const reponse = await fetch(request.url, { cache: "no-cache" });
      if (reponse.ok) await copie.put(request, reponse.clone());
      return reponse;
    } catch {
      return (await copie.match(request, { ignoreSearch: true })) || Response.error();
    }
  })());
});
