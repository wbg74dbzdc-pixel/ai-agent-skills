// Continuity Hub integration. The Hub is git-first: agents add markdown under docs/hub-notes with a
// continuity_project_id and the Hub imports it. This module therefore only RENDERS compliant notes into a local
// outbox (and, on request, a local hub clone). It never commits, pushes, or invents project ids.
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { PmError, atomicWrite, git, isDir, nowIso, readJson, readText, slugify, writeJson } from "./util.mjs";
import { parseFrontmatter, renderFrontmatter } from "./frontmatter.mjs";
import { withLock } from "./lock.mjs";

export function loadHubRegistry(hubRepo) {
  const dir = join(resolve(hubRepo), "docs", "projects");
  if (!isDir(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".md")).map((file) => {
    const fm = parseFrontmatter(readText(join(dir, file)));
    return { file, slug: file.replace(/\.md$/, ""), id: fm.data.continuity_project_id ?? null, name: fm.data.name ?? file, status: fm.data.status ?? null };
  });
}

export function loadRootsMap(claudeDir) { return readJson(join(claudeDir, "state", "project-roots.json"), {}); }

export function matchRegistry(root, registry, rootsMap) {
  const r = resolve(root).toLowerCase();
  for (const [id, roots] of Object.entries(rootsMap)) if ([].concat(roots).some((x) => resolve(x).toLowerCase() === r)) return registry.find((p) => p.id === id) ?? { id, name: id, file: null, slug: slugify(id) };
  const base = slugify(basename(root));
  return registry.find((p) => p.slug === base || slugify(p.name) === base) ?? null;
}

export function statusNote({ entry, record, existingNoteId = null }) {
  if (!entry?.id) return { skipped: true, reason: "project has no confirmed continuity_project_id in the Hub registry; an id is never invented" };
  const front = { continuity_project_id: entry.id, ...(existingNoteId ? { continuity_note_id: existingNoteId } : {}), topic: "migration status" };
  const lines = [
    `# Migration status — ${entry.name}`, "",
    `- Status: **${record.status}**`,
    `- Layout profile: ${record.profile ?? "n/a"}`,
    `- Governance pin: ${record.pin ?? "none recorded"}${record.pinStatus ? ` (${record.pinStatus})` : ""}`,
    `- Target standards revision: ${record.target ?? "none selected"}`,
    `- Verification: ${record.verification ?? "not run"}`,
    `- Checkpoint: ${record.checkpoint ?? "n/a"}`,
    `- Report: ${record.report ?? "n/a"} (project-relative)`,
    `- Updated: ${record.updatedAt}`,
    "",
    ...(record.blockers?.length ? ["## Blockers", ...record.blockers.map((b) => `- ${b}`), ""] : []),
    ...(record.warnings?.length ? ["## Warnings", ...record.warnings.map((b) => `- ${b}`), ""] : []),
    "Source of truth for this record is the project's own migration folder; this note is a projection.",
  ];
  return { skipped: false, path: `docs/hub-notes/${slugify(entry.slug ?? entry.name)}-migration-status.md`, content: `${renderFrontmatter(front)}${lines.join("\n")}\n` };
}

export function writeOutbox(claudeDir, notes) {
  const out = join(claudeDir, "state", "hub-outbox");
  return withLock(join(claudeDir, "state", "hub-outbox.lock"), "hub outbox", () => {
    const written = [];
    for (const n of notes.filter((x) => !x.skipped)) { atomicWrite(join(out, ...n.path.split("/")), n.content); written.push(n.path); }
    return { outbox: out, written };
  }, { waitMs: 10000 });
}

// Copies outbox notes into a local clone of the hub repository. Refuses a dirty clone; never stages, commits or pushes.
export function copyToHubClone(claudeDir, hubRepo) {
  const repo = resolve(hubRepo);
  if (!existsSync(join(repo, ".git"))) throw new PmError("NOT_A_REPO", `${repo} is not a git checkout`);
  const dirty = git(repo, ["status", "--porcelain", "--", "docs/hub-notes"]);
  if (dirty.out) throw new PmError("HUB_DIRTY", "hub clone has uncommitted changes under docs/hub-notes; refusing to add files");
  const src = join(claudeDir, "state", "hub-outbox", "docs", "hub-notes");
  if (!isDir(src)) return { copied: [] };
  return withLock(join(repo, ".git", "pm-hub.lock"), "copy hub notes", () => {
    const copied = [];
    for (const f of readdirSync(src)) {
      const dest = join(repo, "docs", "hub-notes", f);
      const existing = existsSync(dest) ? parseFrontmatter(readText(dest)).data.continuity_note_id : null;
      if (existing) { const mine = parseFrontmatter(readText(join(src, f))); if (!mine.data.continuity_note_id) { const text = readText(join(src, f)).replace(/^---\n/, `---\ncontinuity_note_id: ${existing}\n`); atomicWrite(dest, text); copied.push(f); continue; } }
      mkdirSync(join(repo, "docs", "hub-notes"), { recursive: true });
      cpSync(join(src, f), dest);
      copied.push(f);
    }
    return { copied, note: "files copied only; review, commit and push are separate authorized actions" };
  }, { waitMs: 10000 });
}

// Machine-local portfolio index: one small JSON file per project, so independent migrations never contend.
export function recordStatus(claudeDir, root, record) {
  const dir = join(claudeDir, "state", "migrations");
  const file = join(dir, `${slugify(basename(root))}-${createHash("sha256").update(resolve(root).toLowerCase()).digest("hex").slice(0, 10)}.json`);
  writeJson(file, { root, ...record, updatedAt: nowIso() });
  return file;
}
export function portfolio(claudeDir) {
  const dir = join(claudeDir, "state", "migrations");
  if (!isDir(dir)) return [];
  return readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readJson(join(dir, f))).filter(Boolean);
}
