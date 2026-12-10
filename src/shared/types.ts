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
   * What this thread is blocked on. For REPLY/SEND states this is the pid of the
   * server; for MUTEX/SEM it is a sync object id. Undefined when not blocked.
   */
  blockedOn?: number;
  /** ms this thread has held its current state. Computed by the collector across polls. */
  stateAgeMs?: number;
}

export interface Channel {
  pid: number;
  chid: number;
  flags?: string;
}

/** A client-side connection (coid) pointing at some server's channel. */
export interface Connection {
  pid: number;
  coid: number;
  targetPid: number;
  targetChid: number;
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
  /** Recent sloginfo lines, newest last. */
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
