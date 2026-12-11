import type { Process, Snapshot } from "../../shared/types.js";
import { POLICY_LABEL, STATE_COLOUR, fmtDuration } from "../palette.js";

const LONG_BLOCK_MS = 1000;

/** Which states mean "waiting on somebody else" — the ones where duration is a smell. */
const IMPATIENT = new Set(["REPLY", "SEND", "MUTEX", "SEM"]);

export function ThreadDetail({
  snapshot, pid, onSelect,
}: {
  snapshot: Snapshot | null;
  pid: number | null;
  onSelect: (pid: number | null) => void;
}) {
  const proc = pid === null ? null : snapshot?.processes.find((p) => p.pid === pid) ?? null;

  if (!proc) {
    return (
      <div className="panel h-full">
        <div className="panel-head"><span>Thread detail</span></div>
        <div className="panel-body grid place-items-center">
          <p className="text-text-faint text-[11px] px-6 text-center">
            Select a process in the map to inspect its threads.
          </p>
        </div>
      </div>
    );
  }

  const nameOf = (p: number) =>
    snapshot?.processes.find((x) => x.pid === p)?.shortName ?? `pid ${p}`;

  return (
    <div className="panel h-full">
      <div className="panel-head">
        <span>Thread detail</span>
        <span className="text-text-dim normal-case tracking-normal">
          {proc.shortName} · pid {proc.pid}
          {proc.cpuPercent !== undefined && ` · ${proc.cpuPercent}% cpu`}
        </span>
      </div>

      <div className="panel-body p-2 space-y-1.5">
        {proc.channels.length > 0 && (
          <div className="text-[10px] text-text-faint px-1 pb-1">
            serves {proc.channels.length} channel
            {proc.channels.length > 1 ? "s" : ""}:{" "}
            {proc.channels.map((c) => `chid ${c.chid}`).join(", ")}
          </div>
        )}

        {[...proc.threads]
          .sort((a, b) => b.priority - a.priority)
          .map((t) => {
            const age = t.stateAgeMs ?? 0;
            // An age measured from our first poll is a lower bound on an unknown
            // duration, so it is shown with a ≥ and cannot mark a thread stuck.
            const approx = t.stateAgeIsLowerBound === true;
            const stuck = IMPATIENT.has(t.state) && !approx && age >= LONG_BLOCK_MS;
            const colour = STATE_COLOUR[t.state] ?? "#52525b";

            return (
              <div
                key={t.tid}
                className={`rounded border px-2.5 py-2 ${
                  stuck ? "border-red-500/40 bg-red-500/5" : "border-wire bg-ink-700/30"
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="text-text-faint text-[10px]">tid</span>
                  <span className="text-text text-[12px]">{t.tid}</span>

                  <span className="ml-auto flex items-center gap-1.5">
                    <span className="w-1.5 h-1.5 rounded-full" style={{ background: colour }} />
                    <span className="text-[11px]" style={{ color: colour }}>{t.state}</span>
                  </span>
                </div>

                <div className="flex items-center gap-3 mt-1 text-[10px] text-text-dim">
                  <span>prio <span className="text-text">{t.priority}</span></span>
                  <span>{POLICY_LABEL[t.policy]}</span>
                  {t.blockedOnPid !== undefined && IMPATIENT.has(t.state) && (
                    <button
                      onClick={() => onSelect(t.blockedOnPid!)}
                      className="text-state-reply hover:underline"
                    >
                      → waiting on {nameOf(t.blockedOnPid)}
                    </button>
                  )}
                  <span className={`ml-auto ${stuck ? "text-red-400" : "text-text-faint"}`}>
                    {approx ? "\u2265" : ""}{fmtDuration(age)}
                  </span>
                </div>

                {/* Duration bar: fills over 5s, so a stall is visible at a glance. */}
                {IMPATIENT.has(t.state) && (
                  <div className="mt-1.5 h-1 rounded bg-ink-600 overflow-hidden">
                    <div
                      className="h-full transition-[width] duration-300"
                      style={{
                        width: `${Math.min(100, (age / 5000) * 100)}%`,
                        background: stuck ? "#ef4444" : colour,
                      }}
                    />
                  </div>
                )}
              </div>
            );
          })}
      </div>
    </div>
  );
}

export function ProcessList({
  processes, selectedPid, onSelect,
}: {
  processes: Process[];
  selectedPid: number | null;
  onSelect: (pid: number | null) => void;
}) {
  return (
    <div className="panel h-full">
      <div className="panel-head">
        <span>Processes</span>
        <span className="text-text-dim normal-case tracking-normal">{processes.length}</span>
      </div>
      <div className="panel-body">
        <table className="w-full text-[11px]">
          <tbody>
            {[...processes]
              .sort((a, b) => (b.cpuPercent ?? 0) - (a.cpuPercent ?? 0) || a.pid - b.pid)
              .map((p) => (
                <tr
                  key={p.pid}
                  onClick={() => onSelect(p.pid === selectedPid ? null : p.pid)}
                  className={`cursor-pointer border-b border-ink-700/60 ${
                    p.pid === selectedPid ? "bg-ink-600" : "hover:bg-ink-700/50"
                  }`}
                >
                  <td className="px-2 py-1 text-text-faint tabular-nums w-14">{p.pid}</td>
                  <td className="px-1 py-1 text-text truncate max-w-[9rem]">{p.shortName}</td>
                  <td className="px-1 py-1 text-text-faint tabular-nums text-right w-10">
                    {p.threads.length}t
                  </td>
                  <td className="px-2 py-1 text-right tabular-nums w-12">
                    {p.cpuPercent !== undefined ? (
                      <span className={p.cpuPercent > 20 ? "text-state-reply" : "text-text-dim"}>
                        {p.cpuPercent}%
                      </span>
                    ) : (
                      <span className="text-text-faint">—</span>
                    )}
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
