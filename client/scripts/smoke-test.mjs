/**
 * Test de fumée bout-en-bout du serveur socket.io (F1–F10, B1–B4).
 *
 * Usage :
 *   cd client && npm run smoke
 *   SERVER_URL=http://localhost:4100 ANIMATOR_TOKEN=token-test-animateur npm run smoke
 *
 * Le script ouvre ses propres connexions socket.io et vérifie les scénarios
 * principaux. Il se termine avec un code != 0 en cas d'échec.
 */
import { io } from "socket.io-client";

const SERVER_URL = process.env.SERVER_URL ?? "http://localhost:4100";
const TOKEN = process.env.ANIMATOR_TOKEN ?? "token-test-animateur";

let failures = 0;

function check(label, condition, extra) {
  if (condition) {
    console.log(`ok   - ${label}`);
  } else {
    failures += 1;
    console.error(`FAIL - ${label}${extra ? ` (${extra})` : ""}`);
  }
}

function connect() {
  return new Promise((resolve, reject) => {
    const socket = io(SERVER_URL, { transports: ["websocket"], forceNew: true });
    socket.received = { rooms: null, results: 0, messages: 0 };
    socket.on("rooms:list", (payload) => {
      socket.received.rooms = payload;
    });
    socket.on("poll:results", () => {
      socket.received.results += 1;
    });
    socket.on("participant:directMessage", () => {
      socket.received.messages += 1;
    });
    socket.once("connect", () => resolve(socket));
    socket.once("connect_error", reject);
  });
}

function emitAck(socket, event, payload) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 4000);
    const done = (response) => {
      clearTimeout(timer);
      resolve(response);
    };
    if (payload === undefined) {
      socket.emit(event, done);
    } else {
      socket.emit(event, payload, done);
    }
  });
}

function waitFor(socket, event, predicate = () => true, timeout = 4000) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      socket.off(event, handler);
      resolve(null);
    }, timeout);
    function handler(payload) {
      if (!predicate(payload)) {
        return;
      }
      clearTimeout(timer);
      socket.off(event, handler);
      resolve(payload);
    }
    socket.on(event, handler);
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  /* ------------------------------ F4 / B3 --------------------------- */
  const animator = await connect();
  const badAuth = await emitAck(animator, "animator:join", { token: "mauvais-token" });
  check("F4 mauvais token refusé", badAuth && badAuth.ok === false);

  const auth = await emitAck(animator, "animator:join", { token: TOKEN });
  check("F4 bon token accepté", auth && auth.ok === true);

  const subscribe = await emitAck(animator, "animator:subscribe");
  check("B3 abonnement dashboard", subscribe && subscribe.ok === true);

  /* ------------------------------ F1 / F2 --------------------------- */
  const alice = await connect();
  await sleep(100);
  check(
    "F2 rooms:list reçue à la connexion",
    alice.received.rooms !== null &&
      Array.isArray(alice.received.rooms.rooms) &&
      alice.received.rooms.rooms.length === 3,
  );

  const aliceJoin = await emitAck(alice, "participant:join", { pseudo: "Alice" });
  check("F1 join Alice", aliceJoin && aliceJoin.ok === true);

  const aliceBis = await connect();
  const dupJoin = await emitAck(aliceBis, "participant:join", { pseudo: "Alice" });
  check("F1 pseudo déjà pris refusé", dupJoin && dupJoin.ok === false);
  aliceBis.disconnect();

  const membersPromise = waitFor(
    alice,
    "room:members",
    (payload) => payload.room === "room-1" && payload.members.includes("Alice"),
  );
  const aliceRoom = await emitAck(alice, "participant:switchRoom", { room: "room-1" });
  const members = await membersPromise;
  check("F2 switchRoom room-1", aliceRoom && aliceRoom.ok === true);
  check("F3 liste des présents contient Alice", members !== null);

  /* --------------------------- Participants ------------------------- */
  const bob = await connect();
  await emitAck(bob, "participant:join", { pseudo: "Bob" });
  const bobRoom = await emitAck(bob, "participant:switchRoom", { room: "room-1" });
  check("F2 Bob rejoint room-1", bobRoom && bobRoom.ok === true);

  const carol = await connect();
  await emitAck(carol, "participant:join", { pseudo: "Carol" });
  await emitAck(carol, "participant:switchRoom", { room: "room-2" });
  check("F2 Carol dans room-2", true);

  /* ------------------------------ F5 / F7 --------------------------- */
  const openedPromise = waitFor(alice, "poll:opened", () => true);
  const open1 = await emitAck(animator, "poll:open", {
    room: "room-1",
    question: "Langage préféré ?",
    choices: ["TypeScript", "Rust"],
  });
  check("F5 ouverture sondage", open1 && open1.ok === true);
  const opened = await openedPromise;
  check(
    "F7 poll:opened reçu par la salle",
    opened !== null && open1 !== null && opened.poll.id === open1.poll.id,
  );

  const duplicateOpen = await emitAck(animator, "poll:open", {
    room: "room-1",
    question: "Doublon ?",
    choices: ["Oui", "Non"],
  });
  check("F5 second sondage refusé dans la même salle", duplicateOpen && duplicateOpen.ok === false);

  const dashboardPromise = waitFor(
    animator,
    "animator:dashboard",
    (payload) =>
      Array.isArray(payload.rooms) &&
      payload.rooms.some(
        (row) => row.room === "room-1" && row.members === 2 && row.pollOpen === true,
      ),
  );

  /* ------------------------------ F8 / F9 --------------------------- */
  const aliceVote = await emitAck(alice, "poll:vote", {
    pollId: open1.poll.id,
    choice: "TypeScript",
  });
  check(
    "F8 vote Alice accepté",
    aliceVote && aliceVote.ok === true && aliceVote.results.TypeScript === 1,
  );

  const dashboard = await dashboardPromise;
  check("B3 dashboard: 2 membres room-1, sondage ouvert", dashboard !== null);

  const carolVote = await emitAck(carol, "poll:vote", {
    pollId: open1.poll.id,
    choice: "Rust",
  });
  check("F8 vote hors salle refusé", carolVote && carolVote.ok === false);
  check("F9 aucun résultat diffusé à room-2", carol.received.results === 0);

  const aliceVoteAgain = await emitAck(alice, "poll:vote", {
    pollId: open1.poll.id,
    choice: "Rust",
  });
  check("F8 double vote refusé", aliceVoteAgain && aliceVoteAgain.ok === false);

  /* --------------------------- F7 arrivant -------------------------- */
  const dave = await connect();
  await emitAck(dave, "participant:join", { pseudo: "Dave" });
  const currentPromise = waitFor(
    dave,
    "poll:current",
    (payload) => payload.poll && payload.poll.id === open1.poll.id,
  );
  await emitAck(dave, "participant:switchRoom", { room: "room-1" });
  const current = await currentPromise;
  check(
    "F7 arrivant reçoit poll:current avec résultats",
    current !== null && current.results.TypeScript === 1,
  );

  const daveVote = await emitAck(dave, "poll:vote", {
    pollId: open1.poll.id,
    choice: "TypeScript",
  });
  check(
    "F8 vote du nouvel arrivant",
    daveVote && daveVote.ok === true && daveVote.results.TypeScript === 2,
  );

  const bobVote = await emitAck(bob, "poll:vote", {
    pollId: open1.poll.id,
    choice: "Rust",
  });
  check("F8 vote Bob", bobVote && bobVote.ok === true && bobVote.results.Rust === 1);

  /* ------------------------------ F6 -------------------------------- */
  const closedPromise = waitFor(
    alice,
    "poll:closed",
    (payload) => payload.pollId === open1.poll.id,
  );
  const close1 = await emitAck(animator, "poll:close", { room: "room-1" });
  const closed = await closedPromise;
  check("F6 clôture acceptée", close1 && close1.ok === true);
  check(
    "F6 résultats finaux diffusés",
    closed !== null && closed.results.TypeScript === 2 && closed.results.Rust === 1,
  );

  const voteAfterClose = await emitAck(alice, "poll:vote", {
    pollId: open1.poll.id,
    choice: "Rust",
  });
  check("F6 vote après clôture refusé", voteAfterClose && voteAfterClose.ok === false);

  /* --------------------------- F10 / B1 ----------------------------- */
  const open2 = await emitAck(animator, "poll:open", {
    room: "room-1",
    question: "Deuxième sondage",
    choices: ["Oui", "Non"],
  });
  check("F5 deuxième sondage après clôture", open2 && open2.ok === true);

  await emitAck(alice, "poll:vote", { pollId: open2.poll.id, choice: "Oui" });

  alice.disconnect();
  await sleep(300);

  const aliceBack = await connect();
  const resumed = await emitAck(aliceBack, "participant:resume", {
    pseudo: "Alice",
    room: "room-1",
  });
  check(
    "B1 reprise de session avec salle, poll et choix",
    resumed &&
      resumed.ok === true &&
      resumed.room === "room-1" &&
      resumed.poll !== null &&
      resumed.poll.id === open2.poll.id &&
      resumed.myChoice === "Oui",
  );

  const voteAfterResume = await emitAck(aliceBack, "poll:vote", {
    pollId: open2.poll.id,
    choice: "Non",
  });
  check("F10 vote refusé après reconnexion", voteAfterResume && voteAfterResume.ok === false);

  await emitAck(animator, "poll:close", { room: "room-1" });

  /* ------------------------------ B2 -------------------------------- */
  const carolOpenedPromise = waitFor(carol, "poll:opened", () => true);
  const open3 = await emitAck(animator, "poll:open", {
    room: "room-2",
    question: "Sondage chronométré",
    choices: ["A", "B"],
    duration: 2,
  });
  const carolOpened = await carolOpenedPromise;
  check(
    "B2 ouverture avec durée",
    open3 && open3.ok === true && typeof open3.poll.endsAt === "number",
  );
  check("B2 poll:opened reçu dans room-2", carolOpened !== null && open3 !== null);

  const tick = await waitFor(
    carol,
    "poll:tick",
    (payload) => open3 !== null && payload.pollId === open3.poll.id,
    3000,
  );
  check("B2 poll:tick reçu", tick !== null && typeof tick.remaining === "number");

  const autoClosed = await waitFor(
    carol,
    "poll:closed",
    (payload) => open3 !== null && payload.pollId === open3.poll.id,
    5000,
  );
  check("B2 clôture automatique", autoClosed !== null);

  /* ------------------------------ B4 -------------------------------- */
  const dmBob = waitFor(bob, "participant:directMessage", () => true, 3000);
  const dm = await emitAck(animator, "animator:directMessage", {
    room: "room-1",
    pseudo: "Bob",
    message: "Bravo Bob !",
  });
  const dmReceived = await dmBob;
  check("B4 ack message privé", dm && dm.ok === true);
  check(
    "B4 message privé reçu par Bob",
    dmReceived !== null && dmReceived.message === "Bravo Bob !",
  );
  check("B4 message privé non reçu par Carol", carol.received.messages === 0);

  const dmMissing = await emitAck(animator, "animator:directMessage", {
    room: "room-1",
    pseudo: "Inconnu",
    message: "test",
  });
  check("B4 cible inconnue refusée", dmMissing && dmMissing.ok === false);

  /* ------------------------------ B3 -------------------------------- */
  const finalDashboardPromise = waitFor(
    animator,
    "animator:dashboard",
    (payload) => Array.isArray(payload.rooms) && payload.rooms.length === 3,
    3000,
  );
  await emitAck(animator, "animator:subscribe");
  const finalDashboard = await finalDashboardPromise;
  check(
    "B3 dashboard 3 salles avec compteurs",
    finalDashboard !== null &&
      finalDashboard.rooms.every(
        (row) =>
          typeof row.room === "string" &&
          typeof row.members === "number" &&
          typeof row.voters === "number" &&
          typeof row.pollOpen === "boolean",
      ),
  );

  for (const socket of [animator, aliceBack, bob, carol, dave]) {
    socket.disconnect();
  }

  console.log("");
  if (failures === 0) {
    console.log("TOUS LES TESTS SONT PASSÉS ✅");
  } else {
    console.error(`${failures} test(s) en échec ❌`);
  }
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error("Erreur inattendue :", error);
  process.exit(1);
});


