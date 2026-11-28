"use client";

/** Bouton « Apparence » : ouvre le panneau de réglages (couleur, thème, motif, texte, arrondis). */
export default function NgfApparenceButton() {
  return (
    <button type="button" className="ngf-app-btn" onClick={() => (window as unknown as { NGFTheme?: { open: () => void } }).NGFTheme?.open()}>
      Apparence
    </button>
  );
}
