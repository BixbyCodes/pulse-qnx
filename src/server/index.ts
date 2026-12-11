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
 *   PULSE_TARGET_USER=qnxuser    target user
 *   PULSE_TARGET_PASS=qnxuser    target password
 *   PULSE_TARGET_KEY=/path/to/id_ed25519   private key, used instead of a password
 *
 * Deliberately not QNX_HOST or QNX_TARGET. Those belong to the SDP: qnxsdp-env.sh
 * sets QNX_HOST to the host toolchain directory, so reading it as a hostname breaks
 * for every developer who has sourced the SDP environment - i.e. anyone compiling
 * anything. QNX_USER / QNX_PASS / QNX_KEY are still honoured as fallbacks, since the
 * SDP does not define those.
 *   PULSE_PORT=7070       WebSocket port
 *   PULSE_INTERVAL=500    poll period in ms
 */

import { readFileSync } from "node:fs";
import { WebSocketServer, type WebSocket } from "ws";
import { Collector } from "./collector.js";
import { MockSource, SshSource, type QnxSource } from "./source.js";
import type { ServerMessage, Snapshot } from "../shared/types.js";

const PORT = Number(process.env.PULSE_PORT ?? 7070);
const MOCK = process.env.PULSE_MOCK === "1";

function makeSource(): QnxSource {
  if (MOCK) return new MockSource();

  const key = process.env.PULSE_TARGET_KEY ?? process.env.QNX_KEY;
  return new SshSource({
    host: process.env.PULSE_TARGET_HOST ?? "127.0.0.1",
    port: Number(process.env.PULSE_TARGET_PORT ?? 2222),
    username: process.env.PULSE_TARGET_USER ?? process.env.QNX_USER ?? "qnxuser",
    ...(key
      ? { privateKey: readFileSync(key) }
      : { password: process.env.PULSE_TARGET_PASS ?? process.env.QNX_PASS ?? "qnxuser" }),
  });
}

async function main() {
  const source = makeSource();
  const wss = new WebSocketServer({ port: PORT });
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

  try {
    await source.connect();
    status = { type: "status", connected: true, target: source.target };
    broadcast(status);
    console.log("[pulse] connected");
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    status = { type: "status", connected: false, target: source.target, error };
    broadcast(status);
    console.error(`[pulse] connect failed: ${error}`);
    console.error("[pulse] is 03-boot-qnx.sh running? try PULSE_MOCK=1 to work without a target.");
    process.exitCode = 1;
    return;
  }

  const collector = new Collector(source, {
    intervalMs: Number(process.env.PULSE_INTERVAL ?? 500),
    onSnapshot: (s) => { latest = s; broadcast({ type: "snapshot", data: s }); },
    onError: (e) => {
      console.error(`[pulse] poll error: ${e.message}`);
      broadcast({ type: "status", connected: false, target: source.target, error: e.message });
    },
  });
  collector.start();

  const shutdown = async () => {
    collector.stop();
    await source.close();
    wss.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

void main();
