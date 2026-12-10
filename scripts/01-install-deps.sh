#!/usr/bin/env bash
# Installs QEMU and build dependencies. Package sets differ between Ubuntu 22.04 and 24.04,
# per the official QNX QSTI-for-QEMU documentation.
set -euo pipefail

. /etc/os-release

echo "== Installing dependencies for ${PRETTY_NAME:-this system} =="
sudo apt-get update

common=(build-essential git curl wget unzip openssh-client python3 jq ninja-build cmake)

case "${VERSION_ID:-}" in
  22.04)
    qemu=(qemu qemu-system-x86 qemu-kvm libvirt-daemon-system libvirt-clients bridge-utils)
    ;;
  24.04)
    qemu=(qemu-system qemu-utils qemu-user qemu-user-binfmt qemu-block-extra
          libvirt-daemon-system libvirt-clients libguestfs-tools bridge-utils)
    ;;
  *)
    echo "Unrecognised Ubuntu version '${VERSION_ID:-?}'. Trying the 24.04 package set."
    qemu=(qemu-system qemu-utils libvirt-daemon-system libvirt-clients bridge-utils)
    ;;
esac

sudo apt-get install -y "${common[@]}" "${qemu[@]}"

# QNX Software Center is a Java application.
sudo apt-get install -y default-jre || sudo apt-get install -y openjdk-17-jre

if [ -e /dev/kvm ]; then
  sudo usermod -aG kvm "$USER" || true
  echo
  echo "Added $USER to the kvm group. Log out and back in for it to take effect."
fi

echo
echo "QEMU version: $(qemu-system-x86_64 --version | head -1)"
echo "Done. Next: ./scripts/02-install-sdp.sh"
