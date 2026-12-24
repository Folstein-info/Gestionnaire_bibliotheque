// drive.js : le seul fichier qui parle à Google.
// L'autorisation demandée (drive.file) limite l'appli aux fichiers qu'elle a créés
// ou que l'utilisateur lui a ouverts : le reste du Drive lui est invisible.

const AUTORISATION = "https://www.googleapis.com/auth/drive.file";
const driveConfigure = () =>
  Boolean(GOOGLE.clientId && GOOGLE.cleApi && GOOGLE.numeroProjet) && location.protocol !== "file:";

// ---------- Connexion ----------

// Charge un script de Google, une seule fois, et seulement si on en a besoin.
const scripts = {};
const chargerScript = (adresse) => (scripts[adresse] ??= new Promise((ok, erreur) => {
  const script = document.createElement("script");
  script.src = adresse;
  script.onload = ok;
  script.onerror = () => {
    delete scripts[adresse]; // pour pouvoir réessayer
    erreur(new Error("Google ne répond pas. Vérifie ta connexion."));
  };
  document.head.append(script);
}));
const preparerConnexion = () => chargerScript("https://accounts.google.com/gsi/client");

// Le jeton est un laissez-passer d'environ une heure. Il est oublié à la fermeture de l'appli.
let jeton = JSON.parse(sessionStorage.getItem("jeton") || "null");
const estConnecte = () => Boolean(jeton && jeton.expire > Date.now());

function retenirJeton(nouveau) {
  jeton = nouveau;
  sessionStorage.setItem("jeton", JSON.stringify(nouveau));
}

// Ouvre la fenêtre de Google. À appeler depuis un clic, sinon elle est bloquée.
async function seConnecter() {
  if (estConnecte()) return;
  await preparerConnexion();
  const reponse = await new Promise((ok, erreur) => {
    google.accounts.oauth2.initTokenClient({
      client_id: GOOGLE.clientId,
      scope: AUTORISATION,
      login_hint: localStorage.getItem("compteGoogle") || undefined,
      callback: ok,
      error_callback: () => erreur(new Error("la fenêtre de Google a été fermée ou bloquée.")),
    }).requestAccessToken({ prompt: "" });
  });
  if (reponse.error) throw new Error("Google a refusé la connexion (" + reponse.error + ").");
  if (!google.accounts.oauth2.hasGrantedAllScopes(reponse, AUTORISATION)) {
    throw new Error("il faut cocher l'accès à Google Drive dans la fenêtre de Google.");
  }
  // On garde une minute de marge avant l'expiration.
  retenirJeton({ valeur: reponse.access_token, expire: Date.now() + (reponse.expires_in - 60) * 1000 });
  const { user } = await (await appeler("/drive/v3/about?fields=user(emailAddress)")).json();
  localStorage.setItem("compteGoogle", user.emailAddress);
}

// ---------- Fichiers ----------

async function appeler(chemin, options = {}) {
  if (!estConnecte()) throw Object.assign(new Error("reconnecte-toi à Google."), { code: 401 });
  const reponse = await fetch("https://www.googleapis.com" + chemin, {
    ...options,
    headers: { ...options.headers, Authorization: "Bearer " + jeton.valeur },
    signal: AbortSignal.timeout(20000),
  });
  if (reponse.ok) return reponse;
  if (reponse.status === 401) retenirJeton(null);
  const detail = await reponse.json().catch(() => null);
  throw Object.assign(new Error(detail?.error?.message || "code " + reponse.status), { code: reponse.status });
}

const enJson = (methode, donnees) => ({
  method: methode,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(donnees),
});

const INFOS = "id,name,trashed,ownedByMe,parents,appProperties,headRevisionId,capabilities(canEdit),owners(displayName)";
const lireInfos = async (id) => (await appeler(`/drive/v3/files/${id}?fields=${INFOS}`)).json();
const lireContenu = async (id) => (await appeler(`/drive/v3/files/${id}?alt=media`)).text();

// Remplace le contenu du fichier. Renvoie le numéro de la nouvelle version.
async function ecrireContenu(id, texte) {
  const reponse = await appeler(`/upload/drive/v3/files/${id}?uploadType=media&fields=headRevisionId`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: texte,
  });
  return (await reponse.json()).headRevisionId;
}

// ---------- Dossier « Ma bibliothèque » ----------
// L'appli le reconnaît à son étiquette, pas à son nom ni à sa place :
// tu peux donc le renommer ou le déplacer dans ton Drive.

const NOM_DOSSIER = "Ma bibliothèque";

async function trouverDossier() {
  const question = "appProperties has { key='type' and value='dossier-de-listes' } and trashed=false";
  const reponse = await appeler(`/drive/v3/files?pageSize=10&fields=files(id,ownedByMe)&q=${encodeURIComponent(question)}`);
  const existant = (await reponse.json()).files.find((dossier) => dossier.ownedByMe);
  if (existant) return existant.id;
  const creation = await appeler("/drive/v3/files?fields=id", enJson("POST", {
    name: NOM_DOSSIER,
    mimeType: "application/vnd.google-apps.folder",
    appProperties: { type: "dossier-de-listes" },
  }));
  return (await creation.json()).id;
}

// Range un fichier créé avant l'existence du dossier. L'étiquette « range » évite de
// recommencer : si tu déplaces ensuite le fichier ailleurs, l'appli l'y laisse.
async function rangerFichier({ id, parents = [] }) {
  const dossier = await trouverDossier();
  const retirer = parents.length ? `&removeParents=${parents.join(",")}` : "";
  await appeler(`/drive/v3/files/${id}?addParents=${dossier}${retirer}`, enJson("PATCH", { appProperties: { range: "oui" } }));
}

// Crée le fichier vide dans le dossier, puis le remplit.
async function creerFichierDrive(nom, texte) {
  const dossier = await trouverDossier();
  const reponse = await appeler("/drive/v3/files?fields=id", enJson("POST", {
    name: `Bibliothèque - ${nom}.json`,
    mimeType: "application/json",
    parents: [dossier],
    appProperties: { type: "liste-de-livres", range: "oui" }, // des étiquettes, pour retrouver nos fichiers
    writersCanShare: false,                     // seul le propriétaire invite
  }));
  const { id } = await reponse.json();
  await ecrireContenu(id, texte);
  return id;
}

const mettreCorbeille = (id) => appeler(`/drive/v3/files/${id}`, enJson("PATCH", { trashed: true }));

// Les listes déjà ouvertes avec l'appli par ce compte, sur n'importe quel appareil.
async function trouverFichiers() {
  const question = "appProperties has { key='type' and value='liste-de-livres' } and trashed=false";
  const reponse = await appeler(`/drive/v3/files?pageSize=100&fields=files(id)&q=${encodeURIComponent(question)}`);
  return (await reponse.json()).files.map((fichier) => fichier.id);
}

// ---------- Personnes invitées ----------
// C'est Google qui fait respecter ces droits : reader = lecture, writer = modification.

async function listerInvites(id) {
  const reponse = await appeler(`/drive/v3/files/${id}/permissions?pageSize=100&fields=permissions(id,emailAddress,role)`);
  return (await reponse.json()).permissions.filter((p) => p.role !== "owner" && p.emailAddress);
}
const inviter = (id, emailAddress, role) =>
  appeler(`/drive/v3/files/${id}/permissions?sendNotificationEmail=false`, enJson("POST", { type: "user", role, emailAddress }));
const changerRole = (id, invite, role) =>
  appeler(`/drive/v3/files/${id}/permissions/${invite}`, enJson("PATCH", { role }));
const retirerInvite = (id, invite) => appeler(`/drive/v3/files/${id}/permissions/${invite}`, { method: "DELETE" });

// ---------- Fenêtre de choix de Google ----------
// Un fichier partagé par quelqu'un d'autre est invisible pour l'appli tant que
// l'utilisateur ne l'a pas choisi lui-même ici. Renvoie son id, ou null.
async function choisirFichierDrive(id) {
  await chargerScript("https://apis.google.com/js/api.js");
  await new Promise((ok, erreur) => gapi.load("picker", { callback: ok, onerror: () => erreur(new Error("Google ne répond pas.")) }));
  return new Promise((ok) => {
    const { Action, DocsView, PickerBuilder, ViewId } = google.picker;
    new PickerBuilder()
      .setAppId(GOOGLE.numeroProjet)
      .setDeveloperKey(GOOGLE.cleApi)
      .setOAuthToken(jeton.valeur)
      .setLocale("fr")
      .setTitle("Choisis la liste partagée avec toi")
      .addView(new DocsView(ViewId.DOCS).setFileIds(id))
      .setCallback((reponse) => {
        if (reponse.action === Action.PICKED) ok(reponse.docs[0].id);
        if (reponse.action === Action.CANCEL) ok(null);
      })
      .build()
      .setVisible(true);
  });
}
