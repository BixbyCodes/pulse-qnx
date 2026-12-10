# Setup scripts

Run in order **on the x86_64 Ubuntu 22.04/24.04 VM**, not on the Mac.

| Script | Does |
|---|---|
| `00-precheck.sh` | Confirms arch, OS, disk, RAM, KVM. Run first — it fails loudly rather than wasting your evening. |
| `01-install-deps.sh` | QEMU + build tools + JRE. Picks the right package set for 22.04 vs 24.04. |
| `02-install-sdp.sh` | Software Center → licence activation → SDP 8.0 → quickstart QEMU image. The slow one (~20 min of downloads). |
| `03-boot-qnx.sh` | Boots QNX in QEMU, SSH on `localhost:2222`. Leave running. `Ctrl-a` then `x` to quit. |
| `04-gate-check.sh` | **The gate.** Proves SSH works, then harvests real command output into `fixtures/`. |

## ⚠️ These are untested

Written from the official QNX docs, not executed — I have no x86_64 Ubuntu host to run
them on. Expect to fix something. The least certain part is the credential flag names for
`qnxsoftwarecenter_clt` in `02`; if activation fails, that script prints the tool's own
`-help` so you can correct the flags in one pass.

## Quick start

```bash
# in the Codespace / on the Linux machine
./scripts/00-precheck.sh
./scripts/01-install-deps.sh
# log out and back in if it added you to the kvm group
scp qnx-setup-2.0.4-*-linux.run user@vm:~/     # from wherever you downloaded it
./scripts/02-install-sdp.sh
./scripts/03-boot-qnx.sh                        # terminal 1, leave running
./scripts/04-gate-check.sh                      # terminal 2
```

The fixtures land in `fixtures/` in this repo. Commit them — the hackathon rules
require the repo to show the project genuinely runs on QNX 8.0.

## Secrets

Never commit your licence key or myQNX password. `02-install-sdp.sh` prompts for them and
writes neither to disk. `.gitignore` covers `.env`, `*.run` and licence files.
