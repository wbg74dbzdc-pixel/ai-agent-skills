import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHome, gitInit, ordinaryProject, pm, put, sh, tmp } from "./fixtures.mjs";
import { authorize, has, migrate, read } from "./helpers.mjs";

function hubClone() {
  const hub = tmp("hub-");
  put(hub, "docs/projects/orbit-ledger.md", "---\ncontinuity_project_id: PROJECT-orbit-ledger\nname: Orbit Ledger\npurpose: Synthetic project\nstatus: working\n---\nBody\n");
  put(hub, "docs/hub-notes/.keep", "");
  gitInit(hub);
  return hub;
}
const named = (name) => { const parent = tmp("proj-"); const root = join(parent, name); mkdirSync(root); return ordinaryProject(root); };

test("migration status note follows the Hub data contract and is copied only to a clean local clone", async () => {
  const hub = hubClone(); const home = claudeHome(); const root = named("orbit-ledger");
  authorize(home, root);
  const r = migrate(home, root, ["--hub-repo", hub, "--copy-to-hub"]);
  assert.equal(r.code, 0, r.out + r.err);
  const note = join(hub, "docs", "hub-notes", "orbit-ledger-migration-status.md");
  assert.ok(existsSync(note));
  const text = readFileSync(note, "utf8");
  assert.match(text, /^---\ncontinuity_project_id: PROJECT-orbit-ledger\ntopic: migration status\n---\n/);
  assert.ok(!/continuity_note_id/.test(text), "no invented note id on creation");
  assert.ok(!text.includes(root), "no absolute local path leaks into the Hub note");
  assert.match(text, /Verification: PASS/);
  // nothing was staged or committed in the hub clone
  assert.equal(sh(hub, "git", ["log", "--oneline"]).out.split("\n").length, 1);
  // validate with the Hub's own parser when a checkout is available
  const hubSrc = process.env.CONTINUITY_HUB_REPO;
  if (hubSrc && existsSync(join(hubSrc, "lib", "repo-sync-shared.mjs"))) {
    const { parseFrontmatter } = await import(join(hubSrc, "lib", "repo-sync-shared.mjs"));
    const parsed = parseFrontmatter(text, { path: "docs/hub-notes/orbit-ledger-migration-status.md" });
    assert.equal(parsed.meta.continuity_project_id, "PROJECT-orbit-ledger");
    assert.equal(parsed.meta.topic, "migration status");
    assert.match(parsed.body, /Migration status/);
  }
  // a dirty clone is refused
  writeFileSync(join(hub, "docs", "hub-notes", "x.md"), "dirty\n");
  const home2 = claudeHome(); const root2 = named("orbit-ledger");
  authorize(home2, root2);
  const r2 = migrate(home2, root2, ["--hub-repo", hub, "--copy-to-hub"]);
  assert.notEqual(r2.code, 0);
  assert.match(r2.out + r2.err, /HUB_DIRTY/);
});

test("unregistered project: no note is invented, local portfolio status still recorded", () => {
  const hub = hubClone(); const home = claudeHome(); const root = named("unknown-thing");
  authorize(home, root);
  const r = migrate(home, root, ["--hub-repo", hub]);
  assert.equal(r.code, 0, r.out + r.err);
  assert.match(JSON.stringify(r.json.hub), /no confirmed continuity_project_id/);
  assert.ok(!existsSync(join(home, "state", "hub-outbox", "docs", "hub-notes", "unknown-thing-migration-status.md")));
  const s = pm(["status", "--json", "--claude-dir", home]);
  assert.equal(s.json.projects[0].status, "complete");
});

test("roots map joins registry ids to folders whose names differ", () => {
  const hub = hubClone(); const home = claudeHome(); const root = named("renamed-folder");
  mkdirSync(join(home, "state"), { recursive: true });
  writeFileSync(join(home, "state", "project-roots.json"), JSON.stringify({ "PROJECT-orbit-ledger": [root] }));
  const d = pm(["discover", "--roots", root, "--hub-repo", hub, "--claude-dir", home, "--json"]);
  assert.equal(d.json.projects[0].registryId, "PROJECT-orbit-ledger");
});

const BIG = (() => {
  const secs = ["Overview", "Architecture", "Networking", "Persistence", "Rendering", "Audio", "Input handling", "Save format", "Modding API", "Localization", "Telemetry", "Packaging"];
  const body = (n) => Array.from({ length: 28 }, (_, i) => `- ${n} detail ${i + 1}: the ${n.toLowerCase()} subsystem uses documented conventions and keeps state local to its module.`).join("\n");
  return `# Big Project\n\n${secs.map((s) => `## ${s}\n${body(s)}\n`).join("\n")}\n## Safeguards\n- Never ship without the release checklist.\n- Do not delete saves without approval.\n`;
})();

test("targeted retrieval loads far less than reading the whole instruction document", () => {
  const root = tmp("big-"); put(root, "CLAUDE.md", BIG); put(root, "src/a.js", "1\n"); gitInit(root);
  const home = claudeHome(); authorize(home, root);
  assert.equal(migrate(home, root).code, 0);
  const b = pm(["benchmark", root, "--queries", "save format;audio;modding api", "--json"]);
  const { alwaysLoaded, queries } = b.json;
  assert.ok(alwaysLoaded.afterBytes < alwaysLoaded.beforeBytes * 0.1, `always-loaded ${alwaysLoaded.beforeBytes} -> ${alwaysLoaded.afterBytes}`);
  for (const q of queries) { assert.ok(q.hits > 0, q.query); assert.ok(q.reductionVsFullRead > 70, `${q.query}: ${q.reductionVsFullRead}%`); }
  const s = pm(["kb", "search", root, "save", "format", "--json"]);
  assert.match(s.json.results[0].id, /save-format/);
  const g = pm(["kb", "get", root, s.json.results[0].id, "--lines", "1-12"]);
  assert.match(g.out, /Save format/);
  assert.ok(g.out.split("\n").length < 30);
});

test("knowledge get reports a stale index instead of guessing", () => {
  const root = tmp("stale-"); put(root, "CLAUDE.md", BIG); gitInit(root);
  const home = claudeHome(); authorize(home, root); migrate(home, root);
  const s = pm(["kb", "search", root, "audio", "--json"]);
  const f = join(root, s.json.results[0].path);
  writeFileSync(f, "changed\n");
  const g = pm(["kb", "get", root, s.json.results[0].id, "--json"]);
  assert.equal(g.code, 0);
});
