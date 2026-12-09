// Standards synchronization: resolve a revision, validate it against the owner's approval ledger, install it
// as an immutable versioned snapshot, and classify project pins. Never adopts anything that is not on the ledger.
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PmError, atomicWrite, cmpSemver, git, gitBuffer, isDir, nowIso, readJson, semver, sha256File, walk, writeJson } from "./util.mjs";
import { withLock } from "./lock.mjs";

export const DEFAULT_SOURCE = "https://github.com/wbg74dbzdc-pixel/ai-agent-skills";
export const govDir = (claudeDir) => join(claudeDir, "governance");
export const ledgerPath = (claudeDir) => join(govDir(claudeDir), "approved-standards.json");
export const currentPath = (claudeDir) => join(govDir(claudeDir), "current.json");

export function loadLedger(claudeDir) {
  return readJson(ledgerPath(claudeDir), { schema: 1, approved: [] });
}

// A source is a local git checkout or a remote URL. Remote fetches are shallow and pinned to an exact ref when given.
export function resolveSource(source, ref) {
  const local = isDir(resolve(source)) && existsSync(join(resolve(source), ".git"));
  if (local) {
    const dir = resolve(source);
    if (ref) {
      const r = git(dir, ["rev-parse", "--verify", `${ref}^{commit}`]);
      if (!r.ok) throw new PmError("REF_NOT_FOUND", `ref ${ref} not found in ${dir}`);
      return { dir, commit: r.out, checkout: false, temp: null };
    }
    const head = git(dir, ["rev-parse", "HEAD"]);
    return { dir, commit: head.out, checkout: false, temp: null };
  }
  const temp = mkdtempSync(join(tmpdir(), "pm-standards-"));
  const clone = git(temp, ["clone", "--quiet", "--no-checkout", "--depth", "1", source, "repo"]);
  if (!clone.ok) { rmSync(temp, { recursive: true, force: true }); throw new PmError("FETCH_FAILED", `could not fetch ${source}: ${clone.err}`); }
  const dir = join(temp, "repo");
  if (ref) {
    const f = git(dir, ["fetch", "--quiet", "--depth", "1", "origin", ref]);
    if (!f.ok) { rmSync(temp, { recursive: true, force: true }); throw new PmError("REF_NOT_FOUND", `ref ${ref} not fetchable: ${f.err}`); }
    git(dir, ["checkout", "--quiet", "FETCH_HEAD"]);
  } else git(dir, ["checkout", "--quiet", "HEAD"]);
  return { dir, commit: git(dir, ["rev-parse", "HEAD"]).out, checkout: true, temp };
}
export const cleanupSource = (s) => { if (s?.temp) rmSync(s.temp, { recursive: true, force: true }); };

function treeAt(dir, commit, sub) {
  // Content is read from the commit, not the working tree, so a dirty checkout cannot smuggle in unapproved files.
  const ls = git(dir, ["ls-tree", "-r", "--name-only", commit, "--", sub]);
  return ls.ok ? ls.out.split("\n").filter(Boolean) : [];
}
export function readAtCommit(dir, commit, path) {
  const r = git(dir, ["show", `${commit}:${path}`]);
  return r.ok ? r.out : null;
}

export function validateRevision({ dir, commit, ledger, requireVersion }) {
  const checks = [];
  const blockers = [];
  const add = (name, ok, detail) => { checks.push({ name, ok, detail }); if (!ok) blockers.push(`${name}: ${detail}`); };
  const raw = readAtCommit(dir, commit, "governance/VERSION.json");
  let manifest = null;
  try { manifest = raw ? JSON.parse(raw) : null; } catch { /* handled below */ }
  add("manifest-present", Boolean(manifest), manifest ? "governance/VERSION.json parsed" : "governance/VERSION.json missing or malformed");
  if (!manifest) return { ok: false, checks, blockers, manifest: null };
  const v = semver(manifest.standards_version);
  add("version-semver", Boolean(v), `standards_version=${manifest.standards_version}`);
  if (requireVersion) add("version-matches-request", manifest.standards_version === requireVersion, `manifest ${manifest.standards_version} vs requested ${requireVersion}`);
  const published = manifest.published_path ?? "governance/ai-agent-standards";
  const files = treeAt(dir, commit, published);
  add("published-files", files.length > 0, `${files.length} files under ${published}`);
  add("constitution-present", files.includes(manifest.constitution ?? `${published}/constitution.md`), manifest.constitution ?? "constitution.md");
  // Draft/unfinished governance must be explicit in the manifest; a missing status is treated as the legacy (approved-by-merge) format.
  const status = manifest.status ?? manifest.approval_status ?? null;
  add("not-draft", !status || /^(approved|published|final)$/i.test(status), `manifest status=${status ?? "(absent: legacy manifest, ledger decides)"}`);
  const entry = (ledger.approved ?? []).find((a) => a.version === manifest.standards_version);
  add("owner-approval-recorded", Boolean(entry), entry ? `approved ${entry.approved_at ?? ""} by ${entry.approved_by ?? "owner"}` : `version ${manifest.standards_version} is not in the approval ledger`);
  if (entry?.commit) add("commit-matches-approval", entry.commit === commit, `approved ${entry.commit.slice(0, 10)} vs source ${commit.slice(0, 10)}`);
  return { ok: blockers.length === 0, checks, blockers, manifest, published, files, entry };
}

export function installRevision({ claudeDir, dir, commit, validation, dryRun = true }) {
  if (!validation.ok) throw new PmError("UNAPPROVED", `refusing to install: ${validation.blockers.join("; ")}`);
  const version = validation.manifest.standards_version;
  const target = join(govDir(claudeDir), `${version}-${commit.slice(0, 10)}`);
  const plan = { version, commit, target, files: validation.files.length, alreadyInstalled: existsSync(join(target, "REVISION.json")) };
  if (dryRun) return { ...plan, applied: false };
  return withLock(join(govDir(claudeDir), ".lock"), `install standards ${version}`, () => {
    if (!plan.alreadyInstalled) {
      const staging = `${target}.staging`;
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true });
      for (const f of validation.files) {
        const content = gitBuffer(dir, ["show", `${commit}:${f}`]);
        if (!content.ok) throw new PmError("READ_FAILED", `cannot read ${f} at ${commit}`);
        const rel = f.slice(validation.published.length + 1);
        const dest = join(staging, ...rel.split("/"));
        mkdirSync(join(dest, ".."), { recursive: true });
        atomicWrite(dest, content.out);
      }
      const hashes = {};
      for (const rel of walk(staging)) hashes[rel] = sha256File(join(staging, rel));
      writeJson(join(staging, "REVISION.json"), { version, commit, source: validation.manifest.source_repository ?? null, installedAt: nowIso(), files: hashes });
      cpSync(staging, target, { recursive: true });
      rmSync(staging, { recursive: true, force: true });
    }
    const prev = readJson(currentPath(claudeDir));
    writeJson(currentPath(claudeDir), { version, commit, path: target, previous: prev && prev.version !== version ? { version: prev.version, commit: prev.commit, path: prev.path } : prev?.previous ?? null, updatedAt: nowIso() });
    return { ...plan, applied: true };
  });
}

export function rollbackRevision(claudeDir) {
  return withLock(join(govDir(claudeDir), ".lock"), "rollback standards pointer", () => {
    const cur = readJson(currentPath(claudeDir));
    if (!cur?.previous) throw new PmError("NO_PREVIOUS", "no previous standards revision recorded");
    if (!existsSync(cur.previous.path)) throw new PmError("PREVIOUS_MISSING", `previous snapshot missing: ${cur.previous.path}`);
    writeJson(currentPath(claudeDir), { ...cur.previous, path: cur.previous.path, previous: null, rolledBackFrom: cur.version, updatedAt: nowIso() });
    return { restored: cur.previous.version, from: cur.version };
  });
}

// Classify a project's recorded pin against the approved target. Layout migration never depends on this; pin changes do.
export function classifyPin(pinVersion, target, ledger) {
  const targetV = semver(target);
  if (!pinVersion) return { status: "unpinned", detail: "no governance pin found in active instructions" };
  const p = semver(pinVersion);
  if (!p) return { status: "unparseable", detail: `pin "${pinVersion}" is not a semantic version` };
  if (!targetV) return { status: "no-target", detail: "no valid target" };
  const c = cmpSemver(p, targetV);
  if (c === 0) return { status: "current", detail: `pinned to approved ${target}` };
  if (c > 0) return { status: "ahead-of-target", detail: `pin ${pinVersion} is newer than target ${target}; downgrade refused` };
  const entry = (ledger.approved ?? []).find((a) => a.version === target);
  const min = semver(entry?.min_upgradable_from ?? "0.0.0");
  if (min && cmpSemver(p, min) < 0) return { status: "outdated-incompatible", detail: `pin ${pinVersion} is older than the minimum upgradable version ${entry.min_upgradable_from}; needs a reviewed bridge migration` };
  return { status: "outdated-compatible", detail: `pin ${pinVersion} can be upgraded to ${target} with owner authorization` };
}

export function changeSummary({ dir, fromCommit, toCommit, published = "governance/ai-agent-standards" }) {
  if (!fromCommit) return { available: false, reason: "project pin has no commit; exact prior snapshot unknown" };
  const d = git(dir, ["diff", "--name-status", fromCommit, toCommit, "--", published]);
  if (!d.ok) return { available: false, reason: `cannot diff: ${d.err}` };
  const rows = d.out.split("\n").filter(Boolean).map((l) => { const [status, ...p] = l.split("\t"); return { status, path: p.join("\t") }; });
  return { available: true, from: fromCommit, to: toCommit, changed: rows };
}
