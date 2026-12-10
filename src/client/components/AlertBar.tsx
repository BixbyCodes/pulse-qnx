import type { Alert } from "../../shared/types.js";
import { fmtDuration } from "../palette.js";

/**
 * The diagnosis strip. This is the payoff of the whole tool: instead of reading a
 * thread table and inferring, you are told what is wrong and for how long.
 */
export function AlertBar({
  alerts, onSelect,
}: {
  alerts: Alert[];
  onSelect: (pid: number) => void;
}) {
  if (alerts.length === 0) {
    return (
      <div className="flex items-center gap-2 px-4 h-9 border-b border-wire bg-ink-800/60 shrink-0">
        <span className="inline-block w-1.5 h-1.5 rounded-full bg-state-running" />
        <span className="text-[11px] text-text-dim">
          No blocked threads, no priority inversions
        </span>
      </div>
    );
  }

  return (
    <div className="flex flex-wrap items-stretch gap-2 px-3 py-1.5 border-b border-wire
                    bg-ink-800/60 shrink-0">
      {alerts.slice(0, 4).map((a) => (
        <button
          key={a.id}
          onClick={() => onSelect(a.pid)}
          className={`flex items-center gap-2 px-2.5 py-1 rounded border text-left
            transition-colors hover:bg-ink-600 ${
              a.severity === "critical"
                ? "border-red-500/40 bg-red-500/10"
                : "border-amber-500/40 bg-amber-500/10"
            }`}
        >
          <span
            className={`text-[9px] uppercase tracking-wider font-semibold ${
              a.severity === "critical" ? "text-red-400" : "text-amber-400"
            }`}
          >
            {a.kind.replace(/-/g, " ")}
          </span>
          <span className="text-[11px] text-text">{a.message}</span>
          {a.sinceMs > 0 && (
            <span className="text-[10px] text-text-faint">{fmtDuration(a.sinceMs)}</span>
          )}
        </button>
      ))}
    </div>
  );
}
