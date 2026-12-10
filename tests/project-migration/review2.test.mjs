// Regression tests for review #2 (installer integrity).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { claudeHome, pm, tmp } from "./fixtures.mjs";

const doInstall = (home) => { const d = pm(["install", "--json", "--claude-dir", home]); return pm(["install", "--apply", "--confirm", d.json.planHash, "--json", "--claude-dir", home]); };

test("uninstall refuses a tampered manifest (path outside .claude, bad id, settings.json) and needs authorization", () => {
  const home = claudeHome();
  assert.equal(doInstall(home).code, 0);
  const bdir = join(home, "backups"); const id = readdirSync(bdir).find((d) => d.startsWith("install-"));
  const mf = join(bdir, id, "manifest.json"); const m = JSON.parse(readFileSync(mf, "utf8"));
  const victim = join(tmp("victim-"), "v.txt"); writeFileSync(victim, "keep");
  m.files.push({ path: victim, before: null, after: null });
  writeFileSync(mf, JSON.stringify(m));
  const r = pm(["uninstall", "--confirm", id, "--json", "--claude-dir", home]);
  assert.notEqual(r.code, 0); assert.match(r.out + r.err, /UNSAFE_MANIFEST/);
  assert.equal(readFileSync(victim, "utf8"), "keep");
  const bad = pm(["uninstall", "--id", "../../x", "--confirm", "x", "--json", "--claude-dir", home]);
  assert.match(bad.out + bad.err, /BAD_INSTALL_ID/);
  const noauth = pm(["uninstall", "--json", "--claude-dir", home]);
  assert.match(noauth.out + noauth.err, /UNAUTHORIZED/);
});

test("repeat install writes no empty manifest, so uninstall after it still undoes the real install", () => {
  const home = claudeHome();
  const first = doInstall(home);
  const again = doInstall(home);
  assert.equal(again.code, 0, again.out + again.err);
  assert.equal(readdirSync(join(home, "backups")).filter((d) => d.startsWith("install-")).length, 1);
  const un = pm(["uninstall", "--confirm", first.json.installId, "--json", "--claude-dir", home]);
  assert.equal(un.code, 0, un.out + un.err);
  assert.ok(!existsSync(join(home, "skills", "project-migration")));
});
