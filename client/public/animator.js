(function () {
  "use strict";

  const appConfig = window.APP_CONFIG || {};
  const serverUrl =
    typeof appConfig.serverUrl === "string" && appConfig.serverUrl.length > 0
      ? appConfig.serverUrl
      : `${window.location.protocol}//${window.location.hostname}:4000`;

  if (typeof window.io !== "function") {
    document.body.innerHTML =
      '<p style="color:#fff;padding:24px;font-family:sans-serif">Impossible de charger socket.io. Vérifiez le serveur (port 4000).</p>';
    return;
  }

  const socket = window.io(serverUrl);

  const byId = (id) => {
    const element = document.getElementById(id);
    if (element === null) {
      throw new Error(`Élément introuvable : ${id}`);
    }
    return element;
  };

  const els = {
    connection: byId("connection"),
    authView: byId("auth-view"),
    authForm: byId("auth-form"),
    authButton: byId("auth-button"),
    token: byId("token"),
    authError: byId("auth-error"),
    authStatus: byId("auth-status"),
    appView: byId("app-view"),
    animatorStatus: byId("animator-status"),
    dashboardBody: byId("dashboard-body"),
    openForm: byId("open-form"),
    openRoom: byId("open-room"),
    question: byId("question"),
    choice1: byId("choice-1"),
    choice2: byId("choice-2"),
    choice3: byId("choice-3"),
    choice4: byId("choice-4"),
    duration: byId("duration"),
    openButton: byId("open-button"),
    openStatus: byId("open-status"),
    dmForm: byId("dm-form"),
    dmRoom: byId("dm-room"),
    dmPseudo: byId("dm-pseudo"),
    dmMessage: byId("dm-message"),
    dmButton: byId("dm-button"),
    dmStatus: byId("dm-status"),
    polls: byId("polls"),
  };

  let token = "";
  let rooms = [];

  /**
   * pollId -> { id, room, question, choices, results, open, endsAt }
   * @type {Map<number, { id: number, room: string, question: string, choices: string[], results: Record<string, number>, open: boolean, endsAt: number | null }>}
   */
  const pollState = new Map();

  /* ----------------------------- Helpers ----------------------------- */

  const setConnection = (state) => {
    if (state === "online") {
      els.connection.textContent = "Connecté";
      els.connection.className = "badge badge-live";
    } else if (state === "connecting") {
      els.connection.textContent = "Reconnexion…";
      els.connection.className = "badge badge-warn";
    } else {
      els.connection.textContent = "Hors ligne";
      els.connection.className = "badge badge-muted";
    }
  };

  const setAuthError = (message) => {
    els.authError.textContent = message;
    els.authError.hidden = message.length === 0;
  };

  const setStatus = (message) => {
    els.animatorStatus.textContent = message;
    els.authStatus.textContent = message;
  };

  const setOpenStatus = (message) => {
    els.openStatus.textContent = message;
  };

  const setDmStatus = (message) => {
    els.dmStatus.textContent = message;
  };

  const normaliseResults = (raw, choices) => {
    const base = {};
    for (const choice of choices) {
      const value = raw && typeof raw === "object" ? raw[choice] : undefined;
      base[choice] = typeof value === "number" && Number.isFinite(value) ? value : 0;
    }
    return base;
  };

  const showAuth = () => {
    els.authView.hidden = false;
    els.appView.hidden = true;
    els.token.focus();
  };

  const showApp = () => {
    els.authView.hidden = true;
    els.appView.hidden = false;
  };

  const renderRoomOptions = () => {
    const targets = [els.openRoom, els.dmRoom];
    for (const select of targets) {
      const previous = select.value;
      select.replaceChildren();
      for (const room of rooms) {
        const option = document.createElement("option");
        option.value = room;
        option.textContent = room;
        select.append(option);
      }
      if (previous && rooms.includes(previous)) {
        select.value = previous;
      }
    }
  };

  /* -------------------------- Rendu dashboard ----------------------- */

  const upsertPoll = (incoming) => {
    const previous = pollState.get(incoming.id);
    pollState.set(incoming.id, Object.assign({}, previous, incoming));
  };

  const renderDashboard = (payload) => {
    if (!payload || !Array.isArray(payload.rooms)) {
      return;
    }
    els.dashboardBody.replaceChildren();

    const seen = new Set();

    for (const row of payload.rooms) {
      const room = typeof row.room === "string" ? row.room : "—";
      const members = typeof row.members === "number" ? row.members : 0;
      const voters = typeof row.voters === "number" ? row.voters : 0;
      const pollOpen = row.pollOpen === true;

      if (row.poll) {
        const choices = Array.isArray(row.poll.choices) ? row.poll.choices : [];
        seen.add(row.poll.id);
        upsertPoll({
          id: row.poll.id,
          room,
          question: typeof row.poll.question === "string" ? row.poll.question : "",
          choices,
          results: normaliseResults(row.poll.results, choices),
          open: pollOpen,
          endsAt: typeof row.poll.endsAt === "number" ? row.poll.endsAt : null,
        });
      }

      const tr = document.createElement("tr");

      const roomCell = document.createElement("td");
      roomCell.textContent = room;

      const membersCell = document.createElement("td");
      membersCell.textContent = String(members);

      const votersCell = document.createElement("td");
      votersCell.textContent = String(voters);

      const pollCell = document.createElement("td");
      if (row.poll) {
        const badge = document.createElement("span");
        badge.className = pollOpen ? "badge badge-live" : "badge badge-closed";
        badge.textContent = pollOpen ? "En cours" : "Clôturé";
        pollCell.append(badge);
      } else {
        pollCell.textContent = "—";
        pollCell.className = "muted";
      }

      const actionCell = document.createElement("td");
      if (pollOpen) {
        const closeButton = document.createElement("button");
        closeButton.type = "button";
        closeButton.className = "btn btn-ghost btn-small";
        closeButton.textContent = "Clôturer";
        closeButton.dataset.room = room;
        actionCell.append(closeButton);
      } else {
        actionCell.textContent = "—";
        actionCell.className = "muted";
      }

      tr.append(roomCell, membersCell, votersCell, pollCell, actionCell);
      els.dashboardBody.append(tr);
    }

    // Purge les sondages qui ne sont plus exposés par le serveur.
    for (const pollId of Array.from(pollState.keys())) {
      if (!seen.has(pollId)) {
        pollState.delete(pollId);
      }
    }

    renderPolls();
  };

  /* --------------------------- Rendu résultats ---------------------- */

  const formatRemaining = (endsAt) => {
    if (typeof endsAt !== "number") {
      return "";
    }
    const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    return remaining > 0 ? `⏱ ${remaining} s restantes` : "⏱ Temps écoulé";
  };

  const renderPolls = () => {
    els.polls.replaceChildren();

    if (pollState.size === 0) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent = "Aucun sondage pour le moment.";
      els.polls.append(empty);
      return;
    }

    const ordered = Array.from(pollState.values()).sort((a, b) => b.id - a.id);

    for (const entry of ordered) {
      const card = document.createElement("article");
      card.className = "poll-card";

      const header = document.createElement("header");

      const title = document.createElement("h3");
      title.textContent = entry.question;

      const state = document.createElement("span");
      state.className = entry.open ? "badge badge-live" : "badge badge-closed";
      state.textContent = entry.open ? "En direct" : "Clôturé";

      header.append(title, state);

      const meta = document.createElement("p");
      meta.className = "muted";
      const remaining = entry.open ? formatRemaining(entry.endsAt) : "";
      meta.textContent = `${entry.room} · sondage #${entry.id}${remaining ? ` · ${remaining}` : ""}`;

      const resultsBox = document.createElement("div");
      resultsBox.className = "results";

      const total = Object.values(entry.results).reduce(
        (sum, value) => sum + (Number.isFinite(value) ? value : 0),
        0
      );

      for (const choice of entry.choices) {
        const count = typeof entry.results[choice] === "number" ? entry.results[choice] : 0;
        const percent = total === 0 ? 0 : Math.round((count * 100) / total);

        const row = document.createElement("div");
        row.className = "result";

        const head = document.createElement("div");
        head.className = "result-head";

        const name = document.createElement("span");
        name.textContent = choice;

        const value = document.createElement("span");
        value.textContent = `${count} voix · ${percent}%`;

        head.append(name, value);

        const track = document.createElement("div");
        track.className = "bar";
        const fill = document.createElement("div");
        fill.className = "bar-fill";
        fill.style.width = `${percent}%`;
        track.append(fill);

        row.append(head, track);
        resultsBox.append(row);
      }

      const totalLine = document.createElement("p");
      totalLine.className = "muted";
      totalLine.textContent = `${total} vote${total > 1 ? "s" : ""} au total`;

      card.append(header, meta, resultsBox, totalLine);
      els.polls.append(card);
    }
  };

  /* --------------------------- Actions animateur -------------------- */

  const authenticate = (candidate) => {
    socket.emit("animator:join", { token: candidate }, (response) => {
      els.authButton.disabled = false;
      if (!response || !response.ok) {
        token = "";
        showAuth();
        setAuthError(
          response && response.reason
            ? response.reason
            : "Authentification animateur refusée."
        );
        return;
      }

      token = candidate;
      setAuthError("");
      showApp();
      setStatus("Animateur authentifié.");
      socket.emit("animator:subscribe", (subscription) => {
        if (!subscription || !subscription.ok) {
          setStatus("Abonnement au tableau de bord refusé.");
        }
      });
    });
  };

  els.authForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const candidate = els.token.value.trim();
    setAuthError("");
    if (candidate.length === 0) {
      setAuthError("Le token ne peut pas être vide.");
      return;
    }
    els.authButton.disabled = true;
    authenticate(candidate);
  });

  els.dashboardBody.addEventListener("click", (event) => {
    const target = event.target;
    if (!(target instanceof Element)) {
      return;
    }
    const button = target.closest("button[data-room]");
    if (!(button instanceof HTMLButtonElement)) {
      return;
    }
    const room = button.dataset.room;
    if (typeof room !== "string" || room.length === 0) {
      return;
    }
    button.disabled = true;
    socket.emit("poll:close", { room }, (response) => {
      if (!response || !response.ok) {
        button.disabled = false;
        setStatus(
          response && response.reason
            ? response.reason
            : "Clôture impossible pour cette salle."
        );
        return;
      }
      setStatus(`Sondage de ${room} clôturé.`);
    });
  });

  els.openForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (token.length === 0) {
      setOpenStatus("Authentifiez-vous d'abord.");
      return;
    }

    const room = els.openRoom.value;
    const question = els.question.value.trim();
    const choices = [els.choice1, els.choice2, els.choice3, els.choice4]
      .map((input) => input.value.trim())
      .filter((value) => value.length > 0);

    if (question.length === 0) {
      setOpenStatus("La question ne peut pas être vide.");
      return;
    }
    if (choices.length < 2) {
      setOpenStatus("Indiquez au moins deux choix.");
      return;
    }

    const payload = { room, question, choices };
    const durationRaw = els.duration.value.trim();
    if (durationRaw.length > 0) {
      const duration = Number.parseInt(durationRaw, 10);
      if (!Number.isFinite(duration) || duration < 1 || duration > 3600) {
        setOpenStatus("Durée invalide : indiquez entre 1 et 3600 secondes.");
        return;
      }
      payload.duration = duration;
    }

    els.openButton.disabled = true;
    socket.emit("poll:open", payload, (response) => {
      els.openButton.disabled = false;
      if (!response || !response.ok) {
        setOpenStatus(
          response && response.reason
            ? response.reason
            : "Ouverture du sondage refusée."
        );
        return;
      }

      upsertPoll({
        id: response.poll.id,
        room: response.poll.room,
        question: response.poll.question,
        choices: response.poll.choices,
        results: normaliseResults(null, response.poll.choices),
        open: true,
        endsAt: response.poll.endsAt,
      });
      renderPolls();
      setOpenStatus(`Sondage #${response.poll.id} ouvert dans ${response.poll.room}.`);
      els.question.value = "";
      els.choice1.value = "";
      els.choice2.value = "";
      els.choice3.value = "";
      els.choice4.value = "";
      els.duration.value = "";
    });
  });

  els.dmForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (token.length === 0) {
      setDmStatus("Authentifiez-vous d'abord.");
      return;
    }
    const room = els.dmRoom.value;
    const pseudo = els.dmPseudo.value.trim();
    const message = els.dmMessage.value.trim();

    if (pseudo.length === 0 || message.length === 0) {
      setDmStatus("Pseudo et message sont obligatoires.");
      return;
    }

    els.dmButton.disabled = true;
    socket.emit("animator:directMessage", { room, pseudo, message }, (response) => {
      els.dmButton.disabled = false;
      if (!response || !response.ok) {
        setDmStatus(
          response && response.reason ? response.reason : "Envoi impossible."
        );
        return;
      }
      setDmStatus(`Message envoyé à ${pseudo} (${room}).`);
      els.dmMessage.value = "";
    });
  });

  /* ------------------------- Événements socket.io -------------------- */

  socket.on("connect", () => {
    setConnection("online");
    if (token.length > 0) {
      // Reconnexion : le serveur a perdu l'état du socket, on se ré-authentifie.
      authenticate(token);
      return;
    }
    showAuth();
    setStatus("Connecté. Saisissez le token animateur.");
  });

  socket.on("disconnect", () => {
    setConnection("offline");
    setStatus("Connexion perdue. Tentative de reconnexion…");
  });

  socket.on("connect_error", () => {
    setConnection("offline");
    setStatus(`Serveur injoignable sur ${serverUrl}.`);
  });

  socket.on("rooms:list", (payload) => {
    if (!payload || !Array.isArray(payload.rooms)) {
      return;
    }
    rooms = payload.rooms.filter((room) => typeof room === "string");
    renderRoomOptions();
  });

  socket.on("animator:dashboard", (payload) => {
    renderDashboard(payload);
  });

  socket.on("poll:results", (payload) => {
    if (!payload || typeof payload.pollId !== "number") {
      return;
    }
    const entry = pollState.get(payload.pollId);
    if (!entry) {
      return;
    }
    entry.results = normaliseResults(payload.results, entry.choices);
    renderPolls();
  });

  socket.on("poll:closed", (payload) => {
    if (!payload || typeof payload.pollId !== "number") {
      return;
    }
    const entry = pollState.get(payload.pollId);
    if (!entry) {
      return;
    }
    entry.results = normaliseResults(payload.results, entry.choices);
    entry.open = false;
    renderPolls();
  });

  socket.on("poll:tick", (payload) => {
    if (!payload || typeof payload.pollId !== "number") {
      return;
    }
    const entry = pollState.get(payload.pollId);
    if (!entry) {
      return;
    }
    if (typeof payload.endsAt === "number") {
      entry.endsAt = payload.endsAt;
    }
    renderPolls();
  });

  socket.on("error", (payload) => {
    if (payload && typeof payload.reason === "string") {
      setStatus(payload.reason);
    }
  });

  /* ------------------------------- Init ------------------------------ */

  renderPolls();
  showAuth();
  setConnection("offline");
})();
