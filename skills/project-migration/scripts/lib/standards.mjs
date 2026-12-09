// Standards synchronization: resolve a revision, validate it against the owner's approval ledger, install it
// as an immutable versioned snapshot, and classify project pins. Never adopts anything that is not on the ledger.
import { readdirSync, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import { PmError, atomicWrite, cmpSemver, requireConfirm, git, gitBuffer, isDir, nowIso, readJson, semver, sha256File, walk, writeJson } from "./util.mjs";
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
  if (/^-/.test(String(source)) || (ref && /^-/.test(String(ref)))) throw new PmError("BAD_SOURCE", "source and ref must not start with '-'");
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
  const clone = git(temp, ["clone", "--quiet", "--no-checkout", "--depth", "1", "--", source, "repo"]);
  if (!clone.ok) { rmSync(temp, { recursive: true, force: true }); throw new PmError("FETCH_FAILED", `could not fetch ${source}: ${clone.err}`); }
  const dir = join(temp, "repo");
  if (ref) {
    const f = git(dir, ["fetch", "--quiet", "--depth", "1", "origin", "--", ref]);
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
  // Machine-readable metadata (proposal, see docs/project-migration/v4.1-compatibility.md). Absent fields mean the legacy v4.0 manifest.
  const schema = manifest.schema_version ?? 1;
  add("schema-supported", SUPPORTED_SCHEMAS.includes(schema), `manifest schema_version=${manifest.schema_version ?? "(absent: legacy 1)"}; supported ${SUPPORTED_SCHEMAS.join(", ")}`);
  if (schema >= 2) {
    const idx = manifest.procedure_index ?? `${published}/procedures/INDEX.md`;
    add("procedure-index-present", files.includes(idx), idx);
  }
  if (schema >= 2) {
    // A malformed schema 2 manifest never falls back to the legacy reading: every declared field is required.
    const missing = ["status", "procedure_index", "obligations_file", "min_upgradable_from"].filter((k) => typeof manifest[k] !== "string" || !manifest[k].trim());
    if (!Array.isArray(manifest.breaking_changes)) missing.push("breaking_changes (array)");
    if (!manifest.renamed_files || typeof manifest.renamed_files !== "object" || Array.isArray(manifest.renamed_files)) missing.push("renamed_files (object)");
    if (!Array.isArray(manifest.removed_obligations)) missing.push("removed_obligations (array)");
    add("schema2-fields", missing.length === 0, missing.length ? `schema 2 requires: ${missing.join(", ")}` : "all schema 2 fields present");
    const decisions = (manifest.breaking_changes ?? []).filter((b) => b?.requires_owner_decision);
    if (decisions.length) add("breaking-changes-need-owner-decision", true, `${decisions.length} change(s) from ${[...new Set(decisions.map((b) => b.from_version))].join(", ")} need an explicit owner decision; no automatic upgrade`);
  }
  add("not-prerelease", !/^\d+\.\d+\.\d+-/.test(String(manifest.standards_version)), `standards_version=${manifest.standards_version}; a prerelease is never installable`);
  if (manifest.obligations_file) {
    const ob = (() => { try { return JSON.parse(readAtCommit(dir, commit, manifest.obligations_file) ?? ""); } catch { return null; } })();
    const problems = ob ? validateObligations(ob, files) : ["obligations file missing or not valid JSON"];
    add("obligations-valid", problems.length === 0, problems.length ? problems.slice(0, 3).join("; ") : `${ob.obligations.length} obligations with stable ids`);
  }
  const entry = (ledger.approved ?? []).find((a) => a.version === manifest.standards_version);
  add("owner-approval-recorded", Boolean(entry), entry ? `approved ${entry.approved_at ?? ""} by ${entry.approved_by ?? "owner"}` : `version ${manifest.standards_version} is not in the approval ledger`);
  add("approval-has-commit", Boolean(entry?.commit), entry?.commit ? "approval pins an exact commit" : "approval entry has no commit; an approval must pin the exact revision");
  if (entry?.commit) add("commit-matches-approval", entry.commit === commit, `approved ${entry.commit.slice(0, 10)} vs source ${commit.slice(0, 10)}`);
  return { ok: blockers.length === 0, checks, blockers, manifest, published, files, entry };
}

export const SUPPORTED_SCHEMAS = [1, 2];
const OBL_ID = /^OBL-[A-Z0-9]{2,8}-\d{3}$/;
// Stable obligation identifiers: id, trigger, actor, action and at least one destination inside the standards tree.
export function validateObligations(ob, files = null) {
  const problems = []; const seen = new Set();
  if (!Array.isArray(ob?.obligations) || !ob.obligations.length) return ["obligations array missing or empty"];
  if (ob.schema !== 1) problems.push("register schema must be 1");
  for (const o of ob.obligations) {
    if (!OBL_ID.test(o?.id ?? "")) { problems.push(`bad id ${JSON.stringify(o?.id)}`); continue; }
    if (seen.has(o.id)) problems.push(`duplicate id ${o.id}`); seen.add(o.id);
    for (const k of ["label", "status", "trigger", "actor", "action", "exceptions"]) if (!String(o[k] ?? "").trim()) problems.push(`${o.id}: ${k} missing`);
    if (!Array.isArray(o.destination) || !o.destination.length) problems.push(`${o.id}: destination missing`);
    else for (const d of o.destination) { if (typeof d !== "string" || /(^|\/)\.\.(\/|$)|^\/|^[A-Za-z]:|\\/.test(d)) problems.push(`${o.id}: unsafe destination ${d}`); else if (files && !files.includes(d)) problems.push(`${o.id}: destination ${d} is not in the published tree`); }
  }
  return problems;
}

// Resolve a project's pin to an installed, verified snapshot. Never falls back to "latest" and never touches the network.
export function resolvePin({ claudeDir, pin }) {
  if (!pin?.version) return { status: "unpinned", detail: "no standards pin found; affected adoption is blocked, unrelated safe work is not" };
  if (pin.commit != null && !/^[0-9a-f]{40}$/.test(pin.commit)) return { status: "unparseable", version: pin.version, commit: pin.commit, detail: "the pin's commit must be exactly 40 lowercase hexadecimal characters; short or uppercase forms are not trusted" };
  if (/^\d+\.\d+\.\d+-/.test(pin.version)) return { status: "unapproved", version: pin.version, commit: pin.commit ?? null, detail: "prerelease revisions are never adopted" };
  const base = govDir(claudeDir);
  const exact = /^[0-9a-f]{40}$/.test(pin.commit ?? "");
  const all = existsSync(base) ? readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory() && existsSync(join(base, d.name, "REVISION.json"))).map((d) => d.name) : [];
  const wanted = exact ? all.filter((d) => d === `${pin.version}-${pin.commit.slice(0, 10)}`) : all.filter((d) => d.startsWith(`${pin.version}-`));
  const detailBase = { version: pin.version, commit: pin.commit ?? null, exactCommit: exact };
  if (!wanted.length) return { status: "missing", ...detailBase, detail: `no installed snapshot for ${pin.version}${exact ? ` @ ${pin.commit.slice(0, 10)}` : ""}; installing it needs sync install with owner authorization` };
  if (wanted.length > 1) return { status: "ambiguous", ...detailBase, candidates: wanted, detail: "several installed commits for this version and the pin names no exact commit; add commit=<40 hex> to the pin" };
  const root = join(base, wanted[0]);
  const bad = snapshotProblems(root);
  if (bad.length) return { status: "corrupt", ...detailBase, root, detail: `snapshot does not match its REVISION.json (${bad.slice(0, 3).join(", ")})` };
  const rev = readJson(join(root, "REVISION.json"));
  if (exact && rev?.commit && rev.commit !== pin.commit) return { status: "corrupt", ...detailBase, root, detail: "snapshot commit differs from the pinned commit" };
  // A snapshot on disk is not authority: the version must still be on the owner's approval ledger (review #3 D8).
  const entries = (loadLedger(claudeDir).approved ?? []).filter((a) => a.version === pin.version);
  const entry = entries.find((a) => a.commit && rev?.commit && a.commit === rev.commit);
  if (!entry) return { status: "unapproved", ...detailBase, root, detail: entries.length ? `the ledger approves ${pin.version} at a different commit than the installed snapshot (${(rev?.commit ?? "unknown").slice(0, 10)}); it will not be used` : `snapshot ${pin.version} is installed but not in the approval ledger; it will not be used` };
  const idx = join(root, "procedures", "INDEX.md");
  return { status: "resolved", ...detailBase, root, snapshotCommit: rev?.commit ?? null, schemaVersion: rev?.schema_version ?? 1, procedureIndex: existsSync(idx) ? idx : null, note: exact ? "exact commit match" : "version-only pin: not commit-exact" };
}

export function snapshotProblems(dir) {
  const rev = readJson(join(dir, "REVISION.json"));
  if (!rev?.files) return ["REVISION.json unreadable"];
  const bad = [];
  for (const [rel, sha] of Object.entries(rev.files)) { const f = join(dir, ...rel.split("/")); if (!existsSync(f) || sha256File(f) !== sha) bad.push(rel); }
  const present = new Set(walk(dir)); present.delete("REVISION.json");
  for (const rel of present) if (!(rel in rev.files) && !(rel.replace(/\\/g, "/") in rev.files)) bad.push(`unexpected ${rel}`);
  return bad;
}

export function installRevision({ claudeDir, dir, commit, validation, dryRun = true }) {
  if (!validation.ok) throw new PmError("UNAPPROVED", `refusing to install: ${validation.blockers.join("; ")}`);
  const version = validation.manifest.standards_version;
  const target = join(govDir(claudeDir), `${version}-${commit.slice(0, 10)}`);
  const plan = { version, commit, target, files: validation.files.length, alreadyInstalled: existsSync(join(target, "REVISION.json")) };
  if (plan.alreadyInstalled) { const bad = snapshotProblems(target); if (bad.length) throw new PmError("SNAPSHOT_CORRUPT", `existing snapshot ${target} does not match its REVISION.json (${bad.slice(0, 3).join(", ")}); refusing to reuse it`); }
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
      writeJson(join(staging, "REVISION.json"), { version, commit, source: validation.manifest.source_repository ?? null, schema_version: validation.manifest.schema_version ?? 1, installedAt: nowIso(), files: hashes });
      rmSync(target, { recursive: true, force: true }); // only reachable when no complete snapshot exists (REVISION.json is written last)
      renameSync(staging, target);
    }
    const prev = readJson(currentPath(claudeDir));
    writeJson(currentPath(claudeDir), { version, commit, path: target, previous: prev && prev.version !== version ? { version: prev.version, commit: prev.commit, path: prev.path } : prev?.previous ?? null, updatedAt: nowIso() });
    return { ...plan, applied: true };
  });
}

export function rollbackRevision(claudeDir, { confirm = null } = {}) {
  { const c = readJson(currentPath(claudeDir)); requireConfirm(confirm, c?.previous?.commit ?? "no-previous-revision", "rolling back the active standards revision"); }
  return withLock(join(govDir(claudeDir), ".lock"), "rollback standards pointer", () => {
    const cur = readJson(currentPath(claudeDir));
    if (!cur?.previous) throw new PmError("NO_PREVIOUS", "no previous standards revision recorded");
    const prev = cur.previous;
    const rel = typeof prev.path === "string" ? relative(resolve(govDir(claudeDir)), resolve(prev.path)) : "..";
    if (rel.split(/[\\/]/)[0] === ".." || isAbsolute(rel) || rel.includes("/") || rel.includes("\\")) throw new PmError("UNSAFE_PREVIOUS", `previous snapshot path ${JSON.stringify(prev.path)} is not directly inside the governance folder`);
    if (!existsSync(prev.path)) throw new PmError("PREVIOUS_MISSING", `previous snapshot missing: ${prev.path}`);
    const bad = snapshotProblems(prev.path);
    if (bad.length) throw new PmError("SNAPSHOT_CORRUPT", `previous snapshot does not match its REVISION.json (${bad.slice(0, 3).join(", ")})`);
    writeJson(currentPath(claudeDir), { ...prev, previous: null, rolledBackFrom: cur.version, updatedAt: nowIso() });
    return { restored: prev.version, from: cur.version };
  });
}

// Classify a project's recorded pin against the approved target. Layout migration never depends on this; pin changes do.
