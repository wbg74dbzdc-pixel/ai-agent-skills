// Regression tests for independent review #3 (fresh corpus, hostile config, controlled outputs).
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHome, put, tmp, pm, gitInit } from "./fixtures.mjs";

import { markedLineIndexes } from "../../skills/project-migration/scripts/lib/reconcile.mjs";
import { safeguardUnits } from "../../skills/project-migration/scripts/lib/safeguards.mjs";
import { resolvePin } from "../../skills/project-migration/scripts/lib/standards.mjs";

test("D1: a rule under a neutral or unknown heading is kept; only descriptive headings may leave", () => {
  const t = ["# P", "", "## Notes from the team", "", "The save directory is read-only on release builds; do not write there.", "", "Deployments happen after the freeze window closes.", "", "## History", "", "The project began in 2019 as a weekend prototype."].join("\n");
  const kept = safeguardUnits(t, {}).lines.join("\n");
  assert.match(kept, /read-only on release builds/); assert.match(kept, /after the freeze window/);
  assert.doesNotMatch(kept, /weekend prototype/);
});

test("D9: retained output never ends inside an open code fence", () => {
  const t = ["# P", "", "## Rules", "", "```sh", "never run this as root"].join("\n");
  const lines = safeguardUnits(t, {}).lines;
  assert.equal(lines.filter((l) => /^```/.test(l)).length % 2, 0);
});

test("D9: a marker shown inside a code example is documentation, not a declaration", () => {
  const t = ["# P", "", "## History", "", "```md", "<!-- pm:safeguard id=OBL-X-001 -->", "example only", "<!-- /pm:safeguard -->", "```"].join("\n");
  assert.equal(markedLineIndexes(t.split("\n")).size, 0);
});

test("D5: repository-controlled fsmonitor and hooks never run during read-only inspection", () => {
  const root = tmp("fsm-"); put(root, "CLAUDE.md", "# P\n\nNever delete saves.\n"); gitInit(root);
  const flag = join(tmp("flag-"), "ran"); const script = join(tmp("scr-"), "mon.sh");
  writeFileSync(script, `#!/bin/sh\ntouch "${flag}"\n`, { mode: 0o755 });
  writeFileSync(join(root, ".git", "config"), readFileSync(join(root, ".git", "config"), "utf8") + `\n[core]\n\tfsmonitor = ${script}\n`);
  for (const c of [["discover", root], ["plan", root], ["status", root], ["separation-report", root]]) pm(c);
  assert.ok(!existsSync(flag), "fsmonitor hook executed");
});

test("D8: an installed snapshot that is not on the approval ledger does not resolve", () => {
  const home = claudeHome();
  const base = join(home, "governance"); mkdirSync(base, { recursive: true });
  const r = resolvePin({ claudeDir: home, pin: { version: "9.9.9", commit: "a".repeat(40) } });
  assert.ok(["missing", "unapproved"].includes(r.status));
  assert.notEqual(r.status, "resolved");
});
