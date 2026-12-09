// Execution engine: checkpoint -> journaled apply -> verify, with resume and rollback.
// Every mutation is announced in an append-only journal BEFORE it happens and confirmed after, so an interrupted run
// can always be resumed or fully undone from disk alone.
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { PmError, appendLine, assertMigId, atomicWrite, git, nowIso, opBytes, randomId, readJson, readJsonLines, rmEmptyDirs, safeJoin, sha256, sha256File, writeJson } from "./util.mjs";
import { withLock } from "./lock.mjs";
import { canon, isAuthorized } from "./authz.mjs";
import { treeDigest } from "./inventory.mjs";
import { publicPlan } from "./plan.mjs";
import { verifyMigration } from "./verify.mjs";

const MIG_OK = (id) => { try { assertMigId(id); return true; } catch { return false; } };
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
// Run records live OUTSIDE the project so a repo-supplied plan/journal cannot vouch for itself (review #2, C3).
const runRecordPath = (claudeDir, root, id) => join(claudeDir, "state", "runs", `${sha256(canon(root)).slice(0, 16)}-${id}.json`);
function readRunRecord(claudeDir, root, id) { const r = readJson(runRecordPath(claudeDir, root, id)); return r && r.id === id ? r : null; }
// .project and .project/migration must be real directories inside the project: a link there would redirect every write.
function assertControlDirs(root, profile) {
  const rr = realpathSync(root);
  for (const d of [".project", profile.migrationDir]) {
    const full = join(root, d);
    if (!existsSync(full)) continue;
    if (lstatSync(full).isSymbolicLink()) throw new PmError("UNSAFE_CONTROL_DIR", `${d} is a symlink/junction; refusing to write through it`);
    const real = realpathSync(full);
    if (real !== rr && !real.startsWith(rr + (rr.endsWith("/") || rr.endsWith("\\") ? "" : (process.platform === "win32" ? "\\" : "/")))) throw new PmError("UNSAFE_CONTROL_DIR", `${d} resolves outside the project`);
  }
}
function sweepTmp(root, paths) {
  for (const p of new Set(paths)) {
    const full = join(root, p); const dir = dirname(full); const base = p.split("/").pop();
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir)) if (f.startsWith(`${base}.`) && f.endsWith(".tmp")) rmSync(join(dir, f), { force: true });
  }
}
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
    if (op.op === "modify" && before === afterSha) { appendLine(journal, { type: "op", step: step.name, status: "unchanged", path: op.path, afterSha }); continue; }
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
    assertControlDirs(root, profile);
    assertPaths(root, profile, plan._steps.flatMap((st) => st.ops.map((o) => o.path)));
    const id = randomId("m");
    const migDir = join(migRoot(root, profile), id);
    mkdirSync(migDir, { recursive: true });
    const journal = join(migDir, "journal.jsonl");
    const saved = { ...publicPlan(plan), _steps: plan._steps, _modelHash: plan._modelHash };
    writeJson(join(migDir, "plan.json"), saved);
    writeJson(join(migDir, "tree-before.json"), before);
    if (claudeDir) writeJson(runRecordPath(claudeDir, root, id), { id, root: canon(root), planHash: planHash(plan), planFileSha: sha256File(join(migDir, "plan.json")), treeBeforeSha: sha256File(join(migDir, "tree-before.json")), at: nowIso() });
    writeState(root, profile, { id, status: "checkpointing", target: plan.target, profile: profile.id, startedAt: nowIso() });
    // ---- checkpoint -------------------------------------------------------------------------------------------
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

function loadRun(root, profile, claudeDir, state) {
  assertMigId(state.id);
  const migDir = join(migRoot(root, profile), state.id);
  const rec = claudeDir ? readRunRecord(claudeDir, root, state.id) : null;
  if (!rec) throw new PmError("RUN_UNRECORDED", `run ${state.id} has no record outside the project, so its plan/journal cannot be trusted (it may have been written by someone else). Nothing was changed.`);
  const planFile = join(migDir, "plan.json");
  const plan = readJson(planFile);
  if (!plan?._steps || !existsSync(planFile) || sha256File(planFile) !== rec.planFileSha || planHash(plan) !== rec.planHash) throw new PmError("PLAN_TAMPERED", "saved plan does not match the record made when the migration started; refusing");
  const tb = join(migDir, "tree-before.json");
  if (!existsSync(tb) || sha256File(tb) !== rec.treeBeforeSha) throw new PmError("CHECKPOINT_TAMPERED", "tree-before.json does not match its recorded hash; refusing");
  return { migDir, plan, rec };
}

export function resumeMigration({ root, profile, claudeDir, verifyCommand = null }) {
  return withLock(join(migRoot(root, profile), ".lock"), "project migration (resume)", () => {
    assertControlDirs(root, profile);
    const state = readJson(join(migRoot(root, profile), "state.json"));
    if (!state || state.status !== "applying") throw new PmError("NOTHING_TO_RESUME", `state is ${state?.status ?? "absent"}; nothing to resume`);
    const { migDir, plan, rec } = loadRun(root, profile, claudeDir, state);
    if (!isAuthorized(claudeDir, root, "layout", { planHash: rec.planHash })) throw new PmError("UNAUTHORIZED", "resume needs a live owner authorization for this exact plan");
    const journal = join(migDir, "journal.jsonl");
    const paths = plan._steps.flatMap((st) => st.ops.map((o) => o.path));
    assertPaths(root, profile, paths);
    assertPaths(root, profile, readJsonLines(journal).filter((e) => e.type === "op").map((e) => e.path));
    sweepTmp(root, paths);
    const entries = readJsonLines(journal).filter((x) => x.type === "op");
    const doneAfter = new Map();
    for (const e of entries.filter((x) => x.status === "done" || x.status === "unchanged")) doneAfter.set(e.path, e.afterSha);
    // Completed work must still match what the journal recorded.
    for (const [p, sha] of doneAfter) {
      const f = join(root, p); const now = existsSync(f) ? sha256File(f) : null;
      if (now !== sha) throw new PmError("RESUME_DRIFT", `${p} changed since it was written by this migration; refusing to resume. Roll back or reconcile manually.`);
    }
    // Everything the migration has not itself touched must still be exactly what the plan was made from.
    const tb = readJson(join(migDir, "tree-before.json"), {});
    const touched = new Set([...doneAfter.keys(), ...entries.map((x) => x.path), ...paths]);
    const nowTree = treeDigest(root, { skipPrefixes: IGNORE_PREFIXES(profile) });
    for (const k of new Set([...Object.keys(tb), ...Object.keys(nowTree)])) {
      if (touched.has(k) && !(k in tb && !doneAfter.has(k) && !entries.some((x) => x.path === k))) continue;
      if (tb[k] !== nowTree[k]) throw new PmError("RESUME_DRIFT", `${k} changed after the migration was interrupted; refusing to resume on a stale plan. Roll back and re-plan.`);
    }
    appendLine(journal, { type: "resume", at: nowIso() });
    return execute({ root, profile, migDir, plan, journal, claudeDir, verifyCommand, id: state.id });
  });
}

export function rollbackMigration({ root, profile, claudeDir }) {
  return withLock(join(migRoot(root, profile), ".lock"), "project migration (rollback)", () => {
    const state = readJson(join(migRoot(root, profile), "state.json"));
    if (!state?.id || state.status === "rolled-back") throw new PmError("NOTHING_TO_ROLL_BACK", `state is ${state?.status ?? "absent"}`);
    assertControlDirs(root, profile);
    const { migDir, plan } = loadRun(root, profile, claudeDir, state);
    const planned = new Set(plan._steps.flatMap((st) => st.ops.map((o) => o.path)));
    const entries = readJsonLines(join(migDir, "journal.jsonl")).filter((e) => e.type === "op" && (e.status === "begin" || e.status === "done"));
    assertPaths(root, profile, entries.map((e) => e.path));
    for (const e of entries) if (!planned.has(e.path)) throw new PmError("JOURNAL_OUTSIDE_PLAN", `${e.path} is in the journal but not in the verified plan; refusing`);
    sweepTmp(root, [...planned]);
    const firstBefore = new Map();
    for (const e of entries) if (!firstBefore.has(e.path)) firstBefore.set(e.path, e.beforeSha);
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
        if (sha256File(backup) !== firstBefore.get(e.path)) throw new PmError("BACKUP_CORRUPT", `backup for ${e.path} does not match its recorded hash`);
        if (now !== firstBefore.get(e.path) && now !== e.afterSha && now !== null) {
          const q = join(migDir, "rollback-quarantine", ...e.path.split("/"));
          mkdirSync(dirname(q), { recursive: true }); copyFileSync(full, q);
          actions.push({ path: e.path, action: "restored-after-quarantining-later-edit" });
        } else actions.push({ path: e.path, action: now === firstBefore.get(e.path) ? "already-original" : "restored" });
        copyFileSync(backup, full);
      } else if (e.op === "create") {
        if (now === null) continue;
        if (now === e.afterSha || now === firstBefore.get(e.path)) { rmSync(full, { force: true }); rmEmptyDirs(dirname(full), root); actions.push({ path: e.path, action: "removed" }); }
        else { kept.push(e.path); actions.push({ path: e.path, action: "kept-modified-by-someone-else" }); }
      }
    }
    for (const p of [".project/knowledge", ".project/legacy"]) rmEmptyDirs(join(root, p), root);
    const modelPath = join(migRoot(root, profile), "model.json");
    if (existsSync(modelPath)) renameSync(modelPath, join(migDir, "model.rolled-back.json"));
    // Earlier completed migrations stay in force: only the latest run is undone.
    const prior = (state.history ?? []).filter((h) => h.id !== state.id && MIG_OK(h.id));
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

// Accepting drift re-baselines the managed files to whatever is on disk now. That is a decision about specific content,
// so it is previewed read-only first and applied only with an authorization bound to the exact drift hash shown.
export function driftPreview({ root, profile }) {
  const state = readJson(join(migRoot(root, profile), "state.json"));
  if (!state?.managed) throw new PmError("NOT_MANAGED", "project has no managed files");
  const changes = [];
  for (const [p, recorded] of Object.entries(state.managed)) {
    assertPaths(root, profile, [p]);
    const f = join(root, p); const now = existsSync(f) ? sha256File(f) : null;
    if (now !== recorded) changes.push({ path: p, recorded, now });
  }
  const driftHash = sha256(JSON.stringify(changes.map((c) => [c.path, c.recorded, c.now]).sort()));
  return { changes, driftHash };
}

export function acceptDrift({ root, profile, claudeDir, apply = false }) {
  const prev = driftPreview({ root, profile });
  if (!apply) return { applied: false, ...prev, note: prev.changes.length ? "nothing was changed. To accept exactly these edits, the owner authorizes scope accept-drift with --plan-hash set to driftHash, then re-run with --apply." : "no drift to accept" };
  if (!prev.changes.length) return { applied: false, ...prev, note: "no drift to accept" };
  return withLock(join(migRoot(root, profile), ".lock"), "accept drift", () => {
    const cur = driftPreview({ root, profile }); // re-read under the lock: the authorization must match what is on disk now
    if (!isAuthorized(claudeDir, root, "accept-drift", { planHash: cur.driftHash })) throw new PmError("UNAUTHORIZED", `accept-drift needs a live owner authorization (scope accept-drift) bound to drift hash ${cur.driftHash}`);
    const state = readJson(join(migRoot(root, profile), "state.json"));
    const managed = { ...state.managed };
    for (const c of cur.changes) managed[c.path] = c.now;
    writeState(root, profile, { managed, driftAcceptedAt: nowIso(), driftAccepted: cur.changes.map((c) => ({ path: c.path, from: c.recorded, to: c.now })) });
    return { applied: true, ...cur };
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
