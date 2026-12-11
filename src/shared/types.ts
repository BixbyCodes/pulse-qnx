/** Domain model for a live QNX system. Shared by collector and UI. */

/**
 * QNX thread states, as reported in pidin's STATE column.
 * The message-passing states are the interesting ones:
 *  - RECEIVE: a server waiting for work. Healthy, even for hours.
 *  - REPLY:   a client that sent a message and is waiting for the reply.
 *             Healthy briefly; a long REPLY block means the server is wedged.
 *  - SEND:    blocked because the server has not yet received. Server is overloaded.
 */
export type ThreadState =
  | "RUNNING" | "READY" | "RECEIVE" | "REPLY" | "SEND"
  | "SIGWAITINFO" | "SIGSUSPEND" | "NANOSLEEP" | "MUTEX" | "CONDVAR"
  | "JOIN" | "INTR" | "SEM" | "WAITPAGE" | "WAITTHREAD" | "WAITCTX"
  | "STOPPED" | "DEAD" | "UNKNOWN";

/** Scheduling policy, from the suffix letter on pidin's prio column. */
export type SchedPolicy = "FIFO" | "ROUND_ROBIN" | "SPORADIC" | "OTHER";

export interface Thread {
  pid: number;
  tid: number;
  /** Process name/path as reported, e.g. "proc/boot/devc-ser8250". */
  name: string;
  priority: number;
  policy: SchedPolicy;
  state: ThreadState;
  /**
   * pidin prints one "Blocked" column whose meaning depends entirely on STATE, so
   * it is split into three fields here rather than one ambiguous number. Reading
   * the column as a pid regardless - the obvious mistake - turns every idle server
   * into an edge pointing at pid 1, 2 or 3, because a RECEIVE-blocked thread shows
   * its channel id there and channel ids start at 1.
   */
  /** REPLY or SEND only: pid of the server this thread is waiting on. */
  blockedOnPid?: number;
  /** RECEIVE only: the channel id being received on. A chid, never a pid. */
  receiveChid?: number;
  /** MUTEX, SEM, CONDVAR: the sync object's address, exactly as printed. */
  blockedOnSync?: string;
  /** ms this thread has held its current state. Computed by the collector across polls. */
  stateAgeMs?: number;
  /**
   * True when the thread was already in this state at the first poll, so
   * stateAgeMs is time-since-Pulse-attached: a lower bound, not the real age.
   * The UI renders these with a "≥".
   */
  stateAgeIsLowerBound?: boolean;
}

export interface Channel {
  pid: number;
  chid: number;
  flags?: string;
  /** Queue depths from `pidin ch`. ReplyQ > 0 means clients are waiting right now. */
  pulseQ?: number;
  sendQ?: number;
  receiveQ?: number;
  replyQ?: number;
}

/** A client-side connection (coid) pointing at some server's channel. */
export interface Connection {
  pid: number;
  coid: number;
  targetPid: number;
  targetChid: number;
  /** The resource behind it, when pidin names one, e.g. "/dev/slog2/stdout/". */
  path?: string;
  /** A side-channel connection: pidin suffixes the fd with "s". */
  sideChannel?: boolean;
}

export interface Process {
  pid: number;
  name: string;
  /** Last path segment, for display. */
  shortName: string;
  threads: Thread[];
  channels: Channel[];
  /** CPU percentage from `hogs`, when available. */
  cpuPercent?: number;
  memBytes?: number;
}

/** An edge of the message-passing graph: client process → server channel. */
export interface MessageEdge {
  fromPid: number;
  toPid: number;
  toChid: number;
  /** Observed message rate, derived by diffing consecutive polls. */
  msgPerSec?: number;
}

export interface SystemInfo {
  hostname?: string;
  qnxVersion?: string;
  cpuArch?: string;
  cpuCount?: number;
  uptimeSec?: number;
  freeMemBytes?: number;
  totalMemBytes?: number;
  processCount?: number;
  threadCount?: number;
  /** As printed by `pidin info`, e.g. "Dec 11 03:00:30 UTC 2026". */
  bootTime?: string;
}

/** Per-process resource usage from `hogs`. */
export interface HogsEntry {
  cpuPercent: number;
  memBytes?: number;
}

/**
 * A detected priority inversion: a high-priority thread blocked on a resource held
 * by a lower-priority one. The headline failure mode in a real-time system.
 */
export interface PriorityInversion {
  blockedPid: number;
  blockedTid: number;
  blockedPriority: number;
  holderPid: number;
  holderTid?: number;
  holderPriority: number;
  /** How long the inversion has persisted. */
  durationMs: number;
}

export interface Alert {
  id: string;
  severity: "warn" | "critical";
  kind: "long-block" | "priority-inversion" | "dead-server" | "channel-starved";
  message: string;
  pid: number;
  tid?: number;
  sinceMs: number;
}

/** One complete observation of the target system. */
export interface Snapshot {
  /** Collector wall-clock time, ms since epoch. */
  ts: number;
  system: SystemInfo;
  processes: Process[];
  connections: Connection[];
  edges: MessageEdge[];
  inversions: PriorityInversion[];
  alerts: Alert[];
  /** Recent slog2info lines, newest last. */
  log: LogLine[];
  /** Poll round-trip in ms — shown in the header so you can see the target's health. */
  collectMs: number;
}

export interface LogLine {
  ts?: number;
  severity?: string;
  source?: string;
  text: string;
}

/** Messages pushed to the browser. */
export type ServerMessage =
  | { type: "snapshot"; data: Snapshot }
  | { type: "status"; connected: boolean; target: string; error?: string };
