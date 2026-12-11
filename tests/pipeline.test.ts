/**
 * End-to-end: synthetic pidin text -> real parsers -> analysis -> detected inversion.
 * Proves the production code path works before a real target exists.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { MockSource } from "../src/server/source.js";
import { parseThreadTable } from "../src/parsers/pidin.js";
import {
  buildAlerts, deriveEdgesFromBlocking, detectPriorityInversions, groupIntoProcesses,
} from "../src/parsers/analyse.js";

/** Reads the mock as it would appear `seconds` into its scripted timeline. */
async function readAt(seconds: number, cmd = "pidin"): Promise<string> {
  const src = new MockSource();
  await src.connect();
  const real = Date.now.bind(Date);
  vi.spyOn(Date, "now").mockImplementation(() => real() + seconds * 1000);
  return src.run(cmd);
}

afterEach(() => { vi.restoreAllMocks(); });

describe("mock source timeline", () => {
  it("phase 0: healthy — every server idle in RECEIVE, no inversions", async () => {
    const threads = parseThreadTable(await readAt(1));
    expect(threads.length).toBeGreaterThan(5);
    expect(detectPriorityInversions(threads)).toEqual([]);
    expect(deriveEdgesFromBlocking(threads)).toEqual([]);
  });

  it("phase 1: busy — fs-qnx6 REPLY-blocked on io-pkt, which is not a fault", async () => {
    const threads = parseThreadTable(await readAt(10));
    const edges = deriveEdgesFromBlocking(threads);

    expect(edges).toContainEqual({ fromPid: 12300, toPid: 8203, toChid: 1 });
    // io-pkt runs at prio 21, fs-qnx6 at 15 — the server outranks the client, so fine.
    expect(detectPriorityInversions(threads)).toEqual([]);
  });

  it("phase 2: the demo punchline — prio 22 blocked on prio 4", async () => {
    const threads = parseThreadTable(await readAt(20));
    const inversions = detectPriorityInversions(threads, new Map([["24583:1", { ms: 3200, lowerBound: false }]]));

    expect(inversions).toHaveLength(1);
    expect(inversions[0]).toMatchObject({
      blockedPid: 24583,
      blockedPriority: 22,
      holderPid: 20490,
      holderPriority: 4,
      durationMs: 3200,
    });
  });

  it("phase 2 raises a critical alert naming both processes", async () => {
    const threads = parseThreadTable(await readAt(20));
    const procs = groupIntoProcesses(threads);
    const ages = new Map([["24583:1", { ms: 3200, lowerBound: false }]]);
    const alerts = buildAlerts(threads, procs, detectPriorityInversions(threads, ages), ages);

    const inv = alerts.find((a) => a.kind === "priority-inversion");
    expect(inv).toBeDefined();
    expect(inv!.severity).toBe("critical");
    expect(inv!.message).toContain("critical-ctl");
    expect(inv!.message).toContain("log-writer");
  });

  it("loops: recovers to healthy after the inversion phase", async () => {
    // 28s into a 30s cycle the system should be back to normal, so a demo left
    // running does not sit on a stale 'blocked for 1m17s' forever.
    const threads = parseThreadTable(await readAt(28));
    expect(detectPriorityInversions(threads)).toEqual([]);
    expect(deriveEdgesFromBlocking(threads)).toEqual([]);
  });

  it("loops: the second cycle reproduces the inversion", async () => {
    const threads = parseThreadTable(await readAt(50));  // 50 % 30 = 20 -> inversion
    expect(detectPriorityInversions(threads)).toHaveLength(1);
  });

  it("names processes legibly for the UI", async () => {
    const procs = groupIntoProcesses(parseThreadTable(await readAt(1)));
    const names = procs.map((p) => p.shortName);
    expect(names).toContain("procnto-smp");
    expect(names).toContain("io-pkt-v6-hc");
    expect(names).toContain("critical-ctl");
  });
});
