// synchro.js : garde les listes partagées à jour entre les appareils, via Drive.
// Principe : chaque appareil a sa copie complète. Synchroniser, c'est
//   1. lire le fichier Drive   2. le fusionner avec la copie locale
//   3. renvoyer le résultat, si la copie locale contient du nouveau
// Si deux personnes écrivent en même temps, rien n'est perdu : ce qui manque
// dans le fichier est renvoyé à la synchronisation suivante.

const listesDrive = () => listes.filter((liste) => liste.drive);
const lienInvitation = (id) => `${location.origin}${location.pathname}#liste=${id}`;

// Le texte à mettre sur Drive pour une liste.
async function contenuPourDrive({ id, nom, nomLe, alias }) {
  const livres = (await listerTout(id)).map(({ liste, ...livre }) => (livre.supprime ? traceDe(livre) : livre));
  return creerFichier("partage", [{ id, nom, nomLe, alias, droit: "modification", livres }]);
}

// ---------- Synchroniser une liste ----------

const versionsVues = new Map(); // dernière version connue de chaque fichier

// Renvoie true si la copie locale a changé.
async function synchroniserListe(liste, toutVerifier) {
  const infos = await lireInfos(liste.drive);
  if (infos.trashed) throw Object.assign(new Error("supprimé"), { code: 404 });
  const droit = infos.ownedByMe ? "proprietaire" : infos.capabilities.canEdit ? "modification" : "lecture";
  if (infos.ownedByMe && !infos.appProperties?.range) {
    await rangerFichier(infos).catch(() => {}); // pas grave : on réessaiera la prochaine fois
  }
  if (!toutVerifier && droit === liste.droit && versionsVues.get(infos.id) === infos.headRevisionId) return false;

  const recue = lireFichier(await lireContenu(infos.id)).listes[0];
  const { livres } = fusionner(await listerTout(liste.id), recue.livres);

  // On relit la liste : elle a pu être renommée ou supprimée pendant le téléchargement.
  const actuelle = (await listerListes()).find((l) => l.id === liste.id);
  if (!actuelle) return false;
  const nomRecu = recue.nomLe > (actuelle.nomLe || "") || droit !== "proprietaire";
  const maj = { ...actuelle, droit, proprio: infos.owners?.[0]?.displayName || "" };
  if (nomRecu) Object.assign(maj, { nom: recue.nom, nomLe: recue.nomLe });
  const change = livres.length > 0 || maj.nom !== actuelle.nom || droit !== actuelle.droit;
  if (change || maj.proprio !== actuelle.proprio) await enregistrerListe(maj, livres);

  let version = infos.headRevisionId;
  if (droit !== "lecture") {
    const distants = new Map(recue.livres.map((livre) => [livre.id, livre.modifieLe]));
    const nouveau = (await listerTout(liste.id)).some((livre) => livre.modifieLe > (distants.get(livre.id) || ""));
    if (nouveau || (maj.nomLe || "") > recue.nomLe) version = await ecrireContenu(infos.id, await contenuPourDrive(maj));
  }
  versionsVues.set(infos.id, version);
  return change;
}

// ---------- Synchroniser tout ----------

let enCours = null;
let changementsLocaux = true; // au démarrage, on ne sait pas : on vérifie tout

const direEtat = (texte) => {
  element("synchro").hidden = !driveConfigure() || !listesDrive().length;
  element("synchro").textContent = texte;
};

function synchroniserTout() {
  return (enCours ??= (async () => {
    const problemes = [];
    if (!listesDrive().length) return problemes;
    if (!estConnecte()) {
      direEtat("Synchroniser");
      return problemes;
    }
    direEtat("Synchronisation…");
    const toutVerifier = changementsLocaux;
    changementsLocaux = false;
    let change = false;
    for (const liste of listesDrive()) {
      try {
        if (await synchroniserListe(liste, toutVerifier)) change = true;
      } catch (erreur) {
        changementsLocaux = true; // à retenter
        problemes.push(erreur.code === 404
          ? `« ${liste.nom} » n'est pas accessible avec ce compte Google, ou n'est plus partagée. Ta copie reste sur cet appareil.`
          : `« ${liste.nom} » n'a pas pu être synchronisée : ${navigator.onLine ? erreur.message : "pas de connexion."}`);
      }
    }
    if (change) await actualiser();
    direEtat(!estConnecte() ? "Synchroniser" : problemes.length ? "Problème de synchro" : "À jour ✓");
    return problemes;
  })().finally(() => (enCours = null)));
}

// Après un ajout ou une modification : on attend un peu, pour grouper les changements.
let attente;
function planifierSynchro() {
  changementsLocaux = true;
  if (!listesDrive().length) return;
  direEtat(estConnecte() ? "Synchronisation…" : "Synchroniser");
  clearTimeout(attente);
  attente = setTimeout(async () => {
    await enCours;
    synchroniserTout();
  }, 1500);
}

// ---------- Partager, rejoindre, arrêter ----------

async function mettreSurDrive(liste) {
  await seConnecter();
  const drive = await creerFichierDrive(liste.nom, await contenuPourDrive(liste));
  await enregistrerListe({ ...liste, drive });
  await actualiser();
  direEtat("À jour ✓");
}

// Relie un fichier Drive à une liste de cet appareil, en la créant si besoin.
async function rejoindre(idFichier) {
  const infos = await lireInfos(idFichier);
  const recue = lireFichier(await lireContenu(idFichier)).listes[0];
  const locales = await listerListes();
  // Une de mes propres listes n'est reliée qu'à un fichier qui m'appartient.
  let liste = locales.find((l) => l.drive === idFichier) ||
    locales.find((l) => !l.drive && memeListe(l, recue) && (infos.ownedByMe || l.droit !== "proprietaire"));
  if (!liste) {
    liste = nouvelleListe(recue.nom, "lecture"); // le vrai droit est lu juste après
    if (!locales.some((l) => l.id === recue.id)) liste.id = recue.id;
  }
  liste = { ...liste, drive: idFichier };
  await enregistrerListe(liste);
  await synchroniserListe(liste, true);
  return liste.id;
}

// Appelé quand on ouvre un lien d'invitation, après un clic sur « Continuer ».
async function accepterInvitation(idFichier) {
  await seConnecter();
  try {
    return await rejoindre(idFichier); // déjà choisi une première fois
  } catch (erreur) {
    if (erreur.code !== 404 && erreur.code !== 403) throw erreur;
  }
  const choisi = await choisirFichierDrive(idFichier);
  return choisi && rejoindre(choisi);
}

async function retrouverListes() {
  await seConnecter();
  const connus = new Set(listesDrive().map((liste) => liste.drive));
  const nouveaux = (await trouverFichiers()).filter((id) => !connus.has(id));
  let derniere;
  for (const id of nouveaux) derniere = await rejoindre(id);
  await actualiser(derniere);
  direEtat("À jour ✓");
  return nouveaux.length;
}

async function arreterSynchro(liste) {
  await seConnecter();
  await mettreCorbeille(liste.drive);
  const { drive, ...locale } = liste;
  await enregistrerListe(locale);
  await actualiser();
}

// ---------- Écran « Gérer et partager » ----------

const ROLES = { reader: "peut consulter", writer: "peut modifier" };

// Affiche la partie Drive, selon la liste ouverte.
async function afficherDrive() {
  element("zone-drive").hidden = !driveConfigure();
  if (!driveConfigure()) return;
  preparerConnexion().catch(() => {}); // pour que la fenêtre de Google s'ouvre vite
  const { drive, droit, proprio } = ouverte;
  const aMoi = droit === "proprietaire";
  element("activer-drive").hidden = Boolean(drive) || !aMoi;
  element("invitations").hidden = !drive || !aMoi;
  element("arreter-drive").textContent = "Arrêter la synchronisation";
  element("texte-drive").textContent =
    drive && !aMoi ? `Cette liste se met à jour depuis le Drive de ${proprio || "son propriétaire"}.`
    : drive ? "Cette liste se met à jour toute seule. Invite des personnes, puis envoie-leur le lien."
    : aMoi ? "Garde cette liste à jour entre plusieurs appareils ou personnes. Elle sera enregistrée dans ton Google Drive."
    : "Cette liste vient d'un fichier. Pour qu'elle se mette à jour seule, son propriétaire doit l'activer.";

  element("invites").replaceChildren();
  if (!drive || !aMoi || !estConnecte()) return;
  const invites = await listerInvites(drive).catch(() => []);
  if (ouverte.drive !== drive) return; // on a changé de liste entre-temps
  element("invites").replaceChildren(...invites.map((invite) => {
    const ligne = document.createElement("li");
    const role = document.createElement("select");
    role.setAttribute("aria-label", "Droit de " + invite.emailAddress);
    role.append(...Object.entries(ROLES).map(([valeur, texte]) => new Option(texte, valeur)));
    role.value = invite.role;
    role.onchange = () => executer(async () => {
      await seConnecter();
      await changerRole(drive, invite.id, role.value);
      return `${invite.emailAddress} ${ROLES[role.value]}.`;
    }, "Le droit n'a pas été changé");
    const retirer = balise("button", "Retirer");
    retirer.onclick = () => executer(async () => {
      await seConnecter();
      await retirerInvite(drive, invite.id);
      return `${invite.emailAddress} n'a plus accès aux mises à jour.`;
    }, "La personne n'a pas été retirée");
    ligne.append(balise("span", invite.emailAddress), role, retirer);
    return ligne;
  }));
}

function brancherSynchro() {
  if (!driveConfigure()) return;

  element("synchro").onclick = async () => {
    try {
      await seConnecter();
      changementsLocaux = true;
      await enCours;
      const problemes = await synchroniserTout();
      if (!problemes.length) return;
      ouvrirTransfert();
      element("bilan").textContent = problemes.join(" ");
    } catch (erreur) {
      ouvrirTransfert();
      element("bilan").textContent = "La synchronisation a échoué : " + erreur.message;
    }
  };

  element("activer-drive").onclick = () => executer(async () => {
    await mettreSurDrive(ouverte);
    return "Synchronisation activée. Tu peux maintenant inviter des personnes.";
  }, "La synchronisation n'a pas été activée");

  element("inviter").onsubmit = (evenement) => {
    evenement.preventDefault();
    const adresse = element("adresse-invite").value.trim();
    executer(async () => {
      await seConnecter();
      await inviter(ouverte.drive, adresse, element("role-invite").value);
      element("adresse-invite").value = "";
      return `${adresse} est invité. Envoie-lui maintenant le lien.`;
    }, "L'invitation a échoué");
  };

  element("envoyer-lien").onclick = () => executer(async () => {
    const url = lienInvitation(ouverte.drive);
    if (navigator.share) {
      try {
        await navigator.share({ title: `Liste de livres « ${ouverte.nom} »`, url });
        return "Lien envoyé. Il ne fonctionne que pour les personnes invitées.";
      } catch (erreur) {
        if (erreur.name === "AbortError") return "Envoi annulé.";
      }
    }
    await navigator.clipboard.writeText(url);
    return "Lien copié. Il ne fonctionne que pour les personnes invitées.";
  }, "Le lien n'a pas été envoyé");

  // Premier appui : demande confirmation. Second appui : arrête.
  element("arreter-drive").onclick = () => {
    const question = "Confirmer : plus personne ne recevra les mises à jour";
    if (element("arreter-drive").textContent !== question) {
      element("arreter-drive").textContent = question;
      return;
    }
    executer(async () => {
      await arreterSynchro(ouverte);
      return "Synchronisation arrêtée. Le fichier est dans la corbeille de ton Drive, et tes livres restent ici.";
    }, "La synchronisation n'a pas été arrêtée");
  };

  element("retrouver-drive").onclick = () => executer(async () => {
    const nombre = await retrouverListes();
    return nombre ? `${pluriel(nombre, "liste")} ${nombre > 1 ? "retrouvées" : "retrouvée"}.` : "Aucune autre liste sur ce compte Google.";
  }, "La recherche a échoué");

  // Lien d'invitation : https://.../#liste=IDENTIFIANT
  const lireLien = () => {
    const id = location.hash.match(/^#liste=([\w-]+)$/)?.[1];
    if (!id) return;
    history.replaceState(null, "", location.pathname); // pour ne pas le rouvrir au rechargement
    preparerConnexion().catch(() => {});
    element("texte-invitation").textContent =
      "Quelqu'un partage une liste avec toi. Connecte-toi avec le compte Google qui a été invité, puis choisis le fichier proposé.";
    element("continuer-invitation").onclick = async () => {
      element("invitation").close(); // sinon elle cacherait la fenêtre de Google
      let message = "Invitation annulée.";
      try {
        const idListe = await accepterInvitation(id);
        if (idListe) {
          await actualiser(idListe);
          direEtat("À jour ✓");
          message = `Liste « ${ouverte.nom} » ajoutée. Elle se mettra à jour toute seule.`;
        }
      } catch (erreur) {
        message = erreur.code === 404 || erreur.code === 403
          ? "Cette liste n'est pas accessible avec ce compte Google. Vérifie l'adresse invitée."
          : "L'invitation a échoué : " + erreur.message;
      }
      ouvrirTransfert();
      element("bilan").textContent = message;
    };
    element("invitation").showModal();
  };
  element("refuser-invitation").onclick = () => element("invitation").close();
  addEventListener("hashchange", lireLien);
  lireLien();

  // Synchronisation automatique, tant que l'appli est visible.
  const siVisible = () => document.visibilityState === "visible" && synchroniserTout();
  document.addEventListener("visibilitychange", siVisible);
  addEventListener("online", siVisible);
  setInterval(siVisible, 60000);
  if (listesDrive().length) preparerConnexion().catch(() => {});
  siVisible();
}
