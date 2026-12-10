import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { homeEnvFor, PM, claudeHome, pm } from "./fixtures.mjs";

const run = (args, env = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, [PM, ...args], { env: { ...process.env, ...homeEnvFor(args), ...env } });
  let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d));
  c.on("close", (code) => resolve({ code, out }));
});

test("two simultaneous global installs never corrupt the tree", async () => {
  const home = claudeHome();
  const d = pm(["install", "--json", "--claude-dir", home]);
  const args = ["install", "--apply", "--confirm", d.json.planHash, "--json", "--claude-dir", home];
  const [a, b] = await Promise.all([run(args), run(args)]);
  assert.ok(a.code === 0 || b.code === 0, `${a.out}\n${b.out}`);
  for (const x of [a, b]) assert.ok([0, 2, 75].includes(x.code), x.out);
  const claudeMd = readFileSync(join(home, "CLAUDE.md"), "utf8");
  assert.equal((claudeMd.match(/pm:begin/g) ?? []).length, 1, "navigation block appears exactly once");
  assert.ok(existsSync(join(home, "skills", "project-migration", "SKILL.md")));
});
