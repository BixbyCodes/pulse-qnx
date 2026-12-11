/**
 * Runs every parser over real QNX 8.0 output.
 *
 * fixtures/ was harvested by scripts/04-gate-check.sh from QNX 8.0 booted under
 * QEMU. The other test files use hand-written samples, which only ever prove the
 * parsers agree with what I expected the format to be. This file is the one that
 * can contradict me, and it did: before it existed, parseConnections returned
 * zero connections from a 261-line fds dump, parseChannels reported 113 channels
 * on a system with 14, parseHogs read the memory percentage as the CPU
 * percentage, and parseSystemInfo saw one CPU on a two-CPU box. None of those
 * threw. They all returned confident, well-formed, wrong answers.
 */

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  parseChannels, parseConnections, parseHogs, parseSlog,
  parseSystemInfo, parseThreadTable,
} from "../src/parsers/pidin.js";
import {
  deriveEdgesFromBlocking, detectPriorityInversions, groupIntoProcesses,
} from "../src/parsers/analyse.js";
import type { Thread } from "../src/shared/types.js";

const fixture = (name: string) =>
  readFileSync(new URL(`../fixtures/${name}.txt`, import.meta.url), "utf8");

const threads = parseThreadTable(fixture("procs"));

describe("fixtures: pidin (thread table)", () => {
  it("parses every thread the target reported", () => {
    // pidin info on the same target said "Processes: 21, Threads: 113".
    expect(threads).toHaveLength(113);
    expect(parseSystemInfo(fixture("sysinfo")).threadCount).toBe(threads.length);
  });

  it("parses procnto's own threads, including the interrupt ones", () => {
    const procnto = threads.filter((t) => t.pid === 1);
    expect(procnto).toHaveLength(16);
    expect(procnto.filter((t) => t.state === "INTR").length).toBeGreaterThan(0);
    // Interrupt threads sit at 254/255, above everything else on the box.
    expect(Math.max(...procnto.map((t) => t.priority))).toBe(255);
  });

  it("reads every priority and policy without falling back to UNKNOWN", () => {
    expect(threads.every((t) => Number.isInteger(t.priority))).toBe(true);
    // Exactly one thread was in state "???" on this capture; nothing else is unknown.
    expect(threads.filter((t) => t.state === "UNKNOWN")).toHaveLength(1);
  });

  it("treats the Blocked column as a chid for RECEIVE, never a pid", () => {
    const receiving = threads.filter((t) => t.state === "RECEIVE");
    expect(receiving.length).toBeGreaterThan(50);
    expect(receiving.every((t) => t.blockedOnPid === undefined)).toBe(true);
    // Channel ids on this target ran 1..10 - small ordinals, allocated per process.
    // Pids on QNX are large and sparse (1, 16387, 28676, ...), so reading these as
    // pids would have pointed almost every idle server at a process that does not
    // exist, and the handful that resolved would have resolved to the wrong one.
    const chids = [...new Set(receiving.map((t) => t.receiveChid!))].sort((a, b) => a - b);
    expect(chids[0]).toBe(1);
    expect(chids.every((c) => c >= 1 && c <= 64)).toBe(true);

    const realPids = new Set(threads.map((t) => t.pid));
    const collide = chids.filter((c) => realPids.has(c) && c !== 1);
    expect(collide).toEqual([]);
  });

  it("treats the Blocked column as a pid for REPLY", () => {
    const replying = threads.filter((t) => t.state === "REPLY");
    expect(replying.length).toBeGreaterThan(0);
    const pids = new Set(threads.map((t) => t.pid));
    for (const t of replying) {
      expect(t.blockedOnPid).toBeDefined();
      expect(pids.has(t.blockedOnPid!)).toBe(true);   // it names a process that exists
      expect(t.receiveChid).toBeUndefined();
    }
  });

  it("keeps SEM's sync address as text rather than coercing it to a number", () => {
    const sem = threads.filter((t) => t.state === "SEM");
    expect(sem.length).toBeGreaterThan(0);
    for (const t of sem) {
      expect(t.blockedOnSync).toMatch(/^[0-9a-f]+$/i);
      expect(t.blockedOnPid).toBeUndefined();
    }
  });
});

describe("fixtures: pidin ch (channels)", () => {
  const channels = parseChannels(fixture("channels"));

  it("finds channels, far fewer than there are threads", () => {
    expect(channels.length).toBeGreaterThan(0);
    expect(channels.length).toBeLessThan(threads.length / 2);
  });

  it("attributes every channel to a process that exists", () => {
    const pids = new Set(threads.map((t) => t.pid));
    expect(channels.every((c) => pids.has(c.pid))).toBe(true);
  });

  it("reads the queue depths", () => {
    const procnto = channels.find((c) => c.pid === 1 && c.chid === 1);
    expect(procnto).toBeDefined();
    expect(procnto!.receiveQ).toBeGreaterThan(0);
    expect(procnto!.flags).toMatch(/^0x[0-9a-f]+$/);
  });
});

describe("fixtures: pidin fds (connections)", () => {
  const conns = parseConnections(fixture("fds"));

  it("recovers connections from the real dump", () => {
    expect(conns.length).toBeGreaterThan(50);
  });

  it("points every connection at a process that exists", () => {
    const pids = new Set(threads.map((t) => t.pid));
    const unknown = conns.filter((c) => !pids.has(c.targetPid));
    expect(unknown).toEqual([]);
  });

  it("recognises side channels", () => {
    expect(conns.some((c) => c.sideChannel)).toBe(true);
  });

  it("keeps the resource path where pidin gives one", () => {
    expect(conns.some((c) => c.path?.startsWith("/dev/"))).toBe(true);
  });
});

describe("fixtures: pidin info", () => {
  const info = parseSystemInfo(fixture("sysinfo"));

  it("reads the whole summary", () => {
    expect(info.qnxVersion).toBe("8.0.0");
    expect(info.cpuArch).toBe("X86_64");
    expect(info.cpuCount).toBe(2);
    expect(info.processCount).toBe(21);
    expect(info.threadCount).toBe(113);
    expect(info.bootTime).toBeDefined();
  });

  it("gets free and total memory, with free below total", () => {
    expect(info.freeMemBytes).toBeGreaterThan(0);
    expect(info.totalMemBytes).toBeGreaterThan(info.freeMemBytes!);
  });
});

describe("fixtures: hogs", () => {
  const hogs = parseHogs(fixture("hogs"));

  it("maps real pids to usage", () => {
    expect(hogs.size).toBeGreaterThan(10);
    for (const [, entry] of hogs) {
      expect(entry.cpuPercent).toBeGreaterThanOrEqual(0);
      expect(entry.cpuPercent).toBeLessThanOrEqual(100);
    }
  });

  it("recovers memory figures", () => {
    const withMem = [...hogs.values()].filter((e) => (e.memBytes ?? 0) > 0);
    expect(withMem.length).toBeGreaterThan(5);
  });
});

describe("fixtures: slog2info", () => {
  const log = parseSlog(fixture("slog"), 500);

  it("structures the lines", () => {
    expect(log.length).toBe(500);
    const structured = log.filter((l) => l.source !== undefined);
    expect(structured.length).toBeGreaterThan(log.length / 2);
  });

  it("gives each structured line a source of the form name.pid", () => {
    for (const l of log.filter((x) => x.source)) {
      expect(l.source).toMatch(/^\S+\.\d+$/);
    }
  });
});

describe("fixtures: end-to-end analysis", () => {
  it("groups threads into the processes the target reported", () => {
    const procs = groupIntoProcesses(threads);
    expect(procs).toHaveLength(parseSystemInfo(fixture("sysinfo")).processCount!);
  });

  it("derives edges only from REPLY/SEND blocking", () => {
    const edges = deriveEdgesFromBlocking(threads);
    // The capture was of a near-idle system, so there should be a handful of real
    // edges - not the ~60 that reading every Blocked value as a pid would invent.
    expect(edges.length).toBeGreaterThan(0);
    expect(edges.length).toBeLessThan(10);

    // ksh is REPLY-blocked on devc-ser8250: the shell waiting on the serial driver
    // for the next keystroke. That is the one edge we can name with certainty.
    const nameOf = (pid: number) => threads.find((t) => t.pid === pid)?.name ?? "";
    const ksh = edges.find((e) => nameOf(e.fromPid).endsWith("ksh"));
    expect(ksh).toBeDefined();
    expect(nameOf(ksh!.toPid)).toContain("devc-ser8250");
  });

  it("reports no priority inversion on a healthy idle system", () => {
    expect(detectPriorityInversions(threads)).toEqual([]);
  });

  it("never emits a thread with two different blocked meanings at once", () => {
    const conflicting = threads.filter((t: Thread) =>
      [t.blockedOnPid, t.receiveChid, t.blockedOnSync].filter((v) => v !== undefined).length > 1);
    expect(conflicting).toEqual([]);
  });
});
