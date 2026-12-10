import { describe, expect, it } from "vitest";
import {
  normaliseState, parseChannels, parseHogs, parsePriority,
  parseSlog, parseSystemInfo, parseThreadTable,
} from "../src/parsers/pidin.js";

// Synthetic sample in documented pidin shape. Replace with real fixtures/procs.txt
// once scripts/04-gate-check.sh has run against a live target.
const PIDIN_SAMPLE = `
     pid tid name               prio STATE       Blocked
       1   1 proc/boot/procnto-smp   0f RUNNING
       1   2 proc/boot/procnto-smp  10r RECEIVE     1
    4101   1 proc/boot/devc-ser8250 10r RECEIVE     1
    8203   1 bin/io-pkt-v6-hc       21r SIGWAITINFO
    8203   2 bin/io-pkt-v6-hc       21r RECEIVE     1
   12300   1 bin/fs-qnx6            15r REPLY       8203
   12300   2 bin/fs-qnx6            15r MUTEX
   16401   1 bin/my-app              9r SEND        12300
`;

describe("parsePriority", () => {
  it("reads priority and policy from the suffix letter", () => {
    expect(parsePriority("10r")).toEqual({ priority: 10, policy: "ROUND_ROBIN" });
    expect(parsePriority("0f")).toEqual({ priority: 0, policy: "FIFO" });
    expect(parsePriority("21o")).toEqual({ priority: 21, policy: "SPORADIC" });
  });

  it("accepts a bare number", () => {
    expect(parsePriority("15")).toEqual({ priority: 15, policy: "OTHER" });
  });

  it("rejects non-priority tokens", () => {
    expect(parsePriority("RECEIVE")).toBeNull();
    expect(parsePriority("")).toBeNull();
    expect(parsePriority("bin/io-pkt")).toBeNull();
  });
});

describe("normaliseState", () => {
  it("normalises case and the -blocked suffix", () => {
    expect(normaliseState("REPLY")).toBe("REPLY");
    expect(normaliseState("reply-blocked")).toBe("REPLY");
    expect(normaliseState("Receive")).toBe("RECEIVE");
  });

  it("maps anything unrecognised to UNKNOWN rather than throwing", () => {
    expect(normaliseState("WAT")).toBe("UNKNOWN");
  });
});

describe("parseThreadTable", () => {
  const threads = parseThreadTable(PIDIN_SAMPLE);

  it("skips the header and parses every data row", () => {
    expect(threads).toHaveLength(8);
  });

  it("parses a simple running thread", () => {
    expect(threads[0]).toMatchObject({
      pid: 1, tid: 1, priority: 0, policy: "FIFO", state: "RUNNING",
    });
    expect(threads[0]!.blockedOn).toBeUndefined();
  });

  it("captures the server pid for REPLY-blocked threads", () => {
    const t = threads.find((x) => x.pid === 12300 && x.tid === 1)!;
    expect(t.state).toBe("REPLY");
    expect(t.blockedOn).toBe(8203);
    expect(t.priority).toBe(15);
  });

  it("captures SEND-blocked threads too", () => {
    const t = threads.find((x) => x.pid === 16401)!;
    expect(t.state).toBe("SEND");
    expect(t.blockedOn).toBe(12300);
  });

  it("leaves blockedOn unset when the column is absent", () => {
    const t = threads.find((x) => x.state === "SIGWAITINFO")!;
    expect(t.blockedOn).toBeUndefined();
  });

  it("keeps the full process path as the name", () => {
    expect(threads.find((x) => x.pid === 4101)!.name).toBe("proc/boot/devc-ser8250");
  });

  it("tolerates blank input and junk lines", () => {
    expect(parseThreadTable("")).toEqual([]);
    expect(parseThreadTable("\n\n  \n")).toEqual([]);
    expect(parseThreadTable("some banner text\n")).toEqual([]);
  });
});

describe("parseChannels", () => {
  it("parses pid and chid", () => {
    const out = parseChannels(`
     pid name                 chid     flags
    4101 devc-ser8250            1  0x00000000
    8203 io-pkt-v6-hc            1  0x00000000
`);
    expect(out).toEqual([
      { pid: 4101, chid: 1, flags: "0x00000000" },
      { pid: 8203, chid: 1, flags: "0x00000000" },
    ]);
  });
});

describe("parseHogs", () => {
  it("maps pid to CPU percent", () => {
    const out = parseHogs(`
     PID      NAME  MSEC   CPU%
       1   procnto    45     4%
    8203    io-pkt   120    12%
`);
    expect(out.get(1)).toBe(4);
    expect(out.get(8203)).toBe(12);
  });
});

describe("parseSystemInfo", () => {
  it("extracts version, arch and cpu count", () => {
    const info = parseSystemInfo(`
QNX Neutrino 8.0.0 on x86_64
Processors: 4
FreeMem: 2048MB  TotalMem: 4096MB
`);
    expect(info.qnxVersion).toBe("8.0.0");
    expect(info.cpuArch).toBe("x86_64");
    expect(info.cpuCount).toBe(4);
    expect(info.freeMemBytes).toBe(2048 * 1024 ** 2);
  });

  it("returns an empty object rather than throwing on junk", () => {
    expect(parseSystemInfo("nothing useful")).toEqual({});
  });
});

describe("parseSlog", () => {
  it("keeps lines and caps the buffer", () => {
    const many = Array.from({ length: 500 }, (_, i) => `line ${i}`).join("\n");
    expect(parseSlog(many, 50)).toHaveLength(50);
  });
});
