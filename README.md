# TP WebSocket — Sondages en direct

Application de sondages en temps réel pour un salon de conférences : plusieurs
salles, un pseudo unique par participant, un animateur protégé par token, et
des résultats diffusés instantanément via **socket.io** (aucun polling, aucune
SSE).

- **Serveur** : Node.js ≥ 18, Express 5, TypeScript strict, socket.io — port **4000**
- **Client** : serveur Express séparé + pages HTML/CSS/JS — port **3000**
- **Données** : uniquement en mémoire (redémarrage = remise à zéro)

## Sommaire

1. [Lancement](#lancement)
2. [Token animateur de test](#token-animateur-de-test)
3. [Dépôt Git](#dépôt-git)
4. [Structure du projet](#structure-du-projet)
5. [Documentation des événements socket.io](#documentation-des-événements-socketio)
6. [Exigences terminées / non terminées](#exigences-terminées--non-terminées)
7. [Scénarios de validation manuelle](#scénarios-de-validation-manuelle)
8. [Développement sans Docker](#développement-sans-docker)

## Lancement

Prérequis : Docker + Docker Compose.

```bash
docker compose up --build -d
```

Attendre que les conteneurs soient prêts (le client démarre après le healthcheck
du serveur), puis ouvrir :

| Page | URL |
| --- | --- |
| Accueil | <http://localhost:3000> |
| Participant | <http://localhost:3000/participant.html> |
| Animateur | <http://localhost:3000/animator.html> |
| Santé du serveur socket.io | <http://localhost:4000/health> |

Le port hôte du client peut être changé avec `CLIENT_PORT` (défaut `3000`),
par exemple `CLIENT_PORT=13000 docker compose up -d` → <http://localhost:13000>.
Le serveur socket.io reste exposé sur `4000`, utilisé par le navigateur. Si le
port hôte change, pensez à ajouter l'origine correspondante à `CLIENT_ORIGIN`
(ex. `CLIENT_ORIGIN=http://localhost:3000,http://localhost:13000`).

Pour tout arrêter :

```bash
docker compose down -v
```

> Le client (port 3000) est un serveur Express distinct du serveur socket.io
> (port 4000). Les deux ports sont exposés : le navigateur ouvre les pages sur
> `localhost:3000` et se connecte au socket sur `localhost:4000`, autorisé par la
> configuration CORS (`CLIENT_ORIGIN`).

Configuration optionnelle : copier `.env.example` vers `.env` et adapter les
valeurs (`ANIMATOR_TOKEN`, `CLIENT_ORIGIN`, ports). Sans fichier `.env`, les
valeurs par défaut de `docker-compose.yml` sont utilisées.

## Token animateur de test

```text
token-test-animateur
```

Il correspond à `ANIMATOR_TOKEN` dans `.env.example`. L'animateur le saisit sur
<http://localhost:3000/animator.html> ; un mauvais token est refusé avec un
message explicite.

## Dépôt Git

Dépôt : <https://github.com/VincentG-C/tp2-wtr>

```bash
git clone git@github.com:VincentG-C/tp2-wtr.git
```

## Structure du projet

```text
.
├── docker-compose.yml        # services server (4000) + client (3000)
├── .env.example              # PORT, ANIMATOR_TOKEN, CLIENT_ORIGIN
├── server/                   # Express 5 + TS + socket.io
│   ├── src/types.ts          # types métier + contrats socket.io
│   ├── src/state.ts          # état en mémoire
│   ├── src/index.ts          # serveur HTTP + tous les handlers socket.io
│   └── Dockerfile
└── client/                   # serveur statique Express (port 3000)
    ├── src/server.js         # pages statiques + /config.js + bundle socket.io
    ├── public/index.html
    ├── public/participant.html + participant.js
    ├── public/animator.html + animator.js
    └── public/styles.css
```

## Modèle de données (mémoire)

```ts
type Participant = { pseudo: string; room: string | null };
type Poll = { id: number; room: string; question: string; choices: string[]; open: boolean };
type Vote = { pollId: Poll["id"]; pseudo: Participant["pseudo"]; choice: string };
```

Le serveur ajoute `endsAt: number | null` au sondage (bonus B2) et expose les
résultats sous la forme `Record<string, number>` (une entrée par choix, même à 0).

## Documentation des événements socket.io

Conventions :

- **C→S** : émis par le client vers le serveur.
- **S→C** : émis par le serveur vers un socket précis.
- **Broadcast** : émis par le serveur vers un ensemble de sockets (salle
  socket.io, salle des animateurs, ou tous les autres sockets).
- Les événements marqués **ack** attendent un accusé de réception
  (`callback(response)`), de forme `{ ok: true, ... }` ou
  `{ ok: false, reason: string }`.
- `results` est un objet `Record<string, number>` contenant une entrée par choix
  (initialisée à 0).
- `poll` contient `{ id, room, question, choices, open, endsAt }`.

### Connexion participant, salles et animateur

| Nom | Sens | Données | Description |
| --- | --- | --- | --- |
| `rooms:list` | S→C | `{ rooms: string[] }` | Envoyé dès la connexion : liste des 3 salles (`room-1`, `room-2`, `room-3`). |
| `participant:join` | C→S (ack) | `{ pseudo: string }` → `{ ok: true }` ou `{ ok: false, reason }` | F1 : connexion avec un pseudo unique. Refusé si vide, trop long (> 20) ou déjà utilisé par un participant connecté. |
| `participant:joined` | Broadcast (autres sockets) | `{ pseudo: string }` | Notifie les autres sockets qu'un participant vient de rejoindre la session. |
| `participant:switchRoom` | C→S (ack) | `{ room: string }` → `{ ok: true }` ou `{ ok: false, reason }` | F2 : rejoint ou change de salle. Retire le socket de l'ancienne salle, met à jour `participant.room`. |
| `participant:resume` | C→S (ack) | `{ pseudo: string, room: string \| null }` → `{ ok: true, room, poll, results, myChoice }` ou `{ ok: false, reason }` | B1 : reprise après coupure/rechargement. Possible uniquement si le pseudo a été déconnecté il y a moins de 5 minutes et n'est pas repris ailleurs. |
| `room:joined` | Broadcast (salle) | `{ pseudo: string }` | Un participant a rejoint la salle (émis aux autres membres). |
| `room:left` | Broadcast (salle) | `{ pseudo: string }` | Un participant a quitté la salle (changement de salle ou déconnexion). |
| `room:members` | Broadcast (salle) | `{ room: string, members: string[] }` | F3 : liste triée des présents, renvoyée à chaque arrivée, départ, changement de salle ou déconnexion. |
| `animator:join` | C→S (ack) | `{ token: string }` → `{ ok: true }` ou `{ ok: false, reason }` | F4 : authentifie le socket comme animateur en comparant à `ANIMATOR_TOKEN`. Marque le socket et le joint à la salle interne des animateurs. |
| `animator:subscribe` | C→S (ack) | *(aucune charge utile)* → `{ ok: true }` ou `{ ok: false, reason }` | B3 : abonne un animateur authentifié aux mises à jour du tableau de bord et lui envoie un état immédiat. |
| `animator:dashboard` | S→C (animateurs) | `{ rooms: [{ room, members, voters, pollOpen, poll }] }` | B3 : compteurs par salle (présents, votants du sondage ouvert, sondage ouvert ou non) et résumé du dernier sondage (`poll` vaut `null` si aucun). Émis à chaque changement d'état. |

### Sondages et votes

| Nom | Sens | Données | Description |
| --- | --- | --- | --- |
| `poll:open` | C→S (ack, animateur) | `{ room, question, choices: string[], duration?: number }` → `{ ok: true, poll }` ou `{ ok: false, reason }` | F5 : ouvre un sondage. Validations : animateur authentifié, salle connue, question non vide, 2 à 4 choix distincts, aucun sondage déjà ouvert dans la salle, durée éventuelle entre 1 et 3600 s (B2). |
| `poll:opened` | Broadcast (salle) | `{ poll }` | F7 : la salle reçoit immédiatement le sondage ouvert. |
| `poll:current` | S→C (socket) | `{ poll, results, myChoice }` | F7 / B1 : envoyé à un participant qui rejoint une salle où un sondage est ouvert (ou qui reprend sa session), avec les résultats courants et son éventuel choix déjà voté. |
| `poll:vote` | C→S (ack) | `{ pollId: number, choice: string }` → `{ ok: true, results }` ou `{ ok: false, reason }` | F8 : enregistre un vote. Refusé si sondage inconnu/clôturé, choix hors liste, participant hors de la salle du sondage, ou double vote. |
| `poll:results` | Broadcast (salle + animateurs) | `{ pollId: number, results }` | F9 : résultats recalculés après chaque vote, diffusés **uniquement** à la salle concernée et à l'animateur. |
| `poll:close` | C→S (ack, animateur) | `{ room: string }` → `{ ok: true }` ou `{ ok: false, reason }` | F6 : clôture le sondage ouvert de la salle (`open = false` est conservé pour l'affichage final). |
| `poll:closed` | Broadcast (salle + animateurs) | `{ pollId, results }` | F6 / B2 : résultats finaux ; émis lors d'une clôture manuelle ou automatique (durée écoulée). Aucun vote n'est plus accepté. |
| `poll:tick` | Broadcast (salle + animateurs) | `{ pollId, endsAt, remaining }` | B2 : compte à rebours émis toutes les secondes pour un sondage avec durée ; `remaining` est en secondes. |
| `animator:directMessage` | C→S (ack, animateur) | `{ room, pseudo, message }` → `{ ok: true }` ou `{ ok: false, reason }` | B4 : envoie un message privé à un participant précis d'une salle. Refusé si le participant est introuvable dans cette salle. |
| `participant:directMessage` | S→C (socket ciblé) | `{ from: "animateur", message }` | B4 : message privé reçu uniquement par le participant ciblé. |
| `error` | S→C | `{ reason: string }` | Erreur générique (ex. événement refusé pour raison globale). Les refus attendus passent par l'ack. |

> Les événements `poll:results`, `poll:closed` et `poll:tick` sont émis avec
> `io.to(room).to("animateurs")` : jamais avec `io.emit()`, afin de respecter
> l'isolation des salles (F9).

## Exigences terminées / non terminées

### Fonctionnalités obligatoires

- [x] **F1 — Connexion participant avec pseudo unique** (`participant:join`, ack,
      refus si pseudo vide ou déjà pris).
- [x] **F2 — Rejoindre / changer de salle** (`participant:switchRoom`, 3 salles,
      un participant dans une seule salle à la fois).
- [x] **F3 — Liste des présents par salle** (`room:members`, mise à jour aux
      arrivées, départs, changements de salle et déconnexions).
- [x] **F4 — Espace animateur protégé par token** (`animator:join`, comparaison à
      `ANIMATOR_TOKEN`, refus explicite).
- [x] **F5 — Ouverture de sondage** (`poll:open`, 2 à 4 choix, un seul sondage
      ouvert par salle).
- [x] **F6 — Clôture de sondage** (`poll:close`, `open = false` conservé pour
      l'affichage final).
- [x] **F7 — Sondage reçu à l'ouverture et par les arrivants**
      (`poll:opened` à la salle, `poll:current` au nouvel arrivant).
- [x] **F8 — Vote avec accusé de réception** (`poll:vote`, contrôles : sondage
      ouvert, choix valide, participant dans la salle, vote unique).
- [x] **F9 — Résultats en temps réel, salle concernée uniquement**
      (`poll:results` vers la salle + l'animateur, jamais `io.emit()`).
- [x] **F10 — Unicité du vote par pseudo, persistante après déconnexion**
      (`votedSet` jamais purgé au disconnect).

### Bonus

- [x] **B1 — Reconnexion automatique** : `localStorage` côté client
      (`pseudo`, `room`, `pollId`, `choice`), `participant:resume` avec
      réservation du pseudo pendant 5 minutes (`disconnectedParticipants` +
      TTL), restitution de la salle, du sondage, des résultats et du choix déjà
      voté.
- [x] **B2 — Durée de sondage** : champ `duration` optionnel à l'ouverture,
      `endsAt` sur le sondage, `poll:tick` chaque seconde, clôture automatique.
- [x] **B3 — Dashboard animateur** : `animator:subscribe` +
      `animator:dashboard` (présents, votants, sondage ouvert) rafraîchi à chaque
      changement, avec résumé et résultats du sondage par salle.
- [x] **B4 — Message privé animateur → participant** :
      `animator:directMessage` puis `participant:directMessage` émis au seul
      socket ciblé.

Aucune exigence obligatoire ou bonus n'est restée non terminée.

## Scénarios de validation manuelle

Ouvrir plusieurs onglets sur <http://localhost:3000>.

1. **F1 — Unicité du pseudo** : rejoindre avec `Camille` dans l'onglet A, puis
   tenter `Camille` dans l'onglet B → refus affiché sous le formulaire.
2. **F2 / F3 — Salles et présents** : rejoindre avec `Sam` puis changer de salle
   → la liste des présents se met à jour dans les deux salles, le participant
   n'apparaît jamais dans deux salles.
3. **F4 — Token animateur** : sur `/animator.html`, saisir `mauvais-token` →
   refus ; saisir `token-test-animateur` → accès au pilotage.
4. **F5 / F7 — Ouverture** : ouvrir un sondage dans `room-1` (question + 2 à 4
   choix). Les participants de `room-1` le voient immédiatement ; ceux de
   `room-2` non. Un participant qui arrive ensuite le reçoit via
   `poll:current`. Une deuxième ouverture dans `room-1` est refusée.
5. **F8 / F9 / F10 — Votes** : voter depuis plusieurs participants → les barres
   se mettent à jour en direct dans la salle et chez l'animateur. Revoter →
   refus. Voter depuis une autre salle → refus. Se déconnecter puis revenir
   (dans les 5 minutes) → impossible de revoter pour le même sondage.
6. **F6 — Clôture** : cliquer sur « Clôturer » dans le dashboard → la salle
   reçoit `poll:closed`, les résultats finaux restent affichés, tout nouveau vote
   est refusé.
7. **B1 — Reconnexion** : couper le réseau (ou l'onglet via DevTools →
   Network → Offline) puis revenir → le participant retrouve sa salle, le
   sondage et son vote.
8. **B2 — Durée** : ouvrir un sondage de 10 secondes → compte à rebours visible,
   clôture automatique à 0 avec résultats finaux.
9. **B3 — Dashboard** : les colonnes Présents / Votants / Sondage se mettent à
   jour sans rechargement.
10. **B4 — Message privé** : envoyer un message à un pseudo précis → seul ce
    participant le voit dans « Messages de l'animateur ».

## Développement sans Docker

### Serveur socket.io (port 4000)

```bash
cd server
npm install
npm run typecheck   # vérifie TypeScript strict, aucun `any`
npm run build
ANIMATOR_TOKEN=token-test-animateur \
CLIENT_ORIGIN=http://localhost:3000 \
PORT=4000 node dist/index.js
```

Le serveur charge aussi un fichier `.env` local via `dotenv` s'il existe.

### Client (port 3000)

```bash
cd client
npm install
PORT=3000 node src/server.js
```

Le client expose `/config.js`, qui indique au navigateur l'URL du serveur
socket.io (`http://<hostname courant>:4000`, surchargeable avec
`PUBLIC_SERVER_URL`) et sert le bundle navigateur de `socket.io-client` depuis
`/vendor/socket.io/socket.io.min.js` (aucun CDN).

### Test automatisé (smoke test)

Un script vérifie les scénarios F1–F10 et B1–B4 (36 assertions) via de vraies
connexions socket.io. Démarrer le serveur (par exemple sur le port 4100) puis :

```bash
cd client
SERVER_URL=http://localhost:4100 \
ANIMATOR_TOKEN=token-test-animateur \
npm run smoke
```

Sortie attendue : `TOUS LES TESTS SONT PASSÉS ✅` et code de sortie 0.


### Variables d'environnement

| Variable | Service | Défaut | Rôle |
| --- | --- | --- | --- |
| `PORT` | server | `4000` | Port HTTP / socket.io du serveur. |
| `ANIMATOR_TOKEN` | server | `token-test-animateur` | Token attendu par `animator:join`. |
| `CLIENT_ORIGIN` | server | `http://localhost:3000` | Origine(s) CORS autorisée(s), séparées par des virgules. |
| `PORT` | client | `3000` | Port du serveur de pages. |
| `PUBLIC_SERVER_URL` | client | *(vide)* | Force l'URL socket.io fournie au navigateur. |

## Notes techniques et limites

- **Aucun `any` côté serveur** : les contrats socket.io sont typés dans
  `server/src/types.ts` ; les charges utiles entrantes sont reçues en `unknown`
  puis validées à l'exécution.
- **Isolation des salles** : les résultats ne partent jamais à tout le monde
  (`io.to(room).to("animateurs")`). Les animateurs rejoignent une salle interne
  dédiée, distincte des salles de conférence.
- **Unicité des votes** : `votedSet` (`${pollId}:${pseudo}`) n'est jamais vidé au
  disconnect, ce qui garantit F10 même après une reconnexion.
- **État en mémoire uniquement** : pas de base de données, tout est perdu au
  redémarrage du serveur (comme demandé). L'application suppose une seule
  instance de serveur.
- **Trois salles fixes** : `room-1`, `room-2`, `room-3`.
- **Limites de saisie** : pseudo ≤ 20 caractères, question ≤ 240, choix ≤ 80,
  message privé ≤ 500, durée de sondage entre 1 et 3600 secondes.
- **Sécurité** : le token animateur transite en clair sur le socket ; c'est un
  token de démonstration, pas un mécanisme de production.




