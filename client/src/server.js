import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(currentDir, "..");
const publicDir = path.join(rootDir, "public");
const socketClientDir = path.join(rootDir, "node_modules", "socket.io-client", "dist");

const parsedPort = Number.parseInt(process.env.PORT ?? "3000", 10);
const PORT = Number.isNaN(parsedPort) ? 3000 : parsedPort;

// Permet de forcer l'URL publique du serveur socket.io (utile derrière un proxy).
const PUBLIC_SERVER_URL = (process.env.PUBLIC_SERVER_URL ?? "").trim();

const app = express();

/**
 * Expose la configuration côté navigateur : l'URL du serveur socket.io est
 * déduite du hostname utilisé pour ouvrir la page (port 4000 par défaut).
 */
app.get("/config.js", (req, res) => {
  let serverUrl = PUBLIC_SERVER_URL;
  if (serverUrl.length === 0) {
    const hostHeader =
      typeof req.headers.host === "string" && req.headers.host.length > 0
        ? req.headers.host
        : "localhost:3000";
    const hostname = hostHeader.split(":")[0] || "localhost";
    serverUrl = `http://${hostname}:4000`;
  }
  res
    .type("application/javascript")
    .send(`window.APP_CONFIG = ${JSON.stringify({ serverUrl })};\n`);
});

app.get("/health", (_req, res) => {
  res.json({ ok: true });
});

// Bundle navigateur de socket.io, servi localement (pas de CDN).
app.use("/vendor/socket.io", express.static(socketClientDir));

// Pages statiques : /, /participant.html, /animator.html, /styles.css...
app.use(express.static(publicDir, { extensions: ["html"] }));

app.listen(PORT, () => {
  process.stdout.write(`Client sondages en direct sur http://localhost:${PORT}\n`);
});
