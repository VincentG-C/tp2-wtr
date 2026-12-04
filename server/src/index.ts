import "dotenv/config";
import http from "node:http";
import express from "express";
import { Server } from "socket.io";
import type { Socket } from "socket.io";
import {
  ANIMATOR_ROOM,
  MAX_CHOICE_LENGTH,
  MAX_MESSAGE_LENGTH,
  MAX_PSEUDO_LENGTH,
  MAX_QUESTION_LENGTH,
  RESUME_TTL_MS,
  ROOMS,
  animatorSockets,
  choiceOf,
  disconnectedParticipants,
  findParticipantSocket,
  isKnownRoom,
  membersOf,
  nextPollId,
  participants,
  polls,
  pollsById,
  pseudosConnectes,
  resultsFor,
  rooms,
  voteKey,
  voterCount,
  votes,
  votedSet,
} from "./state.js";
import type {
  AckResult,
  ActivePoll,
  ClientToServerEvents,
  DashboardPayload,
  InterServerEvents,
  PollOpenAck,
  ResumeAck,
  RoomDashboard,
  ServerToClientEvents,
  SocketData,
  VoteAck,
} from "./types.js";

type AppSocket = Socket<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>;

const parsedPort = Number.parseInt(process.env.PORT ?? "4000", 10);
const PORT = Number.isNaN(parsedPort) ? 4000 : parsedPort;
const ANIMATOR_TOKEN = process.env.ANIMATOR_TOKEN ?? "";
const CLIENT_ORIGINS = (process.env.CLIENT_ORIGIN ?? "http://localhost:3000")
  .split(",")
  .map((origin) => origin.trim())
  .filter((origin) => origin.length > 0);

/* ------------------------------------------------------------------ */
/* Helpers de validation (payloads reçus en `unknown`)                  */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function readString(record: Record<string, unknown>, key: string): string | null {
  const value = record[key];
  return typeof value === "string" ? value : null;
}

function readNumber(record: Record<string, unknown>, key: string): number | null {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function readStringArray(record: Record<string, unknown>, key: string): string[] | null {
  const value = record[key];
  if (!Array.isArray(value)) {
    return null;
  }
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      return null;
    }
    result.push(item);
  }
  return result;
}

function safeAck<T>(ack: ((response: T) => void) | undefined): (response: T) => void {
  return (response: T): void => {
    if (typeof ack === "function") {
      ack(response);
    }
  };
}

function normalizePseudo(raw: string | null): { pseudo: string } | { reason: string } {
  if (raw === null) {
    return { reason: "Le pseudo est obligatoire." };
  }
  const pseudo = raw.trim();
  if (pseudo.length === 0) {
    return { reason: "Le pseudo ne peut pas être vide." };
  }
  if (pseudo.length > MAX_PSEUDO_LENGTH) {
    return {
      reason: `Le pseudo est limité à ${MAX_PSEUDO_LENGTH} caractères.`,
    };
  }
  return { pseudo };
}

/* ------------------------------------------------------------------ */
/* Application Express 5 + serveur HTTP + socket.io                    */
/* ------------------------------------------------------------------ */

const app = express();
app.use(express.json());

app.get("/", (_req, res) => {
  res.json({
    name: "Sondages en direct — serveur socket.io",
    rooms: [...ROOMS],
    endpoints: { health: "/health", socketio: "/socket.io" },
  });
});

app.get("/health", (_req, res) => {
  res.json({ ok: true, rooms: [...ROOMS], polls: pollsById.size });
});

const httpServer = http.createServer(app);

const io = new Server<
  ClientToServerEvents,
  ServerToClientEvents,
  InterServerEvents,
  SocketData
>(httpServer, {
  cors: {
    origin: CLIENT_ORIGINS,
    methods: ["GET", "POST"],
  },
});

/* ------------------------------------------------------------------ */
/* Diffusion d'état                                                    */
/* ------------------------------------------------------------------ */

function buildDashboard(): DashboardPayload {
  const rows: RoomDashboard[] = ROOMS.map((room) => {
    const poll = polls.get(room);
    const isOpen = poll !== undefined && poll.open;
    return {
      room,
      members: membersOf(room).length,
      voters: poll !== undefined ? voterCount(poll.id) : 0,
      pollOpen: isOpen,
      poll:
        poll !== undefined
          ? {
              id: poll.id,
              question: poll.question,
              choices: [...poll.choices],
              results: resultsFor(poll),
              endsAt: poll.endsAt,
            }
          : null,
    };
  });
  return { rooms: rows };
}

function emitDashboard(): void {
  io.to(ANIMATOR_ROOM).emit("animator:dashboard", buildDashboard());
}

function broadcastMembers(room: string): void {
  io.to(room).emit("room:members", { room, members: membersOf(room) });
}

function sendCurrentPoll(socket: AppSocket, room: string, pseudo: string): void {
  const poll = polls.get(room);
  if (poll === undefined || !poll.open) {
    return;
  }
  socket.emit("poll:current", {
    poll,
    results: resultsFor(poll),
    myChoice: choiceOf(poll.id, pseudo),
  });
}

/* ------------------------------------------------------------------ */
/* Minuteries du bonus B2 (durée de sondage)                           */
/* ------------------------------------------------------------------ */

const tickIntervals = new Map<number, NodeJS.Timeout>();
const closeTimeouts = new Map<number, NodeJS.Timeout>();

function clearPollTimers(pollId: number): void {
  const interval = tickIntervals.get(pollId);
  if (interval !== undefined) {
    clearInterval(interval);
    tickIntervals.delete(pollId);
  }
  const timeout = closeTimeouts.get(pollId);
  if (timeout !== undefined) {
    clearTimeout(timeout);
    closeTimeouts.delete(pollId);
  }
}

function schedulePollTimers(poll: ActivePoll): void {
  const endsAt = poll.endsAt;
  if (endsAt === null) {
    return;
  }

  const tick = setInterval(() => {
    const remaining = Math.max(0, Math.ceil((endsAt - Date.now()) / 1000));
    io.to(poll.room).to(ANIMATOR_ROOM).emit("poll:tick", {
      pollId: poll.id,
      endsAt,
      remaining,
    });
  }, 1000);
  tickIntervals.set(poll.id, tick);

  const timeout = setTimeout(() => {
    closePoll(poll.room);
  }, Math.max(0, endsAt - Date.now()));
  closeTimeouts.set(poll.id, timeout);
}

/** Clôture un sondage (manuelle ou automatique) et diffuse les résultats. */
function closePoll(room: string): ActivePoll | null {
  const poll = polls.get(room);
  if (poll === undefined || !poll.open) {
    return null;
  }
  poll.open = false;
  clearPollTimers(poll.id);

  const results = resultsFor(poll);
  io.to(room).to(ANIMATOR_ROOM).emit("poll:closed", {
    pollId: poll.id,
    results,
  });
  emitDashboard();
  return poll;
}

/* ------------------------------------------------------------------ */
/* Connexions socket.io                                                */
/* ------------------------------------------------------------------ */

io.on("connection", (socket) => {
  // F2 : la liste des salles est envoyée dès la connexion.
  socket.emit("rooms:list", { rooms: [...ROOMS] });

  /* ------------------------------ F1 ------------------------------ */
  socket.on("participant:join", (payload, rawAck) => {
    const ack = safeAck<AckResult>(rawAck);
    const data = isRecord(payload) ? payload : {};

    const validated = normalizePseudo(readString(data, "pseudo"));
    if ("reason" in validated) {
      ack({ ok: false, reason: validated.reason });
      return;
    }
    const pseudo = validated.pseudo;

    const current = participants.get(socket.id);
    if (current !== undefined) {
      if (current.pseudo === pseudo) {
        ack({ ok: true });
        return;
      }
      ack({
        ok: false,
        reason: "Vous avez déjà rejoint la session avec un autre pseudo.",
      });
      return;
    }

    if (pseudosConnectes.has(pseudo)) {
      ack({
        ok: false,
        reason: "Ce pseudo est déjà utilisé par un participant connecté.",
      });
      return;
    }

    // Un nouveau join prend le pas sur une éventuelle réservation B1.
    disconnectedParticipants.delete(pseudo);

    participants.set(socket.id, { pseudo, room: null });
    pseudosConnectes.add(pseudo);
    socket.data.pseudo = pseudo;

    socket.broadcast.emit("participant:joined", { pseudo });
    ack({ ok: true });
  });

  /* ------------------------------ F2 / F3 / F7 --------------------- */
  socket.on("participant:switchRoom", (payload, rawAck) => {
    const ack = safeAck<AckResult>(rawAck);
    const participant = participants.get(socket.id);
    if (participant === undefined) {
      ack({ ok: false, reason: "Rejoignez d'abord la session avec un pseudo." });
      return;
    }

    const data = isRecord(payload) ? payload : {};
    const room = readString(data, "room");
    if (room === null || !isKnownRoom(room)) {
      ack({ ok: false, reason: "Salle inconnue." });
      return;
    }

    const previous = participant.room;
    if (previous === room) {
      sendCurrentPoll(socket, room, participant.pseudo);
      ack({ ok: true });
      return;
    }

    if (previous !== null) {
      socket.leave(previous);
      rooms.get(previous)?.delete(socket.id);
      socket.to(previous).emit("room:left", { pseudo: participant.pseudo });
      broadcastMembers(previous);
    }

    participant.room = room;
    rooms.get(room)?.add(socket.id);
    socket.join(room);
    socket.to(room).emit("room:joined", { pseudo: participant.pseudo });
    broadcastMembers(room);

    // F7 : un arrivant reçoit immédiatement le sondage ouvert et ses résultats.
    sendCurrentPoll(socket, room, participant.pseudo);

    emitDashboard();
    ack({ ok: true });
  });

  /* ------------------------------ F4 ------------------------------ */
  socket.on("animator:join", (payload, rawAck) => {
    const ack = safeAck<AckResult>(rawAck);
    const data = isRecord(payload) ? payload : {};
    const token = readString(data, "token");

    if (ANIMATOR_TOKEN.length === 0) {
      ack({
        ok: false,
        reason: "Aucun ANIMATOR_TOKEN n'est configuré sur le serveur.",
      });
      return;
    }
    if (token === null || token !== ANIMATOR_TOKEN) {
      ack({ ok: false, reason: "Token animateur invalide." });
      return;
    }

    socket.data.isAnimator = true;
    animatorSockets.add(socket.id);
    socket.join(ANIMATOR_ROOM);
    ack({ ok: true });
    socket.emit("animator:dashboard", buildDashboard());
  });

  /* ------------------------------ B3 ------------------------------ */
  socket.on("animator:subscribe", (rawAck) => {
    const ack = safeAck<AckResult>(rawAck);
    if (!socket.data.isAnimator) {
      ack({ ok: false, reason: "Authentification animateur requise." });
      return;
    }
    socket.join(ANIMATOR_ROOM);
    socket.emit("animator:dashboard", buildDashboard());
    ack({ ok: true });
  });

  /* ------------------------------ F5 / F7 ------------------------- */
  socket.on("poll:open", (payload, rawAck) => {
    const ack = safeAck<PollOpenAck>(rawAck);
    if (!socket.data.isAnimator) {
      ack({ ok: false, reason: "Seul l'animateur peut ouvrir un sondage." });
      return;
    }

    const data = isRecord(payload) ? payload : {};
    const room = readString(data, "room");
    if (room === null || !isKnownRoom(room)) {
      ack({ ok: false, reason: "Salle inconnue." });
      return;
    }

    const rawQuestion = readString(data, "question");
    const question = rawQuestion === null ? "" : rawQuestion.trim();
    if (question.length === 0) {
      ack({ ok: false, reason: "La question ne peut pas être vide." });
      return;
    }
    if (question.length > MAX_QUESTION_LENGTH) {
      ack({
        ok: false,
        reason: `La question est limitée à ${MAX_QUESTION_LENGTH} caractères.`,
      });
      return;
    }

    const rawChoices = readStringArray(data, "choices");
    if (rawChoices === null) {
      ack({ ok: false, reason: "La liste des choix est invalide." });
      return;
    }
    const choices = rawChoices
      .map((choice) => choice.trim())
      .filter((choice) => choice.length > 0);
    if (choices.length < 2 || choices.length > 4) {
      ack({ ok: false, reason: "Le sondage doit proposer entre 2 et 4 choix." });
      return;
    }
    if (choices.some((choice) => choice.length > MAX_CHOICE_LENGTH)) {
      ack({
        ok: false,
        reason: `Chaque choix est limité à ${MAX_CHOICE_LENGTH} caractères.`,
      });
      return;
    }
    if (new Set(choices).size !== choices.length) {
      ack({ ok: false, reason: "Les choix doivent être différents." });
      return;
    }

    const existing = polls.get(room);
    if (existing !== undefined && existing.open) {
      ack({
        ok: false,
        reason: "Un sondage est déjà ouvert dans cette salle.",
      });
      return;
    }

    const rawDuration = readNumber(data, "duration");
    let endsAt: number | null = null;
    if (rawDuration !== null) {
      const duration = Math.round(rawDuration);
      if (duration < 1 || duration > 3600) {
        ack({
          ok: false,
          reason: "Durée invalide : indiquez entre 1 et 3600 secondes.",
        });
        return;
      }
      endsAt = Date.now() + duration * 1000;
    }

    // Un ancien sondage clôturé est remplacé, ses minuteries sont nettoyées.
    if (existing !== undefined) {
      clearPollTimers(existing.id);
      pollsById.delete(existing.id);
    }

    const poll: ActivePoll = {
      id: nextPollId(),
      room,
      question,
      choices,
      open: true,
      endsAt,
    };
    polls.set(room, poll);
    pollsById.set(poll.id, poll);

    // F7 : toute la salle reçoit le sondage dès son ouverture.
    io.to(room).emit("poll:opened", { poll });
    if (poll.endsAt !== null) {
      schedulePollTimers(poll);
    }
    emitDashboard();
    ack({ ok: true, poll });
  });

  /* ------------------------------ F6 / F9 ------------------------- */
  socket.on("poll:close", (payload, rawAck) => {
    const ack = safeAck<AckResult>(rawAck);
    if (!socket.data.isAnimator) {
      ack({ ok: false, reason: "Seul l'animateur peut clôturer un sondage." });
      return;
    }

    const data = isRecord(payload) ? payload : {};
    const room = readString(data, "room");
    if (room === null || !isKnownRoom(room)) {
      ack({ ok: false, reason: "Salle inconnue." });
      return;
    }

    const poll = closePoll(room);
    if (poll === null) {
      ack({ ok: false, reason: "Aucun sondage ouvert dans cette salle." });
      return;
    }
    ack({ ok: true });
  });

  /* ------------------------------ F8 / F9 / F10 ------------------- */
  socket.on("poll:vote", (payload, rawAck) => {
    const ack = safeAck<VoteAck>(rawAck);
    const participant = participants.get(socket.id);
    if (participant === undefined) {
      ack({ ok: false, reason: "Rejoignez d'abord la session avec un pseudo." });
      return;
    }

    const data = isRecord(payload) ? payload : {};
    const pollId = readNumber(data, "pollId");
    const choice = readString(data, "choice");

    if (pollId === null || !Number.isInteger(pollId)) {
      ack({ ok: false, reason: "Sondage inconnu." });
      return;
    }
    const poll = pollsById.get(pollId);
    if (poll === undefined) {
      ack({ ok: false, reason: "Sondage inconnu." });
      return;
    }
    if (!poll.open) {
      ack({ ok: false, reason: "Ce sondage est clôturé, les votes sont fermés." });
      return;
    }
    if (participant.room !== poll.room) {
      ack({
        ok: false,
        reason: "Vous n'êtes pas dans la salle de ce sondage.",
      });
      return;
    }
    if (choice === null || !poll.choices.includes(choice)) {
      ack({ ok: false, reason: "Choix invalide." });
      return;
    }

    // F10 : le votedSet n'est jamais purgé au disconnect.
    const key = voteKey(poll.id, participant.pseudo);
    if (votedSet.has(key)) {
      ack({ ok: false, reason: "Vous avez déjà voté pour ce sondage." });
      return;
    }

    votes.push({
      pollId: poll.id,
      pseudo: participant.pseudo,
      choice,
    });
    votedSet.add(key);

    const results = resultsFor(poll);
    // F9 : uniquement la salle concernée (et l'animateur), jamais io.emit().
    io.to(poll.room).to(ANIMATOR_ROOM).emit("poll:results", {
      pollId: poll.id,
      results,
    });
    emitDashboard();
    ack({ ok: true, results });
  });

  /* ------------------------------ B4 ------------------------------ */
  socket.on("animator:directMessage", (payload, rawAck) => {
    const ack = safeAck<AckResult>(rawAck);
    if (!socket.data.isAnimator) {
      ack({ ok: false, reason: "Authentification animateur requise." });
      return;
    }

    const data = isRecord(payload) ? payload : {};
    const room = readString(data, "room");
    const rawPseudo = readString(data, "pseudo");
    const rawMessage = readString(data, "message");

    if (room === null || !isKnownRoom(room)) {
      ack({ ok: false, reason: "Salle inconnue." });
      return;
    }
    const pseudo = rawPseudo === null ? "" : rawPseudo.trim();
    if (pseudo.length === 0) {
      ack({ ok: false, reason: "Pseudo cible manquant." });
      return;
    }
    const message = rawMessage === null ? "" : rawMessage.trim();
    if (message.length === 0) {
      ack({ ok: false, reason: "Le message ne peut pas être vide." });
      return;
    }
    if (message.length > MAX_MESSAGE_LENGTH) {
      ack({
        ok: false,
        reason: `Le message est limité à ${MAX_MESSAGE_LENGTH} caractères.`,
      });
      return;
    }

    const targetSocketId = findParticipantSocket(room, pseudo);
    if (targetSocketId === null) {
      ack({
        ok: false,
        reason: "Participant introuvable dans cette salle.",
      });
      return;
    }

    io.to(targetSocketId).emit("participant:directMessage", {
      from: "animateur",
      message,
    });
    ack({ ok: true });
  });

  /* ------------------------------ B1 ------------------------------ */
  socket.on("participant:resume", (payload, rawAck) => {
    const ack = safeAck<ResumeAck>(rawAck);
    const data = isRecord(payload) ? payload : {};

    const validated = normalizePseudo(readString(data, "pseudo"));
    if ("reason" in validated) {
      ack({ ok: false, reason: validated.reason });
      return;
    }
    const pseudo = validated.pseudo;

    if (pseudosConnectes.has(pseudo)) {
      ack({
        ok: false,
        reason: "Ce pseudo est déjà connecté depuis un autre onglet.",
      });
      return;
    }

    const reservation = disconnectedParticipants.get(pseudo);
    if (reservation === undefined || reservation.expiresAt <= Date.now()) {
      if (reservation !== undefined) {
        disconnectedParticipants.delete(pseudo);
      }
      ack({
        ok: false,
        reason: "Aucune session récente à reprendre pour ce pseudo.",
      });
      return;
    }

    const requestedRoom = readString(data, "room");
    const targetRoom =
      reservation.room ??
      (requestedRoom !== null && isKnownRoom(requestedRoom) ? requestedRoom : null);

    disconnectedParticipants.delete(pseudo);
    participants.set(socket.id, { pseudo, room: null });
    pseudosConnectes.add(pseudo);
    socket.data.pseudo = pseudo;

    if (targetRoom !== null) {
      const participant = participants.get(socket.id);
      if (participant !== undefined) {
        participant.room = targetRoom;
        rooms.get(targetRoom)?.add(socket.id);
        socket.join(targetRoom);
        socket.to(targetRoom).emit("room:joined", { pseudo });
        broadcastMembers(targetRoom);
      }
    }
    emitDashboard();

    const poll = targetRoom !== null ? polls.get(targetRoom) : undefined;
    if (poll !== undefined && poll.open) {
      ack({
        ok: true,
        room: targetRoom,
        poll,
        results: resultsFor(poll),
        myChoice: choiceOf(poll.id, pseudo),
      });
      return;
    }

    ack({ ok: true, room: targetRoom, poll: null, results: null, myChoice: null });
  });

  /* ------------------------------ Nettoyage ----------------------- */
  socket.on("disconnect", () => {
    animatorSockets.delete(socket.id);

    const participant = participants.get(socket.id);
    if (participant === undefined) {
      return;
    }

    const room = participant.room;
    participants.delete(socket.id);
    // Le pseudo est libéré, mais réservé 5 min pour la reconnexion B1.
    pseudosConnectes.delete(participant.pseudo);
    disconnectedParticipants.set(participant.pseudo, {
      room,
      expiresAt: Date.now() + RESUME_TTL_MS,
    });

    if (room !== null) {
      rooms.get(room)?.delete(socket.id);
      io.to(room).emit("room:left", { pseudo: participant.pseudo });
      broadcastMembers(room);
    }
    emitDashboard();
  });
});

/* ------------------------------------------------------------------ */
/* Démarrage                                                           */
/* ------------------------------------------------------------------ */

// Purge périodique des réservations de pseudo expirées.
const reservationSweeper = setInterval(() => {
  const now = Date.now();
  for (const [pseudo, reservation] of disconnectedParticipants) {
    if (reservation.expiresAt <= now) {
      disconnectedParticipants.delete(pseudo);
    }
  }
}, 60_000);
reservationSweeper.unref();

httpServer.listen(PORT, () => {
  process.stdout.write(
    `Serveur sondages en direct sur http://localhost:${PORT} (CORS: ${CLIENT_ORIGINS.join(", ")})\n`,
  );
});

function shutdown(signal: string): void {
  process.stdout.write(`\n${signal} reçu, arrêt du serveur...\n`);
  io.close();
  httpServer.close(() => {
    process.exit(0);
  });
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
