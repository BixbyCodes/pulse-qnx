/**
 * End-to-end: synthetic pidin text -> real parsers -> analysis -> detected inversion.
 * Proves the production code path works before a real target exists.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { Collector } from "../src/server/collector.js";
import { MockSource, type QnxSource } from "../src/server/source.js";
import type { Snapshot } from "../src/shared/types.js";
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

describe("collector resilience", () => {
  /** A source that can be made to fail and recover, like a target that reboots. */
  class FlakySource implements QnxSource {
    readonly target = "flaky";
    connected = false;
    runs = 0;
    async connect() { this.connected = true; }
    async close() { this.connected = false; }
    run(): Promise<string> {
      if (!this.connected) return Promise.reject(new Error("not connected"));
      this.runs++;
      return Promise.resolve("     pid tid name       prio STATE\n   1   1 procnto  10r RECEIVE  1\n");
    }
  }

  it("does not poll while the transport is down, and resumes when it returns", async () => {
    const src = new FlakySource();
    const errors: string[] = [];
    const snaps: number[] = [];

    const c = new Collector(src, {
      intervalMs: 10,
      onSnapshot: (s) => snaps.push(s.ts),
      onError: (e) => errors.push(e.message),
    });

    // Down before it even starts: the loop must stay quiet rather than erroring.
    c.start();
    await new Promise((r) => setTimeout(r, 60));
    expect(snaps).toHaveLength(0);
    expect(errors).toHaveLength(0);
    expect(src.runs).toBe(0);

    // Target comes up. No restart, no intervention.
    await src.connect();
    await new Promise((r) => setTimeout(r, 80));
    c.stop();

    expect(snaps.length).toBeGreaterThan(0);
    expect(errors).toHaveLength(0);
  });
});

/**
 * The mock has to answer the commands the collector actually sends.
 *
 * This exists because it didn't. The collector asks for `slog2info` — the QNX 8
 * name — while MockSource routed on `sloginfo`, the QNX 6 one. Nothing matched,
 * `run` fell through to its empty default, and the log pane in demo mode was
 * silently blank. No test failed, because every test asked the mock for `pidin`.
 *
 * Demo mode is the first thing anyone without a QNX target will run, so a hole
 * there is worse than a hole in the real path. The list below is read straight
 * off `grep '\.run("' src/server/`, so a renamed command breaks a test instead
 * of a panel.
 */
describe("mock source answers every command the collector sends", () => {
  const COMMANDS = [
    "pidin",
    "pidin info",
    "pidin ch",
    "hogs -i 2",
    "slog2info",
  ] as const;

  for (const cmd of COMMANDS) {
    it(`answers \`${cmd}\` with something`, async () => {
      const src = new MockSource();
      await src.connect();
      const out = await src.run(cmd);
      expect(out.length, `${cmd} returned nothing`).toBeGreaterThan(0);
    });
  }

  it("fills the log pane in demo mode", async () => {
    // The symptom the routing bug produced, asserted at the level the user sees.
    // The slow path runs on tick 0, so the very first snapshot carries the log.
    const src = new MockSource();
    await src.connect();

    const snapshot = await new Promise<Snapshot>((resolve, reject) => {
      const c = new Collector(src, {
        intervalMs: 10,
        onSnapshot: (snap) => { c.stop(); resolve(snap); },
        onError: (e) => { c.stop(); reject(e); },
      });
      c.start();
    });

    expect(snapshot.log.length).toBeGreaterThan(0);
    expect(snapshot.log.some((l) => l.text.trim().length > 0)).toBe(true);
  });

  it("returns empty for an unknown command rather than throwing", async () => {
    const src = new MockSource();
    await src.connect();
    await expect(src.run("ls /nope")).resolves.toBe("");
  });
});
