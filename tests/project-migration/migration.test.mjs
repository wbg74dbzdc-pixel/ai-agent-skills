import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { ORDINARY_CLAUDE, claudeHome, gitInit, ordinaryProject, pm, put, sh, tmp } from "./fixtures.mjs";
import { authorize, copyDir, digest, full, gitStatus, grepFiles, has, list, migrate, read, state, walkFiles } from "./helpers.mjs";

test("ordinary migration: preserves code, minimizes CLAUDE.md, keeps safeguards, verifies", () => {
  const root = ordinaryProject(); const home = claudeHome();
  const codeBefore = { ledger: read(root, "src/ledger.js"), seed: read(root, "data/seed.csv") };
  authorize(home, root);
  const r = migrate(home, root);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.json.status, "complete");
  assert.ok(r.json.report.ok);
  // code and assets untouched
  assert.equal(read(root, "src/ledger.js"), codeBefore.ledger);
  assert.equal(read(root, "data/seed.csv"), codeBefore.seed);
  // minimal CLAUDE.md retains every safeguard verbatim and the pin
  const claude = read(root, "CLAUDE.md");
  assert.match(claude, /pm:managed/);
  assert.ok(claude.split("\n").length < ORDINARY_CLAUDE.split("\n").length);
  for (const line of ["- Never commit directly to main.", "- Do not delete files under data/ without explicit approval.", "- Production deploys require explicit approval from the owner."]) assert.ok(claude.includes(line), line);
  assert.match(claude, /Constitution version `1\.5\.0`/);
  // verbatim original preserved, knowledge modular and indexed
  assert.ok(has(root, ".project/knowledge/index.json"));
  const legacy = list(root, ".project/legacy").join("\n");
  assert.match(legacy, /^CLAUDE\.md\.[0-9a-f]{8}$/);
  assert.equal(read(root, `.project/legacy/${legacy}`), ORDINARY_CLAUDE);
  const s = pm(["kb", "search", root, "build", "and", "test", "--json"]);
  assert.ok(s.json.results.some((x) => /build-and-test/.test(x.id)));
  assert.equal(state(root).status, "complete");
});

test("dry run writes nothing", () => {
  const root = ordinaryProject(); const home = claudeHome();
  const before = full(root);
  const r = pm(["migrate", root, "--json", "--claude-dir", home]);
  assert.equal(r.code, 0);
  assert.equal(r.json.status, "dry-run");
  assert.deepEqual(full(root), before);
  assert.equal(has(root, ".project"), false);
});

test("apply without recorded authorization is refused", () => {
  const root = ordinaryProject(); const home = claudeHome();
  const before = full(root);
  const r = migrate(home, root);
  assert.equal(r.code, 2);
  assert.match(r.out, /no-layout-authorization/);
  assert.deepEqual(full(root), before);
});

test("repeated execution makes no changes", () => {
  const root = ordinaryProject(); const home = claudeHome();
  authorize(home, root);
  assert.equal(migrate(home, root).code, 0);
  const snapshot = full(root);
  const again = migrate(home, root);
  assert.equal(again.code, 0);
  assert.equal(again.json.status, "up-to-date");
  assert.deepEqual(full(root), snapshot);
});

test("uncommitted work is preserved, checkpointed in git, and restored exactly by rollback", () => {
  const root = ordinaryProject(); const home = claudeHome();
  put(root, "src/ledger.js", "export const add = (a, b) => a + b + 0; // uncommitted edit\n");
  put(root, "src/new-file.js", "// untracked new work\n");
  put(root, "CLAUDE.md", `${ORDINARY_CLAUDE}\n## Local note\nUncommitted instruction edit.\n`);
  const statusBefore = gitStatus(root);
  const before = full(root);
  authorize(home, root);
  const r = migrate(home, root);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(read(root, "src/ledger.js"), "export const add = (a, b) => a + b + 0; // uncommitted edit\n");
  assert.equal(read(root, "src/new-file.js"), "// untracked new work\n");
  const ref = sh(root, "git", ["for-each-ref", "--format=%(refname)", "refs/pm/checkpoints"]).out;
  assert.match(ref, /refs\/pm\/checkpoints\/m-/);
  // the checkpoint commit contains the uncommitted edits
  const snap = sh(root, "git", ["show", `${ref}:src/new-file.js`]).out;
  assert.equal(snap, "// untracked new work");
  const rb = pm(["rollback", root, "--claude-dir", home, "--json"]);
  assert.equal(rb.code, 0, rb.out + rb.err);
  assert.equal(rb.json.exactRestore, true);
  assert.deepEqual(digest(root), (() => { const b = { ...before }; for (const k of Object.keys(b)) if (k.startsWith(".project/migration/")) delete b[k]; return b; })());
  assert.equal(gitStatus(root).split("\n").filter((l) => !l.startsWith("?? .project/")).join("\n"), statusBefore);
});

test("interrupted migration can be resumed to completion", () => {
  const root = ordinaryProject(); const home = claudeHome();
  authorize(home, root);
  const r = migrate(home, root, [], { PM_FAIL_AFTER_STEP: "1" });
  assert.notEqual(r.code, 0);
  assert.equal(state(root).status, "applying");
  // a new migrate is refused while interrupted
  const blocked = migrate(home, root);
  assert.equal(blocked.code, 2);
  assert.match(blocked.out, /interrupted-migration/);
  const res = pm(["resume", root, "--json", "--claude-dir", home]);
  assert.equal(res.code, 0, res.out + res.err);
  assert.equal(state(root).status, "complete");
  assert.ok(res.json.report.ok);
});

test("interrupted migration can be rolled back with exact restore (mid-operation failure)", () => {
  const root = ordinaryProject(); const home = claudeHome();
  const before = digest(root);
  authorize(home, root);
  const r = migrate(home, root, [], { PM_FAIL_AFTER_OP: "3" });
  assert.notEqual(r.code, 0);
  assert.equal(state(root).status, "applying");
  const rb = pm(["rollback", root, "--claude-dir", home, "--json"]);
  assert.equal(rb.code, 0, rb.out + rb.err);
  assert.equal(rb.json.exactRestore, true);
  assert.deepEqual(digest(root), before);
  assert.equal(state(root).status, "rolled-back");
  // and the project can be migrated again afterwards
  assert.equal(migrate(home, root).code, 0);
});

test("rollback of a completed migration restores the original instructions exactly", () => {
  const root = ordinaryProject(); const home = claudeHome();
  const before = digest(root);
  authorize(home, root);
  assert.equal(migrate(home, root).code, 0);
  const rb = pm(["rollback", root, "--claude-dir", home, "--json"]);
  assert.equal(rb.json.exactRestore, true);
  assert.deepEqual(digest(root), before);
  assert.equal(read(root, "CLAUDE.md"), ORDINARY_CLAUDE);
});

test("later edits to migrated files are quarantined, not lost, on rollback", () => {
  const root = ordinaryProject(); const home = claudeHome();
  authorize(home, root);
  migrate(home, root);
  writeFileSync(join(root, "CLAUDE.md"), `${read(root, "CLAUDE.md")}\nHand edit after migration.\n`);
  const rb = pm(["rollback", root, "--claude-dir", home, "--json"]);
  assert.equal(rb.code, 0, rb.out);
  assert.ok(rb.json.actions.some((a) => a.action === "restored-after-quarantining-later-edit"));
  assert.ok(list(root, ".project/migration").some((d) => d.startsWith("m-")));
  const q = walkFiles(root, ".project/migration").filter((f) => /quarantine/.test(f) && f.endsWith("CLAUDE.md"))[0];
  assert.ok(q, "quarantined copy exists");
});

test("managed file edited after migration blocks re-migration until reconciled", () => {
  const root = ordinaryProject(); const home = claudeHome();
  authorize(home, root);
  migrate(home, root);
  writeFileSync(join(root, "CLAUDE.md"), `${read(root, "CLAUDE.md")}\nNew rule added by hand.\n`);
  const r = pm(["plan", root, "--claude-dir", home]);
  assert.equal(r.code, 2);
  assert.match(r.out, /managed-drift/);
  const prev = pm(["accept-drift", root, "--json", "--claude-dir", home]);
  assert.equal(prev.code, 0); assert.equal(prev.json.applied, false); assert.equal(prev.json.changes.length, 1);
  assert.equal(pm(["plan", root, "--claude-dir", home]).code, 2, "preview changes nothing");
  const noAuth = pm(["accept-drift", root, "--apply", "--json", "--claude-dir", home]); assert.match(noAuth.out + noAuth.err, /UNAUTHORIZED/);
  authorize(home, root, "accept-drift", { planHash: "00".repeat(32) });
  { const x = pm(["accept-drift", root, "--apply", "--json", "--claude-dir", home]); assert.match(x.out + x.err, /UNAUTHORIZED/, "a grant for a different drift hash does not apply"); }
  authorize(home, root, "accept-drift", { planHash: prev.json.driftHash });
  assert.equal(pm(["accept-drift", root, "--apply", "--json", "--claude-dir", home]).code, 0);
  assert.equal(pm(["plan", root, "--claude-dir", home]).code, 0);
});

test("missing knowledge sources are reported, never invented", () => {
  const root = tmp("missing-");
  put(root, "CLAUDE.md", `# Ghost Project\n\n## Overview\nSee [the spec](docs/spec.md) and \`docs/missing-notes.md\` for details.\n\n## Safeguards\n- Never expose credentials.\n`);
  put(root, "src/a.js", "1\n");
  gitInit(root);
  const home = claudeHome();
  authorize(home, root);
  const plan = pm(["plan", root, "--json", "--claude-dir", home]);
  assert.ok(plan.json.warnings.some((w) => w.code === "stale-references"));
  const r = migrate(home, root);
  assert.equal(r.code, 0, r.out + r.err);
  assert.ok(!has(root, "docs/spec.md"));
  assert.match(read(root, ".project/knowledge/claude-overview.md"), /docs\/spec\.md/);
});

test("duplicate instructions across CLAUDE.md and AGENTS.md are consolidated without loss", () => {
  const root = tmp("dup-");
  const shared = "Always run the full test suite before opening a pull request for review.";
  put(root, "CLAUDE.md", `# Dup Project\n\n## Workflow\n${shared}\n\n## Safeguards\n- Never force-push to shared branches.\n`);
  put(root, "AGENTS.md", `# Dup Project agents\n\n## Workflow\n${shared}\n\n## Safeguards\n- Do not rotate keys without approval.\n`);
  gitInit(root);
  const home = claudeHome();
  const plan = pm(["plan", root, "--json", "--claude-dir", home]);
  assert.ok(plan.json.warnings.some((w) => w.code === "duplicate-instructions"));
  authorize(home, root);
  const r = migrate(home, root);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(read(root, "CLAUDE.md"), /@AGENTS\.md/);
  const agents = read(root, "AGENTS.md");
  assert.ok(agents.includes("- Never force-push to shared branches."));
  assert.ok(agents.includes("- Do not rotate keys without approval."));
  assert.ok(r.json.report.checks.find((c) => c.name === "no-data-loss").status === "PASS");
});

test("conflicting same-named sections are both preserved and flagged", () => {
  const root = tmp("conflict-");
  put(root, "CLAUDE.md", "# P\n\n## Testing\nUse jest for all tests in this project.\n");
  put(root, "AGENTS.md", "# P\n\n## Testing\nUse vitest for all tests in this project.\n");
  gitInit(root);
  const home = claudeHome(); authorize(home, root);
  const plan = pm(["plan", root, "--json", "--claude-dir", home]);
  assert.ok(plan.json.warnings.some((w) => w.code === "conflicting-sections"));
  const r = migrate(home, root);
  assert.equal(r.code, 0, r.out);
  const all = grepFiles(root, ".project/knowledge", /jest|vitest/, { exclude: ["index.json"] });
  assert.equal(all.length, 2);
});

test("mixed project is detected and refused; separation report is read-only", () => {
  const root = tmp("mixed-");
  put(root, "CLAUDE.md", "# Grab Bag\n\n## Overview\nSeveral things live here.\n");
  put(root, "game-a/project.godot", "config_version=5\n"); put(root, "game-a/README.md", "# A\n");
  put(root, "tool-b/package.json", "{}\n"); put(root, "tool-b/index.js", "1\n");
  put(root, "mod-c/def.json", "{}\n"); put(root, "mod-c/data.lua", "x=1\n");
  gitInit(root);
  const home = claudeHome(); authorize(home, root);
  const before = full(root);
  const r = migrate(home, root);
  assert.equal(r.code, 2);
  assert.match(r.out, /mixed-project/);
  const rep = pm(["separation-report", root, "--json"]);
  assert.equal(rep.code, 0);
  assert.equal(rep.json.mixed, true);
  assert.equal(rep.json.rows.length, 3);
  assert.deepEqual(full(root), before);
});

test("special-handling exclusion list blocks a project by name", () => {
  const root = ordinaryProject(); const home = claudeHome();
  mkdirSync(join(home, "state"), { recursive: true });
  writeFileSync(join(home, "state", "pm-config.json"), JSON.stringify({ excluded: [{ match: basename(root).slice(0, 9), reason: "needs separate recovery" }] }));
  const r = pm(["plan", root, "--json", "--claude-dir", home]);
  assert.equal(r.code, 2);
  assert.ok(r.json.blockers.some((b) => b.code === "special-handling"));
});

test("backup copies and worktrees are classified and never migrated", () => {
  const root = ordinaryProject(); const home = claudeHome();
  const bak = `${root}-backup`;
  copyDir(root, bak);
  const wt = `${root}-wt`;
  sh(root, "git", ["worktree", "add", "-q", wt, "-b", "feature-x"]);
  const parent = join(root, "..");
  const d = pm(["discover", "--roots", [bak, wt, root].join(","), "--json", "--claude-dir", home]);
  const byRoot = Object.fromEntries(d.json.projects.map((p) => [p.root, p.role]));
  assert.equal(byRoot[root], "primary");
  assert.equal(byRoot[bak], "backup");
  assert.equal(byRoot[wt], "worktree");
  assert.equal(pm(["plan", bak, "--json", "--claude-dir", home]).code, 2);
  assert.equal(pm(["plan", wt, "--json", "--claude-dir", home]).code, 2);
  void parent;
});

test("secret-like content in instructions blocks migration without echoing values", () => {
  const root = tmp("secret-");
  put(root, "CLAUDE.md", "# S\n\n## Setup\napi_key = abcdef1234567890ABCDEF\n");
  gitInit(root);
  const home = claudeHome(); authorize(home, root);
  const r = migrate(home, root);
  assert.equal(r.code, 2);
  assert.match(r.out, /secret-like-content/);
  assert.ok(!r.out.includes("abcdef1234567890ABCDEF"));
  assert.ok(!has(root, ".project"));
});

test("project without instructions is a harmless no-op", () => {
  const root = tmp("bare-"); put(root, "src/a.js", "1\n"); gitInit(root);
  const home = claudeHome(); authorize(home, root);
  const r = migrate(home, root);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.json.status, "up-to-date");
  assert.ok(!has(root, ".project"));
});

test("non-git project migrates with file-level backup and exact rollback", () => {
  const root = tmp("nogit-"); put(root, "CLAUDE.md", ORDINARY_CLAUDE); put(root, "src/a.js", "1\n");
  const home = claudeHome(); authorize(home, root);
  const before = digest(root);
  assert.equal(migrate(home, root).code, 0);
  assert.equal(pm(["rollback", root, "--claude-dir", home, "--json"]).json.exactRestore, true);
  assert.deepEqual(digest(root), before);
});

test("CRLF instruction files keep their line endings", () => {
  const root = tmp("crlf-"); put(root, "CLAUDE.md", ORDINARY_CLAUDE.replace(/\n/g, "\r\n")); gitInit(root);
  const home = claudeHome(); authorize(home, root);
  assert.equal(migrate(home, root).code, 0);
  assert.ok(read(root, "CLAUDE.md").includes("\r\n"));
  assert.ok(!/[^\r]\n/.test(read(root, "CLAUDE.md")));
  rmSync(root, { recursive: true, force: true });
});
