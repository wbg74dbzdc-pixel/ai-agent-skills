// Execution engine: checkpoint -> journaled apply -> verify, with resume and rollback.
// Every mutation is announced in an append-only journal BEFORE it happens and confirmed after, so an interrupted run
// can always be resumed or fully undone from disk alone.
import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PmError, appendLine, assertMigId, atomicWrite, git, nowIso, opBytes, randomId, readJson, readJsonLines, rmEmptyDirs, safeJoin, sha256, sha256File, writeJson } from "./util.mjs";
import { withLock } from "./lock.mjs";
import { treeDigest } from "./inventory.mjs";
import { publicPlan } from "./plan.mjs";
import { verifyMigration } from "./verify.mjs";

const migRoot = (root, profile) => join(root, profile.migrationDir);
// Every path a migration may touch. Anything else found in repo-supplied plan or journal files is refused.
export function allowedPath(profile, p) {
  if (typeof p !== "string") return false;
  return p === profile.indexFile || p.startsWith(`${profile.knowledgeDir}/`) || p.startsWith(`${profile.legacyDir}/`) || /^(CLAUDE|AGENTS)\.md$|^\.claude\/CLAUDE\.md$/.test(p);
}
function assertPaths(root, profile, paths) {
  for (const p of paths) { safeJoin(root, p); if (!allowedPath(profile, p)) throw new PmError("UNSAFE_PATH", `${p} is not a path a migration may write; plan or journal is not trustworthy`); }
}
export const planHash = (plan) => sha256(JSON.stringify(plan._steps ?? []));
const IGNORE_PREFIXES = (profile) => [".git/", `${profile.migrationDir}/`];

function writeState(root, profile, patch) {
  const path = join(migRoot(root, profile), "state.json");
  const cur = readJson(path, {});
  const next = { ...cur, ...patch, updatedAt: nowIso() };
  writeJson(path, next);
  return next;
}

function gitCheckpoint(root, id) {
  const top = git(root, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return null;
  const head = git(root, ["rev-parse", "--verify", "HEAD"]);
  const gitDir = resolve(root, git(root, ["rev-parse", "--git-dir"]).out);
  const idx = join(gitDir, "index");
  const tmpIdx = join(gitDir, `pm-index-${id}`);
  if (existsSync(idx)) copyFileSync(idx, tmpIdx);
  const env = { GIT_INDEX_FILE: tmpIdx, GIT_AUTHOR_NAME: "project-migration", GIT_AUTHOR_EMAIL: "pm@localhost", GIT_COMMITTER_NAME: "project-migration", GIT_COMMITTER_EMAIL: "pm@localhost" };
  try {
    const add = git(root, ["add", "-A", "--", "."], { env });
    const tree = git(root, ["write-tree"], { env });
    if (!add.ok || !tree.ok) return { head: head.ok ? head.out : null, ref: null, note: `snapshot commit not created: ${add.err || tree.err}` };
    const args = ["commit-tree", tree.out, "-m", `project-migration checkpoint ${id}`];
    if (head.ok) args.splice(2, 0, "-p", head.out);
    const commit = git(root, args, { env });
    if (!commit.ok) return { head: head.ok ? head.out : null, ref: null, note: commit.err };
    const ref = `refs/pm/checkpoints/${id}`;
    git(root, ["update-ref", ref, commit.out]);
    return { head: head.ok ? head.out : null, ref, snapshot: commit.out };
  } finally { rmSync(tmpIdx, { force: true }); }
}

function applyOps(root, profile, migDir, step, journal, { failAfter, stepIndex }) {
  for (const op of step.ops) {
    assertPaths(root, profile, [op.path]);
    const full = join(root, op.path);
    const before = existsSync(full) ? sha256File(full) : null;
    const afterSha = sha256(opBytes(op));
    if (op.op === "create" && before === afterSha) { appendLine(journal, { type: "op", step: step.name, status: "unchanged", path: op.path, afterSha }); continue; }
    if (op.op === "modify") {
      const backup = join(migDir, "backup", ...op.path.split("/"));
      if (!existsSync(backup)) { mkdirSync(dirname(backup), { recursive: true }); copyFileSync(full, backup); }
    }
    appendLine(journal, { type: "op", step: step.name, status: "begin", op: op.op, path: op.path, beforeSha: before, afterSha });
    atomicWrite(full, opBytes(op));
    appendLine(journal, { type: "op", step: step.name, status: "done", op: op.op, path: op.path, beforeSha: before, afterSha });
    if (failAfter?.op != null && process.env.PM_FAIL_AFTER_OP === String(failAfter.counter.n++)) throw new PmError("INJECTED", `injected failure after op ${op.path}`);
  }
  appendLine(journal, { type: "step", name: step.name, index: stepIndex, status: "done" });
  if (process.env.PM_FAIL_AFTER_STEP === String(stepIndex)) throw new PmError("INJECTED", `injected failure after step ${stepIndex} (${step.name})`);
}

export function runMigration({ root, profile, plan, claudeDir, verifyCommand = null, apply = false, replan = null, allowPartialScan = false }) {
  if (!plan.canApply) throw new PmError("BLOCKED", `blocked: ${plan.blockers.map((b) => b.code).join(", ")}`, { blockers: plan.blockers });
  if (plan.noop) return { status: "up-to-date", changed: 0, plan: publicPlan(plan) };
  if (!apply) return { status: "dry-run", changed: 0, plan: publicPlan(plan) };
  if (!replan) throw new PmError("REPLAN_REQUIRED", "apply needs a replan callback so the plan can be re-validated under the lock");
  return withLock(join(migRoot(root, profile), ".lock"), "project migration", () => {
    // The plan was built before the lock was taken. Rebuild it now and refuse if anything it was based on changed.
    const fresh = replan();
    if (!fresh.canApply || planHash(fresh) !== planHash(plan)) throw new PmError("PLAN_STALE", "project files changed after the plan was made (or the plan is no longer applicable); nothing was written. Re-run plan and review it.", { blockers: fresh.blockers });
    plan = fresh;
    // Exact rollback and "nothing else changed" can only be proven for files the scan can see: refuse otherwise.
    const scan = {};
    const before = treeDigest(root, { skipPrefixes: IGNORE_PREFIXES(profile), report: scan });
    if ((scan.truncated || scan.links?.length) && !allowPartialScan) throw new PmError("SCAN_INCOMPLETE", `the project scan is incomplete (${scan.truncated ? "file or depth limit reached" : `${scan.links.length} symlink/junction(s) not followed, e.g. ${scan.links.slice(0, 3).join(", ")}`}); changes there could not be detected or rolled back. Nothing was written. Re-run with --allow-partial-scan only after reviewing them.`);
    const id = randomId("m");
    const migDir = join(migRoot(root, profile), id);
    mkdirSync(migDir, { recursive: true });
    const journal = join(migDir, "journal.jsonl");
    const saved = { ...publicPlan(plan), _steps: plan._steps, _modelHash: plan._modelHash };
    writeJson(join(migDir, "plan.json"), saved);
    writeState(root, profile, { id, status: "checkpointing", target: plan.target, profile: profile.id, startedAt: nowIso() });
    // ---- checkpoint -------------------------------------------------------------------------------------------
    writeJson(join(migDir, "tree-before.json"), before);
    const checkpoint = gitCheckpoint(root, id);
    appendLine(journal, { type: "checkpoint", at: nowIso(), files: Object.keys(before).length, git: checkpoint });
    writeState(root, profile, { status: "applying", checkpoint });
    if (process.env.PM_TEST_HOLD_MS) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.PM_TEST_HOLD_MS)); // test hook: widen the lock window
    return execute({ root, profile, migDir, plan: saved, journal, claudeDir, verifyCommand, id });
  });
}

function execute({ root, profile, migDir, plan, journal, claudeDir, verifyCommand, id }) {
  const doneSteps = new Set(readJsonLines(journal).filter((e) => e.type === "step" && e.status === "done").map((e) => e.index));
  const counter = { n: 0 };
  try {
    plan._steps.forEach((step, i) => { if (!doneSteps.has(i)) applyOps(root, profile, migDir, step, journal, { stepIndex: i, failAfter: process.env.PM_FAIL_AFTER_OP != null ? { op: true, counter } : null }); });
  } catch (error) {
    appendLine(journal, { type: "error", at: nowIso(), code: error.code ?? "ERROR", message: error.message });
    writeState(root, profile, { status: "applying", interrupted: true, lastError: error.message });
    throw error;
  }
  writeState(root, profile, { status: "verifying" });
  const report = verifyMigration({ root, profile, migDir, plan, claudeDir, verifyCommand });
  writeJson(join(migDir, "report.json"), report);
  atomicWrite(join(migDir, "report.md"), renderReportMd(report));
  const managed = {};
  for (const o of plan.operations) if (/^(CLAUDE|AGENTS)\.md$|^\.claude\/CLAUDE\.md$/.test(o.path)) managed[o.path] = sha256File(join(root, o.path));
  const prevState = readJson(join(migRoot(root, profile), "state.json"), {});
  const prevManaged = prevState.managed ?? {};
  if (report.ok) {
    if (plan.model) { writeJson(join(migRoot(root, profile), "model.json"), plan.model); writeJson(join(migDir, "model.json"), plan.model); }
    const allManaged = { ...prevManaged, ...managed };
    const history = [...(prevState.history ?? []).filter((h) => h.id !== id), { id, managed: allManaged, completedAt: nowIso() }];
    writeState(root, profile, { status: "complete", managed: allManaged, history, completedAt: nowIso(), interrupted: false, lastError: null, report: `${profile.migrationDir}/${id}/report.json` });
  } else writeState(root, profile, { status: "verify-failed", report: `${profile.migrationDir}/${id}/report.json` });
  return { status: report.ok ? "complete" : "verify-failed", id, changed: plan.operations.length, report, plan };
}

export function resumeMigration({ root, profile, claudeDir, verifyCommand = null }) {
  return withLock(join(migRoot(root, profile), ".lock"), "project migration (resume)", () => {
    const state = readJson(join(migRoot(root, profile), "state.json"));
    if (!state || state.status !== "applying") throw new PmError("NOTHING_TO_RESUME", `state is ${state?.status ?? "absent"}; nothing to resume`);
    assertMigId(state.id);
    const migDir = join(migRoot(root, profile), state.id);
    const plan = readJson(join(migDir, "plan.json"));
    if (!plan?._steps) throw new PmError("PLAN_MISSING", "saved plan is missing or unreadable; roll back instead");
    const journal = join(migDir, "journal.jsonl");
    assertPaths(root, profile, plan._steps.flatMap((st) => st.ops.map((o) => o.path)));
    assertPaths(root, profile, readJsonLines(journal).filter((e) => e.type === "op").map((e) => e.path));
    // Completed work must still match what the journal recorded; if someone changed it, stop rather than build on it.
    for (const e of readJsonLines(journal).filter((x) => x.type === "op" && x.status === "done")) {
      const f = join(root, e.path);
      const now = existsSync(f) ? sha256File(f) : null;
      if (now !== e.afterSha) throw new PmError("RESUME_DRIFT", `${e.path} changed since it was written by this migration; refusing to resume. Roll back or reconcile manually.`);
    }
    // A begin without done means the crash hit mid-op: that op is simply redone.
    appendLine(journal, { type: "resume", at: nowIso() });
    return execute({ root, profile, migDir, plan, journal, claudeDir, verifyCommand, id: state.id });
  });
}

export function rollbackMigration({ root, profile }) {
  return withLock(join(migRoot(root, profile), ".lock"), "project migration (rollback)", () => {
    const state = readJson(join(migRoot(root, profile), "state.json"));
    if (!state?.id || state.status === "rolled-back") throw new PmError("NOTHING_TO_ROLL_BACK", `state is ${state?.status ?? "absent"}`);
    assertMigId(state.id);
    const migDir = join(migRoot(root, profile), state.id);
    const entries = readJsonLines(join(migDir, "journal.jsonl")).filter((e) => e.type === "op" && (e.status === "begin" || e.status === "done"));
    assertPaths(root, profile, entries.map((e) => e.path));
    const seen = new Set();
    const actions = [];
    const kept = [];
    for (const e of [...entries].reverse()) {
      if (seen.has(e.path)) continue;
      seen.add(e.path);
      const full = join(root, e.path);
      const now = existsSync(full) ? sha256File(full) : null;
      if (e.op === "modify") {
        const backup = join(migDir, "backup", ...e.path.split("/"));
        if (!existsSync(backup)) throw new PmError("BACKUP_MISSING", `backup for ${e.path} is missing; refusing to continue`);
        if (sha256File(backup) !== e.beforeSha) throw new PmError("BACKUP_CORRUPT", `backup for ${e.path} does not match its recorded hash`);
        if (now !== e.beforeSha && now !== e.afterSha && now !== null) {
          const q = join(migDir, "rollback-quarantine", ...e.path.split("/"));
          mkdirSync(dirname(q), { recursive: true }); copyFileSync(full, q);
          actions.push({ path: e.path, action: "restored-after-quarantining-later-edit" });
        } else actions.push({ path: e.path, action: now === e.beforeSha ? "already-original" : "restored" });
        copyFileSync(backup, full);
      } else if (e.op === "create") {
        if (now === null) continue;
        if (now === e.afterSha || now === e.beforeSha) { rmSync(full, { force: true }); rmEmptyDirs(dirname(full), root); actions.push({ path: e.path, action: "removed" }); }
        else { kept.push(e.path); actions.push({ path: e.path, action: "kept-modified-by-someone-else" }); }
      }
    }
    for (const p of [".project/knowledge", ".project/legacy"]) rmEmptyDirs(join(root, p), root);
    const modelPath = join(migRoot(root, profile), "model.json");
    if (existsSync(modelPath)) renameSync(modelPath, join(migDir, "model.rolled-back.json"));
    // Earlier completed migrations stay in force: only the latest run is undone.
    const prior = (state.history ?? []).filter((h) => h.id !== state.id);
    const restoredTo = prior.length ? prior[prior.length - 1] : null;
    if (restoredTo) { const pm = readJson(join(migRoot(root, profile), restoredTo.id, "model.json")); if (pm) writeJson(modelPath, pm); }
    const before = readJson(join(migDir, "tree-before.json"), {});
    const after = treeDigest(root, { skipPrefixes: IGNORE_PREFIXES(profile) });
    const diff = [];
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) if (before[k] !== after[k]) diff.push(k);
    const exact = diff.length === 0;
    writeState(root, profile, restoredTo
      ? { status: "complete", id: restoredTo.id, managed: restoredTo.managed, history: prior, rolledBackAt: nowIso(), interrupted: false, lastError: null }
      : { status: "rolled-back", rolledBackAt: nowIso(), managed: {}, history: [], interrupted: false });
    appendLine(join(migDir, "journal.jsonl"), { type: "rollback", at: nowIso(), exact, diff, kept });
    return { status: "rolled-back", id: state.id, exactRestore: exact, restoredTo: restoredTo?.id ?? null, note: restoredTo ? `only migration ${state.id} was undone; earlier migration ${restoredTo.id} remains in force. Roll back again to undo it.` : "project is back at its state before the first migration", differences: diff, actions };
  });
}

export function acceptDrift({ root, profile }) {
  return withLock(join(migRoot(root, profile), ".lock"), "accept drift", () => {
    const state = readJson(join(migRoot(root, profile), "state.json"));
    if (!state?.managed) throw new PmError("NOT_MANAGED", "project has no managed files");
    const managed = {};
    for (const p of Object.keys(state.managed)) { assertPaths(root, profile, [p]); managed[p] = sha256File(join(root, p)); }
    writeState(root, profile, { managed, driftAcceptedAt: nowIso() });
    return { accepted: Object.keys(managed) };
  });
}

export function renderReportMd(r) {
  const L = [`# Migration verification report`, ``, `Result: **${r.ok ? "PASS" : "FAIL"}** · profile ${r.profile} · ${r.at}`, ``, `| Check | Result | Detail |`, `| --- | --- | --- |`];
  for (const c of r.checks) L.push(`| ${c.name} | ${c.status} | ${String(c.detail).replace(/\|/g, "\\|")} |`);
  if (r.skipped?.length) L.push("", "Skipped or not run: " + r.skipped.join("; "));
  if (r.warnings?.length) L.push("", "Warnings:", ...r.warnings.map((w) => `- ${w}`));
  return `${L.join("\n")}\n`;
}
export { git };
