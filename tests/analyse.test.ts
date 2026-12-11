import { describe, expect, it } from "vitest";
import {
  buildAlerts, deriveEdgesFromBlocking, detectPriorityInversions,
  groupIntoProcesses, shortenName, StateAgeTracker,
} from "../src/parsers/analyse.js";
import type { Thread } from "../src/shared/types.js";

const t = (
  pid: number, tid: number, name: string, priority: number,
  state: Thread["state"], blockedOnPid?: number,
): Thread => ({
  pid, tid, name, priority, policy: "ROUND_ROBIN", state,
  ...(blockedOnPid !== undefined ? { blockedOnPid } : {}),
});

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
    const ages = new Map([["100:1", 2500]]);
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
    const alerts = buildAlerts(threads, groupIntoProcesses(threads), [], new Map([["100:1", 5000]]));
    expect(alerts.map((a) => a.kind)).toContain("dead-server");
    expect(alerts[0]!.severity).toBe("critical");
  });

  it("flags long REPLY blocks but never long RECEIVE", () => {
    const threads = [
      t(100, 1, "client", 10, "REPLY", 200),
      t(200, 1, "server", 10, "RECEIVE", 1),
    ];
    const ages = new Map([["100:1", 3000], ["200:1", 900_000]]);
    const alerts = buildAlerts(threads, groupIntoProcesses(threads), [], ages);

    expect(alerts.some((a) => a.pid === 100 && a.kind === "long-block")).toBe(true);
    expect(alerts.some((a) => a.pid === 200)).toBe(false);
  });

  it("stays quiet for brief blocks", () => {
    const threads = [t(100, 1, "client", 10, "REPLY", 200), t(200, 1, "s", 10, "RECEIVE", 1)];
    const alerts = buildAlerts(threads, groupIntoProcesses(threads), [], new Map([["100:1", 50]]));
    expect(alerts).toEqual([]);
  });

  it("puts critical alerts before warnings", () => {
    const threads = [
      t(100, 1, "a", 10, "REPLY", 999),   // dead server -> critical
      t(200, 1, "b", 10, "MUTEX"),        // long block  -> warn
      t(300, 1, "c", 10, "RECEIVE", 1),
    ];
    const ages = new Map([["100:1", 2000], ["200:1", 1500]]);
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

    expect(tr.update(threads, 1000).get("100:1")).toBe(0);
    expect(tr.update(threads, 3500).get("100:1")).toBe(2500);
  });

  it("resets the clock when the state changes", () => {
    const tr = new StateAgeTracker();
    tr.update([t(100, 1, "a", 10, "REPLY", 200)], 1000);
    tr.update([t(100, 1, "a", 10, "REPLY", 200)], 5000);
    expect(tr.update([t(100, 1, "a", 10, "RUNNING")], 6000).get("100:1")).toBe(0);
  });

  it("forgets threads that have exited", () => {
    const tr = new StateAgeTracker();
    tr.update([t(100, 1, "a", 10, "REPLY", 200)], 1000);
    const ages = tr.update([t(200, 1, "b", 10, "RUNNING")], 2000);
    expect(ages.has("100:1")).toBe(false);
  });
});
