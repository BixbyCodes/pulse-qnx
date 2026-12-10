import { useEffect, useMemo, useRef, useState } from "react";
import { AlertBar } from "./components/AlertBar.js";
import { Header } from "./components/Header.js";
import { LogPane, PriorityTimeline } from "./components/LogPane.js";
import { SystemMap } from "./components/SystemMap.js";
import { ProcessList, ThreadDetail } from "./components/ThreadDetail.js";
import { useSnapshotFeed } from "./useSnapshot.js";

/** How many snapshots of priority history to keep. At 500ms, 120 is a minute. */
const HISTORY = 120;

interface Frame {
  ts: number;
  samples: Array<{ pid: number; tid: number; priority: number; inverted: boolean }>;
}

export default function App() {
  const feed = useSnapshotFeed();
  const [selectedPid, setSelectedPid] = useState<number | null>(null);
  const history = useRef<Frame[]>([]);
  const [, bump] = useState(0);

  // Accumulate priority history client-side; the target only reports "now".
  useEffect(() => {
    const s = feed.snapshot;
    if (!s) return;

    const inverted = new Set(s.inversions.map((i) => `${i.blockedPid}:${i.blockedTid}`));
    history.current.push({
      ts: s.ts,
      samples: s.processes.flatMap((p) =>
        p.threads.map((t) => ({
          pid: p.pid, tid: t.tid, priority: t.priority,
          inverted: inverted.has(`${p.pid}:${t.tid}`),
        })),
      ),
    });
    if (history.current.length > HISTORY) history.current.shift();
    bump((n) => n + 1);
  }, [feed.snapshot]);

  // Auto-focus the worst offender the first time something goes wrong, so the demo
  // does not need a mouse click at the critical moment.
  const firstCritical = feed.snapshot?.alerts.find((a) => a.severity === "critical")?.pid;
  useEffect(() => {
    if (selectedPid === null && firstCritical !== undefined) setSelectedPid(firstCritical);
  }, [firstCritical, selectedPid]);

  const processes = useMemo(() => feed.snapshot?.processes ?? [], [feed.snapshot]);

  return (
    <div className="h-full flex flex-col">
      <Header feed={feed} />
      <AlertBar alerts={feed.snapshot?.alerts ?? []} onSelect={setSelectedPid} />

      <main className="flex-1 min-h-0 grid gap-2 p-2
                       grid-cols-[minmax(0,1fr)_320px] grid-rows-[minmax(0,1.6fr)_minmax(0,1fr)]">
        <section className="panel row-span-1">
          <div className="panel-head">
            <span>System map</span>
            <span className="flex items-center gap-3 normal-case tracking-normal text-[10px]">
              <Legend colour="#a78bfa" label="receive" />
              <Legend colour="#fbbf24" label="reply" />
              <Legend colour="#fb923c" label="send" />
              <Legend colour="#f87171" label="mutex" />
              <Legend colour="#4ade80" label="running" />
            </span>
          </div>
          <div className="panel-body">
            <SystemMap
              snapshot={feed.snapshot}
              selectedPid={selectedPid}
              onSelect={setSelectedPid}
            />
          </div>
        </section>

        <section className="row-span-1 min-h-0">
          <ThreadDetail snapshot={feed.snapshot} pid={selectedPid} onSelect={setSelectedPid} />
        </section>

        <section className="min-h-0 grid grid-cols-[320px_minmax(0,1fr)] gap-2">
          <ProcessList
            processes={processes}
            selectedPid={selectedPid}
            onSelect={setSelectedPid}
          />
          <PriorityTimeline history={history.current} pid={selectedPid} />
        </section>

        <section className="min-h-0">
          <LogPane log={feed.snapshot?.log ?? []} />
        </section>
      </main>
    </div>
  );
}

function Legend({ colour, label }: { colour: string; label: string }) {
  return (
    <span className="flex items-center gap-1 text-text-faint">
      <span className="w-1.5 h-1.5 rounded-full" style={{ background: colour }} />
      {label}
    </span>
  );
}
