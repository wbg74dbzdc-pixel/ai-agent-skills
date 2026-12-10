// v4.1 compatibility interface: schema metadata, stable obligation ids, exact commit pins, pin resolution.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { claudeHome, pm, put, standardsRepo, tmp } from "./fixtures.mjs";

const ledger = (home, entries) => { mkdirSync(join(home, "governance"), { recursive: true }); writeFileSync(join(home, "governance", "approved-standards.json"), JSON.stringify({ schema: 1, approved: entries })); };
const OBL = (...ids) => JSON.stringify({ schema: 1, obligations: ids.map((id) => ({ id, trigger: "t", actor: "a", label: "l", status: "preserved", exceptions: "none", action: "x", destination: ["governance/ai-agent-standards/constitution.md"] })) });
const check = (home, repo) => pm(["sync", "check", "--source", repo.root, "--claude-dir", home, "--json"]);

test("manifest schema_version: legacy absent is accepted, unknown versions block, v2 needs the procedure index", () => {
  const home = claudeHome();
  const legacy = standardsRepo(); ledger(home, [{ version: "4.0.0", commit: legacy.commit }]);
  assert.equal(check(home, legacy).code, 0);
  const future = standardsRepo(undefined, { manifest: { schema_version: 9 } }); ledger(home, [{ version: "4.0.0", commit: future.commit }]);
  assert.ok(check(home, future).json.blockers.some((b) => /schema-supported/.test(b)));
  const noIdx = standardsRepo(undefined, { manifest: { schema_version: 2 } }); ledger(home, [{ version: "4.0.0", commit: noIdx.commit }]);
  assert.ok(check(home, noIdx).json.blockers.some((b) => /procedure-index-present/.test(b)));
  const ok = standardsRepo(undefined, { manifest: { schema_version: 2, status: "approved", procedure_index: "governance/ai-agent-standards/procedures/INDEX.md", obligations_file: "governance/ai-agent-standards/obligations.json", min_upgradable_from: "4.0.0", breaking_changes: [], renamed_files: {}, removed_obligations: [] }, files: { "governance/ai-agent-standards/procedures/INDEX.md": "# Index\n", "governance/ai-agent-standards/obligations.json": OBL("OBL-TEST-001") } }); ledger(home, [{ version: "4.0.0", commit: ok.commit }]);
  assert.equal(check(home, ok).code, 0, check(home, ok).out);
});

test("obligations file: stable unique ids required; missing approval commit blocks", () => {
  const home = claudeHome();
  const f = (ids) => standardsRepo(undefined, { manifest: { obligations_file: "governance/obligations.json" }, files: { "governance/obligations.json": OBL(...ids) } });
  let r = f(["OBL-AUTH-001", "OBL-AUTH-002"]); ledger(home, [{ version: "4.0.0", commit: r.commit }]);
  assert.equal(check(home, r).code, 0, check(home, r).out);
  r = f(["OBL-AUTH-001", "OBL-AUTH-001"]); ledger(home, [{ version: "4.0.0", commit: r.commit }]);
  assert.ok(check(home, r).json.blockers.some((b) => /duplicate id/.test(b)));
  r = f(["bad id"]); ledger(home, [{ version: "4.0.0", commit: r.commit }]);
  assert.ok(check(home, r).json.blockers.some((b) => /bad id/.test(b)));
  r = f(["OBL-AUTH-001"]); ledger(home, [{ version: "4.0.0" }]);
  assert.ok(check(home, r).json.blockers.some((b) => /approval-has-commit/.test(b)));
});

test("resolve maps a commit-exact pin to the verified snapshot and refuses missing, ambiguous and corrupt ones", () => {
  const home = claudeHome();
  const repo = standardsRepo(undefined, { manifest: { schema_version: 2, status: "approved", procedure_index: "governance/ai-agent-standards/procedures/INDEX.md", obligations_file: "governance/ai-agent-standards/obligations.json", min_upgradable_from: "4.0.0", breaking_changes: [], renamed_files: {}, removed_obligations: [] }, files: { "governance/ai-agent-standards/obligations.json": OBL("OBL-TEST-001"), "governance/ai-agent-standards/procedures/INDEX.md": "# Index\n", "governance/ai-agent-standards/procedures/delivery.md": "# Delivery\n" } });
  ledger(home, [{ version: "4.0.0", commit: repo.commit }]);
  assert.equal(pm(["sync", "install", "--apply", "--confirm", repo.commit, "--source", repo.root, "--claude-dir", home, "--json"]).code, 0);
  const proj = tmp("pinproj-"); put(proj, "CLAUDE.md", `# P\n\n<!-- pm:pin version=4.0.0 commit=${repo.commit} -->\n- Never push to main.\n`);
  let r = pm(["resolve", proj, "--procedure", "delivery", "--claude-dir", home, "--json"]);
  assert.equal(r.code, 0, r.out + r.err); assert.equal(r.json.status, "resolved"); assert.equal(r.json.exactCommit, true); assert.match(r.json.procedure, /delivery\.md$/); assert.ok(r.json.procedureIndex);
  r = pm(["resolve", proj, "--procedure", "knowledge", "--claude-dir", home, "--json"]); assert.equal(r.json.procedure, null, "a missing procedure is reported, not invented");
  const other = tmp("pinproj2-"); put(other, "CLAUDE.md", `# P\n\n<!-- pm:pin version=9.9.9 commit=${"a".repeat(40)} -->\n`);
  assert.equal(pm(["resolve", other, "--claude-dir", home, "--json"]).json.status, "missing");
  const none = tmp("pinproj3-"); put(none, "CLAUDE.md", "# P\n"); assert.equal(pm(["resolve", none, "--claude-dir", home, "--json"]).json.status, "unpinned");
  const snap = pm(["resolve", proj, "--claude-dir", home, "--json"]).json.root;
  appendFileSync(join(snap, "constitution.md"), "tampered\n");
  assert.equal(pm(["resolve", proj, "--claude-dir", home, "--json"]).json.status, "corrupt");
});

test("a version-only pin is reported as not commit-exact", () => {
  const home = claudeHome(); const proj = tmp("vonly-"); put(proj, "CLAUDE.md", "# P\n\n<!-- pm:pin version=4.0.0 -->\n- Never push to main.\n");
  const r = pm(["resolve", proj, "--claude-dir", home, "--json"]);
  assert.equal(r.json.exactCommit, false); assert.notEqual(r.json.status, "resolved");
});

test("Candidate 2 contract: strict pin grammar, one active pin, ledger commit must match the snapshot, prereleases never adopted", () => {
  const home = claudeHome();
  const repo = standardsRepo(undefined, { manifest: { schema_version: 2, status: "approved", procedure_index: "governance/ai-agent-standards/procedures/INDEX.md", obligations_file: "governance/ai-agent-standards/obligations.json", min_upgradable_from: "4.0.0", breaking_changes: [], renamed_files: {}, removed_obligations: [] }, files: { "governance/ai-agent-standards/obligations.json": OBL("OBL-TEST-001"), "governance/ai-agent-standards/procedures/INDEX.md": "# Index\n" } });
  ledger(home, [{ version: "4.0.0", commit: repo.commit }]);
  assert.equal(pm(["sync", "install", "--apply", "--confirm", repo.commit, "--source", repo.root, "--claude-dir", home, "--json"]).code, 0);
  const res = (body) => { const p = tmp("c2pin-"); put(p, "CLAUDE.md", body); return pm(["resolve", p, "--claude-dir", home, "--json"]).json.status; };
  const pin = (c, v = "4.0.0") => `<!-- pm:pin version=${v} commit=${c} -->\n`;
  assert.equal(res(`# P\n${pin(repo.commit)}`), "resolved");
  assert.equal(res(`# P\n${pin(repo.commit.slice(0, 7))}`), "unparseable", "short SHAs are not trusted");
  assert.equal(res(`# P\n${pin(repo.commit.toUpperCase())}`), "unparseable", "uppercase is not the canonical form");
  assert.equal(res(`# P\n${pin(repo.commit)}${pin("b".repeat(40))}`), "ambiguous", "two different active pins block");
  assert.equal(res("# P\n```\n" + pin(repo.commit) + "```\n"), "unpinned", "a pin inside a code fence is an example");
  assert.equal(res(`# P\n${pin(repo.commit, "4.0.0-rc.1")}`), "unapproved", "prerelease pins are never adopted");
  ledger(home, [{ version: "4.0.0", commit: "c".repeat(40) }]);
  assert.equal(res(`# P\n${pin(repo.commit)}`), "unapproved", "a ledger entry for another commit of the same version is not approval");
});

test("Candidate 2 contract: schema 2 requires every declared field; obligation destinations must exist; prereleases are not installable", () => {
  const home = claudeHome();
  const full = { schema_version: 2, status: "approved", procedure_index: "governance/ai-agent-standards/procedures/INDEX.md", obligations_file: "governance/ai-agent-standards/obligations.json", min_upgradable_from: "4.0.0", breaking_changes: [], renamed_files: {}, removed_obligations: [] };
  const mk = (manifest, ob) => { const r = standardsRepo(undefined, { manifest, files: { "governance/ai-agent-standards/obligations.json": ob, "governance/ai-agent-standards/procedures/INDEX.md": "# Index\n" } }); ledger(home, [{ version: manifest.standards_version ?? "4.0.0", commit: r.commit }]); return pm(["sync", "check", "--source", r.root, "--claude-dir", home, "--json"]); };
  assert.equal(mk(full, OBL("OBL-TEST-001")).code, 0);
  const { obligations_file: _o, ...noOb } = full; assert.notEqual(mk(noOb, OBL("OBL-TEST-001")).code, 0, "a malformed schema 2 manifest does not fall back to legacy");
  const bad = JSON.parse(OBL("OBL-TEST-001")); bad.obligations[0].destination = ["governance/ai-agent-standards/missing.md"];
  assert.notEqual(mk(full, JSON.stringify(bad)).code, 0, "a destination that is not in the published tree blocks");
  assert.notEqual(mk({ ...full, standards_version: "4.1.0-rc.2" }, OBL("OBL-TEST-001")).code, 0, "a prerelease is not installable even when the ledger approves it");
  assert.notEqual(mk({ ...full, standards_version: "v4.1.0-rc.2" }, OBL("OBL-TEST-001")).code, 0, "a leading v does not hide a prerelease");
});
