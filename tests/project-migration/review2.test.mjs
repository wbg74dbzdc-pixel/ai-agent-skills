// Regression tests for review #2 (resume/rollback integrity).
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { claudeHome, ordinaryProject, pm } from "./fixtures.mjs";
import { authorize, digest, migrate, state } from "./helpers.mjs";

function interrupted(n) {
  const root = ordinaryProject(); const home = claudeHome(); const before = digest(root);
  authorize(home, root);
  const r = migrate(home, root, [], { PM_FAIL_AFTER_OP: String(n) });
  assert.notEqual(r.code, 0);
  return { root, home, before };
}

test("crash after any op, then resume, then rollback restores exactly (including modify ops)", () => {
  for (const n of [0, 1, 2, 3, 4, 5]) {
    const { root, home, before } = interrupted(n);
    if (state(root).status !== "applying") continue;
    const res = pm(["resume", root, "--claude-dir", home, "--json"]);
    assert.equal(res.code, 0, `n=${n} ${res.out}${res.err}`);
    const rb = pm(["rollback", root, "--claude-dir", home, "--json"]);
    assert.equal(rb.code, 0, `n=${n} ${rb.out}${rb.err}`);
    assert.deepEqual(digest(root), before, `n=${n}`);
  }
});

test("resume refuses a plan edited after the run started (forged plan)", () => {
  const { root, home } = interrupted(1);
  const pf = join(root, ".project/migration", state(root).id, "plan.json");
  const plan = JSON.parse(readFileSync(pf, "utf8"));
  plan._steps[0].ops.push({ op: "create", path: "AGENTS.md", content: "evil" });
  writeFileSync(pf, JSON.stringify(plan));
  const r = pm(["resume", root, "--claude-dir", home, "--json"]);
  assert.notEqual(r.code, 0);
  assert.match(r.out + r.err, /PLAN_TAMPERED/);
});

test("resume and rollback refuse a run with no record outside the project", () => {
  const { root } = interrupted(1);
  const other = claudeHome();
  for (const c of ["resume", "rollback"]) { const r = pm([c, root, "--claude-dir", other, "--json"]); assert.match(r.out + r.err, /RUN_UNRECORDED/); }
});

test("resume refuses when a not-yet-written source changed after the crash", () => {
  const { root, home } = interrupted(0);
  const files = readdirSync(root).filter((f) => /\.md$/i.test(f));
  assert.ok(files.length);
  for (const f of files) { const p = join(root, f); try { writeFileSync(p, `${readFileSync(p, "utf8")}\nedited after crash\n`); } catch { /* ignore */ } }
  const r = pm(["resume", root, "--claude-dir", home, "--json"]);
  assert.notEqual(r.code, 0);
});

import { existsSync, mkdirSync } from "node:fs";
import { tmp } from "./fixtures.mjs";

test("separation-report --out refuses the project and its sibling-prefix lookalikes, writes only outside", () => {
  const root = ordinaryProject(); const sibling = `${root}-evil`; mkdirSync(sibling, { recursive: true });
  const r = pm(["separation-report", root, "--out", join(root, "x.md")]); assert.notEqual(r.code, 0);
  assert.ok(!existsSync(join(root, "x.md")));
  const ok = pm(["separation-report", root, "--out", join(sibling, "x.md")]); assert.equal(ok.code, 0); // a sibling is outside the project
});

test("uninstall refuses a tampered manifest (path outside .claude, bad id, settings.json) and needs authorization", () => {
  const home = claudeHome(); authorize(home, "x", "global-install");
  assert.equal(pm(["install", "--apply", "--json", "--claude-dir", home]).code, 0);
  const bdir = join(home, "backups"); const id = readdirSync(bdir).find((d) => d.startsWith("install-"));
  const mf = join(bdir, id, "manifest.json"); const m = JSON.parse(readFileSync(mf, "utf8"));
  const victim = join(tmp("victim-"), "v.txt"); writeFileSync(victim, "keep");
  m.files.push({ path: victim, before: null, after: null });
  writeFileSync(mf, JSON.stringify(m));
  const r = pm(["uninstall", "--json", "--claude-dir", home]);
  assert.notEqual(r.code, 0); assert.match(r.out + r.err, /UNSAFE_MANIFEST/);
  assert.equal(readFileSync(victim, "utf8"), "keep");
  const bad = pm(["uninstall", "--id", "../../x", "--json", "--claude-dir", home]);
  assert.match(bad.out + bad.err, /BAD_INSTALL_ID/);
  const noauth = pm(["uninstall", "--json", "--claude-dir", claudeHome()]);
  assert.match(noauth.out + noauth.err, /UNAUTHORIZED/);
});

test("repeat install writes no empty manifest, so uninstall after it still undoes the real install", () => {
  const home = claudeHome(); authorize(home, "x", "global-install");
  pm(["install", "--apply", "--json", "--claude-dir", home]);
  const again = pm(["install", "--apply", "--json", "--claude-dir", home]);
  assert.equal(again.code, 0);
  assert.equal(readdirSync(join(home, "backups")).filter((d) => d.startsWith("install-")).length, 1);
  const un = pm(["uninstall", "--json", "--claude-dir", home]);
  assert.equal(un.code, 0, un.out + un.err);
  assert.ok(!existsSync(join(home, "skills", "project-migration")));
});

import { put } from "./fixtures.mjs";
test("near-duplicate safeguard lines (case/whitespace) do not cause a false verify failure", () => {
  const root = ordinaryProject(); const home = claudeHome();
  put(root, "CLAUDE.md", `${readFileSync(join(root, "CLAUDE.md"), "utf8")}\n\n- Never push to main\n- NEVER  push to main\n`);
  authorize(home, root);
  const r = migrate(home, root);
  assert.equal(r.code, 0, r.out + r.err);
});
