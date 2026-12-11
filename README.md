# Pulse

**A live visual debugger for QNX 8.0 systems.** Point it at a running target and get the
message-passing graph, every thread's blocking state, and automatic detection of priority
inversions.

Built for the [QNX Global Hackathon](https://qnx.devpost.com/) 2026.
Tracks: Developer Tooling & Host Tools · Best Use of QNX-specific Technologies · Codelab/Tutorial

---

## Why

QNX is a microkernel RTOS: the filesystem, network stack and drivers are separate processes
that communicate by **synchronous message passing**. A QNX system is a graph of processes
exchanging messages, and most real failures live in that graph — a thread REPLY-blocked on a
dead server, two processes deadlocked on each other's channels, or a priority inversion
starving a critical task.

The tool for diagnosing this today is `pidin`, which prints a table of text. You rebuild the
system's architecture in your head and estimate durations by running it twice.

Pulse draws the graph, measures the durations, and names the fault.

## Run it without a QNX target

```bash
npm install
npm run mock
```

Open http://localhost:5173. Mock mode synthesises a QNX system that is healthy for 8 seconds,
gets busy, then at 14 seconds develops a priority inversion — a prio-22 controller blocked on
a prio-4 logger. Mocking happens at the *text* layer, so the real parsers and analysis run.

## Run it against a real target

With `scripts/03-boot-qnx.sh` running from the repo root:

```bash
PULSE_TARGET_HOST=127.0.0.1 PULSE_TARGET_PORT=2222 \
PULSE_TARGET_USER=root npm run dev
```

| Env | Default | |
|---|---|---|
| `PULSE_MOCK` | — | `1` to run with no target |
| `PULSE_TARGET_HOST` | `127.0.0.1` | target host |
| `PULSE_TARGET_PORT` | `2222` | QEMU forwards 2222 → 22 |
| `PULSE_TARGET_USER` | `root` | needed: `pidin` as a normal user sees only its own processes |
| `PULSE_TARGET_KEY` | `~/.ssh/id_ed25519` | root logs in by key; `PULSE_TARGET_PASS` overrides |

Not `QNX_HOST`: the SDP's `qnxsdp-env.sh` already uses that name for the host
toolchain directory.
| `PULSE_PORT` | `7070` | WebSocket port |
| `PULSE_INTERVAL` | `500` | poll period, ms |

## Architecture

```
  QNX target                                 Host
  ┌────────────────────────┐                 ┌─────────────────────────────┐
  │  sshd                  │◀─── SSH ────────│  collector                  │
  │  pidin / hogs          │   read-only     │   poll → parse → analyse    │
  │  sloginfo / /proc      │────────────────▶│   → Snapshot → WebSocket    │
  │                        │                 │                             │
  │ ** nothing installed **│                 │  React + d3-force UI        │
  └────────────────────────┘                 └─────────────────────────────┘
```

**Nothing is installed on the target.** No agent, no cross-compiled binary, no kernel module.
Pulse shells in and reads the tools QNX already ships. So it works on any QNX 8.0 system —
QEMU, Raspberry Pi, real hardware — with zero setup, it is read-only and safe to point at a
system you care about, and it needs no cross-compilation.

| Path | |
|---|---|
| `src/parsers/pidin.ts` | `pidin`/`hogs`/`sloginfo` text → typed data |
| `src/parsers/analyse.ts` | graph derivation, inversion detection, state-age tracking |
| `src/server/source.ts` | `SshSource` and `MockSource` |
| `src/server/collector.ts` | poll loop, snapshot assembly |
| `src/client/` | React UI |
| `tests/` | 39 tests, no QNX required |

## How the analysis works

**Graph edges** come from the thread table, not from channel introspection. A thread in
`REPLY` or `SEND` state records the pid of the server it is waiting on — a confirmed
in-flight message, and the most trustworthy edge source available.

**Priority inversions.** QNX applies priority inheritance on `MsgSend`: a server thread runs
at the priority of the client it is serving. So a server sitting at a *lower* priority than a
client currently blocked on it is a genuine fault — it usually means the channel was created
with `_NTO_CHF_FIXED_PRIORITY`, defeating inheritance, and a critical client is now queued
behind low-priority work. Pulse flags exactly that, with both priorities named.

**Durations** are tracked across polls, because duration is where the meaning is. `REPLY`
is normal; `REPLY` for 1.4 seconds is a bug. `RECEIVE` is never flagged however long it
lasts, because an idle server is healthy.

## Known limits

- Message rates are a **sampled proxy**, derived from how often a client is observed blocked
  on a server. Not a counter. Labelled as such in the UI.
- `pidin ch` / `pidin fds` parsers are written against assumed formats and are not
  load-bearing; edges come from the thread table instead.
- Under QEMU TCG emulation the guest stalls for tens of milliseconds at a time, so timings
  measured inside a software-emulated target are indicative, not real-time data.

```bash
npm test          # 39 tests
npm run build     # typecheck + production build
```
