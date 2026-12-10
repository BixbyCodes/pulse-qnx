import type { Thread, ThreadState } from "../shared/types.js";

/**
 * State colours. Chosen so the two meanings a QNX developer cares about are
 * instantly separable: violet RECEIVE is a healthy idle server, amber/orange are
 * threads *waiting on someone else*, red is contention or a stall.
 */
export const STATE_COLOUR: Record<ThreadState, string> = {
  RUNNING: "#4ade80",
  READY: "#60a5fa",
  RECEIVE: "#a78bfa",
  REPLY: "#fbbf24",
  SEND: "#fb923c",
  MUTEX: "#f87171",
  SEM: "#f87171",
  CONDVAR: "#38bdf8",
  NANOSLEEP: "#64748b",
  SIGWAITINFO: "#64748b",
  SIGSUSPEND: "#64748b",
  JOIN: "#94a3b8",
  INTR: "#2dd4bf",
  WAITPAGE: "#94a3b8",
  WAITTHREAD: "#94a3b8",
  WAITCTX: "#94a3b8",
  STOPPED: "#6b7280",
  DEAD: "#4b5563",
  UNKNOWN: "#52525b",
};

/** Severity ordering so a process node can take the colour of its worst thread. */
const SEVERITY: ThreadState[] = [
  "MUTEX", "SEM", "SEND", "REPLY", "RUNNING", "READY", "CONDVAR", "INTR",
  "RECEIVE", "NANOSLEEP", "SIGWAITINFO", "SIGSUSPEND", "JOIN",
  "WAITPAGE", "WAITTHREAD", "WAITCTX", "STOPPED", "DEAD", "UNKNOWN",
];

export function worstThread(threads: Thread[]): Thread | undefined {
  return [...threads].sort(
    (a, b) => SEVERITY.indexOf(a.state) - SEVERITY.indexOf(b.state),
  )[0];
}

export function fmtDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}

export const POLICY_LABEL = {
  FIFO: "FIFO", ROUND_ROBIN: "RR", SPORADIC: "SPORADIC", OTHER: "—",
} as const;
