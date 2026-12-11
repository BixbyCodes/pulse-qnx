import { describe, expect, it } from "vitest";
import {
  normaliseState, parseChannels, parseConnections, parseHogs, parsePriority,
  parseSlog, parseSystemInfo, parseThreadTable,
} from "../src/parsers/pidin.js";

// A small hand-made table, kept deliberately: it exercises states the live system
// happened not to be in (SEND, several REPLY targets). tests/fixtures.test.ts runs
// the same parsers over the real harvested output.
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
    expect(threads[0]!.blockedOnPid).toBeUndefined();
  });

  it("captures the server pid for REPLY-blocked threads", () => {
    const t = threads.find((x) => x.pid === 12300 && x.tid === 1)!;
    expect(t.state).toBe("REPLY");
    expect(t.blockedOnPid).toBe(8203);
    expect(t.priority).toBe(15);
  });

  it("captures SEND-blocked threads too", () => {
    const t = threads.find((x) => x.pid === 16401)!;
    expect(t.state).toBe("SEND");
    expect(t.blockedOnPid).toBe(12300);
  });

  it("leaves the blocked fields unset when the column is absent", () => {
    const t = threads.find((x) => x.state === "SIGWAITINFO")!;
    expect(t.blockedOnPid).toBeUndefined();
    expect(t.receiveChid).toBeUndefined();
    expect(t.blockedOnSync).toBeUndefined();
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
  // Real `pidin ch` output. The channels are on tab-indented continuation lines
  // under a pid/tid/name row, and most threads have none at all.
  const SAMPLE = [
    "     pid tid name                                                                 ",
    "       1   1 /proc/boot/procnto-smp-instr ",
    "\t\t00000001: flags 0000000a PulseQ 0 SendQ 0 ReceiveQ 7 ReplyQ 1 Type -",
    "       1   2 /proc/boot/procnto-smp-instr ",
    "   16387   1 proc/boot/slogger2           ",
    "\t\t00000001: flags 0000004a PulseQ 0 SendQ 0 ReceiveQ 1 ReplyQ 0 Type -",
    "   28676   1 proc/boot/pci-server         ",
    "\t\t00000001: flags 0000004a PulseQ 0 SendQ 0 ReceiveQ 3 ReplyQ 0 Type -",
    "   28676   2 proc/boot/pci-server         ",
  ].join("\n");

  it("returns one entry per channel, not one per thread row", () => {
    const out = parseChannels(SAMPLE);
    expect(out).toHaveLength(3);
    expect(out.map((c) => c.pid)).toEqual([1, 16387, 28676]);
  });

  it("decodes the hex chid and keeps the queue depths", () => {
    const [procnto] = parseChannels(SAMPLE);
    expect(procnto).toMatchObject({
      pid: 1, chid: 1, flags: "0x0000000a",
      pulseQ: 0, sendQ: 0, receiveQ: 7, replyQ: 1,
    });
  });

  it("ignores thread rows that own no channel", () => {
    // procnto tid 2 and pci-server tid 2 both appear with no channel beneath them.
    expect(parseChannels(SAMPLE).filter((c) => c.pid === 28676)).toHaveLength(1);
  });

  it("tolerates junk", () => {
    expect(parseChannels("")).toEqual([]);
    expect(parseChannels("banner\n\n")).toEqual([]);
  });
});

describe("parseConnections", () => {
  // Real `pidin fds` output: the second column is the SERVER's pid.
  const SAMPLE = [
    "     pid name                         ",
    "  163853 system/bin/io-sock           ",
    "\t   0       1 r-        0 /dev/null",
    "\t   1   16387 -w        0 /dev/slog2/stdout/",
    "\t   4       1 <procnto>:1",
    "\t   1s  16387 <slogger2>:1",
    "   57351 proc/boot/ksh                ",
    "\t   0   49157 rw        0 /dev/ser1",
  ].join("\n");

  const out = parseConnections(SAMPLE);

  it("attributes each row to the process it is listed under", () => {
    expect(out.filter((c) => c.pid === 163853)).toHaveLength(4);
    expect(out.filter((c) => c.pid === 57351)).toHaveLength(1);
  });

  it("reads the server pid from the second column", () => {
    expect(out.find((c) => c.pid === 57351)).toMatchObject({
      coid: 0, targetPid: 49157, targetChid: 1, path: "/dev/ser1",
    });
  });

  it("takes the chid from a <name>:chid row and assumes 1 otherwise", () => {
    expect(out.find((c) => c.pid === 163853 && c.coid === 4)).toMatchObject({
      targetPid: 1, targetChid: 1,
    });
    expect(out.find((c) => c.pid === 163853 && c.coid === 1 && !c.sideChannel))
      .toMatchObject({ targetPid: 16387, targetChid: 1 });
  });

  it("flags side channels rather than dropping them", () => {
    const side = out.filter((c) => c.sideChannel);
    expect(side).toHaveLength(1);
    expect(side[0]).toMatchObject({ pid: 163853, coid: 1, targetPid: 16387 });
  });

  it("tolerates junk", () => {
    expect(parseConnections("")).toEqual([]);
  });
});

describe("parseHogs", () => {
  // Real `hogs -i 2` output. Columns from the right: MEM%, MEMORY, SYS%, PIDS%, MSEC.
  const SAMPLE = [
    "      PID           NAME  MSEC PIDS  SYS       MEMORY",
    "        1  procnto-smp-i    45   4%   1%   8192k   2%",
    "     8203         io-pkt   120  12%   3%   1588k   0%",
  ].join("\n");

  it("reads PIDS as the CPU share, not the trailing memory percent", () => {
    const out = parseHogs(SAMPLE);
    expect(out.get(1)?.cpuPercent).toBe(4);
    expect(out.get(8203)?.cpuPercent).toBe(12);
  });

  it("also recovers memory in bytes", () => {
    expect(parseHogs(SAMPLE).get(1)?.memBytes).toBe(8192 * 1024);
  });

  it("skips the N/A rows that a single-iteration run produces", () => {
    const out = parseHogs([
      "      PID           NAME  MSEC PIDS  SYS       MEMORY",
      "        1  procnto-smp-i   N/A N/A N/A     N/A  N/A",
    ].join("\n"));
    expect(out.size).toBe(0);
  });
});

describe("parseSystemInfo", () => {
  // Real `pidin info` output.
  const SAMPLE = [
    "CPU:X86_64 Release:8.0.0  FreeMem:861MB/1023MB BootTime:Dec 11 03:00:30 UTC 2026",
    "Processes: 21, Threads: 113",
    "Processor1: 394802 AMD ?86 F15M107S1 2448MHz FPU ",
    "Processor2: 394802 AMD ?86 F15M107S1 2448MHz FPU ",
  ].join("\n");

  const info = parseSystemInfo(SAMPLE);

  it("reads release and arch", () => {
    expect(info.qnxVersion).toBe("8.0.0");
    expect(info.cpuArch).toBe("X86_64");
  });

  it("counts Processor lines instead of reading one line's ordinal", () => {
    // The trap: /Processor(\d+)/ matches "Processor1" and reports 1 CPU on a 2-CPU box.
    expect(info.cpuCount).toBe(2);
  });

  it("splits FreeMem's free/total pair", () => {
    expect(info.freeMemBytes).toBe(861 * 1024 ** 2);
    expect(info.totalMemBytes).toBe(1023 * 1024 ** 2);
  });

  it("reads the process and thread counts and the boot time", () => {
    expect(info.processCount).toBe(21);
    expect(info.threadCount).toBe(113);
    expect(info.bootTime).toBe("Dec 11 03:00:30 UTC 2026");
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

  it("splits real slog2info lines into source, severity and text", () => {
    const [line] = parseSlog(
      "Dec 11 03:00:30.169               pci_server.28676              pci_log      0  INFO ,1,-10,0 [28676:1]: + PCI Server v3.2 init start +",
    );
    expect(line).toMatchObject({ source: "pci_server.28676", severity: "INFO" });
    expect(line!.text).toContain("PCI Server v3.2 init start");
    expect(line!.text).not.toContain("INFO");
  });

  it("falls back to the raw line when the shape is unfamiliar", () => {
    expect(parseSlog("some unstructured banner")).toEqual([{ text: "some unstructured banner" }]);
  });
});
