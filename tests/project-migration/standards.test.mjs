import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHome, ordinaryProject, pm, put, sh, standardsRepo } from "./fixtures.mjs";

const ledger = (home, entries) => { mkdirSync(join(home, "governance"), { recursive: true }); writeFileSync(join(home, "governance", "approved-standards.json"), JSON.stringify({ schema: 1, approved: entries })); };

test("sync check accepts an approved revision whose commit matches the ledger", () => {
  const home = claudeHome(); const repo = standardsRepo();
  ledger(home, [{ version: "4.0.0", commit: repo.commit, approved_by: "owner", approved_at: "2026-12-09" }]);
  const r = pm(["sync", "check", "--source", repo.root, "--claude-dir", home, "--json"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.json.ok, true);
});

test("unlisted, draft and tampered revisions are refused", () => {
  const home = claudeHome();
  const unlisted = standardsRepo(undefined, { version: "4.1.0" });
  ledger(home, [{ version: "4.0.0", commit: "0".repeat(40) }]);
  let r = pm(["sync", "check", "--source", unlisted.root, "--claude-dir", home, "--json"]);
  assert.equal(r.code, 2); assert.ok(r.json.blockers.some((b) => /owner-approval-recorded/.test(b)));

  const draft = standardsRepo(undefined, { version: "4.1.0", status: "draft" });
  ledger(home, [{ version: "4.1.0", commit: draft.commit }]);
  r = pm(["sync", "check", "--source", draft.root, "--claude-dir", home, "--json"]);
  assert.equal(r.code, 2); assert.ok(r.json.blockers.some((b) => /not-draft/.test(b)), "draft status wins even when someone listed the version");

  const repo = standardsRepo();
  ledger(home, [{ version: "4.0.0", commit: repo.commit }]);
  put(repo.root, "governance/ai-agent-standards/constitution.md", "# tampered after approval\n");
  sh(repo.root, "git", ["commit", "-qam", "silent policy edit"]);
  r = pm(["sync", "check", "--source", repo.root, "--claude-dir", home, "--json"]);
  assert.equal(r.code, 2); assert.ok(r.json.blockers.some((b) => /commit-matches-approval/.test(b)));
  // but the exact approved commit is still adoptable
  r = pm(["sync", "check", "--source", repo.root, "--ref", repo.commit, "--claude-dir", home, "--json"]);
  assert.equal(r.code, 0, r.out);
});

test("sync install is dry-run by default, needs authorization, is immutable, and rolls back", () => {
  const home = claudeHome(); const a = standardsRepo(undefined, { version: "4.0.0" });
  ledger(home, [{ version: "4.0.0", commit: a.commit }]);
  let r = pm(["sync", "install", "--source", a.root, "--claude-dir", home, "--json"]);
  assert.equal(r.json.applied, false);
  assert.ok(!existsSync(join(home, "governance", "current.json")));
  r = pm(["sync", "install", "--source", a.root, "--apply", "--claude-dir", home, "--json"]);
  assert.equal(r.code, 2, "confirmation of the exact commit required");
  r = pm(["sync", "install", "--source", a.root, "--apply", "--confirm", a.commit, "--claude-dir", home, "--json"]);
  assert.equal(r.code, 0, r.out + r.err);
  const cur = JSON.parse(readFileSync(join(home, "governance", "current.json"), "utf8"));
  assert.equal(cur.version, "4.0.0");
  assert.ok(existsSync(join(cur.path, "constitution.md")));
  assert.ok(existsSync(join(cur.path, "REVISION.json")));
  // second approved version, then rollback of the pointer
  const b = standardsRepo(undefined, { version: "4.0.1" });
  ledger(home, [{ version: "4.0.0", commit: a.commit }, { version: "4.0.1", commit: b.commit }]);
  r = pm(["sync", "install", "--source", b.root, "--apply", "--confirm", b.commit, "--claude-dir", home, "--json"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(JSON.parse(readFileSync(join(home, "governance", "current.json"), "utf8")).version, "4.0.1");
  r = pm(["sync", "rollback", "--confirm", a.commit, "--claude-dir", home, "--json"]);
  assert.equal(JSON.parse(readFileSync(join(home, "governance", "current.json"), "utf8")).version, "4.0.0");
  assert.ok(existsSync(cur.path), "old snapshot never deleted");
});

test("installed snapshot files are byte-identical to the approved git blobs (CRLF, no trailing newline)", () => {
  const home = claudeHome(); const root = tmp2();
  put(root, "governance/VERSION.json", JSON.stringify({ standards_version: "4.0.0", published_path: "governance/ai-agent-standards", constitution: "governance/ai-agent-standards/constitution.md" }));
  writeFileSync(join(root, "governance/ai-agent-standards/constitution.md"), Buffer.from("# C\r\n\r\nline without final newline"));
  sh(root, "git", ["init", "-q", "-b", "main"]); sh(root, "git", ["add", "-A"]); sh(root, "git", ["commit", "-q", "-m", "i"]);
  const commit = sh(root, "git", ["rev-parse", "HEAD"]).out;
  ledger(home, [{ version: "4.0.0", commit, approved_by: "owner", approved_at: "2026-12-09" }]);
  const r = pm(["sync", "install", "--source", root, "--apply", "--confirm", commit, "--claude-dir", home, "--json"]);
  assert.equal(r.code, 0, r.out + r.err);
  const cur = JSON.parse(readFileSync(join(home, "governance", "current.json"), "utf8"));
  // Compare with the committed blob itself (git on Windows may normalize line endings at commit time via autocrlf).
  const blob = spawnSync("git", ["show", `${commit}:governance/ai-agent-standards/constitution.md`], { cwd: root }).stdout;
  assert.ok(readFileSync(join(cur.path, "constitution.md")).equals(blob));
  assert.ok(!blob.toString().endsWith("\n"), "blob must keep the missing final newline");
});
import { mkdtempSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
function tmp2() { const d = mkdtempSync(join(tmpdir(), "snap-")); mkdirSync(join(d, "governance/ai-agent-standards"), { recursive: true }); return d; }
