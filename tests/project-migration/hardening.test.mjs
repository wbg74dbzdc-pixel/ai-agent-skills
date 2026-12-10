// Lock recovery and path-safety regressions.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmp } from "./fixtures.mjs";
import { safeJoin } from "../../skills/project-migration/scripts/lib/util.mjs";
import { withLock } from "../../skills/project-migration/scripts/lib/lock.mjs";

test("lock: a takeover marker left by a dead process does not block recovery", () => {
  const dir = tmp("lock-"); const lock = join(dir, "x.lock");
  writeFileSync(lock, JSON.stringify({ token: "t", pid: 2 ** 22 + 12345, host: "elsewhere-never", purpose: "dead", at: new Date(Date.now() - 7 * 3600e3).toISOString() }));
  { const o = new Date(Date.now() - 7 * 3600e3); utimesSync(lock, o, o); }
  writeFileSync(`${lock}.takeover`, "");
  const old = new Date(Date.now() - 120000); utimesSync(`${lock}.takeover`, old, old);
  assert.equal(withLock(lock, "recover", () => "ok"), "ok");
  assert.ok(!existsSync(lock) && !existsSync(`${lock}.takeover`));
});

test("lock: an old lock is stale even if its pid is reused, a fresh live one is not", () => {
  const dir = tmp("lock2-"); const lock = join(dir, "y.lock");
  writeFileSync(lock, JSON.stringify({ token: "t", pid: process.pid, purpose: "pid reuse", at: new Date().toISOString() }));
  { const o = new Date(Date.now() - 7 * 3600e3); utimesSync(lock, o, o); }
  assert.equal(withLock(lock, "recover", () => "ok"), "ok");
  writeFileSync(lock, JSON.stringify({ token: "t", pid: process.pid, purpose: "live", at: new Date().toISOString() }));
  assert.throws(() => withLock(lock, "second", () => 1), /locked by live/);
});

test("lock: a committed hostile lock (future timestamp, foreign host) cannot pin the project forever", () => {
  const dir = tmp("lock3-"); const lock = join(dir, "z.lock");
  writeFileSync(lock, JSON.stringify({ token: "t", pid: 1, host: "attacker-host", purpose: "hostile", at: "2999-01-01T00:00:00Z" }));
  assert.throws(() => withLock(lock, "fresh", () => 1), /locked by hostile/, "a fresh foreign lock is respected");
  const o = new Date(Date.now() - 20 * 60e3); utimesSync(lock, o, o);
  assert.equal(withLock(lock, "after", () => "ok"), "ok", "an old foreign-host lock is recoverable despite its claimed timestamp");
});

const H = "ab".repeat(32);
test("safeJoin rejects Windows-style and link-based escapes", () => {
  const root = tmp("sj-");
  for (const bad of ["CON", "docs/nul.md", "a/aux.txt", "COM1.log", "file.md.", "dir /x", "a:stream", "C:\\x", "\\\\srv\\share\\x", "..\\x", "a/../../x", "/etc/passwd", "PROGRA~1/x", "a\u0000b", ""]) assert.throws(() => safeJoin(root, bad), /unsafe path/, JSON.stringify(bad));
  const out = tmp("sj-out-"); mkdirSync(join(root, "docs"));
  try { symlinkSync(out, join(root, "docs", "link"), process.platform === "win32" ? "junction" : "dir"); } catch { return; }
  assert.throws(() => safeJoin(root, "docs/link/evil.md"), /link or junction/);
  assert.ok(safeJoin(root, "docs/ok.md"));
});

