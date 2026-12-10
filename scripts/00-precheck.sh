#!/usr/bin/env bash
# Run this FIRST on the Ubuntu VM. Confirms the machine can actually host QNX SDP 8.0.
set -euo pipefail

fail=0
ok()   { printf '  \033[32m✓\033[0m %s\n' "$1"; }
bad()  { printf '  \033[31m✗\033[0m %s\n' "$1"; fail=1; }
warn() { printf '  \033[33m!\033[0m %s\n' "$1"; }

echo "== QNX SDP 8.0 host precheck =="

# Architecture — this is the hard requirement.
arch=$(uname -m)
if [ "$arch" = "x86_64" ]; then
  ok "architecture: $arch"
else
  bad "architecture: $arch — QNX SDP is NOT supported on ARM hosts. You need x86_64."
fi

# OS — official support is Ubuntu 22.04/24.04 LTS or RHEL 9.
if [ -r /etc/os-release ]; then
  . /etc/os-release
  case "${VERSION_ID:-}" in
    22.04|24.04) ok "os: $PRETTY_NAME" ;;
    *)           warn "os: ${PRETTY_NAME:-unknown} — official support is Ubuntu 22.04 or 24.04 LTS" ;;
  esac
else
  warn "os: cannot read /etc/os-release"
fi

# Disk. Measure the volume we will actually install onto, not "/".
# In a GitHub Codespace "/" and "$HOME" sit on small overlays while /workspaces has the
# real space, so checking the wrong mount gives a misleading failure.
install_root="${SDP_ROOT:-$( [ -d /workspaces ] && echo /workspaces || echo "$HOME" )}"
echo "  - install target: $install_root"
avail_gb=$(df -BG --output=avail "$install_root" | tail -1 | tr -dc '0-9')
if [ "${avail_gb:-0}" -ge 60 ]; then
  ok "disk free: ${avail_gb} GB"
elif [ "${avail_gb:-0}" -ge 25 ]; then
  warn "disk free: ${avail_gb} GB — workable but watch it."
  warn "  SDP needs ~3.6 GB. The QEMU image's virtual size is ~47 GB but the file is sparse,"
  warn "  so real usage is normally a few GB. If you run out during 02-install-sdp.sh, say so —"
  warn "  the Custom Target Image builder can produce a much smaller image instead."
else
  bad "disk free: ${avail_gb} GB — too small even for the toolchain. Need 25 GB minimum."
fi

# RAM
ram_gb=$(awk '/MemTotal/ {printf "%.0f", $2/1048576}' /proc/meminfo)
if [ "${ram_gb:-0}" -ge 8 ]; then
  ok "ram: ${ram_gb} GB"
elif [ "${ram_gb:-0}" -ge 4 ]; then
  warn "ram: ${ram_gb} GB — tight. Boot QEMU with -m 2G instead of 4G if it struggles."
else
  bad "ram: ${ram_gb} GB — QEMU guest needs at least 2 GB plus headroom."
fi

echo "  - cpus: $(nproc)"

# Show every mount with real room, so a wrong guess is obvious rather than fatal.
echo "  - volumes with >20 GB free:"
df -BG --output=target,avail 2>/dev/null | awk 'NR>1 && $2+0 >= 20 {printf "      %-16s %s free\n", $1, $2}'


# KVM decides whether QNX boots fast or slow. Not fatal either way.
if [ -e /dev/kvm ]; then
  if [ -r /dev/kvm ] && [ -w /dev/kvm ]; then
    ok "/dev/kvm present and usable — QEMU will use hardware acceleration (fast)"
  else
    warn "/dev/kvm present but not accessible — run: sudo usermod -aG kvm \$USER, then log out and back in"
  fi
else
  warn "no /dev/kvm — nested virtualisation is off. QEMU falls back to TCG software emulation."
  warn "  Still works, just slow (~30s+ boots). Don't build a demo that measures real-time latency."
fi

echo
if [ "$fail" -eq 0 ]; then
  echo "Precheck passed. Next: ./scripts/01-install-deps.sh"
else
  echo "Precheck FAILED. Fix the ✗ items before continuing — a different VM is usually the answer."
  exit 1
fi
