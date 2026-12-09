#!/usr/bin/env node
// project-migration CLI. Deterministic, dependency-free. Dry-run is the default for anything that writes.
// Exit codes: 0 ok · 1 error · 2 refused/blocked · 3 verification failed · 75 locked by another operation.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PmError, atomicWrite, claudeDir as cfgDir, defaultClaudeDir, requireTrustedRoot, trustedRootsPath, isDir, nowIso, parseArgs, readJson, readText, safeJoin, sha256, writeJson } from "./lib/util.mjs";
import { discoverRoots, inspectProject } from "./lib/inventory.mjs";
import { buildPlan, publicPlan } from "./lib/plan.mjs";
import { acceptDrift, driftPreview, planHash, renderReportMd, resumeMigration, rollbackMigration, runMigration } from "./lib/migrate.mjs";
import * as standards from "./lib/standards.mjs";
import * as authz from "./lib/authz.mjs";
import { securityCheck } from "./lib/security.mjs";
import * as hub from "./lib/hub.mjs";
import * as installer from "./lib/install.mjs";
import * as kb from "./lib/knowledge.mjs";
import { benchmark, separationReport } from "./lib/analysis.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL = resolve(HERE, "..");
const profile = readJson(join(SKILL, "profiles", "file-first-v1.json"));
const BOOL = ["verify", "allow-partial-scan", "apply", "json", "update-pins", "dry-run", "copy-to-hub", "verbose"];

const USAGE = `project-migration <command> [path] [options]
  discover [--roots a,b] [--hub-repo dir]     list projects, roles, pins, instructions (read-only)
  inventory <path>                            full inventory of one project (read-only)
  plan <path> [--target V] [--update-pins]    show what a migration would do (read-only)
  migrate <path> [--apply] [--target V] [--update-pins] [--verify-cmd "cmd"] [--hub-repo dir --copy-to-hub]
  migrate-all --roots a,b [--jobs N] [--apply] [--target V]
  resume|rollback <path>                      recover or undo an interrupted/finished migration
  status [<path>]                             portfolio status, or one project's migration state
  kb search <path> "<terms>" | kb get <path> <id> [--lines a-b]
  sync check|install|rollback [--source dir|url] [--ref sha] [--version V] [--apply]
  authorize --scope layout|pin:V|global-install --target <path> --by "<owner instruction>"
  authorizations | revoke <id>
  install [--apply] | uninstall [--id I]      global ~/.claude installation (needs global-install authorization)
  benchmark <path> --queries "a;b;c"          measured context-loading comparison
  separation-report <path> [--out file]       read-only recommendation; --out must be outside the project
  accept-drift <path> [--apply]               preview edited managed files; apply needs an accept-drift authorization bound to the drift hash
  resolve <project> [--procedure name]        map the project pin to the installed verified snapshot (no network, never "latest")
  security-check                              report whether permission rules protect the ledgers (read-only)
  authorize|revoke|trust-root                owner-only: need an interactive terminal and typed confirmation
Common: --claude-dir <dir> (default CLAUDE_CONFIG_DIR or ~/.claude), --json`;

const { flags, positional } = parseArgs(process.argv.slice(2), { booleans: BOOL });
const [cmd, ...rest] = positional;
const CD = cfgDir(flags);
const json = Boolean(flags.json);
const say = (o, text) => console.log(json ? JSON.stringify(o, null, 2) : text ?? JSON.stringify(o, null, 2));

function planFor(root) {
  const t = flags.target ? String(flags.target) : readJson(standards.currentPath(CD))?.version ?? null;
  const cur = readJson(standards.currentPath(CD));
  const registry = flags["hub-repo"] ? hub.loadHubRegistry(flags["hub-repo"]) : [];
  const entry = hub.matchRegistry(root, registry, hub.loadRootsMap(CD));
  return buildPlan({ root, claudeDir: CD, profile, target: t, registryEntry: entry, options: { updatePins: Boolean(flags["update-pins"]), targetCommit: cur?.version === t ? cur.commit : null } });
}

function describePlan(plan) {
  const p = plan._steps ? publicPlan(plan) : plan;
  const L = [`Project: ${p.root}`, `Mode: ${p.mode}${p.noop ? " (already up to date: no changes)" : ""} · profile ${p.profile} · target ${p.target ?? "none"}`];
  L.push(`Always-loaded instruction bytes: ${p.inventory.alwaysLoadedBytesBefore} -> ${p.inventory.alwaysLoadedBytesAfter ?? "n/a"}`);
  for (const b of p.blockers) L.push(`BLOCKED [${b.code}] ${b.message}`);
  for (const w of p.warnings) L.push(`warn  [${w.code}] ${w.message}`);
  for (const n of p.notes) L.push(`note  ${n}`);
  for (const s of p.steps) L.push(`step  ${s.name}: ${s.files.length} file(s)`);
  if (plan._steps && p.canApply && !p.noop) L.push(`Plan hash: ${planHash(plan)} (bind an authorization to exactly this plan with --plan-hash)`);
  L.push(p.canApply ? (p.noop ? "Result: nothing to do." : "Result: can apply (re-run with --apply and a recorded authorization).") : "Result: refused.");
  return L.join("\n");
}

function publish(root, plan, result, extra = {}) {
  const pin = plan.pins.classification[0];
  const record = { status: result.status, profile: profile.id, target: plan.target, pin: pin?.version ?? null, pinStatus: pin?.status ?? null, verification: result.report ? (result.report.ok ? "PASS" : "FAIL") : null, checkpoint: result.report ? "recorded in project migration folder" : null, report: result.id ? `${profile.migrationDir}/${result.id}/report.md` : null, blockers: plan.blockers.map((b) => `${b.code}: ${b.message}`), warnings: plan.warnings.map((w) => w.code), ...extra };
  hub.recordStatus(CD, root, record);
  const registry = flags["hub-repo"] ? hub.loadHubRegistry(flags["hub-repo"]) : [];
  const entry = hub.matchRegistry(root, registry, hub.loadRootsMap(CD));
  const note = hub.statusNote({ entry, record: { ...record, updatedAt: nowIso() } });
  const out = hub.writeOutbox(CD, [note]);
  let copied = null;
  if (flags["copy-to-hub"] && flags["hub-repo"]) copied = hub.copyToHubClone(CD, flags["hub-repo"]);
  return { note: note.skipped ? note.reason : note.path, outbox: out.outbox, copied };
}

async function migrateAll() {
  const roots = String(flags.roots ?? "").split(",").filter(Boolean);
  const found = discoverRoots(roots);
  const lanes = new Map();
  for (const r of found) {
    const inv = inspectProject(r);
    if (inv.role !== "primary") continue;
    const key = inv.git.toplevel ?? r;
    if (!lanes.has(key)) lanes.set(key, []);
    lanes.get(key).push(r);
  }
  const jobs = Math.max(1, Number(flags.jobs ?? 2));
  const queue = [...lanes.values()];
  const results = [];
  const passthrough = ["target", "claude-dir", "hub-repo"].flatMap((k) => (flags[k] ? [`--${k}`, String(flags[k])] : [])).concat(flags.apply ? ["--apply"] : [], flags["update-pins"] ? ["--update-pins"] : []);
  const runOne = (root) => new Promise((done) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), "migrate", root, "--json", ...passthrough], { encoding: "utf8" });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("close", (code) => { let parsed = null; try { parsed = JSON.parse(out.slice(out.indexOf("{"))); } catch { /* keep raw */ } done({ root, exit: code, result: parsed, raw: parsed ? undefined : out.slice(-300) }); });
  });
  const worker = async () => { for (;;) { const lane = queue.shift(); if (!lane) return; for (const root of lane) results.push(await runOne(root)); } };
  await Promise.all(Array.from({ length: jobs }, worker));
  results.sort((a, b) => (a.root < b.root ? -1 : 1));
  say({ jobs, lanes: lanes.size, results }, results.map((r) => `${r.exit === 0 ? "ok   " : "FAIL "} ${r.root} -> ${r.result?.status ?? r.raw}`).join("\n"));
  return results.some((r) => r.exit !== 0 && r.exit !== 2) ? 1 : 0;
}

const AUTHORITY_CMDS = new Set(["resume", "rollback", "install", "uninstall", "authorize", "revoke", "authorizations", "accept-drift"]);
async function human(summary) {
  if (!(process.stdin.isTTY && process.stdout.isTTY)) throw new PmError("NEEDS_HUMAN_TERMINAL", "this command changes what the tool is allowed to do, so it only runs from an interactive terminal where the owner can read and confirm it. Run it yourself in your own terminal; an agent cannot do this for you.");
  const { createInterface } = await import("node:readline/promises");
  const code = sha256(summary).slice(0, 6);
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try { const a = await rl.question(`${summary}\n\nType ${code} to confirm, anything else cancels: `); if (a.trim() !== code) throw new PmError("CANCELLED", "not confirmed; nothing was recorded"); } finally { rl.close(); }
}

async function main() {
  const path = rest[0] ? resolve(rest[0]) : null;
  if (AUTHORITY_CMDS.has(cmd) || (cmd === "migrate" && flags.apply) || (cmd === "accept-drift" && flags.apply) || (cmd === "sync" && flags.apply) || (cmd === "sync" && rest[0] === "rollback")) requireTrustedRoot(CD);
  switch (cmd) {
    case "discover": {
      const roots = String(flags.roots ?? rest[0] ?? process.cwd()).split(",").filter(Boolean);
      const registry = flags["hub-repo"] ? hub.loadHubRegistry(flags["hub-repo"]) : [];
      const map = hub.loadRootsMap(CD);
      const projects = discoverRoots(roots).map((r) => { const i = inspectProject(r, { registryEntry: hub.matchRegistry(r, registry, map) }); return { root: r, role: i.role, registered: i.registered, registryId: i.registry?.id ?? null, git: i.git.isRepo ? `${i.git.branch}${i.git.dirty.length ? ` (+${i.git.dirty.length} dirty)` : ""}` : "no-git", instructions: i.instructions.filter((f) => f.active).map((f) => f.path), pins: [...new Set(i.pins.map((p) => p.version).filter(Boolean))], mixed: i.mixed.isMixed, migration: i.migration?.status ?? null }; });
      say({ projects }, projects.map((p) => `${p.role.padEnd(8)} ${p.root}  [${p.git}] pins:${p.pins.join(",") || "-"} mixed:${p.mixed} migration:${p.migration ?? "-"}`).join("\n") || "no projects found");
      return 0;
    }
    case "inventory": { const i = inspectProject(path); say(i); return 0; }
    case "plan": { const p = planFor(path); say({ ...publicPlan(p), planHash: p._steps && p.canApply && !p.noop ? planHash(p) : null }, describePlan(p)); return p.canApply ? 0 : 2; }
    case "migrate": {
      const p = planFor(path);
      if (flags.apply && p.canApply && !p.noop && !authz.isAuthorized(CD, path, "layout", { planHash: planHash(p) })) {
        p.blockers.push({ code: "no-layout-authorization", message: "no valid owner authorization for this project and plan (missing, expired, revoked, bound to a different plan, or the ledger failed its integrity check); review the plan, then run `authorize --scope layout --target <path> --plan-hash <hash from plan output> --by \"<owner instruction>\"`" });
        p.canApply = false;
      }
      if (!p.canApply) { say(publicPlan(p), describePlan(p)); publish(path, p, { status: "blocked" }); return 2; }
      const r = runMigration({ root: path, profile, plan: p, claudeDir: CD, apply: Boolean(flags.apply), verifyCommand: flags["verify-cmd"] ?? null, replan: () => planFor(path), allowPartialScan: Boolean(flags["allow-partial-scan"]) });
      const pub = r.status === "dry-run" || r.status === "up-to-date" ? null : publish(path, p, r);
      if (r.status === "dry-run" || r.status === "up-to-date") { say({ status: r.status, plan: publicPlan(p) }, `${describePlan(p)}\n(nothing was written)`); return 0; }
      say({ status: r.status, id: r.id, changed: r.changed, report: r.report, hub: pub }, `${r.status.toUpperCase()}: ${r.changed} file(s) written · migration ${r.id}\n${renderReportMd(r.report)}`);
      return r.status === "complete" ? 0 : 3;
    }
    case "migrate-all": return migrateAll();
    case "resume": { const r = resumeMigration({ root: path, profile, claudeDir: CD }); say({ status: r.status, id: r.id, report: r.report }, `${r.status}: ${r.id}\n${renderReportMd(r.report)}`); return r.status === "complete" ? 0 : 3; }
    case "rollback": { const r = rollbackMigration({ root: path, profile, claudeDir: CD }); say(r, `rolled back ${r.id}; exact restore: ${r.exactRestore}${r.differences.length ? `; differences: ${r.differences.join(", ")}` : ""}`); return r.exactRestore ? 0 : 3; }
    case "accept-drift": { const r = acceptDrift({ root: path, profile, claudeDir: CD, apply: Boolean(flags.apply) }); say(r, r.changes.length ? `${r.applied ? "accepted" : "NOT applied (preview)"}: ${r.changes.length} edited managed file(s)\n${r.changes.map((c) => `  ${c.path}`).join("\n")}\ndrift hash: ${r.driftHash}\n${r.note ?? ""}` : "no drift"); return 0; }
    case "status": {
      if (path) { const s = readJson(join(path, profile.migrationDir, "state.json")); say(s ?? { status: "not-migrated" }); return 0; }
      const rows = hub.portfolio(CD);
      say({ projects: rows }, rows.map((r) => `${String(r.status).padEnd(14)} ${r.root} pin:${r.pin ?? "-"} verify:${r.verification ?? "-"}`).join("\n") || "no recorded migrations");
      return 0;
    }
    case "kb": {
      const [sub, proj, ...q] = rest; const root = resolve(proj);
      const r = sub === "search" ? kb.search(root, profile.indexFile, q.join(" "), { limit: Number(flags.limit ?? 5) }) : kb.get(root, profile.indexFile, q[0], { lines: flags.lines });
      if (json || sub === "search") say(r, r.results?.map((x) => `${x.id}  ${x.bytes}B  ${x.title}${x.summary ? ` — ${x.summary}` : ""}`).join("\n") || r.error || "no matches");
      else console.log(r.ok ? r.text : r.error);
      return r.ok ? 0 : 1;
    }
    case "sync": return syncCmd(rest[0]);
    case "authorize": {
      if (flags["ttl-days"] !== undefined) { const t = Number(flags["ttl-days"]); if (!Number.isFinite(t) || t <= 0 || t > 90) throw new PmError("BAD_TTL", "--ttl-days must be between 1 and 90"); }
      await human(`AUTHORIZE scope=${flags.scope} target=${flags.target} plan/drift hash=${flags["plan-hash"] ?? "(none)"}\nby: ${flags.by}\nledger: ${CD}`);
      const e = authz.grant(CD, { target: flags.target, scope: flags.scope, by: flags.by, note: flags.note, planHash: flags["plan-hash"] ?? null, ttlDays: flags["ttl-days"] ? Number(flags["ttl-days"]) : undefined }); say(e, `recorded ${e.scope} for ${e.target} (${e.id})`); return 0;
    }
    case "trust-root": { const dir = resolve(String(flags.dir ?? "")); await human(`TRUST ${dir} as an authority root (it will be allowed to hold the authorization ledger)`); const cur = readJson(trustedRootsPath(), { roots: [] }); if (!cur.roots.includes(dir)) cur.roots.push(dir); writeJson(trustedRootsPath(), cur); say({ trusted: dir }, `trusted ${dir}`); return 0; }
    case "resolve": {
      const inv = inspectProject(path); const pin = inv.pins.find((x) => x.kind === "pin-comment") ?? inv.pins.find((x) => x.version) ?? null;
      const r = { project: path, pin: pin ? { version: pin.version, commit: pin.commit, file: pin.file, line: pin.line } : null, ...standards.resolvePin({ claudeDir: CD, pin }) };
      if (flags.procedure && r.status === "resolved") { const name = String(flags.procedure); if (!/^[a-z][a-z-]{1,40}$/.test(name)) throw new PmError("BAD_PROCEDURE", "procedure name must be lowercase letters and hyphens"); const f = join(r.root, "procedures", `${name}.md`); r.procedure = isDir(f) === false && existsSync(f) ? f : null; }
      say(r, `${r.status}${r.root ? ` -> ${r.root}` : ""}\n${r.detail ?? r.note ?? ""}${r.procedure !== undefined ? `\nprocedure: ${r.procedure ?? "NOT FOUND in this revision (blocks the affected action)"}` : ""}`);
      return r.status === "resolved" ? 0 : 2;
    }
    case "security-check": { const r = securityCheck(CD); say(r, `${r.findings.map((f) => `${f.ok ? "ok  " : "GAP "} ${f.name}: ${f.detail}`).join("\n")}\n${r.ok ? "controls present" : "controls missing: see docs/project-migration/security.md for the recommended deny rules"}`); return r.ok ? 0 : 2; }
    case "authorizations": { if (flags.verify) { const v = authz.verifyChain(CD); say(v, v.ok ? "ledger integrity: OK" : `ledger integrity: FAILED\n${v.problems.join("\n")}`); return v.ok ? 0 : 2; } const l = authz.load(CD); say(l, l.entries.map((e) => `${e.id} ${e.scope} ${e.target} by:${e.by}${e.revokes ? ` revokes:${e.revokes}` : ""}${e.expiresAt ? ` expires:${e.expiresAt.slice(0, 10)}` : ""}${e.planHash ? " plan-bound" : ""}`).join("\n") || "none"); return 0; }
    case "revoke": { await human(`REVOKE authorization ${rest[0]} in ${CD}`); say(authz.revoke(CD, rest[0])); return 0; }
    case "install": { const r = installer.applyInstall(CD, { apply: Boolean(flags.apply) }); say(r, `${r.applied ? "installed" : "dry-run (nothing written)"}: ${r.operations.length} file operation(s); settings.json untouched${r.installId ? `; rollback id ${r.installId}` : ""}\n${r.operations.map((o) => `  ${o.op} ${o.path}`).join("\n")}`); return 0; }
    case "uninstall": { const r = installer.uninstall(CD, { id: flags.id }); say(r, `rolled back ${r.rolledBack}\n${r.actions.map((a) => `  ${a.action}: ${a.path}`).join("\n")}`); return 0; }
    case "benchmark": { const r = benchmark(path, profile, { queries: String(flags.queries ?? "").split(";").filter(Boolean) }); say(r); return 0; }
    case "separation-report": {
      const r = separationReport(path);
      if (flags.out) { // review #3 D3/D4: a bare file name, written only into the controlled reports folder, never overwriting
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
      if (flags.apply && !authz.isAuthorized(CD, "global", "global-install")) throw new PmError("UNAUTHORIZED", "installing a standards snapshot needs the global-install authorization");
      const r = standards.installRevision({ claudeDir: CD, dir: src.dir, commit: src.commit, validation: v, dryRun: !flags.apply });
      say(r, `${r.applied ? "installed" : "dry-run"}: ${r.version} @ ${r.commit.slice(0, 10)} (${r.files} files) -> ${r.target}`); return 0;
    }
    if (sub === "rollback") { const r = standards.rollbackRevision(CD); say(r); return 0; }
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
