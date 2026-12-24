// db.js : le seul fichier qui touche au stockage.
// Tout est dans IndexedDB, la base de données intégrée au navigateur, en deux tables :
//   listes : { id, nom, droit, alias }       droit = proprietaire, modification ou lecture
//   fiches : les livres, chacun avec le champ « liste » qui dit où il est rangé

const nouvelleListe = (nom, droit = "proprietaire") => ({ id: crypto.randomUUID(), nom, droit, alias: [] });

const ouverture = new Promise((ok, erreur) => {
  const demande = indexedDB.open("bibliotheque", 2);

  // Appelé à la première utilisation, ou en venant de la version 1 de la base,
  // qui n'avait qu'une table « livres ». Tout se passe dans une seule transaction :
  // si quelque chose échoue, l'ancienne base reste intacte.
  demande.onupgradeneeded = () => {
    const base = demande.result;
    const perso = nouvelleListe("Perso");
    base.createObjectStore("listes", { keyPath: "id" }).put(perso);
    const fiches = base.createObjectStore("fiches", { keyPath: ["liste", "id"] });
    fiches.createIndex("liste", "liste");
    if (base.objectStoreNames.contains("livres")) {
      const lecture = demande.transaction.objectStore("livres").getAll();
      lecture.onsuccess = () => {
        for (const livre of lecture.result) fiches.put({ ...livre, liste: perso.id });
        base.deleteObjectStore("livres");
      };
    }
  };
  demande.onblocked = () => erreur(new Error("ferme les autres onglets de l'appli, puis recharge la page."));
  demande.onsuccess = () => {
    demande.result.onversionchange = () => demande.result.close(); // laisse passer une future mise à jour
    ok(demande.result);
  };
  demande.onerror = () => erreur(demande.error);
});

// Lance une lecture et attend son résultat.
async function lire(table, question) {
  const base = await ouverture;
  return new Promise((ok, erreur) => {
    const demande = question(base.transaction(table).objectStore(table));
    demande.onsuccess = () => ok(demande.result);
    demande.onerror = () => erreur(demande.error);
  });
}

// Lance des écritures dans une seule transaction : tout est écrit, ou rien.
async function ecrire(action) {
  const base = await ouverture;
  return new Promise((ok, erreur) => {
    const transaction = base.transaction(["listes", "fiches"], "readwrite");
    transaction.oncomplete = () => ok();
    transaction.onerror = transaction.onabort = () => erreur(transaction.error);
    action(transaction.objectStore("listes"), transaction.objectStore("fiches"));
  });
}

// ---------- Listes ----------

async function listerListes() {
  const listes = await lire("listes", (table) => table.getAll());
  return listes.sort((a, b) => a.nom.localeCompare(b.nom, "fr", { sensitivity: "base", numeric: true }));
}

// Écrit une liste et, si besoin, des livres qui vont dedans.
const enregistrerListe = (liste, livres = []) =>
  ecrire((listes, fiches) => {
    listes.put(liste);
    for (const livre of livres) fiches.put({ ...livre, liste: liste.id });
  });

// Efface vraiment une liste et ses livres, sur cet appareil seulement.
const effacerListe = (id) =>
  ecrire((listes, fiches) => {
    listes.delete(id);
    fiches.delete(IDBKeyRange.bound([id], [id, []])); // tous les livres de cette liste
  });

// ---------- Livres ----------

// Tous les livres d'une liste, y compris ceux marqués comme supprimés.
const listerTout = (idListe) => lire("fiches", (table) => table.index("liste").getAll(idListe));

// Seulement les livres à afficher.
const listerLivres = async (idListe) => (await listerTout(idListe)).filter((livre) => !livre.supprime);

// Ajoute un livre, ou remplace celui qui a le même identifiant.
async function enregistrerLivre(livre) {
  const maintenant = new Date().toISOString();
  const complet = {
    ...livre,
    id: livre.id || crypto.randomUUID(),
    ajouteLe: livre.ajouteLe || maintenant,
    modifieLe: maintenant,
  };
  await ecrire((listes, fiches) => fiches.put(complet));
  return complet;
}

// Un livre supprimé est caché, pas effacé. On peut donc le rétablir, et
// l'import sait qu'il a été supprimé au lieu de le faire revenir.
const supprimerLivre = (livre) => enregistrerLivre({ ...livre, supprime: true });

// Déplace un livre : il est supprimé d'une liste et recréé dans l'autre.
async function deplacerLivre(livre, idListe) {
  const maintenant = new Date().toISOString();
  await ecrire((listes, fiches) => {
    fiches.put({ ...livre, supprime: true, modifieLe: maintenant });
    fiches.put({ ...livre, liste: idListe, id: crypto.randomUUID(), modifieLe: maintenant });
  });
}
