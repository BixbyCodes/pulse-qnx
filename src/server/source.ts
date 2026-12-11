/**
 * A source of QNX command output. Two implementations:
 *   SshSource  — a real target over SSH
 *   MockSource — synthetic pidin text, scripted to produce a priority inversion
 *
 * Mocking at the *text* layer rather than the data layer is deliberate: the real
 * parsers stay in the path, so mock mode exercises production code and the UI can be
 * built and demoed with no QNX anywhere.
 */

export interface QnxSource {
  readonly target: string;
  connect(): Promise<void>;
  run(cmd: string): Promise<string>;
  close(): Promise<void>;
  /** False once the transport has dropped, so the server knows to reconnect. */
  readonly connected: boolean;
}

// ---------------------------------------------------------------------------
// SSH
// ---------------------------------------------------------------------------

export interface SshOptions {
  host: string;
  port: number;
  username: string;
  password?: string;
  privateKey?: Buffer;
}

export class SshSource implements QnxSource {
  readonly target: string;
  // Typed loosely to keep ssh2's types out of the shared surface.
  private client: import("ssh2").Client | null = null;

  constructor(private opts: SshOptions) {
    this.target = `${opts.username}@${opts.host}:${opts.port}`;
  }

  get connected(): boolean { return this.client !== null; }

  async connect(): Promise<void> {
    const { Client } = await import("ssh2");
    const client = new Client();

    await new Promise<void>((resolve, reject) => {
      const onError = (e: Error) => { client.removeAllListeners(); reject(e); };
      client.once("ready", () => { client.removeListener("error", onError); resolve(); });
      client.once("error", onError);
      client.connect({
        host: this.opts.host,
        port: this.opts.port,
        username: this.opts.username,
        ...(this.opts.password ? { password: this.opts.password } : {}),
        ...(this.opts.privateKey ? { privateKey: this.opts.privateKey } : {}),
        readyTimeout: 15_000,
      });
    });

    // A target that reboots, or a QEMU that is stopped, closes the transport
    // without any command failing first. Drop the handle so `connected` turns
    // false and the server can reconnect instead of retrying down a dead socket.
    const forget = () => { if (this.client === client) this.client = null; };
    client.on("close", forget);
    client.on("end", forget);
    client.on("error", forget);

    this.client = client;
  }

  run(cmd: string): Promise<string> {
    const client = this.client;
    if (!client) return Promise.reject(new Error("not connected"));

    return new Promise((resolve, reject) => {
      client.exec(cmd, (err, stream) => {
        if (err) return reject(err);
        let out = "";
        stream.on("data", (d: Buffer) => { out += d.toString(); });
        // QNX tools write some diagnostics to stderr; we only want stdout.
        stream.stderr.on("data", () => {});
        stream.on("close", () => resolve(out));
        stream.on("error", reject);
      });
    });
  }

  async close(): Promise<void> {
    const client = this.client;
    this.client = null;
    client?.removeAllListeners();
    client?.end();
  }
}

// ---------------------------------------------------------------------------
// Mock
// ---------------------------------------------------------------------------

/**
 * Synthetic QNX system that evolves over time.
 *
 * Timeline, from the moment the source connects:
 *   0–8s    healthy system, servers idle in RECEIVE
 *   8–14s   fs-qnx6 starts REPLY-blocking on io-pkt — a normal busy system
 *   14s+    critical-ctl (prio 22) blocks on log-writer (prio 4)
 *           -> priority inheritance visibly not applied -> inversion detected
 *
 * That last phase is the demo's punchline, and it means the 90-second video can be
 * recorded without a working target.
 */
export class MockSource implements QnxSource {
  readonly target = "mock://synthetic-qnx";
  private t0 = Date.now();

  private open = false;
  get connected(): boolean { return this.open; }
  async connect(): Promise<void> { this.t0 = Date.now(); this.open = true; }
  async close(): Promise<void> { this.open = false; }

  /**
   * The timeline loops every 30s: healthy (0-8) -> busy (8-14) -> inversion (14-26)
   * -> recovered (26-30) -> repeat. Looping matters for the demo: block durations reset
   * instead of climbing to "1m17s", and you can re-record the video without restarting.
   */
  private get phase(): number {
    const s = ((Date.now() - this.t0) / 1000) % 30;
    if (s < 8) return 0;
    if (s < 14) return 1;
    if (s < 26) return 2;
    return 0;
  }

  async run(cmd: string): Promise<string> {
    // Small latency so the UI's "collect time" readout looks honest.
    await new Promise((r) => setTimeout(r, 25 + Math.random() * 40));

    if (cmd.startsWith("pidin info")) return this.sysinfo();
    if (cmd.startsWith("pidin ch"))   return this.channels();
    if (cmd.startsWith("pidin fds"))  return "";
    if (cmd.startsWith("pidin"))      return this.threads();
    if (cmd.startsWith("hogs"))       return this.hogs();
    // Match "slog", not "slog2info": the collector asks for slog2info (the QNX 8
    // name) and routing on the old QNX 6 "sloginfo" silently returned nothing, so
    // the demo mode's log pane was always empty. Caught by a pipeline test.
    if (cmd.startsWith("slog"))       return this.slog();
    if (cmd.startsWith("uname"))      return "QNX synthetic 8.0.0 2026/12/10 x86pc x86_64\n";
    return "";
  }

  private threads(): string {
    const rows: string[] = [
      "       1   1 proc/boot/procnto-smp   0f RUNNING",
      "       1   2 proc/boot/procnto-smp  10r RECEIVE     1",
      "    4101   1 proc/boot/devc-ser8250 10r RECEIVE     1",
      "    8203   1 bin/io-pkt-v6-hc       21r SIGWAITINFO",
      "    8203   2 bin/io-pkt-v6-hc       21r RECEIVE     1",
      "   20490   1 bin/log-writer          4r RECEIVE     1",
    ];

    rows.push(this.phase === 0
      ? "   12300   1 bin/fs-qnx6            15r RECEIVE     1"
      : "   12300   1 bin/fs-qnx6            15r REPLY       8203");

    rows.push(this.phase === 2
      // prio 22 waiting on prio 4: inheritance has failed.
      ? "   24583   1 bin/critical-ctl       22r REPLY      20490"
      : "   24583   1 bin/critical-ctl       22r RECEIVE     1");

    rows.push("   16401   1 bin/hmi-app             9r NANOSLEEP");

    return "     pid tid name               prio STATE       Blocked\n" + rows.join("\n") + "\n";
  }

  private channels(): string {
    return [
      "     pid name                 chid     flags",
      "    4101 devc-ser8250            1  0x00000000",
      "    8203 io-pkt-v6-hc            1  0x00000000",
      "   12300 fs-qnx6                 1  0x00000000",
      "   20490 log-writer              1  0x00000000",
    ].join("\n") + "\n";
  }

  private sysinfo(): string {
    const up = Math.floor((Date.now() - this.t0) / 1000);
    return [
      "QNX Neutrino 8.0.0 on x86_64",
      "Processors: 4",
      "FreeMem: 2048MB  TotalMem: 4096MB",
      `Uptime: ${up}s`,
    ].join("\n") + "\n";
  }

  private hogs(): string {
    const jitter = () => Math.max(1, Math.round(Math.random() * 9));
    return [
      "     PID      NAME  MSEC   CPU%",
      `       1   procnto    45     ${jitter()}%`,
      `    8203    io-pkt   120    ${10 + jitter()}%`,
      `   12300   fs-qnx6    60     ${jitter()}%`,
      `   20490 log-writer   20     ${jitter()}%`,
    ].join("\n") + "\n";
  }

  private slog(): string {
    const base = [
      "Dec 10 20:14:02   1.1   2  io-pkt: link up on en0",
      "Dec 10 20:14:03   1.2   2  fs-qnx6: mounted /dev/hd0t177",
    ];
    if (this.phase >= 1) base.push("Dec 10 20:14:11   1.3   3  fs-qnx6: slow reply from io-pkt");
    if (this.phase >= 2) base.push("Dec 10 20:14:17   1.4   4  critical-ctl: deadline missed");
    return base.join("\n") + "\n";
  }
}
