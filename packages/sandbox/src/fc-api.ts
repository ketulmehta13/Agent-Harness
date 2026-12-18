// Firecracker's control API: plain HTTP/1.1 over the VM's Unix socket (--api-sock). Only the calls the sandbox
// uses: configure and boot, pause/resume, snapshot create/load. https://github.com/firecracker-microvm/firecracker
import { request } from "node:http";

export interface FcApi {
  put(path: string, body: unknown): Promise<void>;
  patch(path: string, body: unknown): Promise<void>;
}

/** Firecracker answers 204 on success, or 4xx with {"fault_message": "..."}. */
export function socketApi(socketPath: string, timeoutMs = 10_000): FcApi {
  const send = (method: "PUT" | "PATCH", path: string, body: unknown) =>
    new Promise<void>((resolve, reject) => {
      const data = JSON.stringify(body);
      const req = request(
        { socketPath, path, method, headers: { "content-type": "application/json", accept: "application/json", "content-length": Buffer.byteLength(data) }, timeout: timeoutMs },
        (res) => {
          let text = "";
          res.setEncoding("utf8");
          res.on("data", (c: string) => (text += c));
          res.on("end", () => {
            if ((res.statusCode ?? 500) < 300) return resolve();
            let fault = text;
            try {
              fault = (JSON.parse(text) as { fault_message?: string }).fault_message ?? text;
            } catch {
              // not JSON: keep the raw text
            }
            reject(new Error(`Firecracker ${method} ${path} failed (${res.statusCode}): ${fault.slice(0, 500)}`));
          });
        },
      );
      req.on("timeout", () => req.destroy(new Error(`Firecracker ${method} ${path} timed out`)));
      req.on("error", reject);
      req.end(data);
    });
  return { put: (p, b) => send("PUT", p, b), patch: (p, b) => send("PATCH", p, b) };
}

export type VmShape = { vcpus: number; memMib: number; kernel: string };

/**
 * The boot sequence. Paths to the rootfs and the vsock socket are relative: Firecracker runs with the VM's own
 * folder as its working directory, so a snapshot (which records these paths) can be restored in another folder.
 */
export async function bootVm(api: FcApi, shape: VmShape): Promise<void> {
  await api.put("/machine-config", { vcpu_count: shape.vcpus, mem_size_mib: shape.memMib, smt: false });
  await api.put("/boot-source", {
    kernel_image_path: shape.kernel,
    // init=/sbin/fc-init: mounts, then runs the exec agent (packages/sandbox/firecracker/fc-init).
    boot_args: "console=ttyS0 reboot=k panic=1 pci=off quiet init=/sbin/fc-init",
  });
  await api.put("/drives/rootfs", { drive_id: "rootfs", path_on_host: "rootfs.ext4", is_root_device: true, is_read_only: false });
  // No network interface at all: deny-all egress by construction (rule 3).
  await api.put("/vsock", { guest_cid: 3, uds_path: "v.sock" });
  await api.put("/actions", { action_type: "InstanceStart" });
}

export const pauseVm = (api: FcApi) => api.patch("/vm", { state: "Paused" });
export const resumeVm = (api: FcApi) => api.patch("/vm", { state: "Resumed" });

/** Full snapshot of a paused VM: device state + guest memory. The disk is copied by the caller. */
export const createSnapshot = (api: FcApi, vmstate: string, mem: string) => api.put("/snapshot/create", { snapshot_type: "Full", snapshot_path: vmstate, mem_file_path: mem });

export const loadSnapshot = (api: FcApi, vmstate: string, mem: string) =>
  api.put("/snapshot/load", { snapshot_path: vmstate, mem_backend: { backend_type: "File", backend_path: mem }, resume_vm: true });
