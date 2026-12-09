// Plan construction: pure function of the project's current state, the layout profile and explicit authorizations.
// A plan lists blockers (refuse), warnings (proceed and disclose) and ordered file operations. It writes nothing.
import { lstatSync } from "node:fs";
import { basename, join } from "node:path";
import { classifyPin, loadLedger } from "./standards.mjs";
import { inspectProject, treeDigest } from "./inventory.mjs";
import { markerIds, reconcile } from "./reconcile.mjs";
import { buildIndex, buildKnowledge, finalizeIndex, indexEntryFromFile } from "./knowledge.mjs";
import { detectEol, exists, findSecretLike, isFile, normalizeLine, opBytes, readJson, readSource, readText, sha256, sha256File, slugify } from "./util.mjs";
import { isAuthorized } from "./authz.mjs";

const MARK = /^<!--\s*pm:managed\b([^>]*)-->/;

export function renderEssentials(model, profile) {
  const out = [];
  out.push(`<!-- pm:managed profile=${profile.id} sources=${model.sourcesSha.slice(0, 12)} -->`);
  out.push(`# ${model.name}`);
  out.push("");
  out.push(`Project knowledge is file-based under \`${profile.knowledgeDir}/\`. Start from the index, \`${profile.indexFile}\` (per file: id, title, summary, search terms), and open only the files that match the task; do not read everything. Claude Code with the project-migration skill can use \`kb search "<terms>"\` then \`kb get <id>\`.`);
  out.push(`Original instruction files are preserved verbatim in \`${profile.legacyDir}/\` for audit and rollback; do not load them routinely.`);
  out.push("");
  out.push("## Governance pin");
  out.push(...(model.pins.length ? model.pins : ["No governance pin recorded."]));
  out.push("");
  out.push("## Project safeguards (verbatim from original instructions)");
  out.push(...(model.safeguards.length ? model.safeguards : ["None identified by pattern; review the legacy copy."]));
  return `${out.join("\n")}\n`;
}
const renderImport = (profile, target) => `<!-- pm:managed profile=${profile.id} role=import -->\n@${target}\n`;
const isSymlink = (p) => { try { return lstatSync(p).isSymbolicLink(); } catch { return false; } };
const sameContent = (full, op) => exists(full) && sha256File(full) === sha256(opBytes(op));
const withEol = (text, eol) => (eol === "\r\n" ? text.replace(/\r?\n/g, "\r\n") : text);

function managedInfo(root, instr) {
  const rows = [];
  for (const f of instr.filter((x) => x.active && (x.kind === "claude" || x.kind === "agents"))) {
    const m = MARK.exec(readText(join(root, f.path)));
    rows.push({ path: f.path, managed: Boolean(m), sha: f.sha });
  }
  return rows;
}

export function buildPlan({ root, claudeDir, profile, target = null, options = {}, registryEntry = null }) {
  const inv = inspectProject(root, { registryEntry });
  const blockers = [];
  const warnings = [];
  const notes = [];
  const state = readJson(join(root, profile.migrationDir, "state.json"));
  const modelPath = join(root, profile.migrationDir, "model.json");
  const existingModel = readJson(modelPath);
  const ledger = loadLedger(claudeDir);
  const config = readJson(join(claudeDir, "state", "pm-config.json"), { excluded: [] });

  // --- refusals -----------------------------------------------------------------------------------------------
  if (inv.role !== "primary") blockers.push({ code: "not-primary-project", message: `role is ${inv.role}: ${inv.roleReasons.join("; ")}. Backups and worktrees are never migrated; migrate the primary checkout.` });
  const excluded = (config.excluded ?? []).find((e) => basename(root).toLowerCase().includes(String(e.match).toLowerCase()) || inv.registry?.id === e.match);
  if (excluded) blockers.push({ code: "special-handling", message: `excluded from standard migration: ${excluded.reason}. Use the separation-report workflow.` });
  if (inv.mixed.isMixed) blockers.push({ code: "mixed-project", message: `mixed project detected (${inv.mixed.subtrees.map((s) => `${s.dir}:${s.types.join("+")}`).join(", ") || "nested repositories"}). Run \`separation-report\` and obtain an owner decision before restructuring.` });
  if (state && ["checkpointing", "applying", "verifying"].includes(state.status)) blockers.push({ code: "interrupted-migration", message: state.status === "applying" ? `migration ${state.id} was interrupted while applying. Run resume (needs a live authorization for its recorded plan) or rollback before anything else.` : `migration ${state.id} was interrupted while ${state.status}; resume does not apply to this stage. Run rollback to return to the checkpoint, then re-plan.` });
  if (state?.status === "verify-failed") blockers.push({ code: "verification-failed", message: `migration ${state.id} failed verification. Review its report, then rollback or fix.` });

  const instr = inv.instructions;
  const managed = managedInfo(root, instr);
  const alreadyManaged = managed.length > 0 && managed.every((m) => m.managed);
  const mixedManaged = managed.some((m) => m.managed) && managed.some((m) => !m.managed);
  if (mixedManaged) blockers.push({ code: "partially-managed", message: "some instruction files are managed and some are not; resolve manually before continuing." });
  if (alreadyManaged && state?.managed) {
    for (const m of managed) if (state.managed[m.path] && state.managed[m.path] !== m.sha) blockers.push({ code: "managed-drift", message: `${m.path} was edited after migration. Reconcile the edit into the knowledge files, then run accept-drift.` });
  }

  // --- sources -------------------------------------------------------------------------------------------------
  const sourceFiles = instr.filter((f) => f.active && (f.kind === "claude" || f.kind === "agents") && !(alreadyManaged));
  for (const f of sourceFiles) if (f.encodingProblem) blockers.push({ code: "unsupported-encoding", message: `${f.path} is ${f.encodingProblem}; convert it to UTF-8 first. Nothing is read or copied from it, so no safeguards can be silently lost.` });
  for (const f of sourceFiles) if (f.bytes > 1_000_000) blockers.push({ code: "source-too-large", message: `${f.path} is ${f.bytes} bytes (limit 1,000,000); split it by hand first so nothing is processed partially.` });
  const sources = sourceFiles.filter((f) => !f.encodingProblem && f.bytes <= 1_000_000).map((f) => { const r = readSource(join(root, f.path)); return { path: f.path, text: r.text, buffer: r.buffer, sha: f.sha, eol: detectEol(r.text) }; });
  for (const s of sources) {
    const hits = findSecretLike(s.text);
    if (hits.length) blockers.push({ code: "secret-like-content", message: `${s.path} lines ${hits.slice(0, 5).join(", ")} look like credentials. Nothing is copied; remove or relocate them first. (Values are not shown.)` });
  }
  const dirtyPaths = new Set(inv.git.dirty?.map((d) => d.path) ?? []);
  for (const f of sourceFiles) if (dirtyPaths.has(f.path)) warnings.push({ code: "dirty-instruction-file", message: `${f.path} has uncommitted changes; it will be checkpointed byte-for-byte and its content migrated.` });
  if ((inv.git.dirty?.length ?? 0) > 0) notes.push(`${inv.git.dirty.length} uncommitted file(s) present; the checkpoint captures them and none are modified except instruction files listed in the plan.`);
  if (inv.duplicates.sharedLines.length) warnings.push({ code: "duplicate-instructions", message: `overlapping instruction lines: ${inv.duplicates.sharedLines.map((d) => `${d.files.join(" & ")} (${d.sharedLines})`).join("; ")}` });
  if (inv.staleReferences.length) warnings.push({ code: "stale-references", message: `${inv.staleReferences.length} reference(s) to missing files, e.g. ${inv.staleReferences.slice(0, 3).map((r) => `${r.file}:${r.line} -> ${r.ref}`).join("; ")}. They are preserved as written and listed in the report; nothing is invented.` });

  // --- pins ----------------------------------------------------------------------------------------------------
  if (target && !(ledger.approved ?? []).some((a) => a.version === target)) blockers.push({ code: "unapproved-target", message: `target ${target} is not in the owner's approval ledger; unapproved or draft governance is never adopted.` });
  const pinVersions = [...new Set(inv.pins.map((p) => p.version).filter(Boolean))];
  for (const f of inv.pins.filter((x) => x.version && !/^[0-9a-f]{40}$/.test(x.commit ?? ""))) warnings.push({ code: "pin-not-commit-exact", message: `${f.file}:${f.line} pins version ${f.version} without an exact 40-character commit; a version alone cannot be verified against an installed snapshot. Proposed machine-readable form: <!-- pm:pin version=${f.version} commit=<40-hex> -->` });
  const pinClass = pinVersions.length ? pinVersions.map((v) => ({ version: v, ...classifyPin(v, target, ledger) })) : [{ version: null, ...classifyPin(null, target, ledger) }];
  if (pinVersions.length > 1) warnings.push({ code: "mixed-pins", message: `multiple pinned versions in one project: ${pinVersions.join(", ")}` });
  let pinUpdate = null;
  if (options.updatePins) {
    if (!target) blockers.push({ code: "no-target", message: "--update-pins needs an approved --target revision." });
    else if (!isAuthorized(claudeDir, root, `pin:${target}`)) blockers.push({ code: "unauthorized-upgrade", message: `no recorded owner authorization for pin:${target} on this project. Pins stay as they are.` });
    else if (pinClass.some((p) => p.status === "ahead-of-target" || p.status === "outdated-incompatible" || p.status === "unparseable")) blockers.push({ code: "incompatible-upgrade", message: `pin state not upgradable: ${pinClass.map((p) => `${p.version}:${p.status}`).join(", ")}` });
    else pinUpdate = { to: target, commit: options.targetCommit ?? null };
  } else if (pinClass.some((p) => ["outdated-compatible", "outdated-incompatible"].includes(p.status))) {
    warnings.push({ code: "outdated-pin", message: `governance pin kept: ${pinClass.map((p) => `${p.version} (${p.status})`).join(", ")}. Layout migration does not change governance; adopting ${target ?? "a newer revision"} needs a separate authorization.` });
  }

  // --- model ---------------------------------------------------------------------------------------------------
  let model = null;
  let knowledge = [];
  let conflicts = [];
  if (alreadyManaged && existingModel) {
    model = { ...existingModel, pins: [...existingModel.pins] };
  } else if (sources.length) {
    const pinLines = [];
    for (const p of inv.pins) {
      const src = sources.find((s) => s.path === p.file);
      if (src) pinLines.push(src.text.split(/\r?\n/)[p.line - 1]);
    }
    const built = buildKnowledge({ sources, profile, pinLines });
    knowledge = built.knowledge; conflicts = built.conflicts;
    const h1 = sources.map((s) => /^#\s+(.+)$/m.exec(s.text)?.[1]).find(Boolean);
    // Independent reconciliation against the original text: anything it flags as a hard requirement that the primary
    // extractor did not keep is added (keep too much, never too little) and reported so the owner can see the gap.
    const have = new Set(built.safeguards.map(normalizeLine));
    const reconciliation = { sources: [], extractorGaps: 0, markerIds: [] };
    for (const src of sources) {
      const r = reconcile(src.text);
      const gaps = [...r.marked, ...r.strong].filter((l) => !have.has(normalizeLine(l)));
      for (const l of gaps) { have.add(normalizeLine(l)); built.safeguards.push(l); }
      reconciliation.extractorGaps += gaps.length;
      reconciliation.markerIds.push(...markerIds(src.text));
      reconciliation.sources.push({ path: src.path, marked: r.marked.length, strong: r.strong.length, weak: r.weak.length, extractorGaps: gaps.length });
    }
    if (reconciliation.extractorGaps) warnings.push({ code: "extractor-gap", message: `independent reconciliation found ${reconciliation.extractorGaps} requirement-like line(s) the primary extractor had missed; they were added to the retained safeguards. Review them in the plan.` });
    if (blockers.some((b) => b.code === "secret-like-content")) built.safeguards = built.safeguards.map((l) => (findSecretLike(l).length ? "[line withheld: looks like a credential]" : l));
    model = { name: h1 ?? basename(root), reconciliation, pins: built.pins, safeguards: built.safeguards, sourcesSha: sha256(sources.map((s) => `${s.path}:${s.sha}`).join("|")), sources: sources.map((s) => ({ path: s.path, sha: s.sha })) };
    if (conflicts.length) warnings.push({ code: "conflicting-sections", message: `same-named sections differ between files: ${conflicts.map((c) => `"${c.heading}" (${c.files.join(" vs ")})`).join("; ")}. Both versions are preserved; the owner/lead must reconcile.` });
    if (model.safeguards.length > profile.instructionBudget.safeguardLinesWarnAbove) warnings.push({ code: "large-safeguard-block", message: `${model.safeguards.length} safeguard lines retained in the instruction file (over ${profile.instructionBudget.safeguardLinesWarnAbove}). Safety wins over size; review for consolidation.` });
  }
  if (model && pinUpdate && model.pins.some((l) => !l.includes(pinUpdate.to))) {
    model.pins = model.pins.map((l) => l.replace(/(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)/, pinUpdate.to).replace(/\b[0-9a-f]{40}\b/, pinUpdate.commit ?? "$&"));
    if (!model.pins.length) model.pins = [`<!-- pm:pin version=${pinUpdate.to} -->`];
    notes.push("Pin update rewrites the version (and commit when known) on existing pin lines. Blob-id evidence lines from the old adoption are not recomputable and need owner review.");
    model.sourcesSha = sha256(`${model.sourcesSha}|pin:${pinUpdate.to}`);
  }
  if (!model && !blockers.length) notes.push("nothing to migrate: no active instruction files");

  // --- file operations -----------------------------------------------------------------------------------------
  const ops = [];
  const steps = [];
  const addStep = (name, list) => { if (list.length) steps.push({ name, ops: list }); };
  if (model && !blockers.length) {
    const legacy = alreadyManaged ? [] : sources.map((s) => ({ op: "create", path: `${profile.legacyDir}/${s.path.replace(/[\\/]/g, "__")}.${s.sha.slice(0, 8)}`, content: s.buffer.toString("base64"), encoding: "base64", exact: true }));
    const kn = alreadyManaged ? [] : knowledge.map((k) => ({ op: "create", path: k.path, content: k.content }));
    const extra = inv.knowledgeSources.map((s) => indexEntryFromFile(root, s.path, "source-document"));
    let indexOps = [];
    if (alreadyManaged) {
      const old = readJson(join(root, profile.indexFile));
      if (old) {
        const knowledgeEntries = old.entries.filter((e) => e.kind === "instruction-section");
        const merged = finalizeIndex([...knowledgeEntries, ...extra], profile.id);
        indexOps = [{ op: "modify", path: profile.indexFile, content: `${JSON.stringify(merged, null, 2)}\n` }];
      }
    } else {
      indexOps = [{ op: "create", path: profile.indexFile, content: `${JSON.stringify(buildIndex({ knowledge, extraEntries: extra, profileId: profile.id }), null, 2)}\n` }];
    }
    const claudeSrc = managed.find((m) => m.path === "CLAUDE.md") ?? sourceFiles.find((f) => f.path === "CLAUDE.md");
    const agentsSrc = managed.find((m) => m.path === "AGENTS.md") ?? sourceFiles.find((f) => f.path === "AGENTS.md");
    const altClaude = (alreadyManaged ? managed : sourceFiles).find((f) => f.path === ".claude/CLAUDE.md");
    const essentials = renderEssentials(model, profile);
    const writes = [];
    const eolOf = (p) => sources.find((s) => s.path === p)?.eol ?? (isFile(join(root, p)) ? detectEol(readText(join(root, p))) : "\n");
    if (agentsSrc) {
      writes.push({ path: "AGENTS.md", content: withEol(essentials, eolOf("AGENTS.md")) });
      writes.push({ path: "CLAUDE.md", content: withEol(renderImport(profile, "AGENTS.md"), claudeSrc ? eolOf("CLAUDE.md") : "\n") });
    } else {
      writes.push({ path: claudeSrc ? "CLAUDE.md" : altClaude ? ".claude/CLAUDE.md" : "CLAUDE.md", content: withEol(essentials, eolOf(claudeSrc ? "CLAUDE.md" : ".claude/CLAUDE.md")) });
    }
    if (altClaude && !(writes.some((w) => w.path === ".claude/CLAUDE.md"))) writes.push({ path: ".claude/CLAUDE.md", content: `<!-- pm:managed profile=${profile.id} role=superseded; content preserved in ${profile.legacyDir}/ and ${profile.knowledgeDir}/ -->\n` });
    const instrOps = [];
    for (const w of writes) {
      const cur = join(root, w.path);
      const op = exists(cur) ? "modify" : "create";
      if (op === "modify" && sha256File(cur) === sha256(w.content)) continue;
      instrOps.push({ op, path: w.path, content: w.content, managed: true });
    }
    addStep("preserve-originals", legacy);
    addStep("write-knowledge", kn);
    addStep("write-index", indexOps.filter((o) => !sameContent(join(root, o.path), o)));
    addStep("write-instructions", instrOps);
    for (const s of steps) ops.push(...s.ops);
    // Existing files that would be overwritten by "create" ops belong to someone else unless identical.
    for (const o of ops) if (isSymlink(join(root, o.path))) blockers.push({ code: "symlink-target", message: `${o.path} is a symbolic link; replacing it would break exact rollback. Replace it with a regular file or migrate the real target manually.` });
    for (const o of ops) if (o.op === "create" && exists(join(root, o.path))) {
      if (!sameContent(join(root, o.path), o)) blockers.push({ code: "path-collision", message: `${o.path} already exists with different content; refusing to overwrite.` });
    }
  }
  const effective = ops.filter((o) => !(o.op === "create" && sameContent(join(root, o.path), o)));
  const noop = !blockers.length && effective.length === 0;
  const projected = model ? Buffer.byteLength(renderEssentials(model, profile)) : null;

  return {
    schema: 1, root, profile: profile.id, target, mode: alreadyManaged ? "managed" : "fresh", noop,
    canApply: !blockers.length, blockers, warnings, notes,
    pins: { found: inv.pins, classification: pinClass, update: pinUpdate },
    inventory: { role: inv.role, git: { isRepo: inv.git.isRepo, branch: inv.git.branch, head: inv.git.head, dirty: inv.git.dirty?.length ?? 0 }, instructions: inv.instructions.map((f) => ({ path: f.path, kind: f.kind, active: f.active, bytes: f.bytes })), alwaysLoadedBytesBefore: inv.alwaysLoadedBytes, alwaysLoadedBytesAfter: projected, staleReferences: inv.staleReferences, mixed: inv.mixed.isMixed, knowledgeSources: inv.knowledgeSources.length },
    model, steps: steps.map((s) => ({ name: s.name, ops: s.ops })), operations: effective.map((o) => ({ op: o.op, path: o.path, bytes: opBytes(o).length })),
    _ops: effective, _steps: steps, _modelHash: model ? sha256(JSON.stringify(model)) : null,
  };
}

export const publicPlan = (plan) => {
  const { _ops, _steps, ...rest } = plan;
  rest.steps = _steps.map((s) => ({ name: s.name, files: s.ops.map((o) => `${o.op} ${o.path}`) }));
  return rest;
};
export { MARK, treeDigest, slugify };
