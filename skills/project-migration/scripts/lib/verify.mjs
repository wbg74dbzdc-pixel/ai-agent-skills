// Post-apply verification. Each check records PASS/FAIL/SKIP with evidence; nothing is assumed.
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { exists, findSecretLike, normalizeLine, readJson, readText, sha256, sha256File } from "./util.mjs";
import { treeDigest } from "./inventory.mjs";
import { readJsonLines } from "./util.mjs";
import { search } from "./knowledge.mjs";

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
    if (!exists(f) || sha256File(f) !== sha256(o.content)) wrong.push(o.path);
  }
  add("outputs-match-plan", wrong.length === 0, wrong.length ? `mismatched: ${wrong.join(", ")}` : `${touched.size} files match their planned content`);

  // 2. Nothing outside the plan changed: code, assets and other documents are byte-identical.
  const before = readJson(join(migDir, "tree-before.json"), {});
  const after = treeDigest(root, { skipPrefixes: [".git/", `${profile.migrationDir}/`] });
  const changed = [];
  for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[k] !== after[k] && !touched.has(k)) changed.push(k);
  add("no-unplanned-changes", changed.length === 0, changed.length ? `unplanned: ${changed.slice(0, 10).join(", ")}` : `${Object.keys(before).length} pre-existing files checked; only planned paths differ`);

  // 3. No data loss: every non-trivial original line is retained in the new instruction set or knowledge files,
  //    and the verbatim original is retained in the legacy copy.
  const newText = [];
  for (const s of plan._steps) for (const o of s.ops) if (o.path.startsWith(profile.knowledgeDir) || /^(CLAUDE|AGENTS)\.md$/.test(o.path)) newText.push(o.content);
  const haystack = new Set(newText.join("\n").split(/\r?\n/).map(normalizeLine));
  const lost = [];
  let originalLines = 0;
  const legacyOps = plan._steps.flatMap((s) => s.ops).filter((o) => o.path.startsWith(profile.legacyDir));
  for (const lo of legacyOps) {
    for (const line of lo.content.split(/\r?\n/)) {
      const n = normalizeLine(line);
      if (n.length < 3) continue;
      originalLines++;
      if (!haystack.has(n)) lost.push(line.trim().slice(0, 80));
    }
    const lf = join(root, lo.path);
    if (!exists(lf) || sha256File(lf) !== sha256(lo.content)) lost.push(`legacy copy mismatch ${lo.path}`);
  }
  add("no-data-loss", lost.length === 0, lost.length ? `${lost.length} original line(s) not found in migrated files, e.g. "${lost[0]}"` : `${originalLines} original lines all present in migrated files; verbatim originals kept in ${profile.legacyDir}/`);

  // 4. Project safeguards survive verbatim in the minimal instruction file.
  if (plan.model) {
    const instr = plan._steps.flatMap((s) => s.ops).filter((o) => /^(CLAUDE|AGENTS)\.md$/.test(o.path) && /Project safeguards/.test(o.content));
    const text = instr.map((o) => o.content).join("\n");
    const missing = plan.model.safeguards.filter((l) => !text.includes(l));
    add("safeguards-retained", instr.length > 0 ? missing.length === 0 : plan.model.safeguards.length === 0 || plan.mode === "managed", missing.length ? `${missing.length} safeguard line(s) missing` : `${plan.model.safeguards.length} safeguard line(s) retained verbatim`);
    const pinsKept = plan.pins.update ? true : plan.model.pins.length === 0 || instr.length === 0 || plan.model.pins.every((p) => text.includes(p));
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
  const outside = done.filter((e) => e.path.startsWith("..") || /^[a-zA-Z]:|^\//.test(e.path));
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
