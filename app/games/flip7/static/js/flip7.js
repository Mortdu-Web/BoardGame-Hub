/**
 * flip7.js — Tableau de scores Flip 7
 *
 * Flip 7 n'a pas de lignes fixes connues à l'avance : chaque manche ajoute
 * une nouvelle ligne de saisie (un tour de saisie cumulée), et une ligne
 * "Total" en tête de tableau se recalcule en direct à partir des scores de
 * chaque manche. Seuls les totaux par joueur sont envoyés au serveur.
 * Ce script est autonome (n'utilise pas GameScore de base.js).
 *
 * Les scores sont POSITIFS OU NULS : toute valeur négative ou non numérique
 * est traitée comme 0 dans les totaux, et un score négatif bloque l'envoi.
 *
 * PLAYERS_URL, GUESTS_URL et SUBMIT_URL sont injectés globalement par Jinja2.
 * L'entrée du compte partagé « jeux » ouvre le modal de guest-picker.js
 * (choix/création d'un joueur).
 */

const GENERIC_VALUE = "__generic__";

class Flip7Score {
  constructor() {
    this.players    = [];
    this.guests     = new Map(); // joueurs de « jeux » choisis dans la page : id → {id, prenom, nom}
    this.nbJoueurs  = 2;
    this.maxPlayers = 8;
    this.round      = 0; // nombre de manches actuellement affichées

    this.select   = document.getElementById("nb-joueurs");
    this.theadRow = document.getElementById("thead-row");
    this.tbody    = document.getElementById("tbody");
    this.nbLabel  = document.getElementById("nb-label");
    this.flash    = document.getElementById("flash");
    this.btnEnv   = document.getElementById("btn-envoyer");

    // Sauvegarde locale de la saisie (module partagé, facultatif)
    this.storage          = window.ScoreStorage?.create("boardgame-hub:scores:flip7:v1") ?? null;
    this._resetInProgress = false;
    this._pendingRestore  = null;

    const btnReset = document.getElementById("btn-reset-saisie");
    if (btnReset) {
      btnReset.addEventListener("click", () => {
        if (!window.confirm("Réinitialiser la saisie ? Cette action est irréversible.")) return;
        this._resetInProgress = true;
        this.storage?.clear();
        window.location.reload();
      });
    }

    this.select.addEventListener("change", () => {
      this.nbJoueurs = parseInt(this.select.value);
      this.render();
      this._saveSoon();
    });
    this.btnEnv.addEventListener("click", () => this.handleSubmit());

    this._loadPlayers();
  }

  // ─── Chargement des joueurs ────────────────────────────────────────────────

  async _loadPlayers() {
    try {
      const resp = await fetch(PLAYERS_URL);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      this.players = await resp.json();
    } catch (e) {
      console.warn("Impossible de charger les joueurs :", e.message);
      this.players = [];
    } finally {
      this.nbJoueurs = parseInt(this.select.value);
      const saved = this.storage?.load() ?? null;
      if (saved) this._pendingRestore = saved;
      this.render();

      if (this._pendingRestore) {
        const state = this._pendingRestore;
        this._pendingRestore = null;
        this._restoreState(state);
      }
    }
  }

  // ─── Sauvegarde / restauration locale ─────────────────────────────────────

  _captureState() {
    if (this._resetInProgress) return undefined;

    const joueurs = [];
    for (let j = 1; j <= this.nbJoueurs; j++) {
      const sel = document.getElementById(`player_j${j}`);
      let id = null;
      if (sel && sel.value && sel.value !== GENERIC_VALUE) {
        const parsed = parseInt(sel.value);
        if (!Number.isNaN(parsed)) id = parsed;
      }
      joueurs.push(id);
    }

    const values = {};
    document.querySelectorAll(".round-row .score-input").forEach(inp => {
      if (inp.id) values[inp.id] = inp.value;
    });

    return {
      nbJoueurs: this.nbJoueurs,
      joueurs,
      guests:   Array.from(this.guests.values()),
      rounds:   this.round,
      values,
    };
  }

  _saveSoon() {
    if (this.storage && !this._resetInProgress) {
      this.storage.schedule(() => this._captureState());
    }
  }

  _restoreState(state) {
    if (!state || typeof state !== "object") return;

    // Nombre de joueurs : entier 2..8 présent parmi les options du select
    const nb = Number(state.nbJoueurs);
    const nbValide =
      Number.isInteger(nb) && nb >= 2 && nb <= 8 &&
      Array.from(this.select.options).some(o => parseInt(o.value) === nb);
    if (nbValide) {
      this.nbJoueurs  = nb;
      this.select.value = String(nb);
    }

    // Invités : à pré-remplir AVANT render() pour qu'ils figurent dans les selects
    if (Array.isArray(state.guests)) {
      for (const g of state.guests) {
        if (
          g && typeof g === "object" &&
          Number.isInteger(g.id) &&
          typeof g.prenom === "string" &&
          typeof g.nom === "string"
        ) {
          this.guests.set(g.id, g);
        }
      }
    }

    this.render();

    // Joueurs sélectionnés
    if (Array.isArray(state.joueurs)) {
      for (let j = 1; j <= this.nbJoueurs; j++) {
        const savedId = state.joueurs[j - 1];
        if (savedId === null || savedId === undefined) continue;
        const numId = Number(savedId);
        if (!Number.isInteger(numId)) continue;
        const sel = document.getElementById(`player_j${j}`);
        if (!sel) continue;
        if (this._findPlayer(numId)) {
          sel.value       = String(numId);
          sel.dataset.prev = sel.value;
          this._updatePlayerHeader(j);
        }
      }
    }

    // Manches
    const rounds = Number(state.rounds);
    const cible  = Number.isInteger(rounds) ? Math.min(500, Math.max(1, rounds)) : 1;
    while (this.round < cible) this._appendRoundRow(this.nbJoueurs);

    // Valeurs saisies (les négatifs restent tels quels pour bloquer l'envoi)
    if (state.values && typeof state.values === "object") {
      document.querySelectorAll(".round-row .score-input").forEach(inp => {
        if (!inp.id) return;
        const value = state.values[inp.id];
        if (typeof value === "string" && value !== "") {
          inp.value = value;
        }
      });
    }

    this._updateTotals();
    this.setFlash("success", "Saisie précédente restaurée.");
  }

  // ─── Select joueur dans chaque colonne d'en-tête ──────────────────────────

  _makePlayerSelect(j) {
    const sel          = document.createElement("select");
    sel.className      = "player-select";
    sel.id             = `player_j${j}`;
    sel.dataset.joueur = j;

    const defaultOpt       = document.createElement("option");
    defaultOpt.value       = "";
    defaultOpt.textContent = `--J${j}--`;
    sel.appendChild(defaultOpt);

    // Entrée « jeux » (compte partagé) : id null + generic → on choisit ensuite un de ses joueurs
    this.players.forEach(p => {
      const opt       = document.createElement("option");
      opt.value       = p.generic ? GENERIC_VALUE : p.id;
      opt.textContent = p.generic ? `${p.prenom} (choisir un joueur…)` : `${p.prenom} ${p.nom}`;
      sel.appendChild(opt);
    });

    // Joueurs de « jeux » déjà choisis dans cette page : on les garde sélectionnables
    this.guests.forEach(g => this._addGuestOption(sel, g));

    sel.dataset.prev = "";
    sel.addEventListener("change", async () => {
      if (sel.value === GENERIC_VALUE) {
        const guest = await window.GuestPicker?.open();
        if (guest) {
          this.guests.set(guest.id, guest);
          this._addGuestOption(sel, guest);
          sel.value = String(guest.id);
        } else {
          sel.value = sel.dataset.prev;   // annulé : on revient à la sélection précédente
        }
      }
      sel.dataset.prev = sel.value;
      this._updatePlayerHeader(j);
      this._updateTotals();
      this._saveSoon();
    });

    return sel;
  }

  // Ajoute (une seule fois) l'option d'un joueur de « jeux », avant l'entrée « jeux ».
  _addGuestOption(sel, guest) {
    if (sel.querySelector(`option[value="${guest.id}"]`)) return;
    const opt       = document.createElement("option");
    opt.value       = guest.id;
    opt.textContent = `${guest.prenom} ${guest.nom}`;
    sel.insertBefore(opt, sel.querySelector(`option[value="${GENERIC_VALUE}"]`));
  }

  // Joueur (Keycloak ou « jeux ») correspondant à la valeur d'un select.
  _findPlayer(value) {
    const id = parseInt(value);
    return this.players.find(p => p.id === id) ?? this.guests.get(id) ?? null;
  }

  _updatePlayerHeader(j) {
    const sel = document.getElementById(`player_j${j}`);
    const th  = sel?.closest("th");
    if (!th) return;

    const prenom = document.createElement("span");
    prenom.className = "player-prenom";
    const nom = document.createElement("span");
    nom.className = "player-nom";

    if (sel.value && sel.value !== GENERIC_VALUE) {
      const player = this._findPlayer(sel.value);
      prenom.textContent = player?.prenom ?? `--J${j}--`;
      nom.textContent    = player?.nom    ?? "";
    } else {
      prenom.textContent = `--J${j}--`;
      nom.textContent    = "";
    }

    th.innerHTML = "";
    th.appendChild(sel);
    th.appendChild(prenom);
    th.appendChild(nom);
  }

  // ─── Construction du tableau ───────────────────────────────────────────────

  render() {
    const nb     = this.nbJoueurs;
    const plural = nb > 1;
    this.nbLabel.textContent =
      `${nb} colonne${plural ? "s" : ""} joueur${plural ? "s" : ""} active${plural ? "s" : ""}`;

    const main = document.querySelector("main");
    if (main) {
      main.classList.remove(...Array.from(main.classList).filter(c => c.startsWith("players-")));
      main.classList.add(`players-${nb}`);
    }

    // ── En-tête : 1 colonne "Manche" + 1 colonne par joueur ──
    this.theadRow.innerHTML = "";

    const thManche       = document.createElement("th");
    thManche.className   = "th-manche";
    thManche.textContent = "Manche";
    this.theadRow.appendChild(thManche);

    for (let j = 1; j <= nb; j++) {
      const th     = document.createElement("th");
      th.className = "th-player";
      th.appendChild(this._makePlayerSelect(j));
      this.theadRow.appendChild(th);
      this._updatePlayerHeader(j);
    }

    // ── Corps : ligne Total, puis les manches déjà saisies, puis le bouton "+" ──
    this.tbody.innerHTML = "";
    this.tbody.appendChild(this._buildTotalRow(nb));

    this.round = 0;
    this._appendRoundRow(nb); // toujours au moins une manche au départ

    this._buildAddRow(nb);
  }

  _buildTotalRow(nb) {
    const tr     = document.createElement("tr");
    tr.id        = "total-row";
    tr.className = "total-row";

    const tdLabel       = document.createElement("td");
    tdLabel.className   = "td-label";
    tdLabel.textContent = "Total";
    tr.appendChild(tdLabel);

    for (let j = 1; j <= nb; j++) {
      const td       = document.createElement("td");
      td.className   = "td-total";
      td.id          = `total-j${j}`;
      td.textContent = "0";
      tr.appendChild(td);
    }

    return tr;
  }

  _appendRoundRow(nb) {
    this.round += 1;
    const r = this.round;

    const tr     = document.createElement("tr");
    tr.className = "round-row";
    tr.dataset.round = r;

    const tdLabel       = document.createElement("td");
    tdLabel.className   = "td-label";
    tdLabel.textContent = `Manche ${r}`;
    tr.appendChild(tdLabel);

    for (let j = 1; j <= nb; j++) {
      const td  = document.createElement("td");
      const inp = document.createElement("input");
      inp.type           = "number";
      inp.step           = "1";
      inp.min            = "0"; // scores positifs ou nuls uniquement
      inp.className      = "score-input";
      inp.placeholder    = "0";
      inp.dataset.round  = r;
      inp.dataset.joueur = j;
      inp.id             = `round_r${r}_j${j}`;
      inp.name           = `round_r${r}_j${j}`;
      inp.inputMode      = "numeric";
      inp.enterKeyHint   = "next";
      inp.autocomplete   = "off";
      inp.addEventListener("input", () => {
        this._updateTotals();
        this._saveSoon();
      });
      td.appendChild(inp);
      tr.appendChild(td);
    }

    // Insère la nouvelle ligne juste avant la ligne "+ Ajouter une manche"
    const addRow = document.getElementById("add-round-row");
    if (addRow) {
      this.tbody.insertBefore(tr, addRow);
    } else {
      this.tbody.appendChild(tr);
    }
  }

  _buildAddRow(nb) {
    const old = document.getElementById("add-round-row");
    if (old) old.remove();

    const tr     = document.createElement("tr");
    tr.id        = "add-round-row";
    tr.className = "add-round-row";

    const td     = document.createElement("td");
    td.colSpan   = nb + 1;

    const btn         = document.createElement("button");
    btn.type          = "button";
    btn.className     = "btn-add-round";
    btn.textContent   = "+ Ajouter une manche";
    btn.addEventListener("click", () => {
      this._appendRoundRow(this.nbJoueurs);
      this._saveSoon();
    });

    td.appendChild(btn);
    tr.appendChild(td);
    this.tbody.appendChild(tr);
  }

  // ─── Calcul des totaux en direct ───────────────────────────────────────────

  _updateTotals() {
    const nb = this.nbJoueurs;

    for (let j = 1; j <= nb; j++) {
      let total = 0;
      document.querySelectorAll(`.round-row input[data-joueur="${j}"]`).forEach(inp => {
        // Scores positifs ou nuls : négatif ou non numérique → 0
        total += Math.max(0, parseInt(inp.value) || 0);
      });

      const totalEl = document.getElementById(`total-j${j}`);
      if (totalEl) totalEl.textContent = total;
    }
  }

  // ─── Récupération des joueurs sélectionnés ────────────────────────────────

  _getSelectedPlayers() {
    const result = [];
    for (let j = 1; j <= this.nbJoueurs; j++) {
      const sel      = document.getElementById(`player_j${j}`);
      const playerId = sel?.value && sel.value !== GENERIC_VALUE ? parseInt(sel.value) : null;
      const player   = playerId === null ? null : this._findPlayer(playerId);
      result.push({
        joueur: j,
        id:     playerId,
        prenom: player?.prenom ?? null,
        nom:    player?.nom    ?? null,
      });
    }
    return result;
  }

  _buildPayload() {
    const nb      = this.nbJoueurs;
    const players = this._getSelectedPlayers();

    // Flip 7 : on n'envoie que le total cumulé par joueur
    const joueursAvecScores = players.map(p => {
      const totalEl = document.getElementById(`total-j${p.joueur}`);
      const score   = totalEl ? Math.max(0, parseInt(totalEl.textContent) || 0) : 0;
      return {
        joueur: p.joueur,
        id:     p.id,
        prenom: p.prenom,
        nom:    p.nom,
        score:  score,
      };
    });

    return {
      nb_joueurs: nb,
      joueurs:    joueursAvecScores,
    };
  }

  // ─── Flash & bouton ───────────────────────────────────────────────────────

  setFlash(type, msg) {
    this.flash.className   = `flash-msg ${type}`;
    this.flash.textContent = msg;
  }

  resetBtn() {
    this.btnEnv.disabled    = false;
    this.btnEnv.textContent = "Envoyer au serveur";
  }

  // ─── Envoi ────────────────────────────────────────────────────────────────

  // Un champ de score contient-il une valeur numérique négative ? (vide = 0)
  _hasNegativeScore() {
    const inputs = document.querySelectorAll(".round-row .score-input");
    for (const inp of inputs) {
      if (inp.value.trim() === "") continue;
      const v = parseFloat(inp.value);
      if (!Number.isNaN(v) && v < 0) return true;
    }
    return false;
  }

  async handleSubmit() {
    this.flash.className   = "flash-msg";
    this.flash.textContent = "";

    if (this._hasNegativeScore()) {
      this.setFlash("error", "Les scores ne peuvent pas être négatifs.");
      return;
    }

    const payload = this._buildPayload();

    this.btnEnv.disabled    = true;
    this.btnEnv.textContent = "Envoi…";

    try {
      const resp = await fetch(SUBMIT_URL, {
        method:  "POST",
        headers: { "Content-Type": "application/json" },
        body:    JSON.stringify(payload),
      });

      if (resp.ok) {
        this.storage?.clear();
        this.setFlash("success", "✓ Scores envoyés avec succès !");
      } else {
        const err = await resp.json().catch(() => ({}));
        this.setFlash("error", `Erreur ${resp.status} : ${err.message || resp.statusText}`);
      }
    } catch (e) {
      this.setFlash("error", `Erreur réseau : ${e.message}`);
    } finally {
      this.resetBtn();
    }
  }
}

new Flip7Score();
