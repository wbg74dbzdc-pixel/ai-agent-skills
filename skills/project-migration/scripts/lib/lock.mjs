// Exclusive lock files shared by projects, the global ~/.claude tree and the hub outbox.
// Stale means the holder process is demonstrably gone; a live holder is never displaced.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { PmError } from "./util.mjs";

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const readLock = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

function stale(path) {
  let holder = readLock(path);
  if (!holder) { sleep(120); holder = readLock(path); }
  if (holder) return !alive(holder.pid);
  try { return Date.now() - statSync(path).mtimeMs > 5000; } catch { return true; }
}

export function withLock(path, purpose, fn, { waitMs = 0 } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  const acquire = () => {
    const fd = openSync(path, "wx");
    try { writeSync(fd, JSON.stringify({ token, pid: process.pid, purpose, at: new Date().toISOString() })); } finally { closeSync(fd); }
  };
  const busy = () => { const h = readLock(path); return new PmError("LOCKED", `locked by ${h?.purpose ?? "another operation"} (pid ${h?.pid ?? "?"})`, { holder: h }); };
  for (;;) {
    try { acquire(); break; } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (stale(path)) {
        const takeover = `${path}.takeover`;
        let fd;
        try { fd = openSync(takeover, "wx"); } catch (t) {
          if (t.code !== "EEXIST") throw t;
          if (Date.now() < deadline) { sleep(80); continue; }
          throw busy();
        }
        try { if (stale(path)) rmSync(path, { force: true }); } finally { closeSync(fd); rmSync(takeover, { force: true }); }
        continue;
      }
      if (Date.now() >= deadline) throw busy();
      sleep(100);
    }
  }
  try { return fn(); } finally {
    const h = readLock(path);
    if (h?.token === token) rmSync(path, { force: true });
  }
}
