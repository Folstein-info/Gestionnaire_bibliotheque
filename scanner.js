// scanner.js : la caméra lit un code-barres et renvoie un ISBN.
// La lecture elle-même est faite par le navigateur (BarcodeDetector),
// sur l'appareil : aucune image n'est envoyée ni enregistrée.

// Chrome sur Android sait lire les codes-barres, mais pas Chrome sur Windows.
// app.js s'en sert pour n'afficher les boutons « Scanner » que s'ils marchent.
async function scanPossible() {
  if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) return false;
  return (await BarcodeDetector.getSupportedFormats()).includes("ean_13");
}

// Filme avec la caméra arrière jusqu'à lire un ISBN valide.
//   video  : la balise où afficher l'image
//   signal : permet d'arrêter le scan (bouton Annuler)
//   dire   : fonction appelée pour afficher un message
// Renvoie l'ISBN, ou null si le scan a été annulé.
async function scannerIsbn(video, signal, dire) {
  const flux = await navigator.mediaDevices.getUserMedia({
    video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } },
  });
  try {
    if (signal.aborted) return null;
    video.srcObject = flux;
    await video.play();
    const detecteur = new BarcodeDetector({ formats: ["ean_13"] });

    while (!signal.aborted) {
      for (const { rawValue } of await detecteur.detect(video)) {
        // La clé de contrôle de l'ISBN élimine les lectures erronées.
        const isbn = normaliserIsbn(rawValue);
        if (isbn) return isbn;
        dire(rawValue.startsWith("977")
          ? "C'est le code d'une revue, pas d'un livre."
          : "Ce code n'est pas un ISBN. Cherche celui qui commence par 978 ou 979.");
      }
      await new Promise((ok) => setTimeout(ok, 150)); // environ 6 essais par seconde
    }
    return null;
  } finally {
    // Toujours éteindre la caméra, même après une erreur ou une annulation.
    flux.getTracks().forEach((piste) => piste.stop());
    video.srcObject = null;
  }
}
