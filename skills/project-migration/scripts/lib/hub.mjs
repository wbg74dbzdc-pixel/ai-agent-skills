// Continuity Hub integration. The Hub is git-first: agents add markdown under docs/hub-notes with a
// continuity_project_id and the Hub imports it. This module therefore only RENDERS compliant notes into a local
// outbox (and, on request, a local hub clone). It never commits, pushes, or invents project ids.
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { createHash } from "node:crypto";
import { PmError, atomicWrite, git, isDir, nowIso, readJson, readText, slugify, writeJson } from "./util.mjs";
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
