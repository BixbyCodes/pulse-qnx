# Pulse

**A live visual debugger for QNX 8.0.** Point it at a running target and get the
message-passing graph, every thread's blocking state, and automatic detection of
priority inversions across message-passing boundaries.

Built for the [QNX Global Hackathon](https://qnx.devpost.com/) 2026 —
*Developer Tooling & Host Tools*.

---

## It runs on QNX 8.0. Here is the evidence.

Everything below came off a real QNX 8.0 target (QEMU, x86_64, SDP 8.0.0,
`qnx-setup-2.0.4`), not from a description of one.

| Evidence | Where |
|---|---|
| Real `pidin`, `hogs`, `slog2info` output from a live target — 113 threads, 21 processes | [`fixtures/`](fixtures/) |
| 23 tests that run the parsers over that real output | [`tests/fixtures.test.ts`](tests/fixtures.test.ts) |
| A C program using QNX-only kernel calls, cross-compiled with `qcc` | [`target/inversion/`](target/inversion/) |
| Scripts that install the SDP, build a target image, boot it and harvest the above | [`scripts/`](scripts/) |
| A codelab that walks you from a Mac to a booted QNX 8.0 target and a live priority inversion | [`docs/codelab/`](docs/codelab/) |

The project is also a record of being wrong about QNX in public: the parsers were
first written from documented `pidin` shapes, and when real output arrived
[four of them were wrong](#what-the-real-target-changed) — silently, returning
confident well-formed nonsense. The commit history has the details.

## Why

QNX is a microkernel RTOS. The filesystem, the network stack and the drivers are
separate user-space processes that talk by **synchronous message passing**. A QNX
system is a graph of processes exchanging messages, and the failures that matter
live in that graph: a thread REPLY-blocked on a server that died, two processes
each waiting on the other, or a priority inversion quietly starving the one task
with a deadline.

The tool for this today is `pidin`, which prints a table of text. You rebuild the
architecture in your head and estimate durations by running it twice.

Pulse draws the graph, measures the durations, and names the fault.

## Try it without a QNX target

```bash
npm install
npm run mock
```

Open http://localhost:5173. Mock mode synthesises a QNX system that is healthy,
gets busy, develops a priority inversion, and recovers, on a 30-second loop. The
mocking happens at the **text** layer — it generates `pidin` output — so the real
parsers and the real analysis run against it.

## Run it against a real target

```bash
./scripts/03-boot-qnx.sh --background    # QNX 8.0 under QEMU, SSH on :2222
PULSE_TARGET_USER=root npm run dev
```

| Env | Default | |
|---|---|---|
| `PULSE_MOCK` | — | `1` to run with no target |
| `PULSE_TARGET_HOST` | `127.0.0.1` | target host |
| `PULSE_TARGET_PORT` | `2222` | QEMU forwards 2222 → 22 |
| `PULSE_TARGET_USER` | `root` | see below — a normal user sees three processes |
| `PULSE_TARGET_KEY` | `~/.ssh/id_ed25519` | root logs in by key; `PULSE_TARGET_PASS` overrides |
| `PULSE_PORT` | `7070` | WebSocket port |
| `PULSE_INTERVAL` | `500` | poll period, ms |

Not `QNX_HOST`: the SDP's own `qnxsdp-env.sh` exports that name for the host
toolchain directory, so reading it as a hostname breaks for anyone who can run
`qcc`.

**Root is required, and it is not a shortcut.** `pidin` opens `/proc/<pid>` per
process and silently skips the ones it cannot read. As an unprivileged user it
returned 3 processes out of 27 — its own sshd session, its shell, and itself —
with no error. Building the image with `--secure-procfs=no` does not change it;
ordinary ownership still applies.

## See it catch something real

`target/inversion/` is a C program, cross-compiled with `qcc`, that causes a
genuine priority inversion on the target:

```bash
./scripts/05-build-demo.sh     # qcc → three binaries → scp to the target
./scripts/06-run-demo.sh       # start them
./scripts/06-run-demo.sh --inherit   # the control case
```

Three processes: a **priority-4 server** whose channel is created with
`_NTO_CHF_FIXED_PRIORITY`, a **priority-22 client** that `MsgSend`s to it, and a
**priority-8 hog** on every core. QNX normally raises a server thread to its
client's priority for the duration of a message; that flag switches it off. So the
highest-priority thread on the system ends up waiting on the lowest, behind a hog:

```
  708629   1 ./pulse-server     4r READY           ← wants the CPU, cannot have it
  790550   3 ./pulse-hog        8r RUNNING         ← has it
  872471   1 ./pulse-client    22r REPLY   708629  ← highest priority, waiting
```

Pulse reports:

> **PRIORITY INVERSION** — pulse-client (prio 22) is waiting on pulse-server
> running at prio 4 — priority inheritance is not taking effect

`--inherit` drops the one flag. Same three processes, same load, server lifted to
22 while it serves, no inversion. That is the point: this is a bug you cannot see
by reading the code, only by watching the system run.

## Architecture

```
  QNX target                                 Host
  ┌────────────────────────┐                 ┌─────────────────────────────┐
  │  sshd                  │◀─── SSH ────────│  collector                  │
  │  pidin / hogs          │   read-only     │   poll → parse → analyse    │
  │  slog2info / /proc     │────────────────▶│   → Snapshot → WebSocket    │
  │                        │                 │                             │
  │ ** nothing installed **│                 │  React + d3-force UI        │
  └────────────────────────┘                 └─────────────────────────────┘
```

**Pulse installs nothing on the target.** No agent, no daemon, no kernel module.
It shells in and reads the tools QNX already ships, so it works on any QNX 8.0
system — QEMU, a Raspberry Pi, real hardware — with no setup, and it is read-only.

(The inversion demo *is* cross-compiled and copied over, but it is a test subject,
not part of the tool. Pulse never knows it is there.)

| Path | |
|---|---|
| [`src/parsers/pidin.ts`](src/parsers/pidin.ts) | `pidin`/`hogs`/`slog2info` text → typed data |
| [`src/parsers/analyse.ts`](src/parsers/analyse.ts) | graph derivation, inversion detection, state ages |
| [`src/server/source.ts`](src/server/source.ts) | `SshSource` and `MockSource` |
| [`src/server/collector.ts`](src/server/collector.ts) | poll loop, snapshot assembly |
| [`src/client/`](src/client/) | React UI |
| [`target/inversion/`](target/inversion/) | the C demo, built with `qcc` |
| [`scripts/`](scripts/) | SDP install → image → boot → harvest → demo |

## Two views, and why they are shaped that way

**The system map is split.** A real QNX target is mostly quiet: of 24 processes on
an idle board, a handful are blocked on each other at any instant and the rest are
servers sitting in `RECEIVE` waiting for work. Laying all of them out with one
force simulation gives a blob in the middle of an unused panel, with labels on top
of each other and the four processes that matter buried among twenty that don't.

So processes with a live edge get the force layout, and processes with none are
pinned in a captioned tray along the bottom — still visible, still clickable, out
of the way. The tray is not a lesser list; it is the answer to *"is anything else
involved in this?"*, and keeping it on screen is what stops the map from lying by
omission.

**The state timeline is the one view `pidin` cannot produce**, at any verbosity,
because `pidin` only ever knows *now*. Pulse accumulates history in the browser,
one column per poll, and draws two things per thread:

- **Band colour is state.** On QNX that is where the meaning is. A thread in
  `RECEIVE` is a healthy idle server; the same thread in `REPLY` is waiting on
  somebody else; and the only way to tell a brief wait from a stall is to see how
  wide the band is.
- **The white step line is priority.** Usually flat — that is the point. When it
  is *not* flat you are watching priority inheritance happen: run the demo server
  with `--inherit` and its line steps from 4 up to 22 for exactly as long as each
  call takes, then back down. That step is the mechanism the whole project is
  about, and no snapshot can show it.

The line steps rather than slopes. Priority changes at an instant; a sloped line
would draw the thread passing through priorities it never held.

## How the analysis works

**Graph edges come from the thread table, not from channel introspection.** A
thread in `REPLY` or `SEND` records the pid of the server it is waiting on: a
message in flight *right now*. `pidin fds` shows which processes *could* talk,
which is a weaker claim, so it feeds reachability rather than the graph.

**Priority inversions.** QNX applies priority inheritance on `MsgSend`. A server
sitting at a *lower* priority than a client currently blocked on it therefore
means inheritance is not happening — usually `_NTO_CHF_FIXED_PRIORITY` — and a
critical client is queued behind low-priority work. Pulse names both priorities
and both processes.

**Durations, and what we will not claim.** Duration is where the meaning is:
`REPLY` is normal, `REPLY` for 1.4 seconds is a bug. But when Pulse attaches to a
system, threads are already blocked and it cannot know for how long. Those ages
are marked as lower bounds, rendered `≥47.9s`, and **cannot raise an alert** — an
alert needs a transition Pulse watched happen.

**What is deliberately not an alert.** `RECEIVE` is a server idling: healthy
however long it lasts. `SEM` is an idle thread pool. A `REPLY` block on a `devc-*`
driver is a shell waiting for a keystroke. The first run against a real target
raised three alerts beside the genuine inversion, and all three were ordinary QNX
behaviour described accurately.

## What the real target changed

Every parser was written from documented formats and marked unvalidated. Real
output falsified four of them, and none of them threw:

- **`pidin`'s Blocked column has three meanings**, decided by STATE: a pid for
  `REPLY`/`SEND`, a **channel id** for `RECEIVE`, a sync object address for
  `SEM`/`MUTEX`/`CONDVAR`. Read as a pid throughout — the obvious reading — the 58
  RECEIVE-blocked threads on an idle system produce 58 edges into "processes" 1
  through 10, nearly all of which do not exist.
- **`parseChannels` counted thread rows**: 113 channels on a system with 32. Real
  channels are tab-indented continuation lines, and most threads own none.
- **`parseConnections` returned zero** from a 261-line dump.
- **`parseHogs` read the memory percentage as CPU.** On an idle system both are
  0%, so it looked correct.
- `parseSystemInfo` matched `Processor(\d+)` and reported **1 CPU on a 2-CPU box**.

Two command names were wrong too: `hogs` rejects `-n`, and there is no `sloginfo`
on QNX 8 — it is `slog2info`.

## Known limits


- **Pulse hides its own `pidin`.** It shells in and runs `pidin`, so `pidin`
  appears in its own output — as a different short-lived process on every poll.
  Left in, the map grows a node that changes pid twice a second: the tool
  watching itself, not a finding about the system. The cost is that a developer
  running `pidin` by hand on the target will not see it in the map. `hogs` and
  `slog2info` are hidden for the same reason.

- **Message rates are a sampled proxy**, derived from how often a client is
  observed blocked on a server. Not a counter. Labelled as such in the UI.
- **QEMU TCG emulation is not real-time.** Without KVM the guest stalls for tens
  of milliseconds at a time, so timings measured inside a software-emulated target
  are indicative. The inversion is real; the microsecond figures would not be.
- Polling at 500ms **samples** the system. A block shorter than the interval can
  be missed entirely. Pulse is a system-level debugger, not a trace tool — for
  instruction-level truth use QNX's own tracelogger.
- Tested against QNX 8.0 on x86_64 under QEMU. The aarch64 cross-build is wired up
  (`make ARCH=aarch64le`) but has not been run on hardware.

```bash
npm test          # 135 tests, 23 of them against real QNX output
npm run build     # typecheck + production build
```

MIT licensed — see [LICENSE](LICENSE).
