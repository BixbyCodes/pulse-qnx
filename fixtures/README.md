# Fixtures — real QNX 8.0 command output

Harvested from a live QNX target by `scripts/04-gate-check.sh`.

These exist so the dashboard parsers can be built and tested on a Mac with no QNX
running. Each file maps to a dashboard panel:

| File | Feeds |
|---|---|
| `procs.txt` | process + thread list |
| `sched.txt` | priorities, scheduling policy, thread states (READY/BLOCKED/REPLY-blocked…) |
| `channels.txt` | channels per process — **nodes** of the message-passing graph |
| `fds.txt` | fd/connection table — **edges** of the message-passing graph |
| `mem.txt` | per-process memory |
| `hogs.txt` | CPU usage over time |
| `sysinfo.txt` | system/CPU summary panel |
| `slog.txt` | system log stream (from `slog2info`, not `sloginfo`) |

`channels.txt` + `fds.txt` together are the centrepiece: connections map to channels,
which is how you reconstruct who is sending messages to whom.
