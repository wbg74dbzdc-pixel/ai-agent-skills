// Exclusive lock files shared by projects, the global ~/.claude tree and the hub outbox.
// Stale means the holder process is demonstrably gone; a live holder is never displaced.
import { closeSync, mkdirSync, openSync, readFileSync, rmSync, statSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { dirname } from "node:path";
import { hostname } from "node:os";
import { PmError } from "./util.mjs";

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };
const readLock = (p) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return null; } };
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// A lock is stale when its holder is demonstrably gone: the process no longer exists on this machine, or the lock
// is older than any plausible operation (guards against pid reuse and holders on another machine or a synced folder).
// The configured age cannot be set below one minute, and a lock file's own claims (host, timestamp) are not trusted:
// a committed hostile lock could otherwise pin a project forever or be made to look fresh. File mtime is used instead.
export const LOCK_MIN_AGE_MS = 60000;
export const LOCK_MAX_AGE_MS = Math.max(LOCK_MIN_AGE_MS, Number(process.env.PM_LOCK_MAX_AGE_MS ?? 6 * 3600 * 1000) || 6 * 3600 * 1000);
const FOREIGN_HOST_STALE_MS = 10 * 60 * 1000;
function stale(path) {
  let holder = readLock(path);
  if (!holder) { sleep(120); holder = readLock(path); }
  if (holder) {
    let age = 0; try { age = Date.now() - statSync(path).mtimeMs; } catch { return true; }
    if (age > LOCK_MAX_AGE_MS) return true;
    if (holder.host && holder.host !== hostname()) return age > FOREIGN_HOST_STALE_MS;
    return !alive(holder.pid);
  }
  try { return Date.now() - statSync(path).mtimeMs > 5000; } catch { return true; }
}
const TAKEOVER_MAX_AGE_MS = 30000;

export function withLock(path, purpose, fn, { waitMs = 0 } = {}) {
  mkdirSync(dirname(path), { recursive: true });
  const token = randomUUID();
  const deadline = Date.now() + waitMs;
  const acquire = () => {
    const fd = openSync(path, "wx");
    try { writeSync(fd, JSON.stringify({ token, pid: process.pid, host: hostname(), purpose, at: new Date().toISOString() })); } finally { closeSync(fd); }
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
          // A takeover marker left by a process that died mid-takeover must not block recovery forever.
          try { if (Date.now() - statSync(takeover).mtimeMs > TAKEOVER_MAX_AGE_MS) { rmSync(takeover, { force: true }); continue; } } catch { continue; }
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
