/** Polls a QNX target and emits Snapshots. */

import {
  buildAlerts, deriveEdgesFromBlocking, detectPriorityInversions,
  EdgeRateTracker, groupIntoProcesses, StateAgeTracker,
} from "../parsers/analyse.js";
import {
  parseChannels, parseConnections, parseHogs, parseSlog, parseSystemInfo, parseThreadTable,
} from "../parsers/pidin.js";
import type { Snapshot } from "../shared/types.js";
import type { QnxSource } from "./source.js";

export interface CollectorOptions {
  /** Poll period. 500ms keeps the UI live without flooding a TCG-emulated target. */
  intervalMs?: number;
  /** Cheap commands run every poll; the rest run every Nth poll. */
  slowEvery?: number;
  onSnapshot: (s: Snapshot) => void;
  onError?: (e: Error) => void;
}

export class Collector {
  private ages = new StateAgeTracker();
  private rates = new EdgeRateTracker();
  private timer: NodeJS.Timeout | null = null;
  private tick = 0;
  private running = false;

  // Cached results of the slower commands, refreshed every `slowEvery` polls.
  private cache = { system: {}, channels: [], connections: [], log: [] } as {
    system: Snapshot["system"];
    channels: ReturnType<typeof parseChannels>;
    connections: Snapshot["connections"];
    log: Snapshot["log"];
  };

  constructor(private source: QnxSource, private opts: CollectorOptions) {}

  start(): void {
    if (this.timer) return;
    const period = this.opts.intervalMs ?? 500;
    const loop = async () => {
      // Skip if the previous poll is still in flight — a slow target must not queue up.
      if (!this.running) {
        this.running = true;
        try {
          this.opts.onSnapshot(await this.collect());
        } catch (e) {
          this.opts.onError?.(e instanceof Error ? e : new Error(String(e)));
        } finally {
          this.running = false;
        }
      }
    };
    void loop();
    this.timer = setInterval(loop, period);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async collect(): Promise<Snapshot> {
    const started = Date.now();
    const slowEvery = this.opts.slowEvery ?? 6;
    const wantSlow = this.tick % slowEvery === 0;
    this.tick++;

    // The thread table and CPU figures are what change fast.
    const [threadText, hogsText] = await Promise.all([
      this.source.run("pidin"),
      // -i 2, not -n: QNX 8's hogs rejects -n ("Invalid option 'n'"), and one
      // iteration cannot difference CPU time so every field comes back N/A.
      this.source.run("hogs -i 2").catch(() => ""),
    ]);

    if (wantSlow) {
      const [infoText, chText, fdsText, slogText] = await Promise.all([
        this.source.run("pidin info").catch(() => ""),
        this.source.run("pidin ch").catch(() => ""),
        this.source.run("pidin fds").catch(() => ""),
        // slog2info. There is no sloginfo on QNX 8; that name is QNX 6 era.
        this.source.run("slog2info").catch(() => ""),
      ]);
      this.cache.system = parseSystemInfo(infoText);
      this.cache.channels = parseChannels(chText);
      this.cache.connections = parseConnections(fdsText);
      this.cache.log = parseSlog(slogText);
    }

    const threads = parseThreadTable(threadText);
    const cpu = parseHogs(hogsText);
    const now = Date.now();

    const stateAges = this.ages.update(threads, now);
    for (const t of threads) t.stateAgeMs = stateAges.get(`${t.pid}:${t.tid}`) ?? 0;

    const processes = groupIntoProcesses(threads);
    for (const p of processes) {
      const usage = cpu.get(p.pid);
      if (usage) {
        p.cpuPercent = usage.cpuPercent;
        if (usage.memBytes !== undefined) p.memBytes = usage.memBytes;
      }
      p.channels = this.cache.channels.filter((c) => c.pid === p.pid);
    }

    const edges = this.rates.update(deriveEdgesFromBlocking(threads), now);
    const inversions = detectPriorityInversions(threads, stateAges);
    const alerts = buildAlerts(threads, processes, inversions, stateAges);

    return {
      ts: now,
      system: this.cache.system,
      processes,
      connections: this.cache.connections,
      edges,
      inversions,
      alerts,
      log: this.cache.log,
      collectMs: Date.now() - started,
    };
  }
}
