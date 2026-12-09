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
