/**
 * Pulse collector server.
 *
 * Polls a QNX target over SSH (or generates a synthetic one) and pushes Snapshots
 * to any connected browser over WebSocket.
 *
 * Config, all via env:
 *   PULSE_MOCK=1          run without a target, with a scripted priority inversion
 *   PULSE_TARGET_HOST=127.0.0.1  target host
 *   PULSE_TARGET_PORT=2222       target SSH port (QEMU forwards 2222 -> 22)
 *   PULSE_TARGET_USER=root       target user
 *   PULSE_TARGET_PASS=...        target password
 *   PULSE_TARGET_KEY=/path/to/id_ed25519   private key, used instead of a password
 *   PULSE_PORT=7070       WebSocket port
 *   PULSE_INTERVAL=500    poll period in ms
 *
 * Why root. `pidin` reads /proc/<pid> per process and silently skips the ones it
 * cannot open, so an unprivileged user gets a process table containing only its own
 * processes - three, on a stock mkqnximage target, out of twenty-seven. No error, no
 * warning, just a nearly empty system map. Setting --secure-procfs=no at image build
 * time is not sufficient; ordinary ownership still applies.
 *
 * Deliberately not QNX_HOST or QNX_TARGET. Those belong to the SDP: qnxsdp-env.sh
 * sets QNX_HOST to the host toolchain directory, so reading it as a hostname breaks
 * for every developer who has sourced the SDP environment - i.e. anyone compiling
 * anything. QNX_USER / QNX_PASS / QNX_KEY are still honoured as fallbacks, since the
 * SDP does not define those.
 */

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { WebSocketServer, type WebSocket } from "ws";
import { Collector } from "./collector.js";
import { MockSource, SshSource, type QnxSource } from "./source.js";
import type { ServerMessage, Snapshot } from "../shared/types.js";

const PORT = Number(process.env.PULSE_PORT ?? 7070);
const MOCK = process.env.PULSE_MOCK === "1";

function makeSource(): QnxSource {
  if (MOCK) return new MockSource();

  // Root logs in by key - mkqnximage installs the public key given to --ssh-ident
  // and sets no root password - so fall back to the usual key before a password.
  const explicitKey = process.env.PULSE_TARGET_KEY ?? process.env.QNX_KEY;
  const defaultKey = join(homedir(), ".ssh", "id_ed25519");
  const key = explicitKey ?? (existsSync(defaultKey) ? defaultKey : undefined);
  const password = process.env.PULSE_TARGET_PASS ?? process.env.QNX_PASS;

  return new SshSource({
    host: process.env.PULSE_TARGET_HOST ?? "127.0.0.1",
    port: Number(process.env.PULSE_TARGET_PORT ?? 2222),
    username: process.env.PULSE_TARGET_USER ?? process.env.QNX_USER ?? "root",
    ...(key && !password
      ? { privateKey: readFileSync(key) }
      : { password: password ?? "qnxuser" }),
  });
}

async function main() {
  const source = makeSource();
  const wss = new WebSocketServer({ port: PORT });

  // Without this the process dies on an unhandled 'error' event and prints a
  // stack trace. The overwhelmingly likely cause is a second copy of Pulse, or
  // anything else, already on the port - which deserves a sentence, not a trace.
  wss.on("error", (err: NodeJS.ErrnoException) => {
    if (err.code === "EADDRINUSE") {
      console.error(`[pulse] port ${PORT} is already in use.`);
      console.error("[pulse] another copy of Pulse is probably still running.");
      console.error(`[pulse] free it, or start with PULSE_PORT=<other> (and VITE_PULSE_WS to match).`);
    } else {
      console.error(`[pulse] websocket server error: ${err.message}`);
    }
    process.exit(1);
  });
  const clients = new Set<WebSocket>();

  let latest: Snapshot | null = null;
  let status: ServerMessage = { type: "status", connected: false, target: source.target };

  const send = (ws: WebSocket, msg: ServerMessage) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  };
  const broadcast = (msg: ServerMessage) => { for (const ws of clients) send(ws, msg); };

  wss.on("connection", (ws) => {
    clients.add(ws);
    send(ws, status);
    // Paint immediately rather than waiting for the next poll.
    if (latest) send(ws, { type: "snapshot", data: latest });
    ws.on("close", () => clients.delete(ws));
    ws.on("error", () => clients.delete(ws));
  });

  console.log(`[pulse] websocket listening on :${PORT}`);
  console.log(`[pulse] target ${source.target}${MOCK ? "  (MOCK MODE)" : ""}`);

  // Keep trying, rather than exiting when the target is not there.
  //
  // The target is a QEMU process on the same machine, and it stops: a codespace
  // suspends, someone runs 03-boot-qnx.sh --stop, QNX reboots. Exiting on the
  // first refused connection means the dashboard has to be restarted by hand
  // every time - including in the middle of a recording, which is when it is
  // least welcome. A reboot should look like a reconnect, not a crash.
  const RECONNECT_MS = 3_000;
  let reconnecting = false;
  let lastError = "";

  const tryConnect = async (): Promise<void> => {
    if (reconnecting || source.connected) return;
    reconnecting = true;
    try {
      await source.close().catch(() => {});
      await source.connect();
      lastError = "";
      status = { type: "status", connected: true, target: source.target };
      broadcast(status);
      console.log("[pulse] connected");
    } catch (e) {
      const error = e instanceof Error ? e.message : String(e);
      // Only log a change, or a dead target fills the terminal every 3 seconds.
      if (error !== lastError) {
        lastError = error;
        console.error(`[pulse] waiting for target: ${error}`);
        console.error("[pulse] start it with ./scripts/03-boot-qnx.sh --background,");
        console.error("[pulse] or run with PULSE_MOCK=1 to work without one.");
      }
      status = { type: "status", connected: false, target: source.target, error };
      broadcast(status);
    } finally {
      reconnecting = false;
    }
  };

  await tryConnect();
  const reconnectTimer = setInterval(() => { void tryConnect(); }, RECONNECT_MS);

  const collector = new Collector(source, {
    intervalMs: Number(process.env.PULSE_INTERVAL ?? 500),
    onSnapshot: (s) => { latest = s; broadcast({ type: "snapshot", data: s }); },
    onError: (e) => {
      if (e.message !== lastError) {
        lastError = e.message;
        console.error(`[pulse] poll error: ${e.message}`);
      }
      broadcast({ type: "status", connected: false, target: source.target, error: e.message });
      void tryConnect();
    },
  });
  collector.start();

  const shutdown = async () => {
    clearInterval(reconnectTimer);
    collector.stop();
    await source.close();
    wss.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void main();
