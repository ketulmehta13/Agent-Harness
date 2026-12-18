#!/usr/bin/env python3
"""Exec agent inside a Firecracker microVM (feature 23). Started by /sbin/fc-init; listens on vsock port 52.

One JSON request line per connection, JSON reply lines back (see packages/sandbox/src/fc-agent.ts):
  {"op":"ping"}                                         -> {"type":"ok"}
  {"op":"exec","cmd":..,"cwd":..,"timeoutMs":..,"env":{}} -> {"type":"stdout","data":..}* then {"type":"exit","exitCode":..,"stderr":..}
  {"op":"read","path":..}                               -> {"type":"file","data":<base64>}
  {"op":"write","path":..,"data":<base64>}              -> {"type":"ok"}
Errors: {"type":"error","message":..}. Standard library only: the rootfs is a plain python image.
"""
import base64
import json
import os
import socket
import subprocess
import sys
import threading

PORT = 52
MAX_STDERR = 1_000_000


def send(conn, obj):
    conn.sendall((json.dumps(obj) + "\n").encode("utf-8"))


def run_exec(conn, req):
    env = dict(os.environ)
    # Per-call env (workspace secrets): only this command sees it.
    env.update({str(k): str(v) for k, v in (req.get("env") or {}).items()})
    timeout_s = max(1, int(req.get("timeoutMs", 60_000)) // 1000)
    proc = subprocess.Popen(
        ["/bin/sh", "-c", req["cmd"]],
        cwd=req.get("cwd") or "/workspace",
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        start_new_session=True,
    )
    timed_out = []

    def kill():
        timed_out.append(True)
        try:
            os.killpg(proc.pid, 9)  # the whole process group, not just the shell
        except ProcessLookupError:
            pass

    timer = threading.Timer(timeout_s, kill)
    timer.start()
    err = []
    reader = threading.Thread(target=lambda: err.append(proc.stderr.read()))
    reader.start()
    while True:
        chunk = proc.stdout.read1(65536)
        if not chunk:
            break
        send(conn, {"type": "stdout", "data": chunk.decode("utf-8", "replace")})
    code = proc.wait()
    reader.join()
    timer.cancel()
    stderr = (err[0] if err else b"")[-MAX_STDERR:].decode("utf-8", "replace")
    if timed_out:
        code, stderr = 124, stderr + f"\n[timed out after {timeout_s}s]"
    send(conn, {"type": "exit", "exitCode": code, "stderr": stderr})


def handle(conn):
    try:
        with conn, conn.makefile("rb") as f:
            line = f.readline()
            if not line:
                return
            req = json.loads(line)
            op = req.get("op")
            try:
                if op == "ping":
                    send(conn, {"type": "ok"})
                elif op == "exec":
                    run_exec(conn, req)
                elif op == "read":
                    with open(req["path"], "rb") as fh:
                        send(conn, {"type": "file", "data": base64.b64encode(fh.read()).decode()})
                elif op == "write":
                    path = req["path"]
                    os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
                    with open(path, "wb") as fh:
                        fh.write(base64.b64decode(req["data"]))
                    send(conn, {"type": "ok"})
                else:
                    send(conn, {"type": "error", "message": f"unknown op: {op}"})
            except Exception as e:  # report, keep serving
                send(conn, {"type": "error", "message": f"{type(e).__name__}: {e}"})
    except Exception as e:
        print(f"fc-agent: connection failed: {e}", file=sys.stderr)


def main():
    if len(sys.argv) > 2 and sys.argv[1] == "--tcp":  # local testing without a VM
        srv = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        srv.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        srv.bind(("127.0.0.1", int(sys.argv[2])))
    else:
        srv = socket.socket(socket.AF_VSOCK, socket.SOCK_STREAM)
        srv.bind((socket.VMADDR_CID_ANY, PORT))
    srv.listen(16)
    print(f"fc-agent: listening on {'tcp' if len(sys.argv) > 2 else 'vsock'} port {sys.argv[2] if len(sys.argv) > 2 else PORT}", flush=True)
    while True:
        conn, _ = srv.accept()
        threading.Thread(target=handle, args=(conn,), daemon=True).start()


if __name__ == "__main__":
    main()
