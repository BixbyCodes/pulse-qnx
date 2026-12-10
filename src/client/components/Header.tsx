import type { Feed } from "../useSnapshot.js";

export function Header({ feed }: { feed: Feed }) {
  const s = feed.snapshot;
  const procs = s?.processes.length ?? 0;
  const threads = s?.processes.reduce((n, p) => n + p.threads.length, 0) ?? 0;
  const mock = feed.target.startsWith("mock://");

  return (
    <header className="flex items-center gap-4 px-4 h-11 border-b border-wire bg-ink-800 shrink-0">
      <div className="flex items-baseline gap-2">
        <span className="text-[15px] font-semibold tracking-tight text-text">Pulse</span>
        <span className="text-[10px] text-text-faint">QNX 8.0 system debugger</span>
      </div>

      <div className="h-4 w-px bg-wire" />

      <div className="flex items-center gap-1.5 text-[11px]">
        <span
          className={`inline-block w-1.5 h-1.5 rounded-full ${
            feed.connected ? "bg-state-running" : "bg-state-mutex"
          }`}
        />
        <span className="text-text-dim">{feed.target}</span>
        {mock && (
          <span className="ml-1 px-1.5 py-px rounded bg-amber-500/15 text-amber-400 text-[9px] tracking-wide">
            MOCK
          </span>
        )}
      </div>

      {feed.error && (
        <span className="text-[11px] text-state-mutex truncate max-w-md">{feed.error}</span>
      )}

      <div className="ml-auto flex items-center gap-5 text-[11px] text-text-dim">
        <Stat label="proc" value={procs} />
        <Stat label="thr" value={threads} />
        {s?.system.cpuCount !== undefined && <Stat label="cpu" value={s.system.cpuCount} />}
        {s?.system.qnxVersion && <Stat label="qnx" value={s.system.qnxVersion} />}
        <Stat
          label="poll"
          value={s ? `${s.collectMs}ms` : "—"}
          warn={(s?.collectMs ?? 0) > 400}
        />
      </div>
    </header>
  );
}

function Stat({ label, value, warn }: { label: string; value: string | number; warn?: boolean }) {
  return (
    <span className="flex items-baseline gap-1">
      <span className="text-text-faint text-[9px] uppercase tracking-wider">{label}</span>
      <span className={warn ? "text-state-reply" : "text-text"}>{value}</span>
    </span>
  );
}
