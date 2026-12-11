import { useEffect, useRef } from "react";
import type { LogLine, ThreadState } from "../../shared/types.js";
import { STATE_COLOUR } from "../palette.js";

export function LogPane({ log }: { log: LogLine[] }) {
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [log.length]);

  return (
    <div className="panel h-full">
      <div className="panel-head">
        <span>slog2info</span>
        <span className="text-text-dim normal-case tracking-normal">{log.length}</span>
      </div>
      <div className="panel-body px-2 py-1">
        {log.length === 0 ? (
          <p className="text-text-faint text-[11px] p-2">no log lines</p>
        ) : (
          log.map((l, i) => (
            <div key={i} className="flex gap-2 py-px leading-relaxed">
              {l.source && (
                <span className="text-text-faint text-[10px] shrink-0 tabular-nums">
                  {l.source}
                </span>
              )}
              <span
                className={`text-[11px] ${
                  Number(l.severity) >= 4 ? "text-state-reply" : "text-text-dim"
                }`}
              >
                {l.text}
              </span>
            </div>
          ))
        )}
        <div ref={end} />
      </div>
    </div>
  );
}

/** One sample of one thread, as App.tsx accumulates it. */
export interface Sample {
  pid: number;
  tid: number;
  priority: number;
  state: ThreadState;
  inverted: boolean;
}

export interface Frame {
  ts: number;
  samples: Sample[];
}

/** QNX priorities run 0-255, but almost everything lives in 0-63. */
const PRIO_SCALE = 63;

/**
 * State timeline.
 *
 * This is the one view in Pulse that `pidin` cannot produce at any verbosity,
 * because `pidin` only ever knows "now". The history is accumulated in the
 * browser, one column per snapshot.
 *
 * Two things are drawn on each thread's strip:
 *
 *   - The band colour is the thread's STATE. On QNX that is where the meaning
 *     lives: a thread sitting in RECEIVE is a healthy idle server, the same
 *     thread sitting in REPLY is waiting on somebody else, and the only way to
 *     tell a brief wait from a stall is to see how wide the band is.
 *
 *   - The white step line is PRIORITY. It is usually flat, which is the point:
 *     when it is NOT flat you are watching priority inheritance happen. Run the
 *     demo server with --inherit and its line steps from 4 up to 22 for exactly
 *     as long as each call takes, then back down. That step is the mechanism
 *     this whole project is about, and it is invisible in any snapshot.
 *
 * A red rule under the band marks samples where this thread was in an inversion.
 */
export function StateTimeline({
  history, pid, intervalMs = 500,
}: {
  history: Frame[];
  pid: number | null;
  intervalMs?: number;
}) {
  const rows = pid === null ? [] : collectRows(history, pid);

  // Measure the sampling interval from the frames rather than assuming it. The
  // collector's interval is configurable and a slow target stretches it, so the
  // only honest source for "how long is this strip" is the timestamps.
  const first = history[0]?.ts;
  const last = history.at(-1)?.ts;
  const step =
    first !== undefined && last !== undefined && history.length > 1
      ? (last - first) / (history.length - 1)
      : intervalMs;
  const span = first !== undefined && last !== undefined ? last - first : 0;

  return (
    <div className="panel h-full">
      <div className="panel-head">
        <span>State timeline</span>
        <span className="text-text-dim normal-case tracking-normal">
          {history.length > 1 ? `last ${fmtSpan(span)}` : "\u2014"}
        </span>
      </div>
      <div className="panel-body p-2">
        {pid === null ? (
          <p className="text-text-faint text-[11px] p-2">select a process</p>
        ) : rows.length === 0 ? (
          <p className="text-text-faint text-[11px] p-2">collecting…</p>
        ) : (
          <div className="space-y-2.5">
            {rows.map((row) => (
              <ThreadStrip key={row.tid} row={row} intervalMs={step} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function ThreadStrip({ row, intervalMs }: { row: Row; intervalMs: number }) {
  const last = row.samples.at(-1);
  const n = row.samples.length;

  // Priority is interesting only when it moves. Say so rather than making the
  // reader compare two numbers.
  const prios = row.samples.map((s) => s.priority);
  const lo = Math.min(...prios);
  const hi = Math.max(...prios);
  const moved = hi > lo;

  return (
    <div>
      <div className="flex items-baseline justify-between text-[10px] mb-1">
        <span className="text-text-faint">
          tid {row.tid}
          {last && (
            <span className="ml-2" style={{ color: STATE_COLOUR[last.state] }}>
              {last.state}
            </span>
          )}
        </span>
        <span className={moved ? "text-emerald-300" : "text-text-faint"}>
          {moved ? `prio ${lo}→${hi} · inheriting` : `prio ${last?.priority ?? "—"}`}
        </span>
      </div>

      <div className="relative h-7 rounded-sm overflow-hidden bg-black/30">
        {/* State bands. Adjacent identical states are merged so a long wait reads
            as one block with a label, not as 120 indistinguishable slivers. */}
        <div className="absolute inset-0 flex">
          {runLengths(row.samples).map((seg, i) => (
            <div
              key={i}
              title={`${seg.state} for ${fmtSpan(seg.count * intervalMs)}${
                seg.inverted ? " — inversion" : ""
              }`}
              className="h-full flex items-center justify-center overflow-hidden"
              style={{
                flexGrow: seg.count,
                flexBasis: 0,
                background: STATE_COLOUR[seg.state],
                opacity: 0.5,
              }}
            >
              {seg.count / n > 0.14 && (
                <span className="text-[9px] font-semibold text-black/75 tracking-wide px-1 truncate">
                  {seg.state}
                </span>
              )}
            </div>
          ))}
        </div>

        {/* Priority, as a step line over the bands. Flat is normal; a step is
            inheritance. */}
        <svg
          className="absolute inset-0 w-full h-full pointer-events-none"
          viewBox={`0 0 ${Math.max(n, 1)} 100`}
          preserveAspectRatio="none"
        >
          <polyline
            points={stepPoints(prios)}
            fill="none"
            stroke="#f8fafc"
            strokeWidth={moved ? 3 : 1.5}
            vectorEffect="non-scaling-stroke"
            opacity={moved ? 1 : 0.6}
          />
        </svg>

        {/* Inversion rule. Deliberately a separate mark rather than a colour
            change, so it cannot be confused with a state. */}
        <div className="absolute bottom-0 left-0 right-0 h-[3px] flex">
          {row.samples.map((s, i) => (
            <div
              key={i}
              style={{ flexGrow: 1, flexBasis: 0, background: s.inverted ? "#ef4444" : "transparent" }}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

interface Row { tid: number; samples: Sample[] }

function collectRows(history: Frame[], pid: number): Row[] {
  const byTid = new Map<number, Sample[]>();
  for (const frame of history) {
    for (const s of frame.samples) {
      if (s.pid !== pid) continue;
      const arr = byTid.get(s.tid);
      if (arr) arr.push(s);
      else byTid.set(s.tid, [s]);
    }
  }
  return [...byTid.entries()]
    .map(([tid, samples]) => ({ tid, samples }))
    .sort((a, b) => a.tid - b.tid);
}

interface Seg { state: ThreadState; count: number; inverted: boolean }

/** Merge runs of the same state. */
export function runLengths(samples: Sample[]): Seg[] {
  const out: Seg[] = [];
  for (const s of samples) {
    const prev = out.at(-1);
    if (prev && prev.state === s.state) {
      prev.count += 1;
      prev.inverted = prev.inverted || s.inverted;
    } else {
      out.push({ state: s.state, count: 1, inverted: s.inverted });
    }
  }
  return out;
}

/**
 * A step polyline, not a sloped one. Priority changes at an instant; sloping
 * between two samples would draw a transition that never happened.
 */
export function stepPoints(prios: number[]): string {
  const y = (p: number) => 100 - Math.min(p, PRIO_SCALE) / PRIO_SCALE * 92 - 4;
  const pts: string[] = [];
  prios.forEach((p, i) => {
    pts.push(`${i},${y(p)}`);
    pts.push(`${i + 1},${y(p)}`);
  });
  return pts.join(" ");
}

function fmtSpan(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}
