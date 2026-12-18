#!/bin/sh
# Live check of the Firecracker pieces without the worker: boot a VM from the built rootfs, run commands through
# the guest agent over vsock, snapshot, restore into a second VM, and check the workspace survived.
# Run on Linux as root with /dev/kvm:  FIRECRACKER_DIR=/var/lib/harness-fc sh smoke.sh
# Uses the same API calls and relative paths as packages/sandbox/src/fc-api.ts.
set -eu
DIR=${FIRECRACKER_DIR:-/var/lib/harness-fc}
BIN=${FIRECRACKER_BIN:-firecracker}
KERNEL=${FIRECRACKER_KERNEL:-$DIR/vmlinux}
ROOTFS=${FIRECRACKER_ROOTFS:-$DIR/rootfs.ext4}
VM=$DIR/vms/smoke-a
VM2=$DIR/vms/smoke-b
SNAP=$DIR/snapshots/smoke
PIDS=""
cleanup() { for p in $PIDS; do kill -9 "$p" 2>/dev/null || true; done; rm -rf "$VM" "$VM2" "$SNAP"; }
trap cleanup EXIT

api() { curl -fsS --unix-socket "$1/api.sock" -X "$2" "http://localhost$3" -H 'content-type: application/json' -d "$4"; }
# One agent request over Firecracker's vsock UDS: CONNECT handshake, then a JSON line; prints the reply lines.
agent() {
  python3 -c '
import socket, sys
s = socket.socket(socket.AF_UNIX); s.settimeout(30); s.connect(sys.argv[1])
s.sendall(b"CONNECT 52\n"); f = s.makefile("rb")
ok = f.readline()
assert ok.startswith(b"OK "), ok
s.sendall(sys.argv[2].encode() + b"\n")
for line in f:
    sys.stdout.write(line.decode()); sys.stdout.flush()
    if b"\"stdout\"" not in line: break
' "$1/v.sock" "$2"
}
start() {
  mkdir -p "$1"; cp --sparse=always "$2" "$1/rootfs.ext4"
  (cd "$1" && exec "$BIN" --api-sock api.sock > fc.log 2>&1) &
  PIDS="$PIDS $!"
  for i in $(seq 50); do [ -S "$1/api.sock" ] && return 0; sleep 0.1; done
  echo "no api socket"; cat "$1/fc.log"; exit 1
}
wait_agent() {
  for i in $(seq 150); do agent "$1" '{"op":"ping"}' 2>/dev/null | grep -q '"ok"' && return 0; sleep 0.2; done
  echo "agent never answered"; cat "$1/fc.log"; exit 1
}

cleanup
start "$VM" "$ROOTFS"
api "$VM" PUT /machine-config '{"vcpu_count":1,"mem_size_mib":512,"smt":false}'
api "$VM" PUT /boot-source "{\"kernel_image_path\":\"$KERNEL\",\"boot_args\":\"console=ttyS0 reboot=k panic=1 pci=off quiet init=/sbin/fc-init\"}"
api "$VM" PUT /drives/rootfs '{"drive_id":"rootfs","path_on_host":"rootfs.ext4","is_root_device":true,"is_read_only":false}'
api "$VM" PUT /vsock '{"guest_cid":3,"uds_path":"v.sock"}'
t0=$(date +%s%N); api "$VM" PUT /actions '{"action_type":"InstanceStart"}'
wait_agent "$VM"; echo "boot to agent: $(( ($(date +%s%N) - t0) / 1000000 )) ms"

agent "$VM" '{"op":"exec","cmd":"uname -sr; python3 --version; git --version; echo token=$TOKEN; echo hi > note.txt","cwd":"/workspace","timeoutMs":20000,"env":{"TOKEN":"t-123"}}'
agent "$VM" '{"op":"exec","cmd":"python3 -c \"import socket; socket.create_connection((\\\"1.1.1.1\\\", 80), 3)\" 2>/dev/null && echo NET_OPEN || echo no-network","cwd":"/workspace","timeoutMs":20000}'
agent "$VM" '{"op":"exec","cmd":"sleep 30","cwd":"/workspace","timeoutMs":2000}'

api "$VM" PATCH /vm '{"state":"Paused"}'
mkdir -p "$SNAP"
api "$VM" PUT /snapshot/create "{\"snapshot_type\":\"Full\",\"snapshot_path\":\"$SNAP/vmstate\",\"mem_file_path\":\"$SNAP/mem\"}"
cp --sparse=always "$VM/rootfs.ext4" "$SNAP/rootfs.ext4"
api "$VM" PATCH /vm '{"state":"Resumed"}'
agent "$VM" '{"op":"exec","cmd":"echo after > later.txt","cwd":"/workspace","timeoutMs":5000}' > /dev/null

# The restored VM runs in its own folder, so its relative vsock/api paths do not collide with the first one.
start "$VM2" "$SNAP/rootfs.ext4"
api "$VM2" PUT /snapshot/load "{\"snapshot_path\":\"$SNAP/vmstate\",\"mem_backend\":{\"backend_type\":\"File\",\"backend_path\":\"$SNAP/mem\"},\"resume_vm\":true}"
wait_agent "$VM2"
agent "$VM2" '{"op":"exec","cmd":"cat note.txt; ls later.txt 2>/dev/null || echo later-absent","cwd":"/workspace","timeoutMs":5000}'
echo "SMOKE OK"
