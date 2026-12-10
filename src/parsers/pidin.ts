/**
 * Parsers for QNX `pidin` output.
 *
 * ⚠️ FORMAT ASSUMPTIONS. These are written from documented pidin output, not yet
 *    validated against a live target. `scripts/04-gate-check.sh` harvests real output
 *    into `fixtures/`; run `npm test` once those land and fix whatever fails.
 *    Each parser documents the shape it expects directly above it.
 *
 * Parsing strategy: never trust fixed column offsets. Tokenise on whitespace and
 * anchor on the fields whose shape is unambiguous (numeric pid/tid, the priority
 * token's digit+letter form, the all-caps STATE word). Process names can contain
 * slashes and dots but not spaces, which is what makes this tractable.
 */

import type {
  Channel, Connection, LogLine, SchedPolicy, SystemInfo, Thread, ThreadState,
} from "../shared/types.js";

/** Priority tokens look like "10r", "0f", "21o", or sometimes bare "15". */
const PRIO_RE = /^(\d+)([a-zA-Z])?$/;

const POLICY_BY_CHAR: Record<string, SchedPolicy> = {
  f: "FIFO",
  r: "ROUND_ROBIN",
  o: "SPORADIC",
  s: "SPORADIC",
};

const KNOWN_STATES = new Set<ThreadState>([
  "RUNNING", "READY", "RECEIVE", "REPLY", "SEND", "SIGWAITINFO", "SIGSUSPEND",
  "NANOSLEEP", "MUTEX", "CONDVAR", "JOIN", "INTR", "SEM", "WAITPAGE",
  "WAITTHREAD", "WAITCTX", "STOPPED", "DEAD",
]);

export function parsePriority(token: string): { priority: number; policy: SchedPolicy } | null {
  const m = PRIO_RE.exec(token);
  if (!m) return null;
  const priority = Number(m[1]);
  if (!Number.isFinite(priority)) return null;
  const policy = m[2] ? (POLICY_BY_CHAR[m[2].toLowerCase()] ?? "OTHER") : "OTHER";
  return { priority, policy };
}

export function normaliseState(raw: string): ThreadState {
  // pidin sometimes decorates states, e.g. "REPLY-blocked" or "Receive".
  const base = raw.toUpperCase().replace(/-BLOCKED$/, "").trim();
  return KNOWN_STATES.has(base as ThreadState) ? (base as ThreadState) : "UNKNOWN";
}

/**
 * Parses the default `pidin` / `pidin sched` thread table.
 *
 * Expected shape:
 * ```
 *      pid tid name               prio STATE       Blocked
 *        1   1 roc/boot/procnto-smp  0f RUNNING
 *        1   2 roc/boot/procnto-smp 10r RECEIVE     1
 *     4101   1 proc/boot/devc-ser   10r REPLY       8203
 * ```
 * The trailing Blocked column is present only for blocked threads. For REPLY and
 * SEND states it is the server's pid, which is how we recover graph edges.
 */
export function parseThreadTable(text: string): Thread[] {
  const out: Thread[] = [];

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    // Skip the header and any banner lines.
    if (/^pid\s+tid\b/i.test(trimmed)) continue;

    const tok = trimmed.split(/\s+/);
    if (tok.length < 5) continue;

    const pid = Number(tok[0]);
    const tid = Number(tok[1]);
    if (!Number.isInteger(pid) || !Number.isInteger(tid)) continue;

    // Find the priority token: the first token at index >= 3 shaped like digits+letter.
    // Everything between the tid and it is the process name.
    let prioIdx = -1;
    for (let i = 3; i < tok.length; i++) {
      if (PRIO_RE.test(tok[i]!)) { prioIdx = i; break; }
    }
    if (prioIdx === -1) continue;

    const prio = parsePriority(tok[prioIdx]!);
    if (!prio) continue;

    const name = tok.slice(2, prioIdx).join(" ");
    const stateTok = tok[prioIdx + 1];
    if (!stateTok) continue;

    const blockedTok = tok[prioIdx + 2];
    const blockedOn = blockedTok !== undefined && /^\d+$/.test(blockedTok)
      ? Number(blockedTok)
      : undefined;

    out.push({
      pid, tid, name,
      priority: prio.priority,
      policy: prio.policy,
      state: normaliseState(stateTok),
      ...(blockedOn !== undefined ? { blockedOn } : {}),
    });
  }

  return out;
}

/**
 * Parses `pidin ch` (channel list).
 *
 * ⚠️ Shape unconfirmed. Assumed:
 * ```
 *      pid name                 chid     flags
 *     4101 devc-ser8250            1  0x00000000
 * ```
 * Tolerant: takes the first numeric token as pid and the next bare integer that
 * follows a non-numeric token as chid.
 */
export function parseChannels(text: string): Channel[] {
  const out: Channel[] = [];
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || /^pid\b/i.test(trimmed)) continue;

    const tok = trimmed.split(/\s+/);
    const pid = Number(tok[0]);
    if (!Number.isInteger(pid)) continue;

    // chid is the last standalone small integer on the line, or the token after the name.
    const nums = tok.slice(1).filter((t) => /^\d+$/.test(t)).map(Number);
    const chid = nums[0];
    if (chid === undefined) continue;

    const flags = tok.find((t) => /^0x[0-9a-f]+$/i.test(t));
    out.push({ pid, chid, ...(flags ? { flags } : {}) });
  }
  return out;
}

/**
 * Parses `pidin fds` to recover client → server connections.
 *
 * ⚠️ Shape unconfirmed and likely the weakest parser here. QNX reports a server
 *    reference in a "pid,chid" form in some views. We look for that pattern anywhere
 *    on the line and attribute it to the most recent pid header seen.
 *
 * This parser is deliberately NOT load-bearing: `deriveEdgesFromBlocking` recovers
 * real edges from the thread table alone, which we trust far more.
 */
export function parseConnections(text: string): Connection[] {
  const out: Connection[] = [];
  let currentPid: number | null = null;

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || /^pid\b/i.test(trimmed)) continue;

    // A line starting with a pid followed by a name sets the context.
    const header = /^(\d+)\s+(\S+)\s*$/.exec(trimmed);
    if (header) { currentPid = Number(header[1]); continue; }

    if (currentPid === null) continue;

    // Look for a "pid,chid" server reference, with an fd/coid at the start if present.
    const ref = /(\d+)\s*,\s*(\d+)/.exec(trimmed);
    if (!ref) continue;

    const coidTok = /^(\d+)\b/.exec(trimmed);
    out.push({
      pid: currentPid,
      coid: coidTok ? Number(coidTok[1]) : -1,
      targetPid: Number(ref[1]),
      targetChid: Number(ref[2]),
    });
  }
  return out;
}

/**
 * Parses `pidin info` for the system summary panel.
 * Shape is loose key/value prose, so we grep rather than parse strictly.
 */
export function parseSystemInfo(text: string): SystemInfo {
  const info: SystemInfo = {};

  const ver = /QNX\s+(?:Neutrino\s+)?(?:RTOS\s+)?([\d.]+)/i.exec(text);
  if (ver) info.qnxVersion = ver[1];

  const arch = /\b(x86_64|x86pc|aarch64le|aarch64|armle)\b/i.exec(text);
  if (arch) info.cpuArch = arch[1];

  const cpus = /(?:Processor|CPU)s?\s*[:=]?\s*(\d+)\b/i.exec(text)
    ?? /\b(\d+)\s+(?:CPUs|processors)\b/i.exec(text);
  if (cpus) info.cpuCount = Number(cpus[1]);

  const free = /FreeMem\s*[:=]?\s*([\d.]+)\s*([KMG])?B?/i.exec(text);
  if (free) info.freeMemBytes = scaleBytes(Number(free[1]), free[2]);

  const total = /TotalMem\s*[:=]?\s*([\d.]+)\s*([KMG])?B?/i.exec(text);
  if (total) info.totalMemBytes = scaleBytes(Number(total[1]), total[2]);

  const host = /^Hostname\s*[:=]\s*(\S+)/im.exec(text);
  if (host) info.hostname = host[1];

  return info;
}

function scaleBytes(n: number, unit?: string): number {
  switch (unit?.toUpperCase()) {
    case "K": return Math.round(n * 1024);
    case "M": return Math.round(n * 1024 ** 2);
    case "G": return Math.round(n * 1024 ** 3);
    default:  return Math.round(n);
  }
}

/**
 * Parses `hogs` output into pid → CPU percentage.
 *
 * Expected shape (hogs -n -%1):
 * ```
 *     PID      NAME  MSEC  CPU% 
 *       1   procnto    45   4%
 * ```
 */
export function parseHogs(text: string): Map<number, number> {
  const out = new Map<number, number>();
  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || /^pid\b/i.test(trimmed)) continue;

    const tok = trimmed.split(/\s+/);
    const pid = Number(tok[0]);
    if (!Number.isInteger(pid)) continue;

    // CPU% is the last token containing a percent sign, or the last numeric token.
    const pct = [...tok].reverse().find((t) => /^\d+(\.\d+)?%?$/.test(t));
    if (pct === undefined) continue;
    out.set(pid, Number(pct.replace("%", "")));
  }
  return out;
}

/** Parses `sloginfo` output into log lines, newest last. */
export function parseSlog(text: string, limit = 200): LogLine[] {
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  const out: LogLine[] = [];

  for (const line of lines) {
    if (/^(Time|Sequence|--)/i.test(line)) continue;
    // Typical: "<time> <major>.<minor> <severity> <text>"
    const m = /^(\S+)\s+(\d+)\.(\d+)\s+(\d+)\s+(.*)$/.exec(line);
    out.push(m ? { source: `${m[2]}.${m[3]}`, severity: m[4], text: m[5] ?? "" } : { text: line });
  }
  return out.slice(-limit);
}
