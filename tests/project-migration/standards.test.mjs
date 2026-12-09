import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHome, ordinaryProject, pm, put, sh, standardsRepo } from "./fixtures.mjs";
import { authorize, grepFiles, migrate, read } from "./helpers.mjs";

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
  assert.equal(r.code, 2, "authorization required");
  authorize(home, "x", "global-install");
  r = pm(["sync", "install", "--source", a.root, "--apply", "--claude-dir", home, "--json"]);
  assert.equal(r.code, 0, r.out + r.err);
  const cur = JSON.parse(readFileSync(join(home, "governance", "current.json"), "utf8"));
  assert.equal(cur.version, "4.0.0");
  assert.ok(existsSync(join(cur.path, "constitution.md")));
  assert.ok(existsSync(join(cur.path, "REVISION.json")));
  // second approved version, then rollback of the pointer
  const b = standardsRepo(undefined, { version: "4.0.1" });
  ledger(home, [{ version: "4.0.0", commit: a.commit }, { version: "4.0.1", commit: b.commit }]);
  r = pm(["sync", "install", "--source", b.root, "--apply", "--claude-dir", home, "--json"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(JSON.parse(readFileSync(join(home, "governance", "current.json"), "utf8")).version, "4.0.1");
  r = pm(["sync", "rollback", "--claude-dir", home, "--json"]);
  assert.equal(JSON.parse(readFileSync(join(home, "governance", "current.json"), "utf8")).version, "4.0.0");
  assert.ok(existsSync(cur.path), "old snapshot never deleted");
});

test("outdated pin: layout migrates, pin stays; pin update needs its own authorization", () => {
  const home = claudeHome(); const root = ordinaryProject();
  ledger(home, [{ version: "4.0.0", commit: "a".repeat(40) }]);
  let p = pm(["plan", root, "--target", "4.0.0", "--json", "--claude-dir", home]);
  assert.ok(p.json.warnings.some((w) => w.code === "outdated-pin"));
  assert.equal(p.json.pins.classification[0].status, "outdated-compatible");
  authorize(home, root, "layout", { extra: ["--target", "4.0.0"] });
  let r = migrate(home, root, ["--target", "4.0.0"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(read(root, "CLAUDE.md"), /Constitution version `1\.5\.0`/);
  // upgrade without authorization
  p = pm(["plan", root, "--target", "4.0.0", "--update-pins", "--json", "--claude-dir", home]);
  assert.equal(p.code, 2); assert.ok(p.json.blockers.some((b) => b.code === "unauthorized-upgrade"));
  // with authorization
  authorize(home, root, "pin:4.0.0");
  authorize(home, root, "layout", { extra: ["--target", "4.0.0", "--update-pins"] });
  r = migrate(home, root, ["--target", "4.0.0", "--update-pins"]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(read(root, "CLAUDE.md"), /Constitution version `4\.0\.0`/);
  assert.ok(r.json.report.checks.find((c) => c.name === "governance-pin-preserved-or-authorized").detail.includes("authorization"));
  // history of the old pin is preserved in the verbatim legacy copy
  assert.equal(grepFiles(root, ".project/legacy", /1\.5\.0/).length, 1);
  // rerun is a no-op
  assert.equal(migrate(home, root, ["--target", "4.0.0", "--update-pins"]).json.status, "up-to-date");
});

test("unapproved, draft-looking and downgrade targets are refused", () => {
  const home = claudeHome(); const root = ordinaryProject();
  ledger(home, [{ version: "4.0.0", commit: "a".repeat(40) }]);
  authorize(home, root); authorize(home, root, "pin:4.1.0-draft");
  let p = pm(["plan", root, "--target", "4.1.0-draft", "--update-pins", "--json", "--claude-dir", home]);
  assert.equal(p.code, 2); assert.ok(p.json.blockers.some((b) => b.code === "unapproved-target"));
  // pin ahead of approved target: never downgraded
  const ahead = ordinaryProject(); put(ahead, "CLAUDE.md", "# A\n\nThis project adopts the shared Constitution version `9.0.0`.\n"); sh(ahead, "git", ["commit", "-qam", "x"]);
  authorize(home, ahead, "pin:4.0.0");
  p = pm(["plan", ahead, "--target", "4.0.0", "--update-pins", "--json", "--claude-dir", home]);
  assert.equal(p.code, 2); assert.ok(p.json.blockers.some((b) => b.code === "incompatible-upgrade"));
});

test("installed snapshot files are byte-identical to the approved git blobs (CRLF, no trailing newline)", () => {
  const home = claudeHome(); const root = tmp2();
  put(root, "governance/VERSION.json", JSON.stringify({ standards_version: "4.0.0", published_path: "governance/ai-agent-standards", constitution: "governance/ai-agent-standards/constitution.md" }));
  writeFileSync(join(root, "governance/ai-agent-standards/constitution.md"), Buffer.from("# C\r\n\r\nline without final newline"));
  sh(root, "git", ["init", "-q", "-b", "main"]); sh(root, "git", ["add", "-A"]); sh(root, "git", ["commit", "-q", "-m", "i"]);
  const commit = sh(root, "git", ["rev-parse", "HEAD"]).out;
  ledger(home, [{ version: "4.0.0", commit, approved_by: "owner", approved_at: "2026-12-09" }]);
  authorize(home, "global", "global-install");
  const r = pm(["sync", "install", "--source", root, "--apply", "--claude-dir", home, "--json"]);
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
