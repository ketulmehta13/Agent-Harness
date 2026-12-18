#!/bin/sh
# Builds the guest root filesystem for SANDBOX=firecracker from the harness sandbox Docker image
# (python:3.12-slim + git, `pnpm sandbox:build`), plus the exec agent and init. Run on Linux as root:
#   sh packages/sandbox/firecracker/build-rootfs.sh [image] [out.ext4] [size]
# Needs docker and mkfs.ext4 (e2fsprogs >= 1.43). `mkfs.ext4 -d` fills the image from a folder: no loop mount.
set -eu
IMAGE=${1:-harness-sandbox:latest}
OUT=${2:-${FIRECRACKER_DIR:-/var/lib/harness-fc}/rootfs.ext4}
SIZE=${3:-2G}
HERE=$(cd "$(dirname "$0")" && pwd)
WORK=$(mktemp -d)
trap 'rm -rf "$WORK"' EXIT

cid=$(docker create "$IMAGE" true)
docker export "$cid" > "$WORK/rootfs.tar"
docker rm "$cid" > /dev/null
mkdir "$WORK/root"
tar -xf "$WORK/rootfs.tar" -C "$WORK/root"
install -m 0755 "$HERE/guest-agent.py" "$WORK/root/opt/fc-agent.py"
install -m 0755 "$HERE/fc-init" "$WORK/root/sbin/fc-init"
mkdir -p "$WORK/root/workspace"
# The VM has no network device, so only local names resolve.
printf '127.0.0.1 localhost sandbox\n' > "$WORK/root/etc/hosts"

mkdir -p "$(dirname "$OUT")"
rm -f "$OUT"
truncate -s "$SIZE" "$OUT"
mkfs.ext4 -q -F -L rootfs -d "$WORK/root" "$OUT"
echo "rootfs: $OUT ($SIZE) from $IMAGE"
