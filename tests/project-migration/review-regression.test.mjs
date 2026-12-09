// Regression tests for the independent adversarial reviews: controlled report output.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHome, ordinaryProject, pm, tmp } from "./fixtures.mjs";
import { full } from "./helpers.mjs";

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

