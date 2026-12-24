// db.js : le seul fichier qui touche au stockage.
// Les livres sont dans IndexedDB, la base de données intégrée au navigateur.

// Ouvre la base, et la crée à la toute première utilisation.
const ouverture = new Promise((ok, erreur) => {
  const demande = indexedDB.open("bibliotheque", 1);
  demande.onupgradeneeded = () => demande.result.createObjectStore("livres", { keyPath: "id" });
  demande.onsuccess = () => ok(demande.result);
  demande.onerror = () => erreur(demande.error);
});

// Renvoie tout le contenu de la base, y compris les livres supprimés.
async function listerTout() {
  const base = await ouverture;
  return new Promise((ok, erreur) => {
    const demande = base.transaction("livres").objectStore("livres").getAll();
    demande.onsuccess = () => ok(demande.result);
    demande.onerror = () => erreur(demande.error);
  });
}

// Renvoie les livres à afficher, donc sans ceux marqués comme supprimés.
async function listerLivres() {
  return (await listerTout()).filter((livre) => !livre.supprime);
}

// Écrit des livres tels quels. Une seule transaction pour toute la liste :
// soit tout est écrit, soit rien ne l'est.
async function ecrireLivres(liste) {
  const base = await ouverture;
  return new Promise((ok, erreur) => {
    const transaction = base.transaction("livres", "readwrite");
    for (const livre of liste) transaction.objectStore("livres").put(livre);
    transaction.oncomplete = () => ok();
    transaction.onerror = transaction.onabort = () => erreur(transaction.error);
  });
}

// Ajoute un livre, ou remplace celui qui a le même identifiant.
async function enregistrerLivre(livre) {
  const maintenant = new Date().toISOString();
  const complet = {
    ...livre,
    id: livre.id || crypto.randomUUID(),
    ajouteLe: livre.ajouteLe || maintenant,
    modifieLe: maintenant,
  };
  await ecrireLivres([complet]);
  return complet;
}

// Un livre supprimé est caché, pas effacé. On peut donc le rétablir, et
// l'import sait qu'il a été supprimé au lieu de le faire revenir.
function supprimerLivre(livre) {
  return enregistrerLivre({ ...livre, supprime: true });
}
