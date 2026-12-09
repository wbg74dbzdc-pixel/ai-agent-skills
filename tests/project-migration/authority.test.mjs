// Authority model: plan-bound grants, owner-terminal gate, trusted roots, read-only commands, blocker messages.
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHome, gitInit, ordinaryProject, pm, put, tmp } from "./fixtures.mjs";
import { authorize, migrate, state } from "./helpers.mjs";

function everything(root, rel = "") { // every file under root including .git, with size+content hash
  const out = {};
  for (const e of readdirSync(join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) Object.assign(out, everything(root, r));
    else out[r] = createHash("sha256").update(readFileSync(join(root, r))).digest("hex");
  }
  return out;
}

test("authorize/revoke/trust-root refuse to run without an interactive terminal", () => {
  const home = claudeHome(); const root = ordinaryProject();
  for (const args of [["authorize", "--scope", "global-install", "--target", "x", "--by", "me"], ["revoke", "auth-x"], ["trust-root", "--dir", tmp()]]) {
    const r = pm([...args, "--claude-dir", home]);
    assert.notEqual(r.code, 0); assert.match(r.out + r.err, /NEEDS_HUMAN_TERMINAL/);
  }
  assert.ok(!existsSync(join(home, "state", "authorizations.json")), "nothing recorded");
  assert.ok(root);
});

test("an alternate config root cannot be used for authority-bearing commands unless the owner registered it", () => {
  const root = ordinaryProject(); const alt = tmp("altroot-"); const home = claudeHome();
  authorize(alt, root);                       // an agent wrote its own ledger in a directory it chose
  const r = migrate(alt, root);
  assert.notEqual(r.code, 0); assert.match(r.out + r.err, /ALT_ROOT_UNTRUSTED/);
  assert.ok(!existsSync(join(root, ".project", "knowledge")));
  for (const args of [["resume", root], ["rollback", root], ["install", "--apply"], ["uninstall"], ["sync", "rollback"]]) {
    const x = pm([...args, "--claude-dir", alt]); assert.match(x.out + x.err, /ALT_ROOT_UNTRUSTED/, args[0]);
  }
  // the real (default) root of a fake home is accepted
  authorize(home, root); assert.equal(migrate(home, root).code, 0);
});

test("security-check reports missing deny rules and passes when they are present", () => {
  const home = claudeHome();
  assert.equal(pm(["security-check", "--json", "--claude-dir", home]).code, 2);
  writeFileSync(join(home, "settings.json"), JSON.stringify({ permissions: { deny: ["Edit(~/.claude/state/authorizations.json)", "Write(~/.claude/state/authorizations.head.json)", "Edit(~/.claude/state/authorizations.lock)", "Edit(~/.claude/governance/approved-standards.json)", "Edit(~/.claude/state/trusted-roots.json)", "Edit(~/.claude/settings.json)", "Bash(*authorizations*)"] } }));
  const r = pm(["security-check", "--json", "--claude-dir", home]); assert.equal(r.code, 0, r.out);
});

test("read-only commands change nothing in the project, including .git", () => {
  const root = ordinaryProject(); gitInit(root); put(root, "src/untracked.js", "x\n");
  const home = claudeHome(); const before = everything(root);
  const cmds = [["discover", root], ["inventory", root], ["plan", root], ["migrate", root], ["status", root], ["kb", "search", root, "orbit"], ["benchmark", root, "--queries", "orbit"], ["separation-report", root], ["accept-drift", root], ["authorizations"]];
  for (const c of cmds) { pm([...c, "--json", "--claude-dir", home]); assert.deepEqual(everything(root), before, `after: ${c.join(" ")}`); }
});

test("blocker messages match what each interrupted state can actually do", () => {
  const root = ordinaryProject(); const home = claudeHome(); authorize(home, root);
  assert.notEqual(migrate(home, root, [], { PM_FAIL_AFTER_OP: "1" }).code, 0);
  let p = pm(["plan", root, "--json", "--claude-dir", home]);
  assert.match(p.json.blockers.find((b) => b.code === "interrupted-migration").message, /Run resume .*or rollback/);
  const sf = join(root, ".project", "migration", "state.json"); const st = JSON.parse(readFileSync(sf, "utf8"));
  for (const s of ["checkpointing", "verifying"]) { writeFileSync(sf, JSON.stringify({ ...st, status: s })); p = pm(["plan", root, "--json", "--claude-dir", home]); const m = p.json.blockers.find((b) => b.code === "interrupted-migration").message; assert.match(m, /resume does not apply/); assert.match(m, /Run rollback/); }
  assert.ok(state(root));
});
