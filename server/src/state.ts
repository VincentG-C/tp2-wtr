import type { ActivePoll, Participant, Poll, Results, Vote } from "./types.js";

/** Les trois salles du salon de conférences (F2). */
export const ROOMS: readonly string[] = ["room-1", "room-2", "room-3"];

/** Salle socket.io virtuelle réservée aux animateurs authentifiés. */
export const ANIMATOR_ROOM = "animateurs";

/** Durée de validité d'une réservation de pseudo pour la reconnexion (B1). */
export const RESUME_TTL_MS = 5 * 60 * 1000;

export const MAX_PSEUDO_LENGTH = 20;
export const MAX_QUESTION_LENGTH = 240;
export const MAX_CHOICE_LENGTH = 80;
export const MAX_MESSAGE_LENGTH = 500;

/** socketId → Participant (pseudo + salle courante). */
export const participants = new Map<string, Participant>();

/** Pseudos actuellement connectés : garantit l'unicité (F1). */
export const pseudosConnectes = new Set<string>();

/** room → ensemble de socketId présents (F2 / F3). */
export const rooms = new Map<string, Set<string>>(
  ROOMS.map((room) => [room, new Set<string>()]),
);

/** room → sondage courant (le plus récent, ouvert ou clôturé) (F5 / F6). */
export const polls = new Map<string, ActivePoll>();

/** pollId → sondage, pratique pour les votes (F8). */
export const pollsById = new Map<number, ActivePoll>();

/** Tous les votes émis depuis le démarrage du serveur (F8). */
export const votes: Vote[] = [];

/** Clés `${pollId}:${pseudo}` : unicité d'un vote par pseudo (F8) et F10
 *  (le set n'est jamais vidé au disconnect). */
export const votedSet = new Set<string>();

/** Sockets authentifiés comme animateur (F4). */
export const animatorSockets = new Set<string>();

/**
 * Pseudos déconnectés récemment, réservés pour la reprise de session (B1).
 * Une entrée expirée est purgée par le sweeper du serveur.
 */
export const disconnectedParticipants = new Map<
  string,
  { room: string | null; expiresAt: number }
>();

/** Compteur d'identifiants de sondage. */
export let pollCounter = 0;

export function nextPollId(): number {
  pollCounter += 1;
  return pollCounter;
}

export function getPollCounter(): number {
  return pollCounter;
}

/** Clé d'unicité de vote par sondage et par pseudo. */
export function voteKey(pollId: number, pseudo: string): string {
  return `${pollId}:${pseudo}`;
}

export function isKnownRoom(room: string): boolean {
  return ROOMS.includes(room);
}

/** Résultats d'un sondage : toutes les options, initialisées à 0. */
export function resultsFor(poll: Poll): Results {
  const results: Results = {};
  for (const choice of poll.choices) {
    results[choice] = 0;
  }
  for (const vote of votes) {
    if (vote.pollId === poll.id && Object.prototype.hasOwnProperty.call(results, vote.choice)) {
      results[vote.choice] = (results[vote.choice] ?? 0) + 1;
    }
  }
  return results;
}

/** Choix déjà voté par un pseudo pour un sondage (B1 / reconnexion). */
export function choiceOf(pollId: number, pseudo: string): string | null {
  for (const vote of votes) {
    if (vote.pollId === pollId && vote.pseudo === pseudo) {
      return vote.choice;
    }
  }
  return null;
}

/** Liste triée des pseudos présents dans une salle (F3). */
export function membersOf(room: string): string[] {
  const members: string[] = [];
  for (const participant of participants.values()) {
    if (participant.room === room) {
      members.push(participant.pseudo);
    }
  }
  return members.sort((a, b) => a.localeCompare(b));
}

/** socketId d'un participant ciblé par pseudo + salle (B4). */
export function findParticipantSocket(room: string, pseudo: string): string | null {
  for (const [socketId, participant] of participants) {
    if (participant.room === room && participant.pseudo === pseudo) {
      return socketId;
    }
  }
  return null;
}

/** Nombre de votants distincts sur un sondage (= nombre de votes, unicité). */
export function voterCount(pollId: number): number {
  let count = 0;
  for (const vote of votes) {
    if (vote.pollId === pollId) {
      count += 1;
    }
  }
  return count;
}
