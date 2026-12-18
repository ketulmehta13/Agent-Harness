# Firecracker sandbox (`SANDBOX=firecracker`)

One KVM microVM per run, self-hosted and free. The VM has **no network device** (deny-all by construction),
so `allowOut` is ignored. Code: `packages/sandbox/src/{firecracker,fc-api,fc-agent}.ts`.

```
worker (Node) --HTTP over vms/<id>/api.sock--> firecracker   (boot, pause/resume, snapshot)
              --vsock via vms/<id>/v.sock-----> guest-agent.py (port 52: exec, read, write)
```

| File | What |
|---|---|
| `guest-agent.py` | Exec agent inside the guest (Python stdlib, AF_VSOCK port 52). `--tcp <port>` runs it without a VM for testing. |
| `fc-init` | Guest PID 1 (`init=/sbin/fc-init`): mounts /proc, /sys, /dev, /tmp, then execs the agent. |
| `build-rootfs.sh` | ext4 rootfs from the `harness-sandbox` Docker image, with the agent and init installed. |
| `smoke.sh` | Live check: boot, exec (env, timeout, no network), snapshot, restore into a second VM. |

## Host requirements

- Linux x86_64 or aarch64 with `/dev/kvm` (bare metal, a cloud VM with nested virtualization, or WSL2 on Windows 11).
- Read/write on `/dev/kvm` for the worker's user (`usermod -aG kvm <user>`), and `docker`, `e2fsprogs`, `curl`.
- The worker runs **on that host** (VMs are local processes; activities reattach by id under `FIRECRACKER_DIR`).

## Setup

```sh
# 1. Firecracker release binary (open source, Apache-2.0)
V=v1.10.1; ARCH=$(uname -m)
curl -fsSL https://github.com/firecracker-microvm/firecracker/releases/download/$V/firecracker-$V-$ARCH.tgz | tar -xz
sudo install -m 0755 release-$V-$ARCH/firecracker-$V-$ARCH /usr/local/bin/firecracker

# 2. A guest kernel with virtio-blk + virtio-vsock (Firecracker's CI kernels have both)
sudo mkdir -p /var/lib/harness-fc
K=$(curl -fsSL "http://spec.ccfc.min.s3.amazonaws.com/?prefix=firecracker-ci/v1.10/$ARCH/vmlinux-6.1&list-type=2" \
  | grep -oE "firecracker-ci/v1.10/$ARCH/vmlinux-6\.1\.[0-9]+" | sort -V | tail -1)
sudo curl -fsSL -o /var/lib/harness-fc/vmlinux "https://s3.amazonaws.com/spec.ccfc.min/$K"

# 3. Rootfs from the sandbox image
pnpm sandbox:build
sudo sh packages/sandbox/firecracker/build-rootfs.sh harness-sandbox:latest /var/lib/harness-fc/rootfs.ext4 2G

# 4. Live check (prints SMOKE OK)
sudo sh packages/sandbox/firecracker/smoke.sh

# 5. Use it: in .env
#    SANDBOX=firecracker
#    FIRECRACKER_DIR=/var/lib/harness-fc   (KERNEL, ROOTFS, BIN, VCPUS=1, MEM_MIB=512 are optional)
pnpm worker
```

## Behaviour

- `createSandbox` names the VM `harness-<runId>`: a retried activity finds it running and reuses it.
- `checkpoint(name)` pauses the VM, writes a full snapshot (memory + device state) and a copy of the disk to
  `snapshots/<name>/`, then resumes. A name that already has a finished snapshot is not taken again.
  Forks restore it into a new VM folder (`/snapshot/load`); the rootfs and vsock paths are relative, so this works.
- `pause()` stops the vCPUs; the next command resumes them. `kill()` stops the process and deletes `vms/<id>/`.
- Per-call env (workspace secrets) goes inside the vsock request, never a command line or a file.
- Snapshots are kept until you delete them (`snapshots/` grows with checkpoints, about RAM + disk each).
