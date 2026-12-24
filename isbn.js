// isbn.js : tout ce qui concerne les ISBN.
// D'abord nettoyer et vérifier un numéro, puis chercher le livre en ligne.

// Somme pondérée d'un ISBN-13 : les poids alternent 1, 3, 1, 3...
function cleIsbn13(douzeChiffres) {
  let somme = 0;
  for (let i = 0; i < 12; i++) somme += Number(douzeChiffres[i]) * (i % 2 ? 3 : 1);
  return String((10 - (somme % 10)) % 10);
}

// Renvoie l'ISBN sous forme de 13 chiffres, ou null s'il est invalide.
// Les anciens ISBN à 10 caractères sont convertis : un même livre
// a ainsi toujours le même numéro, ce qui permet de repérer les doublons.
function normaliserIsbn(texte) {
  const isbn = texte.replace(/[\s-]/g, "").toUpperCase();

  if (/^97[89]\d{10}$/.test(isbn)) {
    return cleIsbn13(isbn) === isbn[12] ? isbn : null;
  }
  if (/^\d{9}[\dX]$/.test(isbn)) {
    let somme = 0;
    for (let i = 0; i < 10; i++) somme += (isbn[i] === "X" ? 10 : Number(isbn[i])) * (10 - i);
    if (somme % 11 !== 0) return null;
    const debut = "978" + isbn.slice(0, 9);
    return debut + cleIsbn13(debut);
  }
  return null;
}

// ---------- Recherche en ligne ----------
// Seul l'ISBN est envoyé aux catalogues, rien d'autre.

async function demander(url) {
  const reponse = await fetch(url, { signal: AbortSignal.timeout(10000) });
  if (!reponse.ok) throw new Error("code " + reponse.status);
  return reponse;
}

// La BnF et la DNB (bibliothèque nationale allemande) répondent en XML.
// Renvoie la première fiche de la réponse, ou null si le livre est inconnu.
async function lireFiche(url) {
  const texte = await (await demander(url)).text();
  // normalize : la DNB envoie « ü » en deux caractères (u + tréma), on les réunit.
  const xml = new DOMParser().parseFromString(texte.normalize("NFC"), "text/xml");
  if (xml.querySelector("parsererror")) throw new Error("réponse illisible");
  return xml.getElementsByTagNameNS("*", "recordData")[0] || null;
}

// Fiche simple (Dublin Core) : une balise par information, title, creator...
async function lireNotice(url) {
  const notice = await lireFiche(url);
  if (!notice) return null;
  const lire = (nom) => [...notice.getElementsByTagNameNS("*", nom)].map((n) => n.textContent.trim()).filter(Boolean);
  return {
    titres: lire("title"),
    personnes: [...lire("creator"), ...lire("contributor")],
    editeurs: lire("publisher"),
    dates: lire("date"),
  };
}

// Fiche détaillée (MARC) : des zones numérotées, découpées en sous-zones.
// Exemple : 461 $t Le seigneur des anneaux $v 3
// Renvoie une liste de zones du type { numero: "461", t: "Le seigneur...", v: "3" }.
async function lireZones(url) {
  const fiche = await lireFiche(url);
  if (!fiche) return [];
  return [...fiche.getElementsByTagNameNS("*", "datafield")].map((balise) => {
    const zone = { numero: balise.getAttribute("tag") };
    for (const sousZone of balise.getElementsByTagNameNS("*", "subfield")) {
      zone[sousZone.getAttribute("code")] ??= sousZone.textContent.trim(); // on garde la première
    }
    return zone;
  });
}

// --- Nettoyage : les catalogues écrivent pour des bibliothécaires ---

// « Tschick : Roman / Wolfgang Herrndorf » devient « Tschick ».
const nettoyerTitre = (titre = "") =>
  titre.split(" / ")[0].replace(/\s*:\s*(roman|romans|nouvelles|récit|erzählungen)$/i, "").trim();

// « Riley, Lucinda (1965-2021) » devient « Lucinda Riley ».
function remettreNom(nom) {
  const [famille, prenom] = nom.replace(/\s*\([^)]*\)/g, "").trim().split(/,\s*/);
  return prenom ? `${prenom} ${famille}` : famille;
}

// Première année trouvée : « DL 2018 » ou « Apr 08, 2012 » donnent 2018 et 2012.
const trouverAnnee = (texte = "") => texte.match(/\b(1[5-9]|20)\d\d\b/)?.[0] || "";

const majuscule = (texte) => texte.charAt(0).toUpperCase() + texte.slice(1);

// Garde les personnes ayant l'un des rôles voulus. Si aucune n'en a,
// garde celles sans rôle connu, mais jamais les traducteurs, préfaciers, etc.
function choisirAuteurs(personnes, voulus) {
  const auteurs = personnes.filter((p) => voulus.test(p.role));
  const choisis = auteurs.length ? auteurs : personnes.filter((p) => !p.role);
  return [...new Set(choisis.map((p) => remettreNom(p.nom)))].join(", ");
}

// --- Les catalogues : chacun renvoie un livre, ou null s'il est inconnu ---

// La série est dans la zone 461, « ensemble dont ce volume fait partie ».
// On ignore 225 et 410 : elles contiennent aussi les collections d'éditeur,
// comme « Le Livre de poche, n° 35835 », qui ne sont pas des séries.
function trouverSerie(zones) {
  const ensemble = zones.find((zone) => zone.numero === "461" && zone.t);
  if (!ensemble) return { serie: "", tome: "" };
  const nombre = ensemble.v?.match(/\d+(?:[.,]\d+)?/)?.[0] || "";
  return { serie: majuscule(ensemble.t), tome: nombre.replace(",", ".") };
}

// Beaucoup de mangas et de BD n'ont pas de titre propre, seulement un numéro
// (zone 200 : $a série, $h numéro, $i titre du tome s'il existe).
function titreDuTome(zones, { serie, tome }) {
  const titre = zones.find((zone) => zone.numero === "200");
  if (!serie || !titre?.h) return "";
  return majuscule(titre.i || (tome ? `${serie}, tome ${tome}` : ""));
}

function livreBnf(notice, zones) {
  // « Riley, Lucinda (1965-2021). Auteur du texte » : le rôle suit le dernier point.
  const personnes = notice.personnes.map((texte) => {
    const [, nom, role = ""] = texte.match(/^(.*?)(?:\. (\p{Lu}\p{Ll}{3,}.*))?$/su);
    return { nom, role };
  });
  // « le Livre de poche (Paris) » : on enlève la ville.
  const editeur = majuscule((notice.editeurs[0] || "").replace(/\s*\([^)]*\)$/, ""));
  const auteurs = choisirAuteurs(personnes, /auteur|scénariste|dessinateur/i);
  const serie = trouverSerie(zones);
  return {
    ...serie, // ajoute les deux champs serie et tome
    titre: titreDuTome(zones, serie) || nettoyerTitre(notice.titres[0]),
    auteurs: auteurs === editeur ? "" : auteurs, // dictionnaires : « Harrap » est l'éditeur
    editeur,
    annee: trouverAnnee(notice.dates[0]),
  };
}

function livreDnb(notice) {
  // « Herrndorf, Wolfgang [Verfasser] », avec parfois des crochets manquants.
  const personnes = notice.personnes.map((texte) => {
    const [, nom, role = ""] = texte.replace(/[[\]]/g, " ").trim()
      .match(/^(.*?)(?:\s+(Verfasser|Mitwirkend|Herausgeber|Übersetzer|Illustrator)\S*)?$/s);
    return { nom, role };
  });
  const verfasser = personnes.some((p) => p.role === "Verfasser");
  return {
    titre: nettoyerTitre(notice.titres[0]),
    auteurs: choisirAuteurs(personnes, verfasser ? /Verfasser/ : /Mitwirkend/),
    // « Reinbek bei Hamburg : Rowohlt » : on enlève la ville.
    editeur: (notice.editeurs[0] || "").split(" : ").pop(),
    annee: trouverAnnee(notice.dates[0]),
  };
}

const ADRESSE_BNF = "https://catalogue.bnf.fr/api/SRU?version=1.2&operation=searchRetrieve" +
  "&maximumRecords=1&recordSchema=";
const ADRESSE_DNB = "https://services.dnb.de/sru/dnb?version=1.1&operation=searchRetrieve" +
  "&recordSchema=oai_dc&maximumRecords=1&query=";

const CATALOGUES = {
  bnf: {
    nom: "la BnF",
    async chercher(isbn) {
      // Deux fiches demandées en même temps : la simple pour le titre, l'auteur...
      // et la détaillée pour la série. Si la seconde échoue, on se passe de la série.
      const requete = async (critere) => {
        const question = "&query=" + encodeURIComponent(`${critere} adj "${isbn}"`);
        const [notice, zones] = await Promise.all([
          lireNotice(ADRESSE_BNF + "dublincore" + question),
          lireZones(ADRESSE_BNF + "unimarcxchange" + question).catch(() => []),
        ]);
        return notice && livreBnf(notice, zones);
      };
      // Deuxième essai « flou » : il vise les livres d'avant 2007,
      // parfois catalogués avec leur ancien ISBN à 10 chiffres.
      return (await requete("bib.isbn")) || (await requete("bib.fuzzyISBN"));
    },
  },
  dnb: {
    nom: "la bibliothèque nationale allemande",
    async chercher(isbn) {
      const notice = await lireNotice(ADRESSE_DNB + encodeURIComponent("isbn=" + isbn));
      return notice && livreDnb(notice);
    },
  },
  openLibrary: {
    nom: "Open Library",
    async chercher(isbn) {
      const cle = "ISBN:" + isbn;
      const reponse = await demander(`https://openlibrary.org/api/books?bibkeys=${cle}&format=json&jscmd=data`);
      const livre = (await reponse.json())[cle];
      return livre && {
        titre: [livre.title, livre.subtitle].filter(Boolean).join(" : "),
        auteurs: (livre.authors || []).map((auteur) => auteur.name).join(", "),
        editeur: livre.publishers?.[0]?.name || "",
        annee: trouverAnnee(livre.publish_date),
      };
    },
  },
};

// Interroge les catalogues l'un après l'autre et s'arrête au premier résultat.
// Les chiffres après 978 indiquent la langue : 3 pour l'allemand, 2 pour le français.
async function chercherIsbn(isbn) {
  const ordre = isbn.startsWith("9783") ? ["dnb", "openLibrary", "bnf"] : ["bnf", "openLibrary", "dnb"];
  const pannes = [];
  for (const cle of ordre) {
    const { nom, chercher } = CATALOGUES[cle];
    try {
      const livre = await chercher(isbn);
      if (livre?.titre) return { livre, source: nom, pannes };
    } catch {
      pannes.push(nom); // catalogue en panne : on essaie le suivant
    }
  }
  return { livre: null, pannes };
}
