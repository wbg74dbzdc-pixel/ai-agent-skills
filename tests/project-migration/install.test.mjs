import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { claudeHome, pm } from "./fixtures.mjs";

const doInstall = (home) => { const d = pm(["install", "--json", "--claude-dir", home]); return pm(["install", "--apply", "--confirm", d.json.planHash, "--json", "--claude-dir", home]); };
const sha = (p) => createHash("sha256").update(readFileSync(p)).digest("hex");

test("install: dry-run by default, refused without authorization, never touches settings.json", () => {
  const home = claudeHome();
  const settings = sha(join(home, "settings.json"));
  let r = pm(["install", "--json", "--claude-dir", home]);
  assert.equal(r.json.applied, false); assert.ok(r.json.operations.length > 3);
  assert.ok(!existsSync(join(home, "skills")));
  r = pm(["install", "--apply", "--json", "--claude-dir", home]);
  assert.equal(r.code, 2, "needs the plan hash");
  r = pm(["install", "--apply", "--confirm", "0".repeat(64), "--json", "--claude-dir", home]);
  assert.equal(r.code, 2, "a wrong hash is refused");
  r = doInstall(home);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(sha(join(home, "settings.json")), settings, "settings and permissions preserved byte-for-byte");
  assert.ok(existsSync(join(home, "skills", "project-migration", "SKILL.md")));
  assert.ok(existsSync(join(home, "skills", "project-migration", "scripts", "pm.mjs")));
  assert.ok(existsSync(join(home, "governance", "approved-standards.json")));
  const md = readFileSync(join(home, "CLAUDE.md"), "utf8");
  assert.match(md, /# My global notes\n\nBe concise\./);
  assert.match(md, /pm:begin/);
  assert.ok(md.length < 1200, "global CLAUDE.md stays small");
});

test("install is idempotent and uninstall restores the original state", () => {
  const home = claudeHome();
  const before = readFileSync(join(home, "CLAUDE.md"), "utf8");
  const first = doInstall(home);
  const again = pm(["install", "--json", "--claude-dir", home]);
  assert.equal(again.json.operations.length, 0, "nothing left to do after install");
  const un = pm(["uninstall", "--confirm", first.json.installId, "--json", "--claude-dir", home]);
  assert.equal(un.code, 0, un.out + un.err);
  assert.equal(readFileSync(join(home, "CLAUDE.md"), "utf8"), before);
  assert.ok(!existsSync(join(home, "skills", "project-migration")));
  assert.ok(existsSync(join(home, "settings.json")));
});

test("uninstall does not clobber files the user changed after install", () => {
  const home = claudeHome();
  const first = doInstall(home);
  writeFileSync(join(home, "CLAUDE.md"), `${readFileSync(join(home, "CLAUDE.md"), "utf8")}\nUser line added later.\n`);
  const un = pm(["uninstall", "--confirm", first.json.installId, "--json", "--claude-dir", home]);
  assert.ok(un.json.actions.some((a) => /skipped: changed since install/.test(a.action)));
  assert.match(readFileSync(join(home, "CLAUDE.md"), "utf8"), /User line added later/);
});

test("reinstall after a skill update refreshes managed files only", () => {
  const home = claudeHome();
  doInstall(home);
  writeFileSync(join(home, "skills", "project-migration", "SKILL.md"), "stale\n");
  const plan = pm(["install", "--json", "--claude-dir", home]);
  assert.deepEqual(plan.json.operations.map((o) => o.op), ["modify"]);
});
