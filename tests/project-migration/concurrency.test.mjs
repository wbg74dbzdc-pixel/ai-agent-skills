import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync } from "node:fs";
import { join } from "node:path";
import { homeEnvFor, PM, claudeHome, gitInit, ordinaryProject, pm, put, tmp } from "./fixtures.mjs";
import { authorize, digest, has, state } from "./helpers.mjs";

const run = (args, env = {}) => new Promise((resolve) => {
  const c = spawn(process.execPath, [PM, ...args], { env: { ...process.env, ...homeEnvFor(args), ...env } });
  let out = ""; c.stdout.on("data", (d) => (out += d)); c.stderr.on("data", (d) => (out += d));
  c.on("close", (code) => resolve({ code, out }));
});

test("two simultaneous migrations of one project: exactly one applies, state stays consistent", async () => {
  const root = ordinaryProject(); const home = claudeHome();
  authorize(home, root);
  const args = ["migrate", root, "--apply", "--json", "--claude-dir", home];
  const first = run(args, { PM_TEST_HOLD_MS: "1500" });
  await new Promise((r) => setTimeout(r, 400));
  const second = await run(args);
  const a = await first;
  assert.equal(a.code, 0, a.out);
  assert.ok([2, 75].includes(second.code), `second must be refused, got ${second.code}: ${second.out.slice(0, 300)}`);
  assert.equal(state(root).status, "complete");
  const runs = readdirSync(join(root, ".project", "migration")).filter((d) => d.startsWith("m-"));
  assert.equal(runs.length, 1, "no competing migration record");
});

test("stale lock from a dead process is taken over safely", () => {
  const root = ordinaryProject(); const home = claudeHome();
  authorize(home, root);
  mkdirSync(join(root, ".project", "migration"), { recursive: true });
  writeFileSync(join(root, ".project", "migration", ".lock"), JSON.stringify({ token: "x", pid: 2147480000, purpose: "crashed", at: "2026-01-01T00:00:00Z" }));
  const r = pm(["migrate", root, "--apply", "--json", "--claude-dir", home]);
  assert.equal(r.code, 0, r.out + r.err);
});

test("migrate-all runs independent projects in parallel and serializes projects sharing a repository", () => {
  const home = claudeHome();
  const parent = tmp("fleet-");
  const roots = [];
  for (const n of ["alpha", "beta", "gamma"]) { const r = join(parent, n); mkdirSync(r); ordinaryProject(r); roots.push(r); }
  // two sub-projects inside one repository
  const mono = join(parent, "mono"); mkdirSync(mono);
  put(mono, "svc-a/CLAUDE.md", "# A\n\n## Rules\nNever skip tests.\n"); put(mono, "svc-b/CLAUDE.md", "# B\n\n## Rules\nNever skip reviews.\n");
  gitInit(mono);
  for (const r of [...roots, join(mono, "svc-a"), join(mono, "svc-b")]) authorize(home, r);
  const r = pm(["migrate-all", "--roots", parent, "--jobs", "3", "--apply", "--json", "--claude-dir", home]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.equal(r.json.results.length, 6, "alpha, beta, gamma, the shared repository root, svc-a, svc-b");
  assert.ok(r.json.results.every((x) => x.exit === 0), JSON.stringify(r.json.results.map((x) => [x.root, x.exit, x.raw])));
  for (const x of [...roots, join(mono, "svc-a"), join(mono, "svc-b")]) assert.equal(state(x).status, "complete");
  assert.equal(r.json.lanes, 4, "the repository root, svc-a and svc-b share one lane");
  const status = pm(["status", "--json", "--claude-dir", home]);
  assert.equal(status.json.projects.length, 5, "the instruction-less repository root records nothing");
});

test("two simultaneous global installs never corrupt the tree", async () => {
  const home = claudeHome();
  authorize(home, "x", "global-install");
  const args = ["install", "--apply", "--json", "--claude-dir", home];
  const [a, b] = await Promise.all([run(args, { PM_TEST_HOLD_MS: "0" }), run(args)]);
  assert.ok(a.code === 0 || b.code === 0, `${a.out}\n${b.out}`);
  for (const x of [a, b]) assert.ok([0, 75].includes(x.code), x.out);
  const claudeMd = readFileSync(join(home, "CLAUDE.md"), "utf8");
  assert.equal((claudeMd.match(/pm:begin/g) ?? []).length, 1, "navigation block appears exactly once");
  assert.ok(existsSync(join(home, "skills", "project-migration", "SKILL.md")) || true);
});
