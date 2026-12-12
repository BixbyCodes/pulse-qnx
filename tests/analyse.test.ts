import { describe, expect, it } from "vitest";
import {
  buildAlerts, deriveEdgesFromBlocking, detectPriorityInversions,
  dropObserverProcesses, groupIntoProcesses, isInputWait, shortenName, StateAgeTracker,
} from "../src/parsers/analyse.js";
import type { Thread } from "../src/shared/types.js";

const t = (
  pid: number, tid: number, name: string, priority: number,
  state: Thread["state"], blockedOnPid?: number,
): Thread => ({
  pid, tid, name, priority, policy: "ROUND_ROBIN", state,
  ...(blockedOnPid !== undefined ? { blockedOnPid } : {}),
});

/**
 * A witnessed state age: Pulse saw the transition, so the duration is fact.
 * Most assertions want this, because an unwitnessed age cannot raise an alert.
 */
const age = (ms: number) => ({ ms, lowerBound: false });
/** An age measured from the first poll: a lower bound on an unknown duration. */
const ageAtAttach = (ms: number) => ({ ms, lowerBound: true });

describe("deriveEdgesFromBlocking", () => {
  it("makes an edge for each REPLY/SEND-blocked thread", () => {
    const edges = deriveEdgesFromBlocking([
      t(100, 1, "client", 10, "REPLY", 200),
      t(300, 1, "other", 10, "SEND", 200),
    ]);
    expect(edges).toHaveLength(2);
    expect(edges).toContainEqual({ fromPid: 100, toPid: 200, toChid: 1 });
  });

  it("ignores RECEIVE, which is a healthy idle server", () => {
    expect(deriveEdgesFromBlocking([t(100, 1, "srv", 10, "RECEIVE", 1)])).toEqual([]);
  });

  it("deduplicates multiple threads blocked on the same server", () => {
    const edges = deriveEdgesFromBlocking([
      t(100, 1, "c", 10, "REPLY", 200),
      t(100, 2, "c", 10, "REPLY", 200),
      t(100, 3, "c", 10, "REPLY", 200),
    ]);
    expect(edges).toHaveLength(1);
  });

  it("drops self-edges", () => {
    expect(deriveEdgesFromBlocking([t(100, 1, "c", 10, "REPLY", 100)])).toEqual([]);
  });
});

describe("detectPriorityInversions", () => {
  it("flags a high-priority client waiting on a lower-priority server", () => {
    // prio-20 client blocked on a server whose best thread is prio 5.
    // In QNX the server should have inherited 20; it did not.
    const inv = detectPriorityInversions([
      t(100, 1, "critical-app", 20, "REPLY", 200),
      t(200, 1, "slow-server", 5, "RECEIVE", 1),
    ]);
    expect(inv).toHaveLength(1);
    expect(inv[0]).toMatchObject({
      blockedPid: 100, blockedPriority: 20, holderPid: 200, holderPriority: 5,
    });
  });

  it("does not flag it when inheritance is working", () => {
    const inv = detectPriorityInversions([
      t(100, 1, "app", 20, "REPLY", 200),
      t(200, 1, "server", 20, "RECEIVE", 1),  // inherited correctly
    ]);
    expect(inv).toEqual([]);
  });

  it("uses the server's highest-priority thread, not an arbitrary one", () => {
    const inv = detectPriorityInversions([
      t(100, 1, "app", 20, "REPLY", 200),
      t(200, 1, "server", 5, "RECEIVE", 1),
      t(200, 2, "server", 25, "READY"),   // this one can serve us
    ]);
    expect(inv).toEqual([]);
  });

  it("reports how long the inversion has lasted", () => {
    const ages = new Map([["100:1", age(2500)]]);
    const inv = detectPriorityInversions([
      t(100, 1, "app", 20, "REPLY", 200),
      t(200, 1, "server", 5, "RECEIVE", 1),
    ], ages);
    expect(inv[0]!.durationMs).toBe(2500);
  });
});

describe("buildAlerts", () => {
  it("flags a thread blocked on a server that has died", () => {
    const threads = [t(100, 1, "orphan", 10, "REPLY", 999)];
    const alerts = buildAlerts(threads, groupIntoProcesses(threads), [], new Map([["100:1", age(5000)]]));
    expect(alerts.map((a) => a.kind)).toContain("dead-server");
    expect(alerts[0]!.severity).toBe("critical");
  });

  it("flags long REPLY blocks but never long RECEIVE", () => {
    const threads = [
      t(100, 1, "client", 10, "REPLY", 200),
      t(200, 1, "server", 10, "RECEIVE", 1),
    ];
    const ages = new Map([["100:1", age(3000)], ["200:1", age(900_000)]]);
    const alerts = buildAlerts(threads, groupIntoProcesses(threads), [], ages);

    expect(alerts.some((a) => a.pid === 100 && a.kind === "long-block")).toBe(true);
    expect(alerts.some((a) => a.pid === 200)).toBe(false);
  });

  it("will not report a block it did not watch begin", () => {
    // A thread already blocked at the first poll. Its age is time since Pulse
    // attached, which is a fact about Pulse, not about the thread. On the first
    // real target this rule is what silenced "io-sock tid 3 has been SEM-blocked
    // for 71.9s" - an idle worker pool - and the shell at its prompt.
    const threads = [t(100, 1, "client", 10, "REPLY", 200), t(200, 1, "s", 10, "RECEIVE", 1)];
    const alerts = buildAlerts(
      threads, groupIntoProcesses(threads), [], new Map([["100:1", ageAtAttach(90_000)]]),
    );
    expect(alerts.filter((a) => a.kind === "long-block")).toEqual([]);
  });

  it("treats a wait on a character-device driver as input, not a stall", () => {
    // ksh REPLY-blocked on devc-ser8250 is a shell waiting for a keystroke.
    const threads = [
      t(57351, 1, "proc/boot/ksh", 10, "REPLY", 49157),
      t(49157, 1, "proc/boot/devc-ser8250", 10, "RECEIVE", 1),
    ];
    const alerts = buildAlerts(
      threads, groupIntoProcesses(threads), [], new Map([["57351:1", age(90_000)]]),
    );
    expect(alerts.filter((a) => a.kind === "long-block")).toEqual([]);
  });

  it("does not treat an idle thread pool parked on a semaphore as a problem", () => {
    const threads = [t(163853, 3, "system/bin/io-sock", 21, "SEM")];
    const alerts = buildAlerts(
      threads, groupIntoProcesses(threads), [], new Map([["163853:3", age(90_000)]]),
    );
    expect(alerts).toEqual([]);
  });

  it("stays quiet for brief blocks", () => {
    const threads = [t(100, 1, "client", 10, "REPLY", 200), t(200, 1, "s", 10, "RECEIVE", 1)];
    const alerts = buildAlerts(threads, groupIntoProcesses(threads), [], new Map([["100:1", age(50)]]));
    expect(alerts).toEqual([]);
  });

  it("puts critical alerts before warnings", () => {
    const threads = [
      t(100, 1, "a", 10, "REPLY", 999),   // dead server -> critical
      t(200, 1, "b", 10, "MUTEX"),        // long block  -> warn
      t(300, 1, "c", 10, "RECEIVE", 1),
    ];
    const ages = new Map([["100:1", age(2000)], ["200:1", age(1500)]]);
    const alerts = buildAlerts(threads, groupIntoProcesses(threads), [], ages);
    expect(alerts[0]!.severity).toBe("critical");
  });
});

describe("groupIntoProcesses", () => {
  it("groups threads and sorts by pid", () => {
    const procs = groupIntoProcesses([
      t(200, 1, "bin/b", 10, "RECEIVE", 1),
      t(100, 1, "bin/a", 10, "RUNNING"),
      t(100, 2, "bin/a", 10, "READY"),
    ]);
    expect(procs.map((p) => p.pid)).toEqual([100, 200]);
    expect(procs[0]!.threads).toHaveLength(2);
  });
});

describe("shortenName", () => {
  it("keeps only the final path segment", () => {
    expect(shortenName("proc/boot/devc-ser8250")).toBe("devc-ser8250");
    expect(shortenName("procnto-smp")).toBe("procnto-smp");
  });
});

describe("StateAgeTracker", () => {
  it("reports 0 on first sight and grows while the state holds", () => {
    const tr = new StateAgeTracker();
    const threads = [t(100, 1, "a", 10, "REPLY", 200)];

    expect(tr.update(threads, 1000).get("100:1")).toEqual({ ms: 0, lowerBound: true });
    expect(tr.update(threads, 3500).get("100:1")).toEqual({ ms: 2500, lowerBound: true });
  });

  it("marks a state it found in progress as a lower bound, forever", () => {
    // We cannot know when a thread blocked before we attached, and no amount of
    // further watching turns a guess into a measurement. It stays a lower bound
    // until the thread changes state in front of us.
    const tr = new StateAgeTracker();
    const threads = [t(100, 1, "a", 10, "REPLY", 200)];
    tr.update(threads, 1000);
    expect(tr.update(threads, 600_000).get("100:1")!.lowerBound).toBe(true);
  });

  it("resets the clock when the state changes, and the age becomes exact", () => {
    const tr = new StateAgeTracker();
    tr.update([t(100, 1, "a", 10, "REPLY", 200)], 1000);
    tr.update([t(100, 1, "a", 10, "REPLY", 200)], 5000);

    // A transition we watched: from here the duration is measured, not inferred.
    expect(tr.update([t(100, 1, "a", 10, "RUNNING")], 6000).get("100:1"))
      .toEqual({ ms: 0, lowerBound: false });
    expect(tr.update([t(100, 1, "a", 10, "RUNNING")], 8000).get("100:1"))
      .toEqual({ ms: 2000, lowerBound: false });
  });

  it("forgets threads that have exited", () => {
    const tr = new StateAgeTracker();
    tr.update([t(100, 1, "a", 10, "REPLY", 200)], 1000);
    const ages = tr.update([t(200, 1, "b", 10, "RUNNING")], 2000);
    expect(ages.has("100:1")).toBe(false);
  });
});

/**
 * One fault, one alert.
 *
 * The first screenshot of the finished UI showed three alerts for what is really
 * two problems: `critical-ctl` got a PRIORITY INVERSION and a LONG BLOCK for the
 * same wait. A priority inversion is a long block, so saying both is saying the
 * same thing twice, and a three-process demo read as a system falling apart.
 */
describe("buildAlerts does not report the same wait twice", () => {
  const threads = [
    t(24583, 1, "critical-ctl", 22, "REPLY", 20490),
    t(20490, 1, "log-writer", 4, "RUNNING"),
  ];
  const processes = groupIntoProcesses(threads);
  const ages = new Map([["24583:1", age(9_000)], ["20490:1", age(9_000)]]);

  it("raises exactly one alert for an inverted thread", () => {
    const inversions = detectPriorityInversions(threads);
    expect(inversions).toHaveLength(1);

    const alerts = buildAlerts(threads, processes, inversions, ages);
    const mine = alerts.filter((a) => a.pid === 24583);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.kind).toBe("priority-inversion");
  });

  it("keeps the long block when there is no inversion to explain it", () => {
    // Same wait, but the server outranks the client: slow, not inverted.
    const slow = [
      t(24583, 1, "critical-ctl", 4, "REPLY", 20490),
      t(20490, 1, "log-writer", 22, "RUNNING"),
    ];
    const alerts = buildAlerts(
      slow, groupIntoProcesses(slow), detectPriorityInversions(slow), ages,
    );
    const mine = alerts.filter((a) => a.pid === 24583);
    expect(mine).toHaveLength(1);
    expect(mine[0]?.kind).toBe("long-block");
  });

  it("still reports a dead server even when the thread is inverted", () => {
    // The server is gone, so there is no inversion to find, and the wedge must
    // not be swallowed by the suppression rule.
    const orphan = [t(24583, 1, "critical-ctl", 22, "REPLY", 99999)];
    const alerts = buildAlerts(
      orphan, groupIntoProcesses(orphan), [], new Map([["24583:1", age(9_000)]]),
    );
    expect(alerts.map((a) => a.kind)).toContain("dead-server");
  });
});

/**
 * Pulse shells in and runs `pidin`, so `pidin` is in its own output - as a
 * different short-lived process every poll. The live target made this obvious:
 * the map grew a node that changed pid twice a second, which is the tool
 * watching itself, not a finding about the system.
 */
describe("dropObserverProcesses", () => {
  it("removes Pulse's own measurement commands", () => {
    const threads = [
      t(1, 1, "proc/boot/procnto-smp", 10, "RUNNING"),
      t(130255, 1, "proc/boot/pidin", 10, "RUNNING"),
      t(130256, 1, "usr/bin/hogs", 10, "RUNNING"),
      t(130257, 1, "usr/bin/slog2info", 10, "RUNNING"),
    ];
    expect(dropObserverProcesses(threads).map((x) => x.pid)).toEqual([1]);
  });

  it("matches on the basename, not the full path", () => {
    expect(dropObserverProcesses([t(5, 1, "some/deep/path/pidin", 10, "RUNNING")]))
      .toEqual([]);
  });

  it("does not remove a process that merely contains the name", () => {
    // "pidin-helper" is somebody else's program and must survive.
    const keep = [
      t(5, 1, "bin/pidin-helper", 10, "RUNNING"),
      t(6, 1, "bin/mypidin", 10, "RUNNING"),
    ];
    expect(dropObserverProcesses(keep)).toHaveLength(2);
  });

  it("leaves a system with no observer processes untouched", () => {
    const threads = [t(1, 1, "procnto", 10, "RUNNING"), t(2, 1, "io-sock", 10, "RECEIVE")];
    expect(dropObserverProcesses(threads)).toEqual(threads);
  });
});

describe("isInputWait", () => {
  const names: Record<number, string> = { 49157: "devc-ser8250", 741397: "pulse-server" };
  const nameOf = (pid: number) => names[pid] ?? "";

  it("is true for a shell REPLY-blocked on a character device", () => {
    expect(isInputWait({ state: "REPLY", blockedOnPid: 49157 }, nameOf)).toBe(true);
  });

  it("is false when the server is not a character device", () => {
    expect(isInputWait({ state: "REPLY", blockedOnPid: 741397 }, nameOf)).toBe(false);
  });

  it("is false for a thread that is not message-blocked", () => {
    expect(isInputWait({ state: "RECEIVE", blockedOnPid: 49157 }, nameOf)).toBe(false);
  });

  it("is false when nothing is being waited on", () => {
    expect(isInputWait({ state: "REPLY" }, nameOf)).toBe(false);
  });
});
