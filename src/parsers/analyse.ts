/**
 * Derives the message-passing graph and detects real-time pathologies.
 *
 * This is the part that makes Pulse a debugger rather than a process viewer, and the
 * part that could not be ported to Linux: it reasons about QNX channels, synchronous
 * message passing and priority inheritance.
 */

import type {
  Alert, MessageEdge, PriorityInversion, Process, Thread,
} from "../shared/types.js";

/** States in which the Blocked column names a *process* we are talking to. */
const MESSAGING_BLOCKED = new Set<Thread["state"]>(["REPLY", "SEND"]);

/** How long a block has to persist before we call it a problem. */
export const LONG_BLOCK_MS = 1_000;

/**
 * Recovers graph edges from the thread table alone.
 *
 * A thread in REPLY or SEND state records the pid of the server it is waiting on.
 * That is a confirmed in-flight message, so it is the most trustworthy edge source
 * we have — far more so than parsing `pidin fds`. Every REPLY/SEND-blocked thread
 * is a live arrow in the system diagram.
 */
export function deriveEdgesFromBlocking(threads: Thread[]): MessageEdge[] {
  const seen = new Map<string, MessageEdge>();

  for (const t of threads) {
    if (!MESSAGING_BLOCKED.has(t.state)) continue;
    if (t.blockedOnPid === undefined || t.blockedOnPid === t.pid) continue;

    const key = `${t.pid}->${t.blockedOnPid}`;
    if (!seen.has(key)) {
      seen.set(key, { fromPid: t.pid, toPid: t.blockedOnPid, toChid: 1 });
    }
  }

  return [...seen.values()];
}

/**
 * Detects priority inversions across message-passing boundaries.
 *
 * QNX normally applies **priority inheritance** on MsgSend: a server thread runs at
 * the priority of the client it is serving. So a server sitting at a *lower* priority
 * than a client currently blocked on it is a genuine red flag — it usually means the
 * channel was created with _NTO_CHF_FIXED_PRIORITY, defeating inheritance, and a
 * critical client is now waiting behind lower-priority work.
 *
 * That specific diagnosis is the kind of thing you otherwise find by reading code for
 * an afternoon.
 */
export function detectPriorityInversions(
  threads: Thread[],
  stateAges: Map<string, number> = new Map(),
): PriorityInversion[] {
  const byPid = new Map<number, Thread[]>();
  for (const t of threads) {
    const list = byPid.get(t.pid);
    if (list) list.push(t); else byPid.set(t.pid, [t]);
  }

  const out: PriorityInversion[] = [];

  for (const t of threads) {
    if (!MESSAGING_BLOCKED.has(t.state)) continue;
    if (t.blockedOnPid === undefined) continue;

    const serverThreads = byPid.get(t.blockedOnPid);
    if (!serverThreads || serverThreads.length === 0) continue;

    // The best the server can currently do for us.
    let best = serverThreads[0]!;
    for (const s of serverThreads) if (s.priority > best.priority) best = s;

    if (best.priority < t.priority) {
      out.push({
        blockedPid: t.pid,
        blockedTid: t.tid,
        blockedPriority: t.priority,
        holderPid: best.pid,
        holderTid: best.tid,
        holderPriority: best.priority,
        durationMs: stateAges.get(`${t.pid}:${t.tid}`) ?? 0,
      });
    }
  }

  return out;
}

/** Builds the alert list shown in the UI, worst first. */
export function buildAlerts(
  threads: Thread[],
  processes: Process[],
  inversions: PriorityInversion[],
  stateAges: Map<string, number>,
): Alert[] {
  const alerts: Alert[] = [];
  const livePids = new Set(processes.map((p) => p.pid));
  const nameOf = (pid: number) =>
    processes.find((p) => p.pid === pid)?.shortName ?? `pid ${pid}`;

  for (const inv of inversions) {
    alerts.push({
      id: `inv:${inv.blockedPid}:${inv.blockedTid}`,
      severity: "critical",
      kind: "priority-inversion",
      message:
        `${nameOf(inv.blockedPid)} (prio ${inv.blockedPriority}) is waiting on ` +
        `${nameOf(inv.holderPid)} running at prio ${inv.holderPriority} — ` +
        `priority inheritance is not taking effect`,
      pid: inv.blockedPid,
      tid: inv.blockedTid,
      sinceMs: inv.durationMs,
    });
  }

  for (const t of threads) {
    const age = stateAges.get(`${t.pid}:${t.tid}`) ?? 0;

    // A thread blocked on a server that no longer exists is wedged permanently.
    if (MESSAGING_BLOCKED.has(t.state) && t.blockedOnPid !== undefined && !livePids.has(t.blockedOnPid)) {
      alerts.push({
        id: `dead:${t.pid}:${t.tid}`,
        severity: "critical",
        kind: "dead-server",
        message: `${nameOf(t.pid)} is ${t.state}-blocked on pid ${t.blockedOnPid}, which is gone`,
        pid: t.pid, tid: t.tid, sinceMs: age,
      });
      continue;
    }

    // RECEIVE is a server idling, which is healthy however long it lasts.
    // REPLY/SEND/MUTEX are not.
    const impatient = MESSAGING_BLOCKED.has(t.state) || t.state === "MUTEX" || t.state === "SEM";
    if (impatient && age >= LONG_BLOCK_MS) {
      alerts.push({
        id: `block:${t.pid}:${t.tid}`,
        severity: age >= LONG_BLOCK_MS * 5 ? "critical" : "warn",
        kind: "long-block",
        message:
          `${nameOf(t.pid)} tid ${t.tid} has been ${t.state}-blocked for ` +
          `${(age / 1000).toFixed(1)}s` +
          (t.blockedOnPid !== undefined ? ` on ${nameOf(t.blockedOnPid)}` : ""),
        pid: t.pid, tid: t.tid, sinceMs: age,
      });
    }
  }

  const rank = { critical: 0, warn: 1 } as const;
  return alerts.sort((a, b) => rank[a.severity] - rank[b.severity] || b.sinceMs - a.sinceMs);
}

/** Groups a flat thread list into processes. */
export function groupIntoProcesses(threads: Thread[]): Process[] {
  const byPid = new Map<number, Process>();

  for (const t of threads) {
    let p = byPid.get(t.pid);
    if (!p) {
      p = {
        pid: t.pid,
        name: t.name,
        shortName: shortenName(t.name),
        threads: [],
        channels: [],
      };
      byPid.set(t.pid, p);
    }
    p.threads.push(t);
  }

  return [...byPid.values()].sort((a, b) => a.pid - b.pid);
}

/** "proc/boot/devc-ser8250" -> "devc-ser8250" */
export function shortenName(name: string): string {
  const seg = name.split("/").filter(Boolean).pop() ?? name;
  return seg.replace(/^-+/, "");
}

/**
 * Tracks how long each thread has held its current state, across polls.
 * Pulse's value is largely in duration: "REPLY-blocked" is normal, "REPLY-blocked
 * for 1.4 seconds" is a bug.
 */
export class StateAgeTracker {
  private since = new Map<string, { state: string; at: number }>();

  update(threads: Thread[], now = Date.now()): Map<string, number> {
    const ages = new Map<string, number>();
    const live = new Set<string>();

    for (const t of threads) {
      const key = `${t.pid}:${t.tid}`;
      live.add(key);

      const prev = this.since.get(key);
      if (!prev || prev.state !== t.state) {
        this.since.set(key, { state: t.state, at: now });
        ages.set(key, 0);
      } else {
        ages.set(key, now - prev.at);
      }
    }

    for (const key of [...this.since.keys()]) {
      if (!live.has(key)) this.since.delete(key);
    }

    return ages;
  }
}

/**
 * Estimates per-edge message rate by watching how often a client is observed
 * blocked on a given server. A sampled proxy, not a counter — labelled as such
 * in the UI, because claiming exact message counts we cannot measure would be a lie.
 */
export class EdgeRateTracker {
  private hits = new Map<string, number[]>();

  update(edges: MessageEdge[], now = Date.now(), windowMs = 5_000): MessageEdge[] {
    for (const e of edges) {
      const key = `${e.fromPid}->${e.toPid}`;
      const arr = this.hits.get(key) ?? [];
      arr.push(now);
      this.hits.set(key, arr.filter((t) => now - t <= windowMs));
    }

    return edges.map((e) => {
      const arr = this.hits.get(`${e.fromPid}->${e.toPid}`) ?? [];
      return { ...e, msgPerSec: arr.length / (windowMs / 1000) };
    });
  }
}
