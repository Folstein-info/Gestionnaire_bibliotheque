// app.js : relie l'écran (index.html) aux données (db.js).

const element = (id) => document.getElementById(id);
const formulaire = element("formulaire");
const CHAMPS = ["titre", "auteurs", "editeur", "annee", "serie", "tome", "isbn", "emplacement"];

let livres = [];         // copie en mémoire de la base, pour chercher vite
let livreOuvert = null;  // livre en cours de modification, null pour un ajout
let remplissage = {};     // ce que la recherche par ISBN a écrit dans la fiche
let numeroRecherche = 0;  // sert à ignorer une réponse arrivée trop tard
let doublonAccepte = ""; // ISBN en double que l'utilisateur a déjà confirmé

// ---------- Affichage de la liste ----------

// « Émile Zola » devient « emile zola », « sœur » devient « soeur » :
// la recherche ignore accents, majuscules et lettres collées.
const simplifier = (texte) =>
  texte.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replaceAll("œ", "oe").replaceAll("æ", "ae");

const comparer = (a, b) => a.localeCompare(b, "fr", { numeric: true, sensitivity: "base" });
const parTitre = (a, b) => comparer(a.titre, b.titre);
// Les livres où le champ est vide passent à la fin.
const parChamp = (champ) => (a, b) => !a[champ] - !b[champ] || comparer(a[champ], b[champ]);

const TRIS = {
  titre: parTitre,
  auteurs: (a, b) => parChamp("auteurs")(a, b) || parTitre(a, b),
  serie: (a, b) => parChamp("serie")(a, b) || !a.tome - !b.tome || a.tome - b.tome || parTitre(a, b),
  recent: (a, b) => b.ajouteLe.localeCompare(a.ajouteLe),
};

function livresAAfficher() {
  const mots = simplifier(element("recherche").value).split(/\s+/).filter(Boolean);
  return livres
    .filter((livre) => {
      const contenu = simplifier(CHAMPS.map((champ) => livre[champ]).join(" "));
      return mots.every((mot) => contenu.includes(mot));
    })
    .sort(TRIS[element("tri").value]);
}

// Crée une balise contenant du texte. textContent affiche le texte tel quel :
// un titre contenant « < » ne peut pas casser la page.
function balise(nom, texte, classe = "") {
  const resultat = document.createElement(nom);
  resultat.textContent = texte;
  resultat.className = classe;
  return resultat;
}

function creerLigne(livre) {
  const bouton = balise("button", "", "livre");
  const serie = livre.serie && livre.serie + (livre.tome ? `, tome ${livre.tome}` : "");
  bouton.append(
    balise("strong", livre.titre),
    balise("span", livre.emplacement, "lieu"),
    balise("span", [livre.auteurs, serie, livre.annee].filter(Boolean).join(" · "))
  );
  bouton.onclick = () => ouvrirFiche(livre);
  const ligne = document.createElement("li");
  ligne.append(bouton);
  return ligne;
}

function afficher() {
  const visibles = livresAAfficher();
  const total = `${livres.length} livre${livres.length > 1 ? "s" : ""}`;
  element("compteur").textContent =
    visibles.length === livres.length ? total : `${visibles.length} sur ${total}`;
  element("liste").replaceChildren(...visibles.map(creerLigne));
  element("vide").hidden = visibles.length > 0;
  element("vide").textContent = livres.length
    ? "Aucun livre ne correspond à cette recherche."
    : "Ta bibliothèque est vide. Ajoute ton premier livre.";
}

// Relit la base puis redessine : appelée après chaque changement.
async function actualiser() {
  livres = await listerLivres();
  afficher();
}

// ---------- Fiche d'un livre ----------

function remplirSuggestions(id, champ) {
  const valeurs = [...new Set(livres.map((livre) => livre[champ]).filter(Boolean))].sort(comparer);
  element(id).replaceChildren(...valeurs.map((valeur) => new Option(valeur, valeur)));
}

function ouvrirFiche(livre = null) {
  livreOuvert = livre;
  doublonAccepte = "";
  remplissage = {};
  numeroRecherche++;
  element("remplir").disabled = false;
  element("recherche-isbn").textContent = "";
  formulaire.reset();
  if (livre) for (const champ of CHAMPS) formulaire.elements[champ].value = livre[champ];
  element("fiche-titre").textContent = livre ? "Modifier le livre" : "Ajouter un livre";
  element("supprimer").hidden = !livre;
  element("alerte").textContent = "";
  remplirSuggestions("series", "serie");
  remplirSuggestions("emplacements", "emplacement");
  element("fiche").showModal();
}

const chercherDoublon = (isbn) => livres.find((livre) => livre.isbn === isbn && livre.id !== livreOuvert?.id);

// Bouton « Remplir » : cherche l'ISBN en ligne et complète la fiche.
async function remplirFiche() {
  const dire = (texte) => (element("recherche-isbn").textContent = texte);
  const isbn = normaliserIsbn(formulaire.elements.isbn.value);
  if (!isbn) return dire("Cet ISBN n'est pas valide. Vérifie les chiffres.");

  const doublon = chercherDoublon(isbn);
  const avertissement = doublon ? `Tu as déjà ce livre : « ${doublon.titre} ». ` : "";
  const numero = ++numeroRecherche;
  element("remplir").disabled = true;
  dire(avertissement + "Recherche en cours…");
  const { livre, source, pannes } = await chercherIsbn(isbn);
  if (numero !== numeroRecherche) return; // la fiche a été fermée entre-temps
  element("remplir").disabled = false;

  // Si tu as déjà cette série, on reprend ton orthographe : « Les sept soeurs »
  // et « Les Sept Sœurs » ne doivent pas devenir deux séries différentes.
  if (livre?.serie) {
    const connue = livres.find((autre) => simplifier(autre.serie) === simplifier(livre.serie));
    if (connue) livre.serie = connue.serie;
  }

  // On efface ce qu'une recherche précédente avait écrit, mais on ne touche
  // jamais à ce que tu as tapé ou corrigé toi-même.
  for (const champ of ["titre", "auteurs", "editeur", "annee", "serie", "tome"]) {
    const zone = formulaire.elements[champ];
    if (zone.value && zone.value !== remplissage[champ]) continue;
    zone.value = livre?.[champ] || "";
  }
  remplissage = livre || {};

  if (livre) dire(`${avertissement}Trouvé par ${source}. Vérifie, puis enregistre.`);
  else if (pannes.length === 3) dire("Aucun catalogue ne répond. Vérifie ta connexion ou remplis la fiche à la main.");
  else if (pannes.length) dire(`Introuvable, mais ${pannes.join(" et ")} ne répond pas. Réessaie plus tard ou remplis la fiche à la main.`);
  else dire(avertissement + "Livre introuvable dans les catalogues. Remplis la fiche à la main.");
}

async function validerFiche(evenement) {
  evenement.preventDefault(); // empêche le navigateur de recharger la page
  const saisie = {};
  for (const champ of CHAMPS) saisie[champ] = formulaire.elements[champ].value.trim();
  if (!saisie.titre) {
    element("alerte").textContent = "Indique au moins le titre.";
    return;
  }

  if (saisie.isbn) {
    const isbn = normaliserIsbn(saisie.isbn);
    if (!isbn) {
      element("alerte").textContent = "Cet ISBN n'est pas valide. Vérifie les chiffres ou laisse le champ vide.";
      return;
    }
    saisie.isbn = isbn;
    const doublon = chercherDoublon(isbn);
    if (doublon && doublonAccepte !== isbn) {
      doublonAccepte = isbn;
      element("alerte").textContent =
        `Tu as déjà ce livre : « ${doublon.titre} ». Enregistre à nouveau pour l'ajouter quand même.`;
      return;
    }
  }

  try {
    await enregistrerLivre({ ...livreOuvert, ...saisie });
    element("fiche").close();
    await actualiser();
  } catch (erreur) {
    element("alerte").textContent = "L'enregistrement a échoué : " + erreur.message;
  }
}

// ---------- Scan ----------

// Ouvre la caméra, puis remplit la fiche avec le livre lu.
// La fiche reste ouverte pour que tu vérifies avant d'enregistrer.
async function lancerScan() {
  const dire = (texte) => (element("camera-message").textContent = texte);
  const arret = new AbortController();
  element("camera").onclose = () => arret.abort();
  dire("Place le code-barres au dos du livre dans le cadre.");
  element("camera").showModal();
  try {
    const isbn = await scannerIsbn(element("video"), arret.signal, dire);
    if (!isbn) return; // scan annulé
    navigator.vibrate?.(80);
    element("camera").close();
    if (!element("fiche").open) ouvrirFiche();
    formulaire.elements.isbn.value = isbn;
    await remplirFiche();
  } catch (erreur) {
    if (arret.signal.aborted) return;
    dire(erreur.name === "NotAllowedError"
      ? "L'accès à la caméra est refusé. Autorise-le dans les réglages du site, à gauche de l'adresse."
      : "Le scan ne fonctionne pas : " + erreur.message);
  }
}

// ---------- Suppression, avec possibilité d'annuler ----------

let minuterie;
async function supprimerFiche() {
  const livre = livreOuvert;
  try {
    await supprimerLivre(livre);
  } catch (erreur) {
    element("alerte").textContent = "La suppression a échoué : " + erreur.message;
    return;
  }
  element("fiche").close();
  await actualiser();

  const message = element("message");
  message.querySelector("span").textContent = `« ${livre.titre} » supprimé`;
  message.querySelector("button").onclick = async () => {
    await enregistrerLivre(livre); // la version d'avant, sans la marque « supprimé »
    message.hidden = true;
    await actualiser();
  };
  message.hidden = false;
  clearTimeout(minuterie);
  minuterie = setTimeout(() => (message.hidden = true), 8000);
}

// ---------- Sauvegarde ----------

const pluriel = (n, mot) => `${n} ${mot}${n > 1 ? "s" : ""}`;

// localStorage : un petit carnet du navigateur, suffisant pour retenir une date.
async function afficherEtatSauvegarde() {
  const date = localStorage.getItem("dernierExport");
  if (!date) {
    element("etat-sauvegarde").textContent = "Aucune sauvegarde faite depuis cet appareil.";
    return;
  }
  const changements = (await listerTout()).filter((livre) => livre.modifieLe > date).length;
  element("etat-sauvegarde").textContent =
    `Dernière sauvegarde : ${new Date(date).toLocaleDateString("fr", { dateStyle: "long" })}. ` +
    (changements ? `${pluriel(changements, "changement")} depuis.` : "Rien n'a changé depuis.");
}

function ouvrirTransfert() {
  element("bilan").textContent = "";
  afficherEtatSauvegarde();
  element("transfert").showModal();
}

// Lance une action et affiche son résultat, ou l'erreur rencontrée.
async function executer(action, echec) {
  try {
    element("bilan").textContent = await action();
  } catch (erreur) {
    element("bilan").textContent = `${echec} : ${erreur.message}`;
  }
  afficherEtatSauvegarde();
}

const sauvegarder = () => executer(async () => {
  const date = new Date().toISOString();
  await exporterJson();
  localStorage.setItem("dernierExport", date);
  return "Sauvegarde envoyée dans tes téléchargements.";
}, "L'export a échoué");

const versExcel = () => executer(async () => {
  await exporterCsv();
  return "Fichier CSV envoyé dans tes téléchargements.";
}, "L'export a échoué");

const importer = () => executer(async () => {
  const [fichier] = element("fichier").files;
  if (!fichier) return "";
  const texte = await fichier.text();
  element("fichier").value = ""; // permet de rechoisir le même fichier
  const { ajoutes, modifies, supprimes } = await importerJson(texte);
  await actualiser();
  if (!ajoutes && !modifies && !supprimes) return "Import terminé : ta liste était déjà à jour.";
  return `Import terminé : ${pluriel(ajoutes, "ajouté")}, ${pluriel(modifies, "modifié")}, ${pluriel(supprimes, "supprimé")}.`;
}, "Rien n'a été importé");

// ---------- Branchement des boutons et démarrage ----------

element("ajouter").onclick = () => ouvrirFiche();
element("annuler").onclick = () => element("fiche").close();
element("supprimer").onclick = supprimerFiche;
element("fiche").onclose = () => numeroRecherche++;
element("remplir").onclick = remplirFiche;
formulaire.elements.isbn.onkeydown = (evenement) => {
  if (evenement.key !== "Enter") return;
  evenement.preventDefault(); // Entrée lance la recherche au lieu d'enregistrer
  if (!element("remplir").disabled) remplirFiche();
};
element("scanner").onclick = lancerScan;
element("scanner-fiche").onclick = lancerScan;
element("arreter-scan").onclick = () => element("camera").close();
scanPossible().then((possible) => {
  element("scanner").hidden = element("scanner-fiche").hidden = !possible;
}).catch(() => {}); // en cas de doute, les boutons restent cachés
element("recherche").oninput = afficher;
element("tri").onchange = afficher;
formulaire.onsubmit = validerFiche;
element("ouvrir-transfert").onclick = ouvrirTransfert;
element("fermer-transfert").onclick = () => element("transfert").close();
element("exporter-json").onclick = sauvegarder;
element("exporter-csv").onclick = versExcel;
element("importer-json").onclick = () => element("fichier").click();
element("fichier").onchange = importer;

// Demande au navigateur de ne pas effacer la base s'il manque de place.
navigator.storage?.persist?.();

// Usage hors ligne : seulement une fois l'appli en ligne, pas en ouvrant le fichier.
if (location.protocol !== "file:") navigator.serviceWorker?.register("sw.js").catch(console.warn);

actualiser().catch((erreur) => {
  element("vide").hidden = false;
  element("vide").textContent = "Impossible d'ouvrir la base de données : " + erreur.message;
});
