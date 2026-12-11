/**
 * Parsers for QNX `pidin` output.
 *
 * VALIDATED against real output from QNX 8.0 running under QEMU, harvested by
 * `scripts/04-gate-check.sh` into `fixtures/` and asserted in `tests/fixtures.test.ts`.
 * Each parser quotes the real shape it handles directly above it. Where the real
 * format differed from the documented one, the comment says so and why it matters -
 * several of those differences were silent, producing plausible wrong answers
 * rather than errors.
 *
 * Parsing strategy: never trust fixed column offsets. Tokenise on whitespace and
 * anchor on the fields whose shape is unambiguous (numeric pid/tid, the priority
 * token's digit+letter form, the all-caps STATE word). Process names can contain
 * slashes and dots but not spaces, which is what makes this tractable.
 */

import type {
  Channel, Connection, HogsEntry, LogLine, SchedPolicy, SystemInfo, Thread, ThreadState,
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

/**
 * The states in which pidin's Blocked column holds a pid. Everything else puts
 * something quite different there - see parseThreadTable.
 */
const BLOCKED_IS_PID: ReadonlySet<ThreadState> = new Set<ThreadState>(["REPLY", "SEND"]);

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
 * The trailing Blocked column is present only for blocked threads, and what it
 * holds depends on STATE: a pid for REPLY/SEND, a channel id for RECEIVE, a sync
 * object address for MUTEX/SEM/CONDVAR. Only the REPLY/SEND case is a graph edge.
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

    const state = normaliseState(stateTok);
    const blockedTok = tok[prioIdx + 2];

    // One column, three meanings, decided by STATE. Verified against a live QNX 8.0
    // target: RECEIVE threads showed 1-6 (channel ids), the single REPLY thread
    // showed 49157 (devc-ser8250's pid), and SEM threads showed bare hex addresses
    // like 338dcd21d8. Treating all of them as pids would have invented 54 edges
    // into pids 1 through 6 on an idle system.
    let blockedOnPid: number | undefined;
    let receiveChid: number | undefined;
    let blockedOnSync: string | undefined;

    if (blockedTok !== undefined) {
      const isDecimal = /^\d+$/.test(blockedTok);
      if (isDecimal && BLOCKED_IS_PID.has(state))      blockedOnPid  = Number(blockedTok);
      else if (isDecimal && state === "RECEIVE")       receiveChid   = Number(blockedTok);
      else if (!isDecimal)                             blockedOnSync = blockedTok;
    }

    out.push({
      pid, tid, name,
      priority: prio.priority,
      policy: prio.policy,
      state,
      ...(blockedOnPid  !== undefined ? { blockedOnPid }  : {}),
      ...(receiveChid   !== undefined ? { receiveChid }   : {}),
      ...(blockedOnSync !== undefined ? { blockedOnSync } : {}),
    });
  }

  return out;
}

/**
 * Parses `pidin ch` (channel list).
 *
 * Real QNX 8.0 output. A pid/tid/name line sets the context and the channels
 * themselves are on tab-indented continuation lines beneath it:
 * ```
 *        1   1 /proc/boot/procnto-smp-instr
 * \t\t00000001: flags 0000000a PulseQ 0 SendQ 0 ReceiveQ 7 ReplyQ 1 Type -
 *    16387   1 proc/boot/slogger2
 * \t\t00000001: flags 0000004a PulseQ 0 SendQ 0 ReceiveQ 1 ReplyQ 0 Type -
 * ```
 * Most threads have no channel at all, so the continuation line is usually absent.
 * An earlier version read one channel per thread row and reported 113 channels on
 * a system that has 14.
 *
 * The queue depths are worth having: ReplyQ is the number of clients blocked
 * waiting for this channel to reply to them, right now.
 */
const CHANNEL_RE =
  /^([0-9a-f]+):\s*flags\s+([0-9a-f]+)(?:\s+PulseQ\s+(\d+))?(?:\s+SendQ\s+(\d+))?(?:\s+ReceiveQ\s+(\d+))?(?:\s+ReplyQ\s+(\d+))?/i;

export function parseChannels(text: string): Channel[] {
  const out: Channel[] = [];
  let currentPid: number | null = null;

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || /^pid\s+tid\b/i.test(trimmed)) continue;

    const ch = CHANNEL_RE.exec(trimmed);
    if (ch && currentPid !== null) {
      const num = (v: string | undefined) => (v === undefined ? undefined : Number(v));
      out.push({
        pid: currentPid,
        chid: parseInt(ch[1]!, 16),
        flags: `0x${ch[2]!}`,
        ...(num(ch[3]) !== undefined ? { pulseQ:   num(ch[3])! } : {}),
        ...(num(ch[4]) !== undefined ? { sendQ:    num(ch[4])! } : {}),
        ...(num(ch[5]) !== undefined ? { receiveQ: num(ch[5])! } : {}),
        ...(num(ch[6]) !== undefined ? { replyQ:   num(ch[6])! } : {}),
      });
      continue;
    }

    // Otherwise: a "pid tid name" line, which sets the context for what follows.
    const head = /^(\d+)\s+(\d+)\s+\S/.exec(trimmed);
    if (head) currentPid = Number(head[1]);
  }
  return out;
}

/**
 * Parses `pidin fds` to recover client → server connections.
 *
 * Real QNX 8.0 output. A pid/name line sets the context; each connection is a
 * tab-indented row whose SECOND column is the pid of the server behind that fd:
 * ```
 *   163853 system/bin/io-sock
 * \t   0       1 r-        0 /dev/null
 * \t   4       1 <procnto>:1
 * \t   1s  16387 <slogger2>:1
 * \t   2s      1 MP        0 /dev/socket/1
 * ```
 * Two row shapes. `<name>:chid` states the server's channel id outright; the
 * flags/mode/path shape does not, and chid 1 is assumed - every QNX resource
 * manager serves its main channel there.
 *
 * An "s" suffix on the fd marks a side channel. Those are real connections and
 * are kept, flagged, rather than dropped.
 *
 * This parser is deliberately NOT load-bearing for the graph. A connection proves
 * two processes *can* talk; `deriveEdgesFromBlocking` proves one is waiting on the
 * other right now. The edges come from there. These are used for reachability -
 * who could talk to whom - which is a different and weaker claim.
 */
export function parseConnections(text: string): Connection[] {
  const out: Connection[] = [];
  let currentPid: number | null = null;

  for (const rawLine of text.split("\n")) {
    if (!rawLine.trim()) continue;
    const trimmed = rawLine.trim();
    if (/^pid\s+name\b/i.test(trimmed)) continue;

    // Header rows are not indented; connection rows are.
    if (!/^[\t ]{2,}/.test(rawLine) || !/^\s*\t/.test(rawLine)) {
      const header = /^(\d+)\s+(\S+)\s*$/.exec(trimmed);
      if (header) { currentPid = Number(header[1]); continue; }
    }
    if (currentPid === null) continue;

    const row = /^(\d+)(s?)\s+(\d+)\s+(.*)$/.exec(trimmed);
    if (!row) continue;

    const rest = row[4] ?? "";
    const named = /^<([^>]*)>:(\d+)/.exec(rest);
    const path = named ? undefined : rest.split(/\s+/).pop();

    out.push({
      pid: currentPid,
      coid: Number(row[1]),
      targetPid: Number(row[3]),
      targetChid: named ? Number(named[2]) : 1,
      ...(row[2] === "s" ? { sideChannel: true } : {}),
      ...(path && path.startsWith("/") ? { path } : {}),
    });
  }
  return out;
}

/**
 * Parses `pidin info` for the system summary panel.
 *
 * Real QNX 8.0 output:
 * ```
 * CPU:X86_64 Release:8.0.0  FreeMem:861MB/1023MB BootTime:Dec 11 03:00:30 UTC 2026
 * Processes: 21, Threads: 113
 * Processor1: 394802 AMD ?86 F15M107S1 2448MHz FPU
 * Processor2: 394802 AMD ?86 F15M107S1 2448MHz FPU
 * ```
 * Note FreeMem is "free/total" in one field, and the CPU count is the number of
 * Processor<N> lines - there is no field stating it. A regex for "Processor(\d+)"
 * captures the ordinal of the first line and reports a 2-core box as 1 core.
 */
export function parseSystemInfo(text: string): SystemInfo {
  const info: SystemInfo = {};

  const ver = /\bRelease:\s*([\d.]+)/i.exec(text)
    ?? /QNX\s+(?:Neutrino\s+)?(?:RTOS\s+)?([\d.]+)/i.exec(text);
  if (ver) info.qnxVersion = ver[1];

  const arch = /\bCPU:\s*(\S+)/i.exec(text) ?? /\b(x86_64|x86pc|aarch64le|aarch64|armle)\b/i.exec(text);
  if (arch) info.cpuArch = arch[1];

  // Count the Processor<N> lines rather than reading an ordinal off one of them.
  const procLines = text.match(/^Processor\d+\s*:/gim);
  if (procLines) info.cpuCount = procLines.length;

  const mem = /FreeMem:\s*([\d.]+)\s*([KMG])?B?\s*(?:\/\s*([\d.]+)\s*([KMG])?B?)?/i.exec(text);
  if (mem) {
    info.freeMemBytes = scaleBytes(Number(mem[1]), mem[2]);
    if (mem[3]) info.totalMemBytes = scaleBytes(Number(mem[3]), mem[4]);
  }
  if (info.totalMemBytes === undefined) {
    const total = /TotalMem\s*[:=]?\s*([\d.]+)\s*([KMG])?B?/i.exec(text);
    if (total) info.totalMemBytes = scaleBytes(Number(total[1]), total[2]);
  }

  const counts = /Processes:\s*(\d+)\s*,\s*Threads:\s*(\d+)/i.exec(text);
  if (counts) {
    info.processCount = Number(counts[1]);
    info.threadCount = Number(counts[2]);
  }

  const boot = /BootTime:\s*(.+?)\s*$/im.exec(text);
  if (boot) info.bootTime = boot[1];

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
 * Parses `hogs` output into pid → CPU and memory usage.
 *
 * Real QNX 8.0 output (`hogs -i 2`):
 * ```
 *       PID           NAME  MSEC PIDS  SYS       MEMORY
 *     16387       slogger2     1   0%   0%    696k   0%
 *   1990658  /system/bin/s    12   4%   1%   1588k   0%
 * ```
 * Columns from the right: MEM%, MEMORY, SYS%, PIDS%, MSEC. PIDS is this process's
 * share of CPU and is the one we want; reading the last percent on the line gives
 * the memory share instead, which on an idle system is 0% for everything and so
 * looks plausible while being the wrong number.
 *
 * `hogs -i 1` reports every field as N/A: CPU time has to be differenced across
 * two samples. Those rows are skipped.
 */
export function parseHogs(text: string): Map<number, HogsEntry> {
  const out = new Map<number, HogsEntry>();

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || /^pid\b/i.test(trimmed)) continue;

    const tok = trimmed.split(/\s+/);
    const pid = Number(tok[0]);
    if (!Number.isInteger(pid) || tok.length < 6) continue;

    // Indexed from the right, so a NAME containing spaces cannot shift them.
    const pidsPct = tok[tok.length - 4];
    const memory  = tok[tok.length - 2];
    if (pidsPct === undefined || !/^\d+(\.\d+)?%$/.test(pidsPct)) continue;

    const memMatch = memory ? /^(\d+(?:\.\d+)?)([kKmMgG])?$/.exec(memory) : null;
    out.set(pid, {
      cpuPercent: Number(pidsPct.replace("%", "")),
      ...(memMatch ? { memBytes: scaleBytes(Number(memMatch[1]), memMatch[2]) } : {}),
    });
  }
  return out;
}

/**
 * Parses `slog2info` output into log lines, newest last.
 *
 * Real QNX 8.0 output:
 * ```
 * Dec 11 03:00:30.169   pci_server.28676   pci_log   0  INFO  [28676:1]: PCI Server v3.2 init start
 * Dec 11 03:00:30.440   devb_eide.65544    slog*     0  (devb-eide) 1.00A
 * ```
 * Fields: timestamp, buffer-set name joined to the owning pid by a dot, buffer
 * name (a trailing * marks a truncated/wrapped buffer), verbosity, then the text.
 *
 * The tool is slog2info. There is no `sloginfo` on QNX 8 - that is the QNX 6 name,
 * and asking for it gets "cannot execute - No such file or directory".
 */
const SLOG_RE =
  /^(\w{3}\s+\d+\s+[\d:.]+)\s+(\S+?)\.(\d+)\s+(\S+?)\*?\s+(\d+)\s+(.*)$/;
const SEVERITY_RE = /^(CRITICAL|ERROR|WARNING|NOTICE|INFO|DEBUG\d?|SHUTDOWN)\b/i;

export function parseSlog(text: string, limit = 200): LogLine[] {
  const out: LogLine[] = [];

  for (const line of text.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (/^(Time|Sequence|--)/i.test(trimmed)) continue;

    const m = SLOG_RE.exec(trimmed);
    if (!m) { out.push({ text: trimmed }); continue; }

    let rest = m[6] ?? "";
    let severity = m[5];                      // numeric verbosity as a fallback
    const sev = SEVERITY_RE.exec(rest);
    if (sev) {
      severity = sev[1]!.toUpperCase();
      rest = rest.slice(sev[0].length).trim();
    }

    out.push({
      source: `${m[2]}.${m[3]}`,
      severity,
      text: rest || trimmed,
    });
  }
  return out.slice(-limit);
}
