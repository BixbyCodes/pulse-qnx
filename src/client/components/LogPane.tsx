import { useEffect, useRef } from "react";
import type { LogLine } from "../../shared/types.js";

export function LogPane({ log }: { log: LogLine[] }) {
  const end = useRef<HTMLDivElement>(null);

  useEffect(() => { end.current?.scrollIntoView({ block: "end" }); }, [log.length]);

  return (
    <div className="panel h-full">
      <div className="panel-head">
        <span>sloginfo</span>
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

/**
 * Priority timeline. Accumulated in the browser across snapshots, because the target
 * has no history to give us — it only ever reports "now".
 *
 * A red band marks a sample where this thread was in an inversion: a high-priority
 * thread held up by a lower-priority one. Seeing that as a stripe over time is the
 * thing you cannot get from `pidin` at all.
 */
export function PriorityTimeline({
  history, pid,
}: {
  history: Array<{ ts: number; samples: Array<{ pid: number; tid: number; priority: number; inverted: boolean }> }>;
  pid: number | null;
}) {
  const rows = pid === null ? [] : collectRows(history, pid);

  return (
    <div className="panel h-full">
      <div className="panel-head">
        <span>Priority timeline</span>
        <span className="text-text-dim normal-case tracking-normal">
          {history.length} samples
        </span>
      </div>
      <div className="panel-body p-2">
        {pid === null ? (
          <p className="text-text-faint text-[11px] p-2">select a process</p>
        ) : rows.length === 0 ? (
          <p className="text-text-faint text-[11px] p-2">collecting…</p>
        ) : (
          <div className="space-y-2">
            {rows.map((row) => (
              <div key={row.tid}>
                <div className="flex justify-between text-[10px] text-text-faint mb-1">
                  <span>tid {row.tid}</span>
                  <span>prio {row.points.at(-1)?.priority ?? "—"}</span>
                </div>
                <div className="flex items-end gap-px h-10">
                  {row.points.map((p, i) => (
                    <div
                      key={i}
                      title={`prio ${p.priority}${p.inverted ? " — inverted" : ""}`}
                      className="flex-1 min-w-[2px] rounded-sm"
                      style={{
                        height: `${Math.max(6, (p.priority / 63) * 100)}%`,
                        background: p.inverted ? "#ef4444" : "#60a5fa",
                        opacity: p.inverted ? 1 : 0.55,
                      }}
                    />
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function collectRows(
  history: Array<{ samples: Array<{ pid: number; tid: number; priority: number; inverted: boolean }> }>,
  pid: number,
) {
  const byTid = new Map<number, Array<{ priority: number; inverted: boolean }>>();
  for (const frame of history) {
    for (const s of frame.samples) {
      if (s.pid !== pid) continue;
      const arr = byTid.get(s.tid) ?? [];
      arr.push({ priority: s.priority, inverted: s.inverted });
      byTid.set(s.tid, arr);
    }
  }
  return [...byTid.entries()]
    .map(([tid, points]) => ({ tid, points }))
    .sort((a, b) => a.tid - b.tid);
}
