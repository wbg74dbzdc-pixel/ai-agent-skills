// Regression tests for defects found by the independent adversarial review (2026-12-09).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PM, claudeHome, gitInit, ordinaryProject, pm, put, tmp } from "./fixtures.mjs";
import { authorize, full, list, migrate, read, state } from "./helpers.mjs";
import { buildPlan } from "../../skills/project-migration/scripts/lib/plan.mjs";
import { runMigration } from "../../skills/project-migration/scripts/lib/migrate.mjs";

const profile = JSON.parse(readFileSync(new URL("../../skills/project-migration/profiles/file-first-v1.json", import.meta.url), "utf8"));
const migrated = () => { const root = ordinaryProject(); const home = claudeHome(); authorize(home, root); assert.equal(migrate(home, root).code, 0); return { root, home }; };

test("separation-report --out accepts only a bare .md name, writes into the reports folder, never overwrites or follows links", () => {
  const root = ordinaryProject(); const before = full(root); const home = claudeHome();
  for (const bad of [join(root, "x.md"), "../x.md", "a/b.md", "settings.json", ".md", "x.md\\y.md"]) {
    const r = pm(["separation-report", root, "--out", bad, "--claude-dir", home]);
    assert.notEqual(r.code, 0, bad); assert.match(r.out + r.err, /UNSAFE_OUT/, bad);
  }
  assert.deepEqual(full(root), before, "project untouched");
  const ok = pm(["separation-report", root, "--out", "sep.md", "--claude-dir", home]);
  assert.equal(ok.code, 0, ok.err); assert.ok(existsSync(join(home, "state", "reports", "sep.md"))); assert.deepEqual(full(root), before);
  const again = pm(["separation-report", root, "--out", "sep.md", "--claude-dir", home]);
  assert.notEqual(again.code, 0); assert.match(again.out + again.err, /OUT_EXISTS/);
  const victim = join(tmp(), "victim.txt"); writeFileSync(victim, "keep");
  try { symlinkSync(victim, join(home, "state", "reports", "link.md")); const l = pm(["separation-report", root, "--out", "link.md", "--claude-dir", home]); assert.notEqual(l.code, 0); assert.equal(readFileSync(victim, "utf8"), "keep"); } catch (e) { if (e.code !== "EPERM") throw e; }
});

test("kb get refuses index paths that leave the project", () => {
  const { root } = migrated();
  const outside = join(tmp(), "secret.txt"); writeFileSync(outside, "TOP-SECRET");
  const idxPath = join(root, ".project/knowledge/index.json");
  const idx = JSON.parse(readFileSync(idxPath, "utf8"));
  idx.entries.push({ id: "K-evil", path: `../../${outside.replace(/^[\\/]+/, "")}`, title: "x", kind: "x", terms: [] });
  idx.entries.push({ id: "K-abs", path: outside, title: "x", kind: "x", terms: [] });
  writeFileSync(idxPath, JSON.stringify(idx));
  for (const id of ["K-evil", "K-abs"]) { const r = pm(["kb", "get", root, id, "--json"]); assert.ok(!/TOP-SECRET/.test(r.out + r.err), id); }
});

test("resume and rollback refuse crafted state, plan and journal paths", () => {
  const root = ordinaryProject(); const home = claudeHome(); authorize(home, root);
  const outside = join(tmp(), "escaped.txt");
  const mig = join(root, ".project/migration/m-abc-123456"); mkdirSync(mig, { recursive: true });
  const rel = `../../../${outside.replace(/^[\\/]+/, "")}`;
  writeFileSync(join(root, ".project/migration/state.json"), JSON.stringify({ id: "m-abc-123456", status: "applying" }));
  writeFileSync(join(mig, "plan.json"), JSON.stringify({ _steps: [{ name: "x", ops: [{ op: "create", path: rel, content: "pwn" }] }] }));
  const r = pm(["resume", root, "--claude-dir", home, "--json"]);
  assert.notEqual(r.code, 0); assert.ok(!existsSync(outside));
  writeFileSync(join(root, ".project/migration/state.json"), JSON.stringify({ id: "../evil", status: "applying" }));
  assert.notEqual(pm(["resume", root, "--claude-dir", home, "--json"]).code, 0);
  writeFileSync(outside, "victim");
  writeFileSync(join(root, ".project/migration/state.json"), JSON.stringify({ id: "m-abc-123456", status: "complete" }));
  const h = JSON.stringify({ type: "op", status: "done", op: "create", path: rel, beforeSha: null, afterSha: require_sha("victim") });
  writeFileSync(join(mig, "journal.jsonl"), `${h}\n`);
  const rb = pm(["rollback", root, "--claude-dir", home, "--json"]);
  assert.notEqual(rb.code, 0); assert.equal(readFileSync(outside, "utf8"), "victim");
});
import { createHash } from "node:crypto";
function require_sha(t) { return createHash("sha256").update(t).digest("hex"); }

test("a plan made before the instruction file changed is refused under the lock", () => {
  const root = ordinaryProject(); const home = claudeHome();
  const args = { root, claudeDir: home, profile, target: null };
  const plan = buildPlan(args);
  writeFileSync(join(root, "CLAUDE.md"), `${readFileSync(join(root, "CLAUDE.md"), "utf8")}\n- Never push to prod without approval from Dana.\n`);
  assert.throws(() => runMigration({ root, profile, plan, claudeDir: home, apply: true, replan: () => buildPlan(args) }), /PLAN_STALE|changed after the plan/);
  assert.ok(!existsSync(join(root, ".project/knowledge")));
});

test("safeguards phrased in many ways, under sub-headings and as continuation lines, are all retained", () => {
  const root = tmp("sg-"); const home = claudeHome();
  const lines = ["Always ask Dana before touching billing", "Production database is read-only.", "Don’t force-push", "No direct pushes to main.", "Shall not modify vendor code", "Cannot be run against live.", "Only the release manager may tag releases.", "Avoid deleting data files."];
  put(root, "CLAUDE.md", `# Proj\n\n## Notes\n\nNever\npush on friday\n\n${lines.map((l) => `- ${l}`).join("\n")}\n\n## Tools\n\n### Safety\n\nBackups must be verified before cleanup.\nRestores are tested monthly.\n\n### Build\n\nRun npm test.\n`);
  gitInit(root); authorize(home, root);
  const r = migrate(home, root); assert.equal(r.code, 0, r.out + r.err);
  const claude = read(root, "CLAUDE.md");
  for (const l of lines) assert.ok(claude.includes(l), `missing: ${l}`);
  assert.ok(claude.includes("push on friday")); assert.ok(claude.includes("Backups must be verified")); assert.ok(claude.includes("Restores are tested monthly."));
});

test("legacy copies are byte-exact for BOM files; UTF-16 and Latin-1 sources are refused", () => {
  const root = tmp("enc-"); const home = claudeHome();
  const bom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from("# P\r\n\r\n- Never deploy on Friday.\r\n")]);
  mkdirSync(root, { recursive: true }); writeFileSync(join(root, "CLAUDE.md"), bom); gitInit(root); authorize(home, root);
  assert.equal(migrate(home, root).code, 0);
  const f = list(root, ".project/legacy")[0];
  assert.ok(readFileSync(join(root, ".project/legacy", f)).equals(bom));
  for (const [name, buf] of [["u16", Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from("# P\n- Never push.\n", "utf16le")])], ["l1", Buffer.from("# P\n- Never caf\xe9 deploy.\n", "latin1")]]) {
    const r2 = tmp(`${name}-`); writeFileSync(join(r2, "CLAUDE.md"), buf); gitInit(r2); authorize(home, r2);
    const out = pm(["migrate", r2, "--apply", "--json", "--claude-dir", home]);
    assert.equal(out.code, 2, name); assert.ok(!existsSync(join(r2, ".project/knowledge")), name);
  }
});

test("CLAUDE.local.md is never migrated into tracked files and does not break reruns", () => {
  const root = ordinaryProject(); const home = claudeHome();
  put(root, "CLAUDE.local.md", "# Mine\n\n- Do not tell the team about my sandbox.\n");
  authorize(home, root);
  assert.equal(migrate(home, root).code, 0);
  assert.ok(!read(root, "CLAUDE.md").includes("sandbox"));
  for (const f of list(root, ".project/knowledge")) assert.ok(!read(root, `.project/knowledge/${f}`).includes("sandbox"));
  const again = migrate(home, root); assert.equal(again.code, 0, again.out + again.err);
});

test("rolling back a second migration keeps the first in force; a second rollback restores the original", () => {
  const root = ordinaryProject(); const home = claudeHome(); authorize(home, root);
  const original = read(root, "CLAUDE.md");
  assert.equal(migrate(home, root).code, 0);
  put(root, "docs/extra-notes.md", "# Extra notes\n\nSomething new.\n");
  authorize(home, root); // a different plan needs its own plan-bound authorization
  const second = migrate(home, root);
  assert.equal(second.json?.status, "complete", second.out + second.err);
  const rb1 = pm(["rollback", root, "--claude-dir", home, "--json"]);
  assert.equal(rb1.json.exactRestore, true); assert.ok(rb1.json.restoredTo);
  assert.equal(state(root).status, "complete");
  assert.match(read(root, "CLAUDE.md"), /pm:managed/);
  const rb2 = pm(["rollback", root, "--claude-dir", home, "--json"]);
  assert.equal(read(root, "CLAUDE.md"), original);
  assert.deepEqual(rb2.json.differences, ["docs/extra-notes.md"]); // only the file the user added after the first migration
});

test("a symlinked instruction file is a blocker, not a silent rewrite", () => {
  const root = tmp("sym-"); const home = claudeHome();
  put(root, "AGENTS.md", "# P\n\n- Never push.\n");
  try { symlinkSync("AGENTS.md", join(root, "CLAUDE.md")); } catch { return; } // symlinks may be unavailable (Windows without privilege)
  gitInit(root); authorize(home, root);
  const r = pm(["migrate", root, "--apply", "--json", "--claude-dir", home]);
  assert.equal(r.code, 2); assert.match(r.out + r.err, /symlink-target/);
});
