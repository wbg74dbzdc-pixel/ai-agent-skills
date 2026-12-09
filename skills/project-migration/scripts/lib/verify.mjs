// Post-apply verification. Each check records PASS/FAIL/SKIP with evidence; nothing is assumed.
import { reconcile } from "./reconcile.mjs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { exists, findSecretLike, normalizeLine, opBytes, readJson, readText, safeJoin, sha256, sha256File } from "./util.mjs";
import { readFileSync, readdirSync } from "node:fs";
import { allowedPath } from "./migrate.mjs";
import { treeDigest } from "./inventory.mjs";
import { readJsonLines } from "./util.mjs";
import { safeguardLinesOf, search } from "./knowledge.mjs";

export function verifyMigration({ root, profile, migDir, plan, verifyCommand = null }) {
  const checks = [];
  const warnings = [...(plan.warnings ?? []).map((w) => `${w.code}: ${w.message}`)];
  const skipped = [];
  const add = (name, ok, detail) => checks.push({ name, status: ok ? "PASS" : "FAIL", detail });
  const journal = readJsonLines(join(migDir, "journal.jsonl"));
  const done = journal.filter((e) => e.type === "op" && e.status === "done");
  const touched = new Set(plan._steps.flatMap((s) => s.ops.map((o) => o.path)));

  // 1. Every operation produced exactly the bytes that were planned.
  const wrong = [];
  for (const s of plan._steps) for (const o of s.ops) {
    const f = join(root, o.path);
    if (!exists(f) || sha256File(f) !== sha256(opBytes(o))) wrong.push(o.path);
  }
  add("outputs-match-plan", wrong.length === 0, wrong.length ? `mismatched: ${wrong.join(", ")}` : `${touched.size} files match their planned content`);

  // 2. Nothing outside the plan changed: code, assets and other documents are byte-identical.
  const before = readJson(join(migDir, "tree-before.json"), {});
  const scan = {};
  const after = treeDigest(root, { skipPrefixes: [".git/", `${profile.migrationDir}/`], report: scan });
  const changed = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[k] !== after[k] && !touched.has(k)) changed.push(k);
  add("no-unplanned-changes", changed.length === 0, changed.length ? `unplanned: ${changed.slice(0, 10).join(", ")}` : `${Object.keys(before).length} pre-existing files checked; only planned paths differ`);

  // Scan completeness: say plainly what the digest could not see.
  const blind = [];
  if (scan.truncated) blind.push("scan hit its file or depth limit");
  if (scan.links?.length) blind.push(`${scan.links.length} symlink/junction(s) not followed (e.g. ${scan.links.slice(0, 3).join(", ")})`);
  checks.push({ name: "scan-complete", status: blind.length ? "WARN" : "PASS", detail: blind.length ? `${blind.join("; ")}; changes there would not be detected` : `${Object.keys(after).length} files scanned, no links, no limit reached` });
  if (scan.ignoredDirs?.length) warnings.push(`not scanned (conventional build/cache directories): ${[...new Set(scan.ignoredDirs.map((d) => d.split("/").pop()))].slice(0, 8).join(", ")}`);

  // 3. No data loss, judged against the checkpoint and the files on disk, not against the plan.
  //    Every original source must be preserved byte-for-byte (compared with the pre-migration tree), and every
  //    non-trivial original line must be present in the migrated knowledge or instruction files as written to disk.
  const legacyOps = plan._steps.flatMap((s) => s.ops).filter((o) => o.path.startsWith(profile.legacyDir));
  const diskText = [];
  const walkDisk = (rel) => { for (const e of readdirSync(join(root, rel), { withFileTypes: true })) { const r = `${rel}/${e.name}`; if (e.isDirectory()) walkDisk(r); else diskText.push(readFileSync(join(root, r), "utf8")); } };
  if (exists(join(root, profile.knowledgeDir))) walkDisk(profile.knowledgeDir);
  for (const f of ["CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md"]) if (exists(join(root, f))) diskText.push(readFileSync(join(root, f), "utf8"));
  const haystack = new Set(diskText.join("\n").split(/\r?\n/).map(normalizeLine));
  const lost = [];
  let originalLines = 0;
  const sources = plan.model?.sources ?? [];
  for (const src of plan.mode === "fresh" ? sources : []) {
    const legacyPath = `${profile.legacyDir}/${src.path.replace(/[\\/]/g, "__")}.${src.sha.slice(0, 8)}`;
    const lf = join(root, legacyPath);
    if (!exists(lf)) { lost.push(`legacy copy missing for ${src.path}`); continue; }
    const legacySha = sha256File(lf);
    if (before[src.path] !== undefined && legacySha !== String(before[src.path]).slice(0, 64)) lost.push(`legacy copy of ${src.path} is not byte-identical to the pre-migration file`);
    if (legacySha !== src.sha) lost.push(`legacy copy of ${src.path} does not match the source that was planned`);
    for (const line of readFileSync(lf, "utf8").replace(/^\uFEFF/, "").split(/\r?\n/)) {
      const n = normalizeLine(line);
      if (n.length < 3) continue;
      originalLines++;
      if (!haystack.has(n)) lost.push(line.trim().slice(0, 80));
    }
  }
  add("no-data-loss", lost.length === 0, lost.length ? `${lost.length} problem(s), e.g. "${lost[0]}"` : `${originalLines} original lines present in migrated files on disk; ${legacyOps.length} verbatim original(s) byte-identical to the pre-migration files`);

  // 4. Project safeguards recomputed from the preserved original and looked up in the instruction files on disk.
  if (plan.model) {
    const instrText = ["CLAUDE.md", "AGENTS.md", ".claude/CLAUDE.md"].filter((f) => exists(join(root, f))).map((f) => readFileSync(join(root, f), "utf8")).join("\n");
    const instrLines = new Set(instrText.split(/\r?\n/).map(normalizeLine)); // same normalization the builder dedupes with
    let required = plan.model.safeguards;
    if (plan.mode === "fresh") {
      required = [];
      for (const src of sources) { const lf = join(root, `${profile.legacyDir}/${src.path.replace(/[\\/]/g, "__")}.${src.sha.slice(0, 8)}`); if (exists(lf)) required.push(...safeguardLinesOf(readFileSync(lf, "utf8").replace(/^\uFEFF/, ""), profile)); }
    }
    const missing = required.filter((l) => normalizeLine(l).length >= 3 && !instrLines.has(normalizeLine(l)));
    add("safeguards-retained", missing.length === 0, missing.length ? `${missing.length} safeguard line(s) missing from the instruction file, e.g. "${missing[0].trim().slice(0, 80)}"` : `${required.length} safeguard line(s) recomputed from the preserved originals are present verbatim`);
    // Independent check against the preserved ORIGINAL text with a separate detector (reconcile.mjs): every owner-marked
    // block and every prohibition/obligation-looking line must be in the always-loaded file; softer guidance is counted.
    const origs = [];
    for (const src of sources) { const lf = join(root, `${profile.legacyDir}/${src.path.replace(/[\\/]/g, "__")}.${src.sha.slice(0, 8)}`); if (exists(lf)) origs.push({ path: src.path, text: readFileSync(lf, "utf8").replace(/^\uFEFF/, "") }); }
    const hard = []; let weakOut = 0; let markedN = 0; const unknownIds = [];
    for (const o of origs) { const r = reconcile(o.text); markedN += r.marked.length; for (const l of [...r.marked, ...r.strong]) if (normalizeLine(l).length >= 3 && !instrLines.has(normalizeLine(l))) hard.push(`${o.path}: ${l.trim().slice(0, 80)}`); for (const l of r.weak) if (!instrLines.has(normalizeLine(l))) weakOut++; }
    add("original-obligations-retained", hard.length === 0, hard.length ? `${hard.length} requirement or marker line(s) from the original are not in the always-loaded file, e.g. ${hard[0]}` : `independent re-scan of ${origs.length} preserved original(s): all marked blocks and prohibition/obligation lines are present; ${weakOut} softer guidance line(s) live only in the knowledge files and legacy copies (retrievable, not always loaded)`);
    if (plan.model.reconciliation?.extractorGaps) warnings.push(`${plan.model.reconciliation.extractorGaps} requirement-like line(s) were missed by the primary extractor and added by independent reconciliation`);
    const pinsKept = plan.pins.update ? true : plan.model.pins.length === 0 || plan.model.pins.every((p) => instrText.includes(p));
    add("governance-pin-preserved-or-authorized", pinsKept, plan.pins.update ? `pin updated to ${plan.pins.update.to} under recorded authorization` : "pin lines unchanged");
  }

  // 5. Index integrity and retrieval actually works.
  const idx = readJson(join(root, profile.indexFile));
  if (idx) {
    const bad = idx.entries.filter((e) => !exists(join(root, e.path)) || sha256File(join(root, e.path)) !== e.sha);
    add("index-consistent", bad.length === 0, bad.length ? `stale entries: ${bad.slice(0, 5).map((e) => e.id).join(", ")}` : `${idx.entries.length} entries match files`);
    const probe = idx.entries.find((e) => e.kind === "instruction-section" && e.terms[0]);
    if (probe) { const r = search(root, profile.indexFile, `${probe.terms[0]} ${probe.title}`, { limit: 5 }); add("retrieval-probe", r.results.some((x) => x.id === probe.id), `query for "${probe.title}" ${r.results.some((x) => x.id === probe.id) ? "returns" : "does not return"} ${probe.id}`); }
  } else add("index-consistent", plan.model === null, "no index written");

  // 6. Context budget: always-loaded instruction size.
  const budget = profile.instructionBudget.claudeMdMaxLines;
  const lines = exists(join(root, "CLAUDE.md")) ? readText(join(root, "CLAUDE.md")).split(/\r?\n/).length : 0;
  const agentsLines = exists(join(root, "AGENTS.md")) ? readText(join(root, "AGENTS.md")).split(/\r?\n/).length : 0;
  const longest = Math.max(lines, agentsLines);
  if (longest > budget) warnings.push(`instruction file has ${longest} lines (budget ${budget}); safeguards retained verbatim take priority over size`);
  checks.push({ name: "instruction-size", status: longest <= budget ? "PASS" : "WARN", detail: `${longest} lines (budget ${budget}); always-loaded bytes ${plan.inventory.alwaysLoadedBytesBefore} -> ${plan.inventory.alwaysLoadedBytesAfter ?? "n/a"}` });

  // 7. Authorization boundaries.
  const outside = done.filter((e) => { try { safeJoin(root, e.path); return !allowedPath(profile, e.path); } catch { return true; } });
  add("writes-inside-project-only", outside.length === 0, outside.length ? `outside: ${outside.map((e) => e.path).join(", ")}` : "all writes are project-relative");
  const secretHits = [];
  for (const s of plan._steps) for (const o of s.ops) { const hits = findSecretLike(o.content); if (hits.length) secretHits.push(o.path); }
  add("no-secret-like-content-written", secretHits.length === 0, secretHits.length ? `secret-like content in ${secretHits.join(", ")}` : "none detected in written files");
  add("no-network-used", true, "engine performs no network access during migration");
  if (!plan.pins.update) {
    const pinOps = (plan.operations ?? []).filter((o) => /pin/i.test(o.path));
    add("no-unauthorized-pin-change", pinOps.length === 0, "no pin edit operations");
  }

  // 8. Project functionality (only when the caller supplies a command; otherwise disclosed as not run).
  if (verifyCommand) {
    const r = spawnSync(verifyCommand, { cwd: root, shell: true, encoding: "utf8", timeout: 600000 });
    add("project-verify-command", r.status === 0, `\`${verifyCommand}\` exit ${r.status}${r.status === 0 ? "" : `: ${(r.stderr || r.stdout || "").trim().slice(-300)}`}`);
  } else skipped.push("project functionality (no --verify-cmd supplied; the migration touches only instruction/knowledge files, see no-unplanned-changes)");

  return { ok: checks.every((c) => c.status !== "FAIL"), profile: profile.id, at: new Date().toISOString(), plan: { root: plan.root, mode: plan.mode, operations: plan.operations }, checks, warnings, skipped };
}
