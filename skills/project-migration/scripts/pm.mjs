#!/usr/bin/env node
// project-migration CLI. Deterministic, dependency-free. Dry-run is the default for anything that writes.
// Exit codes: 0 ok · 1 error · 2 refused/blocked · 3 verification failed · 75 locked by another operation.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PmError, claudeDir as cfgDir, parseArgs, readJson, requireConfirm } from "./lib/util.mjs";
import { discoverRoots, inspectProject } from "./lib/inventory.mjs";
import * as standards from "./lib/standards.mjs";
import { securityCheck } from "./lib/security.mjs";
import * as hub from "./lib/hub.mjs";
import * as installer from "./lib/install.mjs";
import * as moves from "./lib/moves.mjs";
import { separationReport } from "./lib/analysis.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const BOOL = ["apply", "json", "verbose", "accept-isolation-gap"];

const USAGE = `project-migration <command> [path] [options]       (advisory by default: nothing is written without --apply)
  discover [--roots a,b] [--hub-repo dir]     list projects, roles, pins, instruction files (read-only)
  inventory <path>                            inventory of one project (read-only)
  triage <path>                               size outline per instruction file and a leave-alone/candidate verdict (read-only)
  move-plan <path> --map map.json             exact byte ranges, retained and moved bytes, plan hash; writes a preview under <claude>/state (read-only for the project)
  move-evidence <path> --map map.json --file evidence.json    score retrieval evidence for this exact plan
  move-apply <path> --map map.json [--apply --confirm <planHash> [--accept-isolation-gap]]   dry-run unless --apply
  move-verify <path> [--file CLAUDE.md]       re-derive from the bytes on disk that every pm:moved block matches its destination
  move-rollback <path> [--id m-...]           restore the original bytes and prove the restore
  status [<path>]                             recorded moves, portfolio-wide or for one project
  sync check|install|rollback [--source dir|url] [--ref sha] [--version V] [--apply --confirm <commit>]
  resolve <project> [--procedure name]        map the project's standards pin to an installed approved snapshot (no network, never "latest")
  install [--apply --confirm <planHash>] | uninstall [--id I --confirm <id>]   global ~/.claude installation (deferred; not authorized yet)
  separation-report <path> [--out name.md]    read-only recommendation; --out is a bare file name under <claude>/state/reports/
  security-check                              advisory only: reports rules, never verifies isolation, always exits 2
Common: --claude-dir <dir> (default CLAUDE_CONFIG_DIR or ~/.claude), --json`;

const { flags, positional } = parseArgs(process.argv.slice(2), { booleans: BOOL });
for (const b of BOOL) if (flags[b] !== undefined && flags[b] !== true) { process.stderr.write(`BAD_FLAG: --${b} takes no value (a value such as =false would still read as set)\n`); process.exit(1); }
const [cmd, ...rest] = positional;
const CD = cfgDir(flags);
const json = Boolean(flags.json);
const say = (o, text) => console.log(json ? JSON.stringify(o, null, 2) : text ?? JSON.stringify(o, null, 2));

const readMap = () => {
  if (!flags.map) throw new PmError("BAD_MAP", "--map <file.json> is required");
  try { return JSON.parse(readFileSync(resolve(String(flags.map)), "utf8")); } catch (e) { throw new PmError("BAD_MAP", `cannot read the map: ${e.message}`); }
};
const planMoves = (root) => moves.buildPlan({ root, claudeDir: CD, map: readMap() });

function describeMovePlan(p) {
  const L = [`Project: ${p.root}`];
  for (const b of p.blockers) L.push(`BLOCKED [${b.code}] ${b.message}`);
  for (const w of p.warnings) L.push(`warn  [${w.code}] ${w.message}`);
  if (p.plan) {
    L.push(`Source ${p.plan.source.path}: ${p.plan.source.bytes} -> ${p.plan.retained.bytes} bytes (always-loaded)`);
    for (const m of p.plan.moves) L.push(`move  ${m.id} ${JSON.stringify(m.heading)} bytes ${m.sourceStart}-${m.sourceEnd} (${m.bytes}) -> ${m.to}@${m.destOffset}`);
    L.push(`Plan hash: ${p.plan.planHash}`);
  }
  L.push(p.canApply ? "Result: plan is valid. Behavioural retrieval evidence is required before apply." : "Result: refused.");
  return L.join("\n");
}

async function main() {
  const path = rest[0] ? resolve(rest[0]) : null;
  switch (cmd) {
    case "discover": {
      const roots = String(flags.roots ?? rest[0] ?? process.cwd()).split(",").filter(Boolean);
      const registry = flags["hub-repo"] ? hub.loadHubRegistry(flags["hub-repo"]) : [];
      const map = hub.loadRootsMap(CD);
      const projects = discoverRoots(roots).map((r) => { const i = inspectProject(r, { registryEntry: hub.matchRegistry(r, registry, map) }); return { root: r, role: i.role, registered: i.registered, registryId: i.registry?.id ?? null, git: i.git.isRepo ? (i.git.dirty.length ? "dirty" : "clean") : "no-git", pins: i.pins.map((x) => x.version).filter(Boolean), mixed: i.mixed.isMixed, instructionBytes: i.alwaysLoadedBytes }; });
      say({ projects }, projects.map((p) => `${p.role.padEnd(8)} ${p.root}  [${p.git}] pins:${p.pins.join(",") || "-"} mixed:${p.mixed} instruction-bytes:${p.instructionBytes}`).join("\n") || "no projects found");
      return 0;
    }
    case "inventory": { say(inspectProject(path)); return 0; }
    case "triage": {
      const r = moves.triage(path);
      say(r, `${r.verdict.toUpperCase()}: ${r.alwaysLoadedBytes} always-loaded bytes (advisory threshold ${r.thresholdBytes})\n${r.files.map((f) => `${f.path} ${f.bytes}B\n${f.largestSections.map((s) => `  ${String(s.bytes).padStart(7)}B ${String(s.pct).padStart(3)}%  ${s.heading}`).join("\n")}`).join("\n")}\n${r.note}`);
      return 0;
    }
    case "move-plan": {
      const p = planMoves(path); let preview = null;
      if (p.canApply) preview = moves.writePreview(CD, p);
      say({ ...moves.publicPlan(p), preview }, `${describeMovePlan(p)}${preview ? `\nPreview (what readers must see): ${preview}` : ""}`);
      return p.canApply ? 0 : 2;
    }
    case "move-evidence": {
      const p = planMoves(path); if (!p.canApply) { say(moves.publicPlan(p), describeMovePlan(p)); return 2; }
      let ev; try { ev = JSON.parse(readFileSync(resolve(String(flags.file ?? "")), "utf8")); } catch (e) { throw new PmError("BAD_EVIDENCE", `cannot read evidence: ${e.message}`); }
      const r = moves.checkEvidence({ claudeDir: CD, plan: p, evidence: ev });
      say(r, `${r.pass ? "PASS" : "FAIL"} (${r.probes.filter((x) => x.retrieved).length}/${r.probes.length} applicable probes retrieved; unrelated tasks that opened moved files: ${r.overTriggeredOnUnrelatedTasks}/${r.unrelatedProbes})\n${r.problems.join("\n")}\n${r.method}`);
      return r.pass ? 0 : 2;
    }
    case "move-apply": {
      const p = planMoves(path);
      if (!p.canApply) { say(moves.publicPlan(p), describeMovePlan(p)); return 2; }
      const iso = securityCheck(CD);
      // Fail closed: configuration rules never verify isolation, so a real apply always needs the owner's explicit, recorded acceptance of the gap.
      if (flags.apply && !flags["accept-isolation-gap"]) throw new PmError("ISOLATION_NOT_VERIFIED", `effective isolation cannot be verified by this tool (permission rules are advisory${iso.rulesConfigured ? " and are present here, but do not stop a shell" : " and are incomplete here"}). Stay in dry-run mode, or have the owner knowingly accept the gap with --accept-isolation-gap.`);
      const r = moves.applyMove({ root: path, claudeDir: CD, plan: p, apply: Boolean(flags.apply), confirm: flags.confirm ?? null, isolation: { verified: false, rulesConfigured: iso.rulesConfigured, acceptedGap: Boolean(flags["accept-isolation-gap"]) } });
      if (r.status === "dry-run") { say({ ...r, plan: moves.publicPlan(p) }, `${describeMovePlan(p)}\n(nothing was written; isolation is NOT verified: applying needs the owner\u0027s explicit --accept-isolation-gap)`); return 0; }
      hub.recordStatus(CD, path, { status: r.status, planHash: r.planHash, moveId: r.id, verification: r.status === "complete" ? "PASS" : "FAIL" });
      say(r, `${r.status.toUpperCase()}: move ${r.id}; always-loaded ${r.alwaysLoaded.before} -> ${r.alwaysLoaded.after} bytes\n${r.verification.map((c) => `${c.ok ? "ok  " : "FAIL"} ${c.name}`).join("\n")}`);
      return r.status === "complete" ? 0 : 3;
    }
    case "move-verify": {
      const file = String(flags.file ?? "CLAUDE.md"); const r = moves.verifyMoved({ root: path, path: file });
      say(r, `${r.ok ? "PASS" : "FAIL"}: ${r.blocks} moved block(s) in ${file}\n${r.checks.map((c) => `${c.ok ? "ok  " : "FAIL"} ${c.to}@${c.offset} ${c.bytes}B ${c.why}`).join("\n")}`);
      return r.ok ? 0 : 3;
    }
    case "move-rollback": { const r = moves.rollbackMove({ root: path, claudeDir: CD, id: flags.id ? String(flags.id) : null }); say(r, `rolled back ${r.id}; exact byte restore: ${r.exactRestore}\n${r.actions.map((a) => `  ${a.action}: ${a.path}`).join("\n")}`); return r.exactRestore ? 0 : 3; }
    case "status": {
      if (path) { const dir = moves.movesDir(CD, path); const rows = existsSync(dir) ? (await import("node:fs")).readdirSync(dir).filter((n) => /^m-/.test(n)).map((n) => readJson(join(dir, n, "record.json"))).filter(Boolean).map((r) => ({ id: r.id, status: r.status, planHash: r.planHash })) : []; say({ moves: rows }, rows.map((r) => `${r.id} ${r.status}`).join("\n") || "no recorded moves"); return 0; }
      const rows = hub.portfolio(CD);
      say({ projects: rows }, rows.map((r) => `${String(r.status).padEnd(14)} ${r.root} verify:${r.verification ?? "-"}`).join("\n") || "no recorded moves");
      return 0;
    }
    case "sync": return syncCmd(rest[0]);
    case "resolve": {
      const inv = inspectProject(path); const pin = inv.pins.find((x) => x.kind === "pin-comment") ?? inv.pins.find((x) => x.version) ?? null;
      const active = inv.pins.filter((x) => x.kind === "pin-comment");
      const conflict = new Set(active.map((x) => `${x.version}|${x.commit ?? ""}`)).size > 1 ? { status: "ambiguous", detail: `${active.length} active pins found (${active.map((x) => `${x.file}:${x.line}`).join(", ")}); keep exactly one per entrypoint` } : null;
      const r = { project: path, pin: pin ? { version: pin.version, commit: pin.commit, file: pin.file, line: pin.line } : null, ...(conflict ?? standards.resolvePin({ claudeDir: CD, pin })) };
      if (flags.procedure && r.status === "resolved") { const name = String(flags.procedure); if (!/^[a-z][a-z-]{1,40}$/.test(name)) throw new PmError("BAD_PROCEDURE", "procedure name must be lowercase letters and hyphens"); const f = join(r.root, "procedures", `${name}.md`); r.procedure = existsSync(f) ? f : null; }
      say(r, `${r.status}${r.root ? ` -> ${r.root}` : ""}\n${r.detail ?? r.note ?? ""}${r.procedure !== undefined ? `\nprocedure: ${r.procedure ?? "NOT FOUND in this revision (blocks the affected action)"}` : ""}`);
      return r.status === "resolved" ? 0 : 2;
    }
    case "security-check": { const r = securityCheck(CD); say(r, `ADVISORY ONLY: this reports configuration and cannot verify isolation.\n${r.findings.map((f) => `${f.configured ? "rule" : "none"} ${f.name}: ${f.detail}`).join("\n")}\nisolation: NOT VERIFIED (${r.rulesConfigured ? "rules are present but do not stop a shell or another account" : "rules are incomplete"}); apply requires the owner's explicit --accept-isolation-gap. See docs/project-migration/security.md.`); return 2; }
    case "install": { const r = installer.applyInstall(CD, { apply: Boolean(flags.apply), confirm: flags.confirm ?? null }); say(r, `${r.applied ? "installed" : "dry-run (nothing written)"}: ${r.operations.length} file operation(s); settings.json untouched; plan hash ${r.planHash}${r.installId ? `; rollback id ${r.installId}` : ""}\n${r.operations.map((o) => `  ${o.op} ${o.path}`).join("\n")}`); return 0; }
    case "uninstall": { const r = installer.uninstall(CD, { id: flags.id ? String(flags.id) : null, confirm: flags.confirm ?? null }); say(r, `rolled back ${r.rolledBack}\n${r.actions.map((a) => `  ${a.action}: ${a.path}`).join("\n")}`); return 0; }
    case "separation-report": {
      const r = separationReport(path);
      if (flags.out) { // a bare file name, written only into the controlled reports folder, never overwriting
        const name = String(flags.out);
        if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,80}\.md$/.test(name)) throw new PmError("UNSAFE_OUT", "--out must be a bare file name ending in .md (letters, digits, . _ -); the report is written under <claude>/state/reports/ and nowhere else");
        const dir = join(CD, "state", "reports"); mkdirSync(dir, { recursive: true });
        const dest = join(dir, name);
        try { writeFileSync(dest, r.markdown, { flag: "wx" }); } catch (e) { throw new PmError("OUT_EXISTS", `cannot create ${name} in the reports folder (${e.code}); existing files are never overwritten`); }
        r.reportPath = dest;
      }
      say({ mixed: r.mixed.isMixed, rows: r.rows }, r.markdown); return 0;
    }
    default: console.log(USAGE); return cmd ? 1 : 0;
  }
}

function syncCmd(sub) {
  const source = flags.source ?? standards.DEFAULT_SOURCE;
  const src = standards.resolveSource(source, flags.ref);
  try {
    const ledger = standards.loadLedger(CD);
    const v = standards.validateRevision({ dir: src.dir, commit: src.commit, ledger, requireVersion: flags.version });
    const lines = v.checks.map((c) => `${c.ok ? "ok  " : "FAIL"} ${c.name}: ${c.detail}`);
    if (sub === "check") { say({ commit: src.commit, ...v }, `revision ${src.commit.slice(0, 10)}\n${lines.join("\n")}\n=> ${v.ok ? "approved and installable" : "NOT adoptable"}`); return v.ok ? 0 : 2; }
    if (sub === "install") {
      if (!v.ok) { say({ commit: src.commit, ...v }, `${lines.join("\n")}\nrefused: revision is not approved`); return 2; }
      if (flags.apply) requireConfirm(flags.confirm, src.commit, "installing a standards snapshot");
      const r = standards.installRevision({ claudeDir: CD, dir: src.dir, commit: src.commit, validation: v, dryRun: !flags.apply });
      say(r, `${r.applied ? "installed" : "dry-run"}: ${r.version} @ ${r.commit.slice(0, 10)} (${r.files} files) -> ${r.target}`); return 0;
    }
    if (sub === "rollback") { const r = standards.rollbackRevision(CD, { confirm: flags.confirm ?? null }); say(r); return 0; }
    console.log(USAGE); return 1;
  } finally { standards.cleanupSource(src); }
}

try {
  process.exitCode = await main();
} catch (error) {
  if (error instanceof PmError) {
    const code = error.code === "LOCKED" ? 75 : ["BLOCKED", "UNAUTHORIZED", "UNAPPROVED"].includes(error.code) ? 2 : 1;
    console.error(json ? JSON.stringify({ error: error.code, message: error.message, details: error.details }) : `${error.code}: ${error.message}`);
    process.exitCode = code;
  } else { console.error(error?.stack ?? String(error)); process.exitCode = 1; }
}
