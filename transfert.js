// transfert.js : faire sortir la liste (export) et la faire entrer (import).

// ---------- Export ----------

// Fait télécharger un fichier créé directement dans la page, sans serveur.
function telecharger(nom, contenu, type) {
  const lien = document.createElement("a");
  lien.href = URL.createObjectURL(new Blob([contenu], { type }));
  lien.download = nom;
  lien.click();
  setTimeout(() => URL.revokeObjectURL(lien.href), 60000);
}

// Date du jour sous la forme 2026-01-31 ("sv" : la Suède écrit ses dates ainsi).
const dateDuJour = () => new Date().toLocaleDateString("sv");

// Sauvegarde complète, y compris la trace des livres supprimés.
async function exporterJson() {
  const sauvegarde = {
    format: "bibliotheque",
    version: 1,
    exporteLe: new Date().toISOString(),
    livres: await listerTout(),
  };
  telecharger(`bibliotheque-${dateDuJour()}.json`, JSON.stringify(sauvegarde, null, 2), "application/json");
}

const COLONNES = {
  titre: "Titre", auteurs: "Auteur(s)", editeur: "Éditeur", annee: "Année",
  serie: "Série", tome: "Tome", isbn: "ISBN", emplacement: "Emplacement",
};

function celluleCsv(champ, valeur) {
  // ="978..." force Excel à garder l'ISBN en texte, sinon il affiche 9,78E+12.
  if (champ === "isbn" && valeur) valeur = `="${valeur}"`;
  // Virgule décimale : Excel en français prendrait « 1.5 » pour le 1er mai.
  else if (champ === "tome") valeur = valeur.replace(".", ",");
  // Un texte commençant par = + - @ serait pris pour une formule.
  else if (/^[=+\-@]/.test(valeur)) valeur = "'" + valeur;
  // Entre guillemets, une cellule peut contenir un point-virgule.
  return `"${valeur.replaceAll('"', '""')}"`;
}

function creerCsv(liste) {
  const champs = Object.keys(COLONNES);
  const lignes = [
    Object.values(COLONNES).join(";"),
    ...liste.map((livre) => champs.map((champ) => celluleCsv(champ, livre[champ])).join(";")),
  ];
  // \uFEFF, invisible, indique à Excel que le fichier contient des accents (UTF-8).
  return "\uFEFF" + lignes.join("\r\n") + "\r\n";
}

async function exporterCsv() {
  const liste = (await listerLivres()).sort((a, b) => a.titre.localeCompare(b.titre, "fr", { numeric: true }));
  telecharger(`bibliotheque-${dateDuJour()}.csv`, creerCsv(liste), "text/csv;charset=utf-8");
}

// ---------- Import ----------

// Vérifie le fichier et ne garde que les champs connus.
// Au moindre problème, on s'arrête AVANT d'avoir touché à la base.
function lireSauvegarde(texte) {
  let sauvegarde;
  try {
    sauvegarde = JSON.parse(texte);
  } catch {
    throw new Error("ce fichier n'est pas un JSON lisible.");
  }
  if (sauvegarde?.format !== "bibliotheque" || !Array.isArray(sauvegarde.livres)) {
    throw new Error("ce fichier ne vient pas de cette appli.");
  }
  if (sauvegarde.version !== 1) {
    throw new Error("il vient d'une version plus récente de l'appli.");
  }
  return sauvegarde.livres.map((brut, i) => {
    const datesValides = [brut?.ajouteLe, brut?.modifieLe].every(
      (date) => typeof date === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(date)
    );
    if (!brut?.id || typeof brut.id !== "string" || !brut.titre || !datesValides) {
      throw new Error(`le livre n° ${i + 1} du fichier est incomplet.`);
    }
    const livre = { id: brut.id, ajouteLe: brut.ajouteLe, modifieLe: brut.modifieLe };
    for (const champ of Object.keys(COLONNES)) livre[champ] = String(brut[champ] ?? "");
    if (brut.supprime === true) livre.supprime = true;
    return livre;
  });
}

// Fusionne : pour chaque livre, la version modifiée en dernier gagne.
// Renvoie le bilan de ce qui a changé.
async function importerJson(texte) {
  const recus = lireSauvegarde(texte);
  const connus = new Map((await listerTout()).map((livre) => [livre.id, livre]));
  const bilan = { ajoutes: 0, modifies: 0, supprimes: 0 };
  const aEcrire = new Map();

  for (const recu of recus) {
    const actuel = aEcrire.get(recu.id) || connus.get(recu.id);
    if (actuel && actuel.modifieLe >= recu.modifieLe) continue; // on a déjà aussi récent
    aEcrire.set(recu.id, recu);
  }
  for (const [id, livre] of aEcrire) {
    const etaitVisible = connus.has(id) && !connus.get(id).supprime;
    if (livre.supprime) bilan.supprimes += etaitVisible ? 1 : 0;
    else if (etaitVisible) bilan.modifies++;
    else bilan.ajoutes++;
  }
  await ecrireLivres([...aEcrire.values()]);
  return bilan;
}
