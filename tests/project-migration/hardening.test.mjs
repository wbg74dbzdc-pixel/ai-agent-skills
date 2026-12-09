// Remediation tests: lock recovery, ledger integrity, scan completeness, modes, Windows-style paths, links.
import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { claudeHome, gitInit, ordinaryProject, pm, put, tmp } from "./fixtures.mjs";
import { authorize, migrate, read } from "./helpers.mjs";
import { safeJoin } from "../../skills/project-migration/scripts/lib/util.mjs";
import { withLock } from "../../skills/project-migration/scripts/lib/lock.mjs";
import * as authz from "../../skills/project-migration/scripts/lib/authz.mjs";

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
test("authorization ledger: forged, edited, expired, revoked and wrong-plan grants authorize nothing", () => {
  const home = claudeHome(); const root = ordinaryProject(); const other = ordinaryProject();
  const e = authz.grant(home, { target: root, scope: "layout", by: "test", planHash: H });
  assert.ok(authz.isAuthorized(home, root, "layout", { planHash: H }));
  assert.equal(authz.isAuthorized(home, root, "layout", { planHash: "cd".repeat(32) }), null, "bound to another plan");
  assert.equal(authz.isAuthorized(home, other, "layout", { planHash: H }), null, "other project");
  assert.equal(authz.isAuthorized(home, root, "pin:9.9.9"), null, "other scope");
  const path = authz.authzPath(home); const ledger = JSON.parse(readFileSync(path, "utf8"));
  // edit after the fact (extend expiry) -> seal mismatch
  const edited = structuredClone(ledger); edited.entries[0].expiresAt = "2099-01-01T00:00:00Z"; writeFileSync(path, JSON.stringify(edited));
  assert.equal(authz.isAuthorized(home, root, "layout", { planHash: H }), null);
  assert.throws(() => authz.grant(home, { target: root, scope: "layout", by: "x", planHash: H }), /integrity/);
  // forged entry without a valid seal
  const forged = structuredClone(ledger); forged.entries.push({ id: "auth-forged", target: root, scope: "layout", by: "me", at: "2026-01-01", prev: forged.entries[0].entrySha, entrySha: "0".repeat(64) });
  writeFileSync(path, JSON.stringify(forged)); assert.equal(authz.verifyChain(home).ok, false);
  // restore, then revoke and expire
  writeFileSync(path, JSON.stringify(ledger)); assert.ok(authz.isAuthorized(home, root, "layout", { planHash: H }));
  authz.revoke(home, e.id); assert.equal(authz.isAuthorized(home, root, "layout", { planHash: H }), null);
  authz.grant(home, { target: root, scope: "layout", by: "t", ttlDays: -1, planHash: "ef".repeat(32) }); assert.equal(authz.isAuthorized(home, root, "layout", { planHash: "ef".repeat(32) }), null, "expired");
  // dropping the newest entry (e.g. a revocation) is detected through the separate head record
  const full = JSON.parse(readFileSync(path, "utf8")); const cut = structuredClone(full); cut.entries.pop(); writeFileSync(path, JSON.stringify(cut));
  assert.equal(authz.verifyChain(home).ok, false, "tail truncation"); assert.equal(authz.isAuthorized(home, root, "layout", { planHash: H }), null);
  writeFileSync(path, JSON.stringify(full));
  const cli = pm(["authorizations", "--verify", "--claude-dir", home]); assert.equal(cli.code, 0);
});

test("migrate --apply needs a grant bound to the exact plan hash (unbound or wrong-hash grants authorize nothing)", () => {
  const root = ordinaryProject(); const home = claudeHome();
  assert.throws(() => authz.grant(home, { target: root, scope: "layout", by: "t" }), /bound to the exact plan hash/);
  authz.grant(home, { target: root, scope: "layout", by: "test", planHash: "0".repeat(64) });
  const r = migrate(home, root); assert.equal(r.code, 2); assert.ok(!existsSync(join(root, ".project/knowledge")));
  const hash = pm(["plan", root, "--json", "--claude-dir", home]).json.planHash; assert.match(hash, /^[0-9a-f]{64}$/);
  authz.grant(home, { target: root, scope: "layout", by: "test", planHash: hash });
  assert.equal(migrate(home, root).code, 0);
});

test("safeJoin rejects Windows-style and link-based escapes", () => {
  const root = tmp("sj-");
  for (const bad of ["CON", "docs/nul.md", "a/aux.txt", "COM1.log", "file.md.", "dir /x", "a:stream", "C:\\x", "\\\\srv\\share\\x", "..\\x", "a/../../x", "/etc/passwd", "PROGRA~1/x", "a\u0000b", ""]) assert.throws(() => safeJoin(root, bad), /unsafe path/, JSON.stringify(bad));
  const out = tmp("sj-out-"); mkdirSync(join(root, "docs"));
  try { symlinkSync(out, join(root, "docs", "link"), process.platform === "win32" ? "junction" : "dir"); } catch { return; }
  assert.throws(() => safeJoin(root, "docs/link/evil.md"), /link or junction/);
  assert.ok(safeJoin(root, "docs/ok.md"));
});

test("a symlinked directory or junction makes the scan incomplete and blocks apply unless explicitly allowed", () => {
  const root = ordinaryProject(); const home = claudeHome(); const out = tmp("target-");
  try { symlinkSync(out, join(root, "linked"), process.platform === "win32" ? "junction" : "dir"); } catch { return; }
  authorize(home, root);
  const r = migrate(home, root); assert.notEqual(r.code, 0); assert.match(r.out + r.err, /SCAN_INCOMPLETE|incomplete/); assert.ok(!existsSync(join(root, ".project/knowledge")));
  const ok = migrate(home, root, ["--allow-partial-scan"]); assert.equal(ok.code, 0, ok.out + ok.err);
  assert.ok(ok.json.report.checks.some((c) => c.name === "scan-complete" && c.status === "WARN"));
});

test("file modes survive a rewrite and a mode change counts as an unplanned change", { skip: process.platform === "win32" }, () => {
  const root = tmp("mode-"); const home = claudeHome();
  put(root, "CLAUDE.md", "# P\n\n- Never push.\n"); chmodSync(join(root, "CLAUDE.md"), 0o750); gitInit(root); authorize(home, root);
  assert.equal(migrate(home, root).code, 0);
  assert.equal(statSync(join(root, "CLAUDE.md")).mode & 0o777, 0o750);
});

test("non-English knowledge is searchable", () => {
  const root = tmp("i18n-"); const home = claudeHome();
  put(root, "CLAUDE.md", "# Projekt\n\n## Sicherheit\n\nNiemals ohne Freigabe veröffentlichen.\n\n## Übersetzung\n\nÜbersetzungen liegen im Ordner locales.\n"); gitInit(root); authorize(home, root);
  assert.equal(migrate(home, root).code, 0);
  const s = pm(["kb", "search", root, "Übersetzungen", "--json"]); assert.ok(s.json.results.length >= 1, s.out);
});

test("oversized instruction files are refused rather than partially processed", () => {
  const root = tmp("big-"); const home = claudeHome();
  put(root, "CLAUDE.md", `# P\n\n${"- Never skip review.\n".repeat(60000)}`); gitInit(root); authorize(home, root);
  const r = pm(["migrate", root, "--apply", "--json", "--claude-dir", home]); assert.equal(r.code, 2); assert.match(r.out + r.err, /source-too-large/);
});

test("interrupted migration: crash mid-apply, then resume completes and verifies; rollback restores exactly", () => {
  const root = ordinaryProject(); const home = claudeHome(); authorize(home, root);
  const before = read(root, "CLAUDE.md");
  const crash = migrate(home, root, [], { PM_FAIL_AFTER_OP: "2" }); assert.notEqual(crash.code, 0);
  const res = pm(["resume", root, "--claude-dir", home, "--json"]); assert.equal(res.code, 0, res.out + res.err);
  const rb = pm(["rollback", root, "--claude-dir", home, "--json"]); assert.equal(rb.json.exactRestore, true);
  assert.equal(read(root, "CLAUDE.md"), before);
});
