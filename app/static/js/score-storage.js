/* ═══════════════════════════════════════════════════════════════
   score-storage.js — Sauvegarde locale des saisies de scores

   Module partagé par les pages de scores du hub (Ohanami, Train
   Mexicain, Skyjo, Flip 7). Expose window.ScoreStorage.create(key),
   qui retourne un gestionnaire de persistance localStorage pour une
   clé donnée (clé complète fournie par l'appelant).

   Comportement :
   - expiration glissante de 1 h après la dernière écriture ;
   - sauvegarde débattue (250 ms) + flush immédiat sur pagehide ou
     quand l'onglet passe en arrière-plan ;
   - clear() supprime la sauvegarde et empêche un flush ultérieur
     de réécrire un état avant rechargement.

   Script classique (pas de module ES), sans dépendance.
   ═══════════════════════════════════════════════════════════════ */
(function () {
  'use strict';

  const VERSION            = 1;
  const DUREE_VALIDITE_MS  = 60 * 60 * 1000; // 1 heure
  const DELAI_DEBOUNCE_MS  = 250;

  /* ── Accès défensif au stockage ───────────────────────────── */

  // L'accès à window.localStorage lui-même peut lever (navigation
  // privée stricte, iframe sandboxée...). On retourne null si indisponible.
  function obtenirStockage() {
    try {
      if (typeof window !== 'undefined' && window.localStorage) {
        return window.localStorage;
      }
    } catch (err) { /* accès refusé */ }
    try {
      if (typeof localStorage !== 'undefined' && localStorage) {
        return localStorage;
      }
    } catch (err) { /* accès refusé */ }
    return null;
  }

  function supprimerCle(key) {
    try {
      const stockage = obtenirStockage();
      if (stockage) stockage.removeItem(key);
    } catch (err) { /* ignore */ }
  }

  function ecrireCle(key, donnees) {
    try {
      const stockage = obtenirStockage();
      if (!stockage) return;
      stockage.setItem(key, JSON.stringify(donnees));
    } catch (err) {
      // Quota dépassé ou stockage indisponible : on continue sans bloquer la page.
    }
  }

  /* ── Fabrique d'une instance liée à une clé ───────────────── */

  function create(key) {
    let timer         = null;  // identifiant du debounce en cours
    let dirty         = false; // des modifications non encore écrites existent
    let disabled      = false; // true après clear() tant que l'utilisateur n'a pas ressaisi
    let lastState     = null;  // dernier état écrit
    let lastGetState  = null;  // fournisseur d'état mémorisé par schedule()

    function annulerTimer() {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
    }

    // Lecture de la sauvegarde. Ne touche jamais à dirty.
    function load() {
      const stockage = obtenirStockage();
      if (!stockage) return null;

      let brut;
      try {
        brut = stockage.getItem(key);
      } catch (err) {
        return null;
      }
      if (brut === null || brut === undefined) {
        supprimerCle(key);
        return null;
      }

      let enveloppe;
      try {
        enveloppe = JSON.parse(brut);
      } catch (err) {
        supprimerCle(key);
        return null;
      }

      const valide =
        enveloppe !== null &&
        typeof enveloppe === 'object' &&
        !Array.isArray(enveloppe) &&
        enveloppe.v === VERSION &&
        typeof enveloppe.savedAt === 'number' &&
        Number.isFinite(enveloppe.savedAt) &&
        enveloppe.state !== undefined &&
        enveloppe.state !== null &&
        (Date.now() - enveloppe.savedAt) <= DUREE_VALIDITE_MS;

      if (!valide) {
        supprimerCle(key);
        return null;
      }
      return enveloppe.state;
    }

    // Écriture immédiate de l'état fourni.
    function save(state) {
      annulerTimer();
      ecrireCle(key, { v: VERSION, savedAt: Date.now(), state: state });
      dirty = false;
      disabled = false;
      lastState = state;
    }

    // Planifie une écriture débattue ; chaque appel remplace le timer précédent.
    function schedule(getState) {
      if (timer !== null) clearTimeout(timer);
      dirty = true;
      disabled = false;
      lastGetState = getState;
      timer = setTimeout(function () {
        timer = null;
        if (typeof lastGetState !== 'function') return;
        let etat;
        try {
          etat = lastGetState();
        } catch (err) {
          return;
        }
        if (etat === undefined) return;
        save(etat);
      }, DELAI_DEBOUNCE_MS);
    }

    // Écriture immédiate de l'état courant (fermeture de page, onglet masqué...).
    function flush() {
      if (disabled) return;

      const timerEnAttente = timer !== null;
      // Rien de dirty ni de timer : ne jamais écrire un état vierge à la fermeture.
      if (!timerEnAttente && !(dirty && lastGetState)) return;
      if (typeof lastGetState !== 'function') return;

      if (timerEnAttente) {
        clearTimeout(timer);
        timer = null;
      }

      let etat;
      try {
        etat = lastGetState();
      } catch (err) {
        return;
      }
      if (etat === undefined) return;
      save(etat);
    }

    // Supprime la sauvegarde et bloque tout flush jusqu'à la prochaine saisie.
    function clear() {
      annulerTimer();
      supprimerCle(key);
      dirty = false;
      disabled = true;
      lastGetState = null;
      lastState = null;
    }

    // Écouteurs globaux enregistrés une seule fois pour cette instance.
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('pagehide', function () {
        flush();
      });
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'hidden') flush();
      });
    }

    return {
      load: load,
      save: save,
      schedule: schedule,
      flush: flush,
      clear: clear,
    };
  }

  window.ScoreStorage = { create: create };
})();
