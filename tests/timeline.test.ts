import { describe, expect, it } from "vitest";
import { runLengths, stepPoints, type Sample } from "../src/client/components/LogPane.js";
import { fitToPanel, trayLayout } from "../src/client/components/SystemMap.js";
import type { ThreadState } from "../src/shared/types.js";

/**
 * The state timeline's two pure functions.
 *
 * Both exist to avoid drawing something that did not happen: runLengths must not
 * merge across a state change, and stepPoints must not slope between samples.
 * A sloped line would show a thread passing through priorities it never held.
 */

function s(state: ThreadState, priority = 10, inverted = false): Sample {
  return { pid: 1, tid: 1, priority, state, inverted };
}

describe("runLengths", () => {
  it("returns nothing for no samples", () => {
    expect(runLengths([])).toEqual([]);
  });

  it("merges a run of one state into a single segment", () => {
    const segs = runLengths([s("RECEIVE"), s("RECEIVE"), s("RECEIVE")]);
    expect(segs).toEqual([{ state: "RECEIVE", count: 3, inverted: false }]);
  });

  it("does not merge across a state change", () => {
    const segs = runLengths([s("RECEIVE"), s("REPLY"), s("REPLY"), s("RUNNING")]);
    expect(segs.map((x) => [x.state, x.count])).toEqual([
      ["RECEIVE", 1], ["REPLY", 2], ["RUNNING", 1],
    ]);
  });

  it("splits a state that is re-entered, rather than summing it", () => {
    // RECEIVE -> REPLY -> RECEIVE is three segments, not two. Summing the two
    // RECEIVE runs would claim a single wait twice as long as any that happened.
    const segs = runLengths([s("RECEIVE"), s("REPLY"), s("RECEIVE")]);
    expect(segs).toHaveLength(3);
  });

  it("marks a segment inverted if any sample in it was", () => {
    const segs = runLengths([s("REPLY"), s("REPLY", 10, true), s("REPLY")]);
    expect(segs).toEqual([{ state: "REPLY", count: 3, inverted: true }]);
  });

  it("preserves total sample count across segments", () => {
    const samples = [
      s("RUNNING"), s("READY"), s("READY"), s("RECEIVE"),
      s("RECEIVE"), s("RECEIVE"), s("MUTEX"),
    ];
    const total = runLengths(samples).reduce((n, x) => n + x.count, 0);
    expect(total).toBe(samples.length);
  });
});

/** y of the first point, which is where a single sample is plotted. */
function firstY(prios: number[]): number {
  const first = stepPoints(prios).split(" ")[0];
  if (first === undefined) throw new Error("no points");
  const y = first.split(",")[1];
  if (y === undefined) throw new Error("no y");
  return Number(y);
}

describe("stepPoints", () => {
  it("emits two points per sample, so the line steps instead of sloping", () => {
    const pts = stepPoints([10, 20]).split(" ");
    expect(pts).toHaveLength(4);
    const y = pts.map((p) => p.split(",")[1]);
    // The pair for each sample shares a y: that flat pair is the step.
    expect(y[0]).toBe(y[1]);
    expect(y[2]).toBe(y[3]);
    expect(y[1]).not.toBe(y[2]);
  });

  it("advances x by one per sample and closes the last span", () => {
    const x = stepPoints([5, 5, 5]).split(" ").map((p) => Number(p.split(",")[0]));
    expect(x).toEqual([0, 1, 1, 2, 2, 3]);
  });

  it("puts higher priority higher on screen (smaller y)", () => {
    expect(firstY([63])).toBeLessThan(firstY([10]));
    expect(firstY([10])).toBeLessThan(firstY([0]));
  });

  it("stays inside the viewBox for the whole QNX priority range", () => {
    for (const p of [0, 1, 10, 22, 63, 100, 255]) {
      expect(firstY([p])).toBeGreaterThanOrEqual(0);
      expect(firstY([p])).toBeLessThanOrEqual(100);
    }
  });

  it("clamps above 63 rather than running off the top", () => {
    // Priorities above 63 are legal but rare; they must not produce a negative y.
    expect(firstY([255])).toBe(firstY([63]));
  });

  it("returns an empty string for no samples", () => {
    expect(stepPoints([])).toBe("");
  });
});

/**
 * The system map's tray geometry. Worth testing because every failure mode here
 * is silent: nodes pinned off-screen, a tray taller than the panel, or a graph
 * area of zero height that collapses the force layout onto one line.
 */
describe("trayLayout", () => {
  const W = 800, H = 400;

  it("gives the whole panel to the graph when nothing is quiet", () => {
    expect(trayLayout(W, H, 0, 6).graphH).toBe(H);
  });

  it("uses no tray at all when nothing has an edge", () => {
    // An idle target with no blocked threads. There is no graph to protect, so
    // every process goes in the normal layout and gets the whole panel. The
    // alternative - everything in the tray - renders a healthy system as one
    // thin row of dots in a large empty box.
    const { graphH, shown } = trayLayout(W, H, 20, 0);
    expect(graphH).toBe(H);
    expect(shown).toBe(0);
  });

  it("never lets the tray take more than 45% of the panel", () => {
    // 200 quiet processes would otherwise want far more rows than there is panel.
    expect(trayLayout(W, H, 200, 4).graphH).toBeGreaterThanOrEqual(H * 0.55 - 0.001);
  });

  it("takes only the height it needs for a few quiet nodes", () => {
    const few = trayLayout(W, H, 3, 4).graphH;
    const many = trayLayout(W, H, 60, 4).graphH;
    expect(few).toBeGreaterThan(many);
  });

  it("places every quiet node inside the panel", () => {
    for (const n of [1, 3, 10, 24, 60]) {
      const { place } = trayLayout(W, H, n, 4);
      for (let i = 0; i < n; i++) {
        const { x, y } = place(i);
        expect(x).toBeGreaterThan(0);
        expect(x).toBeLessThan(W);
        expect(y).toBeGreaterThan(0);
        expect(y).toBeLessThanOrEqual(H);
      }
    }
  });

  it("places quiet nodes below the divider, never in the graph area", () => {
    const { graphH, place } = trayLayout(W, H, 24, 4);
    for (let i = 0; i < 24; i++) expect(place(i).y).toBeGreaterThan(graphH);
  });

  it("fills a row before starting the next", () => {
    const { cols, place } = trayLayout(W, H, 40, 4);
    expect(cols).toBeGreaterThan(1);
    expect(place(0).y).toBe(place(cols - 1).y);
    expect(place(cols).y).toBeGreaterThan(place(0).y);
  });

  it("centres a single partial row instead of left-aligning it", () => {
    const { place } = trayLayout(W, H, 2, 4);
    const mid = (place(0).x + place(1).x) / 2;
    expect(Math.abs(mid - W / 2)).toBeLessThan(1);
  });

  it("survives a panel too narrow for one column", () => {
    const { cols, place } = trayLayout(40, H, 5, 2);
    expect(cols).toBe(1);
    expect(Number.isFinite(place(4).x)).toBe(true);
    expect(Number.isFinite(place(4).y)).toBe(true);
  });
});

describe("trayLayout overflow", () => {
  it("shows everything when there is room", () => {
    const { shown } = trayLayout(800, 400, 24, 4);
    expect(shown).toBe(24);
  });

  it("reports a reduced count rather than placing nodes off-panel", () => {
    // A panel this small cannot hold 400 nodes at a legible size. The contract is
    // that it says so, not that it pretends.
    const { shown, place, graphH } = trayLayout(300, 200, 400, 4);
    expect(shown).toBeLessThan(400);
    for (let i = 0; i < shown; i++) {
      expect(place(i).y).toBeGreaterThan(graphH);
      expect(place(i).y).toBeLessThanOrEqual(200);
      expect(place(i).x).toBeGreaterThan(0);
      expect(place(i).x).toBeLessThan(300);
    }
  });

  it("packs tighter instead of overflowing when the height cap bites", () => {
    // 60 quiet nodes want 6 rows; 45% of 400px only allows 4. It must narrow the
    // columns, not run off the bottom.
    const { shown, cols } = trayLayout(800, 400, 60, 4);
    expect(shown).toBe(60);
    expect(cols).toBeGreaterThan(10);
  });
});

/**
 * Zoom-to-fit for the force layout.
 *
 * The first screenshot of the finished UI had four nodes huddled in the middle
 * of a 1900x700 panel. Tuning the forces cannot fix that in general: the right
 * charge for four nodes scatters forty, and the panel is a different size on
 * every screen. So the layout is fitted at render time instead, and these are
 * the properties that has to hold.
 */
describe("fitToPanel", () => {
  const W = 1900, H = 700;
  const pt = (x: number, y: number, radius = 20) => ({ x, y, radius });

  /** Where a point lands on screen once the fit is applied. */
  const at = (f: { k: number; dx: number; dy: number }, p: { x: number; y: number }) =>
    ({ x: p.x * f.k + f.dx, y: p.y * f.k + f.dy });

  it("is the identity when there is nothing to fit", () => {
    expect(fitToPanel([], W, H)).toEqual({ k: 1, dx: 0, dy: 0 });
  });

  it("centres a single node instead of dividing by a zero span", () => {
    const f = fitToPanel([pt(10, 10)], W, H);
    expect(Number.isFinite(f.k)).toBe(true);
    expect(at(f, { x: 10, y: 10 }).x).toBeCloseTo(W / 2, 5);
  });

  it("spreads a small cluster out to use the panel", () => {
    // Four nodes within 80px, as d3-force leaves them.
    const pts = [pt(400, 300), pt(460, 310), pt(420, 360), pt(470, 355)];
    const f = fitToPanel(pts, W, H);
    const screen = pts.map((p) => at(f, p));
    const spread = Math.max(...screen.map((s) => s.x)) - Math.min(...screen.map((s) => s.x));
    const before = Math.max(...pts.map((p) => p.x)) - Math.min(...pts.map((p) => p.x));
    expect(spread).toBeGreaterThan(before);
  });

  it("shrinks a sprawling layout rather than letting it overflow", () => {
    const pts = [pt(-4000, -2000), pt(5000, 3000), pt(0, 0)];
    const f = fitToPanel(pts, W, H);
    expect(f.k).toBeLessThan(1);
    for (const p of pts) {
      const s = at(f, p);
      expect(s.x).toBeGreaterThanOrEqual(0);
      expect(s.x).toBeLessThanOrEqual(W);
      expect(s.y).toBeGreaterThanOrEqual(0);
      expect(s.y).toBeLessThanOrEqual(H);
    }
  });

  it("keeps every node and its label inside the panel", () => {
    const cases = [
      [pt(0, 0), pt(100, 100)],
      [pt(0, 0), pt(0, 500)],              // a vertical column: zero x-span
      [pt(0, 0), pt(500, 0)],              // a horizontal row: zero y-span
      [pt(300, 300, 30), pt(340, 305, 30)],
    ];
    for (const pts of cases) {
      const f = fitToPanel(pts, W, H);
      for (const p of pts) {
        const s = at(f, p);
        expect(s.x - p.radius).toBeGreaterThan(0);
        expect(s.x + p.radius).toBeLessThan(W);
        expect(s.y - p.radius).toBeGreaterThan(0);
        // Labels hang below the node, so the bottom needs more room than the top.
        expect(s.y + p.radius + 30).toBeLessThanOrEqual(H);
      }
    }
  });

  it("does not magnify without limit", () => {
    // Two nodes a pixel apart must not end up in opposite corners.
    expect(fitToPanel([pt(500, 500), pt(501, 500)], W, H).k).toBeLessThanOrEqual(6);
  });

  it("lets a small graph reach the panel edges", () => {
    // The cap must not be what stops a four-node graph from filling the space:
    // that was the bug the first screenshot showed. The limiting axis should
    // end up close to full.
    const pts = [pt(400, 300), pt(520, 310), pt(420, 420), pt(530, 415)];
    const f = fitToPanel(pts, W, H);
    const ys = pts.map((p) => p.y * f.k + f.dy);
    const used = (Math.max(...ys) - Math.min(...ys)) / H;
    expect(used).toBeGreaterThan(0.6);
  });

  it("preserves aspect ratio — one scale for both axes", () => {
    // A separate kx and ky would stretch the graph and make equal gaps unequal.
    const f = fitToPanel([pt(0, 0), pt(1000, 100)], W, H);
    const a = at(f, { x: 0, y: 0 }), b = at(f, { x: 100, y: 0 });
    const c = at(f, { x: 0, y: 0 }), d = at(f, { x: 0, y: 100 });
    expect(Math.abs(b.x - a.x)).toBeCloseTo(Math.abs(d.y - c.y), 5);
  });

  it("survives a degenerate panel", () => {
    for (const [w, h] of [[0, 0], [10, 10], [-5, 100]]) {
      const f = fitToPanel([pt(0, 0), pt(10, 10)], w!, h!);
      expect(Number.isFinite(f.k)).toBe(true);
      expect(Number.isFinite(f.dx)).toBe(true);
      expect(Number.isFinite(f.dy)).toBe(true);
    }
  });
});
