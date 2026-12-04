(function () {
  "use strict";

  const STORAGE_KEY = "sondages-live:participant";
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
    joinView: byId("join-view"),
    joinForm: byId("join-form"),
    joinButton: byId("join-button"),
    pseudo: byId("pseudo"),
    joinError: byId("join-error"),
    joinStatus: byId("join-status"),
    appView: byId("app-view"),
    me: byId("me"),
    leaveButton: byId("leave-button"),
    room: byId("room"),
    status: byId("status"),
    pollEmpty: byId("poll-empty"),
    poll: byId("poll"),
    pollForm: byId("poll-form"),
    pollQuestion: byId("poll-question"),
    pollState: byId("poll-state"),
    pollCountdown: byId("poll-countdown"),
    pollChoices: byId("poll-choices"),
    voteButton: byId("vote-button"),
    pollMessage: byId("poll-message"),
    pollResults: byId("poll-results"),
    pollTotal: byId("poll-total"),
    members: byId("members"),
    membersEmpty: byId("members-empty"),
    messages: byId("messages"),
  };

  let me = null;
  let myRoom = null;
  let rooms = [];
  let poll = null;
  let results = {};
  let myChoice = null;
  let voted = false;

  /* ----------------------------- Helpers ----------------------------- */

  const zeroResults = (choices) => {
    const base = {};
    for (const choice of choices) {
      base[choice] = 0;
    }
    return base;
  };

  const normaliseResults = (raw, choices) => {
    const base = zeroResults(choices);
    if (raw && typeof raw === "object") {
      for (const choice of choices) {
        const value = raw[choice];
        if (typeof value === "number" && Number.isFinite(value)) {
          base[choice] = value;
        }
      }
    }
    return base;
  };

  const loadSession = () => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw === null) {
        return null;
      }
      const parsed = JSON.parse(raw);
      if (
        !parsed ||
        typeof parsed !== "object" ||
        typeof parsed.pseudo !== "string" ||
        parsed.pseudo.length === 0
      ) {
        return null;
      }
      return {
        pseudo: parsed.pseudo,
        room: typeof parsed.room === "string" ? parsed.room : null,
        pollId: typeof parsed.pollId === "number" ? parsed.pollId : null,
        choice: typeof parsed.choice === "string" ? parsed.choice : null,
      };
    } catch (error) {
      return null;
    }
  };

  const saveSession = () => {
    if (me === null) {
      return;
    }
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          pseudo: me,
          room: myRoom,
          pollId: poll !== null ? poll.id : null,
          choice: myChoice,
        })
      );
    } catch (error) {
      // localStorage indisponible (navigation privée) : la session reste en mémoire.
    }
  };

  const clearSession = () => {
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (error) {
      // localStorage indisponible : rien à nettoyer.
    }
  };

  const setStatus = (message) => {
    els.status.textContent = message;
    els.joinStatus.textContent = message;
  };

  const setJoinError = (message) => {
    els.joinError.textContent = message;
    els.joinError.hidden = message.length === 0;
  };

  const setPollMessage = (message) => {
    els.pollMessage.textContent = message;
  };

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

  const showJoin = () => {
    els.joinView.hidden = false;
    els.appView.hidden = true;
    els.pseudo.focus();
  };

  const showApp = () => {
    els.joinView.hidden = true;
    els.appView.hidden = false;
    els.me.textContent = me === null ? "—" : me;
  };

  /* ------------------------- Rendu salle/membres --------------------- */

  const renderRoomOptions = () => {
    const previous = els.room.value;
    els.room.replaceChildren();
    for (const room of rooms) {
      const option = document.createElement("option");
      option.value = room;
      option.textContent = room;
      els.room.append(option);
    }
    const desired = myRoom !== null && rooms.includes(myRoom) ? myRoom : previous;
    if (desired && rooms.includes(desired)) {
      els.room.value = desired;
    }
  };

  const renderMembers = (members) => {
    els.members.replaceChildren();
    for (const pseudo of members) {
      const item = document.createElement("li");
      item.textContent = pseudo;
      if (pseudo === me) {
        item.classList.add("is-me");
      }
      els.members.append(item);
    }
    els.membersEmpty.hidden = members.length > 0;
  };

  /* --------------------------- Rendu sondage ------------------------ */

  const showCountdown = (remaining) => {
    if (remaining === null || remaining === undefined) {
      els.pollCountdown.hidden = true;
      els.pollCountdown.textContent = "";
      return;
    }
    els.pollCountdown.hidden = false;
    els.pollCountdown.textContent =
      remaining > 0 ? `⏱ ${remaining} s restantes` : "⏱ Temps écoulé";
  };

  const renderResults = () => {
    if (poll === null) {
      return;
    }
    const total = Object.values(results).reduce(
      (sum, value) => sum + (Number.isFinite(value) ? value : 0),
      0
    );
    els.pollResults.replaceChildren();
    for (const choice of poll.choices) {
      const count = typeof results[choice] === "number" ? results[choice] : 0;
      const percent = total === 0 ? 0 : Math.round((count * 100) / total);

      const row = document.createElement("div");
      row.className = "result";

      const head = document.createElement("div");
      head.className = "result-head";

      const name = document.createElement("span");
      if (choice === myChoice) {
        name.classList.add("my-choice");
        name.textContent = `${choice} (votre choix)`;
      } else {
        name.textContent = choice;
      }

      const value = document.createElement("span");
      value.textContent = `${count} voix · ${percent}%`;

      head.append(name, value);

      const track = document.createElement("div");
      track.className = "bar";
      const fill = document.createElement("div");
      fill.className = "bar-fill";
      if (choice === myChoice) {
        fill.classList.add("bar-mine");
      }
      fill.style.width = `${percent}%`;
      track.append(fill);

      row.append(head, track);
      els.pollResults.append(row);
    }
    els.pollTotal.textContent =
      total === 0
        ? "Aucun vote pour le moment."
        : `${total} vote${total > 1 ? "s" : ""} au total.`;
  };

  const renderPoll = () => {
    if (poll === null) {
      els.poll.hidden = true;
      els.pollEmpty.hidden = false;
      els.pollChoices.replaceChildren();
      els.pollResults.replaceChildren();
      showCountdown(null);
      return;
    }

    els.pollEmpty.hidden = true;
    els.poll.hidden = false;
    els.pollQuestion.textContent = poll.question;
    els.pollState.textContent = poll.open ? "En direct" : "Clôturé";
    els.pollState.className = poll.open ? "badge badge-live" : "badge badge-closed";

    els.pollChoices.replaceChildren();
    for (const choice of poll.choices) {
      const label = document.createElement("label");
      label.className = "choice";

      const input = document.createElement("input");
      input.type = "radio";
      input.name = "choice";
      input.value = choice;
      input.disabled = voted || !poll.open;
      if (choice === myChoice) {
        input.checked = true;
      }

      const text = document.createElement("span");
      text.textContent = choice;

      label.append(input, text);
      els.pollChoices.append(label);
    }

    els.voteButton.disabled = voted || !poll.open;
    if (!poll.open) {
      els.voteButton.textContent = "Sondage clôturé";
    } else if (voted) {
      els.voteButton.textContent = "Vote enregistré";
    } else {
      els.voteButton.textContent = "Voter";
    }

    renderResults();
    if (!poll.open) {
      showCountdown(null);
    }
  };

  const clearPoll = () => {
    poll = null;
    results = {};
    myChoice = null;
    voted = false;
    setPollMessage("");
    renderPoll();
  };

  /* ----------------------------- Actions ---------------------------- */

  const switchRoom = (room, options) => {
    if (typeof room !== "string" || room.length === 0) {
      return;
    }
    const silent = Boolean(options && options.silent);
    const previous = myRoom;

    // On vide l'affichage avant l'émission : le serveur renvoie
    // éventuellement `poll:current` (F7) avant l'acquittement.
    clearPoll();
    renderMembers([]);
    myRoom = room;
    els.room.value = room;
    saveSession();

    socket.emit("participant:switchRoom", { room }, (response) => {
      if (!response || !response.ok) {
        myRoom = previous;
        saveSession();
        if (previous !== null && rooms.includes(previous)) {
          els.room.value = previous;
        }
        setStatus(
          response && response.reason
            ? response.reason
            : "Impossible de rejoindre cette salle."
        );
        return;
      }
      if (!silent) {
        setStatus(`Vous êtes maintenant dans ${room}.`);
      }
    });
  };

  const resumeSession = (session) => {
    socket.emit(
      "participant:resume",
      { pseudo: session.pseudo, room: session.room },
      (response) => {
        if (!response || !response.ok) {
          clearSession();
          me = null;
          myRoom = null;
          clearPoll();
          showJoin();
          setJoinError(
            response && response.reason
              ? response.reason
              : "Session précédente introuvable, rejoignez à nouveau."
          );
          return;
        }

        me = session.pseudo;
        myRoom = response.room;
        showApp();
        renderRoomOptions();

        if (response.poll) {
          poll = response.poll;
          results = normaliseResults(response.results, response.poll.choices);
          myChoice =
            typeof response.myChoice === "string"
              ? response.myChoice
              : session.pollId === response.poll.id
                ? session.choice
                : null;
          voted = myChoice !== null;
          renderPoll();
        } else {
          clearPoll();
        }

        saveSession();
        setStatus(
          `Session reprise : ${me}${myRoom !== null ? ` (${myRoom})` : ""}.`
        );
      }
    );
  };

  /* ------------------------ Formulaires / boutons -------------------- */

  els.joinForm.addEventListener("submit", (event) => {
    event.preventDefault();
    const pseudo = els.pseudo.value.trim();
    setJoinError("");

    if (pseudo.length === 0) {
      setJoinError("Le pseudo ne peut pas être vide.");
      return;
    }

    els.joinButton.disabled = true;
    socket.emit("participant:join", { pseudo }, (response) => {
      els.joinButton.disabled = false;
      if (!response || !response.ok) {
        setJoinError(
          response && response.reason
            ? response.reason
            : "Impossible de rejoindre la session."
        );
        return;
      }

      me = pseudo;
      showApp();
      renderRoomOptions();

      const saved = loadSession();
      const initialRoom =
        saved && saved.room && rooms.includes(saved.room)
          ? saved.room
          : rooms[0] || "room-1";

      setStatus(`Bienvenue ${me} !`);
      switchRoom(initialRoom, { silent: true });
    });
  });

  els.room.addEventListener("change", () => {
    switchRoom(els.room.value);
  });

  els.leaveButton.addEventListener("click", () => {
    clearSession();
    me = null;
    myRoom = null;
    clearPoll();
    renderMembers([]);
    setJoinError("");
    showJoin();
    setStatus("Session quittée. Choisissez un nouveau pseudo.");
    socket.disconnect();
    socket.connect();
  });

  els.pollForm.addEventListener("submit", (event) => {
    event.preventDefault();
    if (poll === null || !poll.open || voted) {
      return;
    }
    const checked = els.pollChoices.querySelector('input[name="choice"]:checked');
    if (!checked) {
      setPollMessage("Choisissez une option avant de voter.");
      return;
    }

    els.voteButton.disabled = true;
    socket.emit("poll:vote", { pollId: poll.id, choice: checked.value }, (response) => {
      if (!response || !response.ok) {
        els.voteButton.disabled = false;
        setPollMessage(
          response && response.reason ? response.reason : "Vote refusé."
        );
        return;
      }
      results = normaliseResults(response.results, poll.choices);
      myChoice = checked.value;
      voted = true;
      renderPoll();
      setPollMessage("Vote enregistré ✅");
      saveSession();
    });
  });

  /* ------------------------- Événements socket.io -------------------- */

  socket.on("connect", () => {
    setConnection("online");

    const session = loadSession();
    if (session !== null) {
      // B1 : reprise automatique (rechargement ou coupure réseau).
      resumeSession(session);
      return;
    }
    if (me === null) {
      showJoin();
      setStatus("Connecté. Choisissez un pseudo pour commencer.");
    }
  });

  socket.on("disconnect", () => {
    setConnection("offline");
    if (me !== null) {
      setStatus("Connexion perdue. Tentative de reconnexion…");
    }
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

  socket.on("participant:joined", (payload) => {
    if (payload && typeof payload.pseudo === "string" && payload.pseudo !== me) {
      setStatus(`${payload.pseudo} a rejoint la session.`);
    }
  });

  socket.on("room:joined", (payload) => {
    if (payload && typeof payload.pseudo === "string" && payload.pseudo !== me) {
      setStatus(`${payload.pseudo} a rejoint ${myRoom || "la salle"}.`);
    }
  });

  socket.on("room:left", (payload) => {
    if (payload && typeof payload.pseudo === "string" && payload.pseudo !== me) {
      setStatus(`${payload.pseudo} a quitté ${myRoom || "la salle"}.`);
    }
  });

  socket.on("room:members", (payload) => {
    if (!payload || payload.room !== myRoom || !Array.isArray(payload.members)) {
      return;
    }
    renderMembers(
      payload.members.filter((member) => typeof member === "string")
    );
  });

  socket.on("poll:opened", (payload) => {
    if (!payload || !payload.poll || payload.poll.room !== myRoom) {
      return;
    }
    poll = payload.poll;
    results = zeroResults(poll.choices);
    myChoice = null;
    voted = false;
    renderPoll();
    setPollMessage("Un nouveau sondage vient d'être ouvert !");
  });

  socket.on("poll:current", (payload) => {
    if (!payload || !payload.poll) {
      return;
    }
    poll = payload.poll;
    results = normaliseResults(payload.results, payload.poll.choices);
    myChoice = typeof payload.myChoice === "string" ? payload.myChoice : null;
    voted = myChoice !== null;
    renderPoll();
  });

  socket.on("poll:results", (payload) => {
    if (!payload || poll === null || payload.pollId !== poll.id) {
      return;
    }
    results = normaliseResults(payload.results, poll.choices);
    renderResults();
  });

  socket.on("poll:closed", (payload) => {
    if (!payload || poll === null || payload.pollId !== poll.id) {
      return;
    }
    results = normaliseResults(payload.results, poll.choices);
    poll.open = false;
    renderPoll();
    setPollMessage("Sondage clôturé : les résultats sont définitifs.");
  });

  socket.on("poll:tick", (payload) => {
    if (!payload || poll === null || payload.pollId !== poll.id || !poll.open) {
      return;
    }
    showCountdown(payload.remaining);
  });

  socket.on("participant:directMessage", (payload) => {
    if (!payload) {
      return;
    }
    if (els.messages.querySelector(".muted") !== null) {
      els.messages.replaceChildren();
    }
    const item = document.createElement("li");
    item.className = "message";

    const from = document.createElement("strong");
    from.textContent = `${typeof payload.from === "string" ? payload.from : "animateur"} : `;

    const text = document.createElement("span");
    text.textContent = typeof payload.message === "string" ? payload.message : "";

    item.append(from, text);
    els.messages.prepend(item);
  });

  socket.on("error", (payload) => {
    if (payload && typeof payload.reason === "string") {
      setStatus(payload.reason);
    }
  });

  /* ------------------------------- Init ------------------------------ */

  renderPoll();
  renderMembers([]);
  showJoin();
  setConnection("offline");
})();

