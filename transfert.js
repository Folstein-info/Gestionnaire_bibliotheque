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

// Un fichier contient une ou plusieurs listes :
//   type « sauvegarde » : toutes mes listes, pour moi
//   type « partage »    : une seule liste, pour quelqu'un d'autre, avec son droit
const creerFichier = (type, listes) =>
  JSON.stringify({ format: "bibliotheque", version: 2, type, exporteLe: new Date().toISOString(), listes }, null, 2);

async function exporterJson() {
  const listes = await listerListes();
  for (const liste of listes) liste.livres = await listerTout(liste.id);
  telecharger(`bibliotheque-${dateDuJour()}.json`, creerFichier("sauvegarde", listes), "application/json");
}

// D'un livre supprimé, on n'envoie que sa trace, pas son titre.
const traceDe = ({ id, ajouteLe, modifieLe }) => ({ id, ajouteLe, modifieLe, supprime: true });

// Envoie une liste par WhatsApp, mail... avec le menu de partage du téléphone,
// ou la télécharge si l'appareil n'a pas ce menu. Renvoie le message à afficher.
async function partagerListe(liste, droit) {
  const livres = (await listerTout(liste.id)).map((livre) => (livre.supprime ? traceDe(livre) : livre));
  const contenu = creerFichier("partage", [{ id: liste.id, nom: liste.nom, alias: liste.alias, droit, livres }]);
  const nom = "liste-" + (liste.nom.replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "") || "livres");

  // Le menu de partage de Chrome refuse les .json : on envoie donc un .txt.
  const fichier = new File([contenu], nom + ".txt", { type: "text/plain" });
  if (navigator.canShare?.({ files: [fichier] })) {
    try {
      await navigator.share({ files: [fichier], title: `Liste de livres « ${liste.nom} »` });
      return "Liste envoyée. Pour l'ouvrir : dans l'appli, « Gérer et partager », puis « Ouvrir un fichier ».";
    } catch (erreur) {
      if (erreur.name === "AbortError") return "Partage annulé.";
      // autre refus : on passe au téléchargement
    }
  }
  telecharger(nom + ".json", contenu, "application/json");
  return "Fichier enregistré dans tes téléchargements. Envoie-le à la personne de ton choix.";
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

async function exporterCsv(liste) {
  const livres = (await listerLivres(liste.id)).sort((a, b) => a.titre.localeCompare(b.titre, "fr", { numeric: true }));
  telecharger(`bibliotheque-${dateDuJour()}.csv`, creerCsv(livres), "text/csv;charset=utf-8");
}

// ---------- Lecture d'un fichier ----------

const estDate = (date) => typeof date === "string" && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(date);

// Vérifie un livre et ne garde que les champs connus.
function verifierLivre(brut, i) {
  const supprime = brut?.supprime === true;
  if (!brut?.id || typeof brut.id !== "string" || !(brut.titre || supprime) || !estDate(brut.ajouteLe) || !estDate(brut.modifieLe)) {
    throw new Error(`le livre n° ${i + 1} du fichier est incomplet.`);
  }
  const livre = { id: brut.id, ajouteLe: brut.ajouteLe, modifieLe: brut.modifieLe };
  for (const champ of Object.keys(COLONNES)) livre[champ] = String(brut[champ] ?? "");
  if (supprime) livre.supprime = true;
  return livre;
}

// Vérifie tout le fichier. Au moindre problème, on s'arrête AVANT de toucher à la base.
function lireFichier(texte) {
  let fichier;
  try {
    fichier = JSON.parse(texte);
  } catch {
    throw new Error("ce fichier n'est pas lisible.");
  }
  if (fichier?.format !== "bibliotheque") throw new Error("ce fichier ne vient pas de cette appli.");
  if (fichier.version === 1 && Array.isArray(fichier.livres)) {
    // Ancienne sauvegarde, d'avant les listes nommées.
    return { type: "sauvegarde", listes: [{ nom: "Perso", droit: "proprietaire", alias: [], livres: fichier.livres.map(verifierLivre) }] };
  }
  if (fichier.version !== 2) throw new Error("il vient d'une version plus récente de l'appli.");
  if (!Array.isArray(fichier.listes) || !fichier.listes.length || !estDate(fichier.exporteLe)) {
    throw new Error("ce fichier est incomplet.");
  }
  const type = fichier.type === "sauvegarde" ? "sauvegarde" : "partage";
  const droits = type === "sauvegarde" ? ["proprietaire", "modification", "lecture"] : ["modification", "lecture"];
  return {
    type,
    exporteLe: fichier.exporteLe,
    listes: fichier.listes.map((liste) => {
      if (!liste?.id || typeof liste.id !== "string" || !Array.isArray(liste.livres)) throw new Error("ce fichier est incomplet.");
      return {
        id: liste.id,
        nom: String(liste.nom || "Sans nom"),
        nomLe: estDate(liste.nomLe) ? liste.nomLe : "", // quand elle a été renommée
        droit: droits.includes(liste.droit) ? liste.droit : "lecture", // dans le doute, le plus prudent
        alias: Array.isArray(liste.alias) ? liste.alias.filter((x) => typeof x === "string") : [],
        livres: liste.livres.map(verifierLivre),
      };
    }),
  };
}

// ---------- Fusion ----------

// Compare les livres reçus à ceux d'une liste. Renvoie ce qu'il faut écrire et le bilan.
//   - même identifiant : la version modifiée en dernier gagne
//   - même ISBN, ajouté séparément sur deux appareils : on réunit les deux fiches
function fusionner(actuels, recus) {
  const connus = new Map(actuels.map((livre) => [livre.id, livre]));
  const idsRecus = new Set(recus.map((livre) => livre.id));
  const aEcrire = new Map();
  const bilan = { ajoutes: 0, modifies: 0, supprimes: 0, doublons: 0 };
  const maintenant = new Date().toISOString();

  for (const recu of recus) {
    const actuel = aEcrire.get(recu.id) || connus.get(recu.id);
    if (actuel) {
      if (actuel.modifieLe >= recu.modifieLe) continue; // on a déjà aussi récent
      if (recu.supprime) bilan.supprimes += actuel.supprime ? 0 : 1;
      else if (actuel.supprime) bilan.ajoutes++;
      else bilan.modifies++;
      aEcrire.set(recu.id, recu);
      continue;
    }

    // Jumeau : même ISBN, et l'autre appareil ne connaissait pas notre fiche.
    // (S'il la connaissait, les deux exemplaires sont voulus : on les garde.)
    const jumeau = !recu.supprime && recu.isbn && actuels.find((livre) =>
      !livre.supprime && livre.isbn === recu.isbn && !idsRecus.has(livre.id) && !aEcrire.has(livre.id));
    if (jumeau) {
      // On garde la fiche la plus ancienne : chaque appareil fait ainsi le même choix.
      const cle = (livre) => livre.ajouteLe + livre.id;
      const [gardee, retiree] = cle(recu) < cle(jumeau) ? [recu, jumeau] : [jumeau, recu];
      const complete = { ...gardee };
      for (const champ of Object.keys(COLONNES)) complete[champ] ||= retiree[champ];
      const enrichie = Object.keys(COLONNES).some((champ) => complete[champ] !== gardee[champ]);
      if (enrichie) complete.modifieLe = maintenant;
      aEcrire.set(gardee.id, complete);
      aEcrire.set(retiree.id, { ...retiree, supprime: true, modifieLe: maintenant });
      bilan.doublons++;
      continue;
    }
    if (!recu.supprime) bilan.ajoutes++;
    aEcrire.set(recu.id, recu);
  }
  return { livres: [...aEcrire.values()], bilan };
}

// ---------- Import ----------

// Une liste garde le même identifiant d'un appareil à l'autre. « alias » retient
// les identifiants des listes qu'on a choisi de réunir avec elle.
const memeListe = (a, b) => [a.id, ...a.alias].some((id) => id && [b.id, ...b.alias].includes(id));

// Ouvre un fichier. Une liste partagée devient toujours une liste SÉPARÉE.
// Pour une sauvegarde inconnue, on demande où la ranger avec la fonction choisir,
// qui renvoie une liste existante, "nouvelle", ou null pour tout annuler.
async function importerFichier(texte, choisir) {
  const { type, exporteLe, listes: recues } = lireFichier(texte);
  const locales = await listerListes();
  const plan = [];
  for (const recue of recues) {
    let cible = locales.find((liste) => memeListe(liste, recue));
    if (!cible && type === "sauvegarde") {
      const choix = await choisir(recue);
      if (!choix) return null;
      if (choix !== "nouvelle") cible = choix;
    }
    plan.push({ recue, cible });
  }

  const total = { ajoutes: 0, modifies: 0, supprimes: 0, doublons: 0 };
  let ouverte;
  for (const { recue, cible } of plan) {
    const liste = cible || { ...nouvelleListe(recue.nom, recue.droit), id: recue.id || crypto.randomUUID() };
    liste.alias = [...new Set([...liste.alias, recue.id, ...recue.alias])].filter((id) => id && id !== liste.id);
    // Le nom et le droit suivent le dernier fichier reçu, sauf si la liste est à moi.
    // ou si elle est synchronisée par Drive, qui connaît le vrai droit.
    if (type === "partage" && liste.droit !== "proprietaire" && !liste.drive && exporteLe >= (liste.recuLe || "")) {
      Object.assign(liste, { nom: recue.nom, droit: recue.droit, recuLe: exporteLe });
    }
    const { livres, bilan } = fusionner(await listerTout(liste.id), recue.livres);
    await enregistrerListe(liste, livres);
    for (const cle in total) total[cle] += bilan[cle];
    ouverte ??= liste;
  }
  return { bilan: total, liste: ouverte };
}
