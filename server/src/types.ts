/**
 * Types métier imposés par le cahier des charges.
 * Le serveur est entièrement typé (aucun type permissif).
 */

export type Participant = {
  pseudo: string;
  room: string | null;
};

export type Poll = {
  id: number;
  room: string;
  question: string;
  choices: string[];
  open: boolean;
};

export type Vote = {
  pollId: Poll["id"];
  pseudo: Participant["pseudo"];
  choice: string;
};

/** Sondage enrichi côté serveur : bonus B2 (échéance / compte à rebours). */
export type ActivePoll = Poll & { endsAt: number | null };

/** Nombre de voix par choix (toutes les options présentes, même à 0). */
export type Results = Record<string, number>;

/* ------------------------------------------------------------------ */
/* Accusés de réception (acks)                                         */
/* ------------------------------------------------------------------ */

export type AckSuccess = { ok: true };
export type AckFailure = { ok: false; reason: string };
export type AckResult = AckSuccess | AckFailure;

export type PollOpenAck = { ok: true; poll: ActivePoll } | AckFailure;
export type VoteAck = { ok: true; results: Results } | AckFailure;

export type ResumeAck =
  | {
      ok: true;
      room: string | null;
      poll: ActivePoll | null;
      results: Results | null;
      myChoice: string | null;
    }
  | AckFailure;

/* ------------------------------------------------------------------ */
/* Charges utiles des événements serveur → client                      */
/* ------------------------------------------------------------------ */

export type RoomListPayload = { rooms: string[] };
export type JoinNoticePayload = { pseudo: string };
export type MemberListPayload = { room: string; members: string[] };
export type PollOpenedPayload = { poll: ActivePoll };
export type PollCurrentPayload = {
  poll: ActivePoll;
  results: Results;
  myChoice: string | null;
};
export type PollResultsPayload = { pollId: number; results: Results };
export type PollTickPayload = {
  pollId: number;
  endsAt: number;
  remaining: number;
};
export type DirectMessagePayload = { from: string; message: string };
export type ErrorPayload = { reason: string };

/** Résumé d'un sondage pour le dashboard animateur (B3). */
export type PollSummary = {
  id: number;
  question: string;
  choices: string[];
  results: Results;
  endsAt: number | null;
};

export type RoomDashboard = {
  room: string;
  members: number;
  voters: number;
  pollOpen: boolean;
  poll: PollSummary | null;
};

export type DashboardPayload = { rooms: RoomDashboard[] };

/* ------------------------------------------------------------------ */
/* Contrats socket.io typés                                            */
/* ------------------------------------------------------------------ */

export interface ServerToClientEvents {
  "rooms:list": (payload: RoomListPayload) => void;
  "participant:joined": (payload: JoinNoticePayload) => void;
  "room:joined": (payload: JoinNoticePayload) => void;
  "room:left": (payload: JoinNoticePayload) => void;
  "room:members": (payload: MemberListPayload) => void;
  "poll:opened": (payload: PollOpenedPayload) => void;
  "poll:current": (payload: PollCurrentPayload) => void;
  "poll:results": (payload: PollResultsPayload) => void;
  "poll:closed": (payload: PollResultsPayload) => void;
  "poll:tick": (payload: PollTickPayload) => void;
  "animator:dashboard": (payload: DashboardPayload) => void;
  "participant:directMessage": (payload: DirectMessagePayload) => void;
  error: (payload: ErrorPayload) => void;
}

/**
 * Les charges utiles entrantes sont typées `unknown` : le serveur les valide
 * à l'exécution (le client est une source non fiable).
 */
export interface ClientToServerEvents {
  "participant:join": (
    payload: unknown,
    ack: (response: AckResult) => void,
  ) => void;
  "participant:switchRoom": (
    payload: unknown,
    ack: (response: AckResult) => void,
  ) => void;
  "participant:resume": (
    payload: unknown,
    ack: (response: ResumeAck) => void,
  ) => void;
  "animator:join": (payload: unknown, ack: (response: AckResult) => void) => void;
  "animator:subscribe": (ack: (response: AckResult) => void) => void;
  "animator:directMessage": (
    payload: unknown,
    ack: (response: AckResult) => void,
  ) => void;
  "poll:open": (payload: unknown, ack: (response: PollOpenAck) => void) => void;
  "poll:vote": (payload: unknown, ack: (response: VoteAck) => void) => void;
  "poll:close": (payload: unknown, ack: (response: AckResult) => void) => void;
}

export interface InterServerEvents {
  ping: () => void;
}

export interface SocketData {
  pseudo: string | null;
  isAnimator: boolean;
}
