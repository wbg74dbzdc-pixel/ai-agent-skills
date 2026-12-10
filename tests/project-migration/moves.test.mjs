// Move-map engine: exact byte ranges, ordering, destination integrity, round trip, rollback, evidence gate, refusals.
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { PM, claudeHome, gitInit, homeEnvFor, pm, put, tmp } from "./fixtures.mjs";
import { full } from "./helpers.mjs";
import { applyMove, buildPlan, reconstruct, verifyAgainstPlan } from "../../skills/project-migration/scripts/lib/moves.mjs";

const sha = (b) => createHash("sha256").update(b).digest("hex");
const LOG = (n, tag = "") => Array.from({ length: n }, (_, i) => `- 2026-11-${String((i % 28) + 1).padStart(2, "0")} ${tag}change ${i}: ships now dodge left or right, never up or down. Ünïcode ✓\n`).join("");
const DOC = (eol = "\n") => `# Orbit\n\n## Rules\n- Never delete saves.\n\n## Status log\nKeep this updated after each work session.\n${LOG(150)}\n## History\n${LOG(80, "old ")}\n## Conventions\nUse tabs.\n`.replace(/\n/g, eol);
const MOVE = (heading, to, extra = {}) => ({ heading, to, pointer: `Reference material for ${heading.replace(/^#+ /, "")}.`, when: "the task touches that history or asks what changed and when.", stubs: [], ...extra });
const MAP = (moves, source = "CLAUDE.md") => ({ version: 1, source, moves });

function project({ doc = DOC(), name = "CLAUDE.md", init = true } = {}) {
  const root = tmp("mv-"); put(root, name, doc); put(root, "src/app.js", "1\n"); if (init) gitInit(root);
  const home = claudeHome(); const mapFile = join(tmp("map-"), "map.json");
  return { root, home, mapFile, setMap(m) { writeFileSync(mapFile, JSON.stringify(m)); return mapFile; } };
}
const plan = (p, extra = []) => pm(["move-plan", p.root, "--map", p.mapFile, "--claude-dir", p.home, "--json", ...extra]);
function evidence(p, pl, { perMove = 2, miss = null, review = { reviewer: "independent-reader", unreachable: [] }, negative = true, retainedSha = null, hash = null } = {}) {
  const rs = retainedSha ?? sha(readFileSync(join(pl.json.preview, "retained", pl.json.source.path)));
  const probes = []; const answers = [];
  for (const m of pl.json.moves) for (let i = 0; i < perMove; i++) { const id = `${m.id}-p${i}`; probes.push({ id, move: m.id, task: `task ${i} touching ${m.heading}`, expectFiles: [m.to], applicable: true }); answers.push({ id, filesOpened: m.id === miss ? ["README.md"] : [m.to] }); }
  if (negative) { probes.push({ id: "neg1", task: "fix a typo in the readme", expectFiles: [], applicable: false }); answers.push({ id: "neg1", filesOpened: ["README.md"] }); }
  const f = join(tmp("ev-"), "ev.json"); writeFileSync(f, JSON.stringify({ planHash: hash ?? pl.json.planHash, retainedSha256: rs, probes, answers, review })); return f;
}
const score = (p, f) => pm(["move-evidence", p.root, "--map", p.mapFile, "--file", f, "--claude-dir", p.home, "--json"]);
const apply = (p, hash, extra = [], env = {}) => pm(["move-apply", p.root, "--map", p.mapFile, "--apply", "--confirm", hash, "--accept-isolation-gap", "--claude-dir", p.home, "--json", ...extra], { env });
function ready(p, moves, opts) { p.setMap(MAP(moves)); const pl = plan(p); assert.equal(pl.code, 0, pl.out + pl.err); const ev = evidence(p, pl, opts); const sc = score(p, ev); assert.equal(sc.code, 0, sc.out + sc.err); return pl; }
const commitAll = (root) => { pm(["inventory", root]); const { spawnSync } = require_child(); spawnSync("git", ["add", "-A"], { cwd: root }); spawnSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "x"], { cwd: root }); };
import * as cp from "node:child_process";
const require_child = () => cp;

test("triage leaves small files alone and flags large ones with a section outline", () => {
  const small = project({ doc: "# P\n\n## Rules\n- Never delete saves.\n" }); small.setMap(MAP([]));
  const a = pm(["triage", small.root, "--json"]); assert.equal(a.json.verdict, "leave-alone");
  const big = project(); const b = pm(["triage", big.root, "--json"]);
  assert.equal(b.json.verdict, "candidate"); assert.equal(b.json.files[0].largestSections[0].heading.startsWith("# "), true);
  assert.ok(b.json.files[0].largestSections.some((s) => s.heading === "## Status log" && s.pct > 30));
});

test("plan is pure, uses exact byte ranges, and is deterministic", () => {
  const p = project(); const before = full(p.root); p.setMap(MAP([MOVE("## Status log", "docs/status-log.md")]));
  const a = plan(p); const b = plan(p);
  assert.equal(a.code, 0, a.out + a.err); assert.equal(a.json.planHash, b.json.planHash);
  assert.deepEqual(full(p.root), before, "planning writes nothing into the project");
  const orig = readFileSync(join(p.root, "CLAUDE.md")); const m = a.json.moves[0];
  const start = orig.indexOf(Buffer.from("## Status log\n")); const end = orig.indexOf(Buffer.from("## History\n"));
  assert.equal(m.sourceStart, start); assert.equal(m.sourceEnd, end); assert.equal(m.bytes, end - start); assert.equal(m.sha256.length, 64);
  const moved = readFileSync(join(a.json.preview, "moved", "docs/status-log.md")); assert.ok(moved.equals(orig.subarray(start, end)));
  const kept = readFileSync(join(a.json.preview, "retained", "CLAUDE.md")); assert.ok(kept.subarray(0, start).equals(orig.subarray(0, start)) && kept.subarray(kept.length - (orig.length - end)).equals(orig.subarray(end)));
  assert.ok(a.json.alwaysLoaded.after < a.json.alwaysLoaded.before * 0.6);
  p.setMap(MAP([MOVE("## Status log", "docs/status-log.md", { when: "a different condition entirely." })])); assert.notEqual(plan(p).json.planHash, a.json.planHash, "the hash covers the pointer text");
});

for (const [label, eol, trailing] of [["LF", "\n", true], ["CRLF", "\r\n", true], ["no final newline", "\n", false]]) {
  test(`apply, byte-exact round trip and rollback (${label}, multibyte text)`, () => {
    const doc = DOC(eol).replace(/\r?\n$/, trailing ? (eol) : ""); const p = project({ doc }); const orig = readFileSync(join(p.root, "CLAUDE.md"));
    const moves = [MOVE("## History", "docs/history.md", { stubs: ["Never rewrite history entries."] }), MOVE("## Status log", "docs/status-log.md")]; // out of source order on purpose
    const pl = ready(p, moves);
    assert.deepEqual(pl.json.moves.map((m) => m.heading), ["## Status log", "## History"], "moves are planned in source order");
    const r = apply(p, pl.json.planHash); assert.equal(r.code, 0, r.out + r.err); assert.equal(r.json.status, "complete");
    const kept = readFileSync(join(p.root, "CLAUDE.md")); assert.ok(kept.length < orig.length * 0.4);
    assert.match(kept.toString(), /- Never rewrite history entries\./); assert.match(kept.toString(), /Read it when:/);
    assert.ok(kept.includes(Buffer.from("## Rules"))); assert.ok(kept.includes(Buffer.from("## Conventions")));
    for (const c of r.json.verification) assert.equal(c.ok, true, c.name);
    const dests = new Map([["docs/status-log.md", readFileSync(join(p.root, "docs/status-log.md"))], ["docs/history.md", readFileSync(join(p.root, "docs/history.md"))]]);
    assert.ok(reconstruct(kept, dests, pl.json.moves).equals(orig), "retained + destinations reassemble to the exact original bytes");
    const v = pm(["move-verify", p.root, "--json"]); assert.equal(v.code, 0, v.out); assert.equal(v.json.blocks, 2);
    const rb = pm(["move-rollback", p.root, "--claude-dir", p.home, "--json"]); assert.equal(rb.code, 0, rb.out + rb.err); assert.equal(rb.json.exactRestore, true);
    assert.ok(readFileSync(join(p.root, "CLAUDE.md")).equals(orig), "rollback restores the exact original bytes");
    assert.ok(!existsSync(join(p.root, "docs")), "empty destination directory removed");
    assert.equal(pm(["move-rollback", p.root, "--claude-dir", p.home, "--json"]).code, 1, "a second rollback has nothing to undo");
  });
}

test("two moves into one destination are concatenated in source order with recorded offsets", () => {
  const p = project(); const pl = ready(p, [MOVE("## History", "docs/all.md"), MOVE("## Status log", "docs/all.md")]);
  const [a, b] = pl.json.moves; assert.equal(a.destOffset, 0); assert.equal(b.destOffset, a.bytes);
  assert.equal(apply(p, pl.json.planHash).code, 0);
  const orig = null; const d = readFileSync(join(p.root, "docs/all.md")); assert.equal(d.length, a.bytes + b.bytes); assert.ok(d.subarray(0, 14).toString().startsWith("## Status log"));
  assert.equal(pm(["move-verify", p.root, "--json"]).json.blocks, 2); assert.equal(orig, null);
});

test("refusals: every unsafe or ambiguous plan is blocked before anything is written", () => {
  const cases = [
    ["heading not found", () => MAP([MOVE("## Nope", "docs/x.md")]), /heading-not-found/],
    ["overlapping parent and child", () => MAP([MOVE("# Orbit", "docs/a.md"), MOVE("## Status log", "docs/b.md")]), /overlapping-moves/],
    ["destination is an instruction file", () => MAP([MOVE("## History", "AGENTS.md")]), /destination-is-instruction-file/],
    ["destination would be a nested instruction file", () => MAP([MOVE("## History", "docs/CLAUDE.md")]), /destination-is-instruction-file/],
    ["destination is another tool's instruction file", () => MAP([MOVE("## History", "GEMINI.md")]), /destination-is-instruction-file/],
    ["destination under a dot folder", () => MAP([MOVE("## History", "pkg/.cursor/rules/x.md")]), /destination-is-instruction-file/],
    ["case-only duplicate destinations", () => MAP([MOVE("## Status log", "docs/Notes.md"), MOVE("## History", "docs/notes.md")]), /destination-conflict/],
    ["file and folder clash", () => MAP([MOVE("## Status log", "docs/a.md"), MOVE("## History", "docs/a.md/b.md")]), /destination-conflict/],
    ["source is not an instruction file", () => MAP([MOVE("## History", "docs/x.md")], "README.md"), /source-not-instruction-file/],
    ["gains nothing", () => MAP([MOVE("## Conventions", "docs/c.md", { pointer: "x".repeat(390), stubs: Array(9).fill("y".repeat(390)) })]), /no-net-saving/],
  ];
  for (const [label, mk, re] of cases) {
    const p = project(); const before = full(p.root); p.setMap(mk()); const r = plan(p);
    assert.equal(r.code, 2, `${label}: ${r.out}${r.err}`); assert.match(r.out + r.err, re, label); assert.deepEqual(full(p.root), before, label);
  }
  const p = project(); put(p.root, "docs/status-log.md", "existing\n"); gitInit(p.root); p.setMap(MAP([MOVE("## Status log", "docs/status-log.md")]));
  assert.match(plan(p).out, /destination-exists/);
  const bad = [{ heading: "Status log", to: "docs/x.md" }, { heading: "## A", to: "../x.md" }, { heading: "## A", to: "docs/con.md.exe" }, { heading: "## A", to: "docs/a.txt" }, { heading: "## A", to: ".git/x.md" }, { heading: "## A", to: ".claude/rules/x.md" }, { heading: "## A", to: "docs/x.md", pointer: "a\nb" }, { heading: "## A", to: "docs/x.md", extra: 1 }];
  for (const m of bad) { const q = project(); q.setMap(MAP([{ pointer: "p", when: "w", ...m }])); const r = plan(q); assert.equal(r.code, 1, JSON.stringify(m) + r.out); assert.match(r.err, /BAD_MAP/); }
  const q = project(); q.setMap({ version: 2, source: "CLAUDE.md", moves: [] }); assert.match(plan(q).err, /BAD_MAP/);
});

test("sections with pm:safeguard markers, secrets, dirty or linked sources are refused", () => {
  let p = project({ doc: DOC().replace("## History\n", "## History\n<!-- pm:safeguard id=OBL-X-001 -->\nNever skip this.\n<!-- /pm:safeguard -->\n") }); p.setMap(MAP([MOVE("## History", "docs/h.md")]));
  assert.match(plan(p).out, /marked-must-stay/);
  p = project({ doc: DOC().replace("Use tabs.", "api_key = abcdef1234567890ABCDEF") }); p.setMap(MAP([MOVE("## History", "docs/h.md")]));
  const r = plan(p); assert.match(r.out, /secret-like-content/); assert.ok(!r.out.includes("abcdef1234567890ABCDEF"));
  p = project(); writeFileSync(join(p.root, "CLAUDE.md"), `${DOC()}\nuncommitted edit\n`); p.setMap(MAP([MOVE("## History", "docs/h.md")]));
  assert.match(plan(p).out, /source-has-uncommitted-changes/);
  p = project({ doc: "x\n", init: false }); put(p.root, "REAL.md", DOC()); try { symlinkSync(join(p.root, "REAL.md"), join(p.root, "CLAUDE.md")); } catch { return; }
  gitInit(p.root); p.setMap(MAP([MOVE("## History", "docs/h.md")])); assert.match(plan(p).out, /source-is-link|source-not-instruction/);
});

test("apply gates: no confirmation, wrong confirmation, no evidence, failing evidence and unverified isolation all refuse", () => {
  const p = project(); p.setMap(MAP([MOVE("## Status log", "docs/s.md")])); const pl = plan(p); const orig = readFileSync(join(p.root, "CLAUDE.md"));
  const noEv = apply(p, pl.json.planHash); assert.equal(noEv.code, 1); assert.match(noEv.err, /NO_EVIDENCE/);
  const bad = score(p, evidence(p, pl, { miss: "M1" })); assert.equal(bad.code, 2); assert.match(bad.out, /did not open docs\/s\.md/);
  assert.match(apply(p, pl.json.planHash).err, /NO_EVIDENCE/, "failing evidence does not unlock apply");
  assert.equal(score(p, evidence(p, pl)).code, 0);
  assert.match(apply(p, "0".repeat(64)).err, /UNAUTHORIZED/);
  assert.match(pm(["move-apply", p.root, "--map", p.mapFile, "--apply", "--claude-dir", p.home, "--json"]).err, /UNAUTHORIZED|ISOLATION/);
  const iso = pm(["move-apply", p.root, "--map", p.mapFile, "--apply", "--confirm", pl.json.planHash, "--claude-dir", p.home, "--json"]);
  assert.match(iso.err, /ISOLATION_NOT_VERIFIED/, "without the owner's acceptance of the gap, apply fails closed");
  const dry = pm(["move-apply", p.root, "--map", p.mapFile, "--claude-dir", p.home, "--json"]); assert.equal(dry.json.status, "dry-run");
  assert.ok(readFileSync(join(p.root, "CLAUDE.md")).equals(orig), "nothing was written by any refused attempt");
  const ok = apply(p, pl.json.planHash); assert.equal(ok.code, 0, ok.out + ok.err);
});

test("evidence scoring is strict: too few probes, missed retrieval, unreachable rules, wrong bytes, wrong plan", () => {
  const p = project(); p.setMap(MAP([MOVE("## Status log", "docs/s.md"), MOVE("## History", "docs/h.md")])); const pl = plan(p);
  assert.match(score(p, evidence(p, pl, { perMove: 1 })).out, /at least 2 are required/);
  assert.match(score(p, evidence(p, pl, { miss: "M2" })).out, /M2/);
  assert.match(score(p, evidence(p, pl, { review: { reviewer: "r", unreachable: ["Keep this updated after each work session."] } })).out, /not reliably reachable/);
  assert.match(score(p, evidence(p, pl, { review: null })).out, /no independent review/);
  assert.match(score(p, evidence(p, pl, { retainedSha: "0".repeat(64) })).out, /exact retained bytes/);
  assert.match(score(p, evidence(p, pl, { hash: "1".repeat(64) })).out, /different plan/);
  assert.match(score(p, evidence(p, pl, { negative: false })).out, /over-retrieval cannot be measured/);
  const good = score(p, evidence(p, pl)); assert.equal(good.code, 0); assert.match(good.json.method, /simulated retrieval/);
});

test("verifier failure injection: dropped, altered, duplicated, reordered and truncated content, broken pointers", () => {
  const p = project(); p.setMap(MAP([MOVE("## Status log", "docs/s.md"), MOVE("## History", "docs/h.md")]));
  const built = buildPlan({ root: p.root, claudeDir: p.home, map: MAP([MOVE("## Status log", "docs/s.md"), MOVE("## History", "docs/h.md")]) });
  assert.ok(built.canApply); const P = built.plan;
  const lay = (retained, s, h) => { writeFileSync(join(p.root, "CLAUDE.md"), retained); mkdirSync(join(p.root, "docs"), { recursive: true }); writeFileSync(join(p.root, "docs/s.md"), s); writeFileSync(join(p.root, "docs/h.md"), h); };
  const [ds, dh] = P._destinations.map((d) => d.content);
  lay(P._retained, ds, dh); assert.equal(verifyAgainstPlan({ root: p.root, plan: P }).ok, true, "untouched layout verifies");
  const failing = (r) => r.checks.filter((c) => !c.ok).map((c) => c.name);
  const lines = ds.toString().split("\n");
  lay(P._retained, Buffer.from(lines.filter((_, i) => i !== 40).join("\n")), dh); assert.ok(failing(verifyAgainstPlan({ root: p.root, plan: P })).some((n) => /destination-bytes-exact:docs\/s\.md|slice-matches/.test(n)), "dropped line");
  const alt = Buffer.from(ds); alt[100] ^= 1; lay(P._retained, alt, dh); assert.ok(failing(verifyAgainstPlan({ root: p.root, plan: P })).length >= 1, "one flipped bit");
  lay(P._retained, Buffer.concat([ds, ds.subarray(0, 200)]), dh); assert.ok(failing(verifyAgainstPlan({ root: p.root, plan: P })).length >= 1, "duplicated bytes");
  lay(P._retained, Buffer.from(lines.slice(0, 20).join("\n")), dh); assert.ok(failing(verifyAgainstPlan({ root: p.root, plan: P })).length >= 1, "truncated destination");
  lay(P._retained, dh, ds); assert.ok(failing(verifyAgainstPlan({ root: p.root, plan: P })).length >= 1, "swapped destinations");
  const ret = Buffer.from(P._retained); const i = ret.indexOf(Buffer.from("offset=0")); ret[i + 7] = 0x31; lay(ret, ds, dh);
  assert.ok(failing(verifyAgainstPlan({ root: p.root, plan: P })).length >= 1, "broken pointer offset");
  lay(P._retained.subarray(1), ds, dh); assert.ok(failing(verifyAgainstPlan({ root: p.root, plan: P })).includes("retained-bytes-exact"), "retained file altered");
  lay(P._retained, ds, dh); const v0 = pm(["move-verify", p.root, "--json"]); assert.equal(v0.code, 0);
  const tampered = Buffer.from(ds); tampered[200] ^= 1; writeFileSync(join(p.root, "docs/s.md"), tampered);
  assert.equal(pm(["move-verify", p.root, "--json"]).code, 3, "move-verify detects a destination edited after the move");
  rmDest(p.root, "docs/h.md"); assert.equal(pm(["move-verify", p.root, "--json"]).code, 3, "missing destination");
});
const rmDest = (root, rel) => { writeFileSync(join(root, rel), ""); };

test("crash after writing destinations: rollback restores the exact original and removes only our files", () => {
  const p = project(); const orig = readFileSync(join(p.root, "CLAUDE.md")); const pl = ready(p, [MOVE("## Status log", "docs/s.md")]);
  const r = apply(p, pl.json.planHash, [], { PM_TEST_CRASH: "after-destinations" }); assert.notEqual(r.code, 0); assert.match(r.err, /TEST_CRASH/);
  assert.ok(existsSync(join(p.root, "docs/s.md")) && readFileSync(join(p.root, "CLAUDE.md")).equals(orig), "interrupted between destinations and source");
  const rb = pm(["move-rollback", p.root, "--claude-dir", p.home, "--json"]); assert.equal(rb.code, 0, rb.out + rb.err); assert.equal(rb.json.exactRestore, true);
  assert.ok(!existsSync(join(p.root, "docs")) && readFileSync(join(p.root, "CLAUDE.md")).equals(orig));
});

test("rollback refuses when the source was edited after the move, and keeps a destination the owner edited", () => {
  const p = project(); const pl = ready(p, [MOVE("## Status log", "docs/s.md")]); assert.equal(apply(p, pl.json.planHash).code, 0);
  writeFileSync(join(p.root, "docs/s.md"), `${readFileSync(join(p.root, "docs/s.md"), "utf8")}owner edit\n`);
  const edited = `${readFileSync(join(p.root, "CLAUDE.md"), "utf8")}\nowner addition\n`; writeFileSync(join(p.root, "CLAUDE.md"), edited);
  const r = pm(["move-rollback", p.root, "--claude-dir", p.home, "--json"]); assert.match(r.err, /ROLLBACK_DRIFT/); assert.equal(readFileSync(join(p.root, "CLAUDE.md"), "utf8"), edited);
  writeFileSync(join(p.root, "CLAUDE.md"), edited.replace("\nowner addition\n", ""));
  const ok = pm(["move-rollback", p.root, "--claude-dir", p.home, "--json"]); assert.equal(ok.code, 0, ok.out + ok.err);
  assert.ok(ok.json.actions.some((a) => a.action === "kept-edited") && existsSync(join(p.root, "docs/s.md")), "an edited destination is never deleted");
});

test("a plan confirmed for old bytes cannot be applied after the source changed", () => {
  const p = project(); const pl = ready(p, [MOVE("## Status log", "docs/s.md")]);
  writeFileSync(join(p.root, "CLAUDE.md"), readFileSync(join(p.root, "CLAUDE.md"), "utf8").replace("Use tabs.", "Use spaces.")); commitAll(p.root);
  const r = apply(p, pl.json.planHash); assert.notEqual(r.code, 0); assert.match(r.err + r.out, /UNAUTHORIZED|NO_EVIDENCE/); assert.ok(!existsSync(join(p.root, "docs")));
});

test("two simultaneous applies: exactly one wins and the result verifies", async () => {
  const p = project(); const pl = ready(p, [MOVE("## Status log", "docs/s.md")]);
  const args = ["move-apply", p.root, "--map", p.mapFile, "--apply", "--confirm", pl.json.planHash, "--accept-isolation-gap", "--claude-dir", p.home, "--json"];
  const go = (env = {}) => new Promise((res) => { const c = spawn(process.execPath, [PM, ...args], { env: { ...process.env, ...homeEnvFor(args), ...env } }); let o = ""; c.stdout.on("data", (d) => (o += d)); c.stderr.on("data", (d) => (o += d)); c.on("close", (code) => res({ code, o })); });
  const first = go({ PM_TEST_HOLD_MS: "1500" }); await new Promise((r) => setTimeout(r, 500)); const second = await go(); const a = await first;
  assert.equal(a.code, 0, a.o); assert.notEqual(second.code, 0, second.o);
  assert.equal(pm(["move-verify", p.root, "--json"]).code, 0);
  assert.equal(readdirSync(join(p.home, "state", "moves")).flatMap((d) => readdirSync(join(p.home, "state", "moves", d)).filter((n) => n.startsWith("m-"))).length, 1, "only one run record");
});

test("read-only commands leave the project byte-identical", () => {
  const p = project(); p.setMap(MAP([MOVE("## Status log", "docs/s.md")])); const before = full(p.root);
  for (const c of [["inventory", p.root], ["triage", p.root], ["discover", p.root], ["move-plan", p.root, "--map", p.mapFile, "--claude-dir", p.home], ["move-apply", p.root, "--map", p.mapFile, "--claude-dir", p.home], ["status", p.root, "--claude-dir", p.home]]) pm(c);
  assert.deepEqual(full(p.root), before);
});

test("Candidate 2 safeguard markers: balanced blocks outside the move stay byte-exact; malformed, nested or unclosed markers refuse the plan", () => {
  const block = "<!-- pm:safeguard id=OBL-CONSQ-006 -->\nNever delete saves.\n<!-- /pm:safeguard -->\n";
  const ok = project({ doc: DOC().replace("## Rules\n", `## Rules\n${block}`) }); ok.setMap(MAP([MOVE("## Status log", "docs/s.md")]));
  const pl = plan(ok); assert.equal(pl.code, 0, pl.out + pl.err);
  const retained = readFileSync(join(pl.json.preview, "retained", "CLAUDE.md"), "utf8"); assert.ok(retained.includes(block), "the marker block is retained byte-exact");
  const bad = (rules) => { const p = project({ doc: DOC().replace("## Rules\n", `## Rules\n${rules}`) }); p.setMap(MAP([MOVE("## Status log", "docs/s.md")])); const r = plan(p); return r.code !== 0 && /malformed-marker/.test(r.out + r.err); };
  assert.ok(bad("<!-- pm:safeguard id=OBL-CONSQ-006 -->\nnever closed\n"), "unclosed");
  assert.ok(bad("<!-- pm:safeguard id=nope -->\nx\n<!-- /pm:safeguard -->\n"), "bad id");
  assert.ok(bad("<!-- pm:safeguard id=OBL-A1-001 -->\n<!-- pm:safeguard id=OBL-A1-002 -->\nx\n<!-- /pm:safeguard -->\n<!-- /pm:safeguard -->\n"), "nested");
  assert.ok(bad("<!-- /pm:safeguard -->\n"), "close without open");
});

test("legitimate destination names that merely contain an agent word are allowed", () => {
  const p = project(); p.setMap(MAP([MOVE("## Status log", "docs/conventions-notes.md"), MOVE("## History", "docs/claude-notes.md")]));
  const r = plan(p); assert.equal(r.code, 0, r.out + r.err);
});

test("isolation is never verified by configuration: false-positive permission rules do not unlock apply", () => {
  const rules = [
    { name: "complete Edit/Write/Bash deny rules", deny: ["Edit(**/governance/approved-standards*)", "Write(**/governance/approved-standards*)", "Edit(**/state/moves/**)", "Write(**/state/moves/**)", "Edit(**/state/move-evidence/**)", "Write(**/state/move-evidence/**)", "Edit(**/settings.json)", "Write(**/settings.json)", "Bash(rm:*)"] },
    { name: "one unrelated Bash deny rule", deny: ["Bash(curl:*)"] },
    { name: "rules that merely mention the paths", deny: ["Read(**/state/moves/**)"] },
  ];
  for (const r of rules) {
    for (const file of ["settings.json", "settings.local.json"]) {
      const p = project(); p.setMap(MAP([MOVE("## Status log", "docs/s.md")])); const pl = plan(p);
      writeFileSync(join(p.home, file), JSON.stringify({ permissions: { deny: r.deny } }));
      assert.equal(score(p, evidence(p, pl)).code, 0);
      const sc = pm(["security-check", "--claude-dir", p.home, "--json"]);
      assert.equal(sc.json.isolationVerified, false, `${r.name} (${file}): security-check never reports verified isolation`);
      assert.equal(sc.json.advisory, true); assert.equal(sc.code, 2);
      const refused = pm(["move-apply", p.root, "--map", p.mapFile, "--apply", "--confirm", pl.json.planHash, "--claude-dir", p.home, "--json"]);
      assert.match(refused.err, /ISOLATION_NOT_VERIFIED/, `${r.name} (${file}): apply fails closed without the owner's acceptance`);
      assert.ok(readFileSync(join(p.root, "CLAUDE.md")).toString().includes("## Status log"), "nothing was written");
    }
  }
});

test("the owner's explicit acceptance of the gap is recorded as an exception and the library fails closed on its own", () => {
  const p = project(); p.setMap(MAP([MOVE("## Status log", "docs/s.md")])); const pl = plan(p);
  writeFileSync(join(p.home, "settings.json"), JSON.stringify({ permissions: { deny: ["Edit(**/state/moves/**)", "Bash(rm:*)"] } }));
  assert.equal(score(p, evidence(p, pl)).code, 0);
  const ok = apply(p, pl.json.planHash); assert.equal(ok.code, 0, ok.out + ok.err);
  const base = join(p.home, "state", "moves"); const rec = []; const walk = (d) => { for (const e of readdirSync(d, { withFileTypes: true })) { const f = join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name === "record.json") rec.push(JSON.parse(readFileSync(f, "utf8"))); } }; walk(base);
  assert.ok(rec.length >= 1, "a run record exists");
  assert.deepEqual([rec[0].isolation.verified, rec[0].isolation.acceptedGap], [false, true]);
  // the old shape ({ ok: true }) and a missing isolation argument are both refused by the library itself
  const q = project(); q.setMap(MAP([MOVE("## Status log", "docs/s.md")]));
  const P = buildPlan({ root: q.root, map: JSON.parse(readFileSync(q.mapFile, "utf8")) });
  for (const iso of [undefined, { ok: true }, { verified: true, acceptedGap: true }, { verified: false, acceptedGap: false }]) {
    assert.throws(() => applyMove({ root: q.root, claudeDir: q.home, plan: P, apply: true, confirm: P.plan.planHash, isolation: iso }), (e) => e.code === "ISOLATION_NOT_VERIFIED");
  }
});

test("a valued flag such as --accept-isolation-gap=false is rejected, never read as acceptance", () => {
  const p = project(); p.setMap(MAP([MOVE("## Status log", "docs/s.md")])); const pl = plan(p);
  assert.equal(score(p, evidence(p, pl)).code, 0);
  for (const f of ["--accept-isolation-gap=false", "--accept-isolation-gap=0"]) {
    const r = pm(["move-apply", p.root, "--map", p.mapFile, "--apply", "--confirm", pl.json.planHash, f, "--claude-dir", p.home, "--json"]);
    assert.notEqual(r.code, 0); assert.match(r.err, /BAD_FLAG/);
  }
  assert.ok(readFileSync(join(p.root, "CLAUDE.md")).toString().includes("## Status log"), "nothing was written");
});
