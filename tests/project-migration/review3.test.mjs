// Regression tests for independent review #3 that still apply after the hybrid simplification.
import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHome, put, tmp, pm, gitInit } from "./fixtures.mjs";
import { resolvePin } from "../../skills/project-migration/scripts/lib/standards.mjs";

test("D5: repository-controlled fsmonitor and hooks never run during read-only inspection", () => {
  const root = tmp("fsm-"); put(root, "CLAUDE.md", "# P\n\nNever delete saves.\n"); gitInit(root);
  const flag = join(tmp("flag-"), "ran"); const script = join(tmp("scr-"), "mon.sh");
  writeFileSync(script, `#!/bin/sh\ntouch "${flag}"\n`, { mode: 0o755 });
  writeFileSync(join(root, ".git", "config"), readFileSync(join(root, ".git", "config"), "utf8") + `\n[core]\n\tfsmonitor = ${script}\n`);
  for (const c of [["discover", root], ["inventory", root], ["triage", root], ["status", root], ["separation-report", root]]) pm(c);
  assert.ok(!existsSync(flag), "fsmonitor hook executed");
});

test("D8: an installed snapshot that is not on the approval ledger does not resolve", () => {
  const home = claudeHome();
  const base = join(home, "governance"); mkdirSync(base, { recursive: true });
  const r = resolvePin({ claudeDir: home, pin: { version: "9.9.9", commit: "a".repeat(40) } });
  assert.ok(["missing", "unapproved"].includes(r.status));
  assert.notEqual(r.status, "resolved");
});
