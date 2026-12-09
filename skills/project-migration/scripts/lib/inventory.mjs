// Read-only discovery and inventory. Never writes. Distinguishes live configuration from backups and worktrees.
import { readdirSync, statSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { DEFAULT_IGNORE, exists, git, isDir, isFile, normalizeLine, readJson, readSource, readText, sha256, sha256File, toPosix, walk } from "./util.mjs";

const BACKUP_NAME = /(^|[-_. ])(bak|backup|backups|old|copy|archive|orig|snapshot)([-_. \d]|$)/i;
const INSTRUCTION_BACKUP_EXT = /\.(bak|orig|old|rej|tmp|swp)$|~$|\.bak-/i;
const MANIFESTS = [
  ["project.godot", "godot"], ["package.json", "node"], ["Cargo.toml", "rust"], ["pyproject.toml", "python"],
  ["requirements.txt", "python"], ["go.mod", "go"], ["pom.xml", "java"], ["build.gradle", "gradle"],
  ["def.json", "desynced-mod"], ["mod.json", "game-mod"], ["pubspec.yaml", "flutter"], ["pack.mcmeta", "minecraft"],
];
const MANIFEST_GLOBS = [[/\.csproj$/, "dotnet"], [/\.sln$/, "dotnet"], [/\.uproject$/, "unreal"], [/\.unity$/, "unity"]];

export const INSTRUCTION_NAMES = ["CLAUDE.md", ".claude/CLAUDE.md", "CLAUDE.local.md", "AGENTS.md"];

export function classifyPath(root) {
  const g = join(root, ".git");
  const reasons = [];
  let role = "primary";
  if (isFile(g)) {
    const m = /gitdir:\s*(.+)/.exec(readText(g));
    if (m && /[\\/]worktrees[\\/]/.test(m[1])) { role = "worktree"; reasons.push("`.git` file points into another repository's worktrees"); }
  }
  if (BACKUP_NAME.test(basename(root))) { role = "backup"; reasons.push(`directory name "${basename(root)}" looks like a backup copy`); }
  if (exists(join(root, ".pm-ignore"))) { role = "backup"; reasons.push(".pm-ignore marker present"); }
  return { role, reasons };
}

function gitInfo(root) {
  const top = git(root, ["rev-parse", "--show-toplevel"]);
  if (!top.ok) return { isRepo: false };
  const toplevel = resolve(top.out);
  const head = git(root, ["rev-parse", "HEAD"]);
  const branch = git(root, ["rev-parse", "--abbrev-ref", "HEAD"]);
  const status = git(root, ["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  const dirty = status.ok ? status.out.split("\0").filter(Boolean).map((s) => ({ code: s.slice(0, 2).trim() || "?", path: s.slice(3) })) : [];
  const wt = git(root, ["worktree", "list", "--porcelain"]);
  const worktrees = [];
  if (wt.ok) {
    let cur = null;
    for (const line of wt.out.split("\n")) {
      if (line.startsWith("worktree ")) { cur = { path: line.slice(9) }; worktrees.push(cur); }
      else if (cur && line.startsWith("branch ")) cur.branch = line.slice(7);
      else if (cur && line === "prunable") cur.prunable = true;
      else if (cur && line.startsWith("prunable")) cur.prunable = true;
      else if (cur && line === "locked") cur.locked = true;
    }
  }
  const last = git(root, ["log", "-1", "--format=%cI"]);
  return { isRepo: true, toplevel, head: head.ok ? head.out : null, branch: branch.ok ? branch.out : null, dirty, worktrees, lastCommit: last.ok ? last.out : null };
}

function instructionFiles(root) {
  const files = [];
  const push = (rel, kind, active = true, note) => {
    const full = join(root, rel);
    const src = readSource(full);
    const text = src.text ?? src.buffer.toString("latin1");
    files.push({ path: rel, kind, active, note, bytes: src.buffer.length, lines: text.split(/\r?\n/).length, sha: src.sha, encodingProblem: src.problem });
  };
  for (const rel of INSTRUCTION_NAMES) if (isFile(join(root, rel))) push(rel, rel.endsWith("AGENTS.md") ? "agents" : /\.local\.md$/.test(rel) ? "claude-local" : "claude");
  const rulesDir = join(root, ".claude", "rules");
  if (isDir(rulesDir)) for (const rel of walk(rulesDir)) if (rel.endsWith(".md")) push(`.claude/rules/${rel}`, "rule");
  // Backup-looking instruction copies anywhere near the root are recorded as inactive, never as live configuration.
  for (const rel of walk(root, { maxDepth: 2 })) {
    const name = basename(rel);
    if (/^(CLAUDE|AGENTS)(\.local)?\.md/i.test(name) && INSTRUCTION_BACKUP_EXT.test(name) && !files.some((f) => f.path === rel)) push(rel, "backup-copy", false, "backup-looking instruction copy");
  }
  return files;
}

const PIN_PATTERNS = [
  { kind: "constitution-version", re: /constitution(?:\s+version)?\s+[`*]*v?(\d+\.\d+\.\d+)[`*]*/i },
  { kind: "standards-revision", re: /standards?\s+(?:revision|version)\s*[:=]?\s*[`*]*v?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)[`*]*/i },
  { kind: "adopts-version", re: /adopts[^\n]{0,120}?version\s+[`*]*v?(\d+\.\d+\.\d+)[`*]*/i },
  { kind: "pin-comment", re: /pm:pin\s+version=(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)(?:\s+commit=(\S+?))?(?=\s|-->|$)/i },
  { kind: "upstream-commit", re: /upstream commit[:\s`*]+([0-9a-f]{40})/i, commitOnly: true },
];
function findPins(root, instr) {
  const pins = [];
  for (const f of instr.filter((x) => x.active)) {
    const lines = readText(join(root, f.path)).split(/\r?\n/);
    let fence = false;
    lines.forEach((line, i) => {
      const isFence = /^\s*(```|~~~)/.test(line);
      if (isFence) fence = !fence;
      for (const p of PIN_PATTERNS) {
        if ((fence || isFence) && p.kind === "pin-comment") continue; // a pin shown inside a code fence is an example, not an active pin
        const m = p.re.exec(line);
        if (m) pins.push({ file: f.path, line: i + 1, kind: p.kind, version: p.commitOnly ? null : m[1], commit: p.commitOnly ? m[1] : m[2] ?? null });
      }
    });
  }
  return pins;
}

const LINK = /\[[^\]\n]*\]\(([^)\s#]+)(?:#[^)]*)?\)/g;
const IMPORT = /(?:^|\s)@([A-Za-z0-9_./\\-]+\.[A-Za-z0-9]+)/g;
const TICKED = /`((?:\.{0,2}\/)?[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_.-]+)+\.(?:md|txt|json|yaml|yml))`/g;
function staleRefs(root, instr) {
  const out = [];
  for (const f of instr.filter((x) => x.active)) {
    const base = dirname(join(root, f.path));
    let fence = false;
    readText(join(root, f.path)).split(/\r?\n/).forEach((line, i) => {
      if (/^\s*(```|~~~)/.test(line)) { fence = !fence; return; }
      if (fence) return;
      const found = [];
      for (const m of line.matchAll(LINK)) found.push(["link", m[1]]);
      for (const m of line.matchAll(IMPORT)) found.push(["import", m[1]]);
      for (const m of line.matchAll(TICKED)) found.push(["path", m[1]]);
      for (const [kind, ref] of found) {
        if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || ref.startsWith("//") || ref.startsWith("~")) continue;
        const target = ref.startsWith("/") ? ref : resolve(base, ref);
        if (!exists(target) && !exists(resolve(root, ref))) out.push({ file: f.path, line: i + 1, kind, ref });
      }
    });
  }
  return out;
}

function duplicates(root, instr) {
  const active = instr.filter((f) => f.active);
  const byLine = new Map();
  for (const f of active) {
    const seen = new Set();
    for (const raw of readText(join(root, f.path)).split(/\r?\n/)) {
      const n = normalizeLine(raw);
      if (n.length < 40 || seen.has(n)) continue;
      seen.add(n);
      if (!byLine.has(n)) byLine.set(n, new Set());
      byLine.get(n).add(f.path);
    }
  }
  const pairs = new Map();
  for (const files of byLine.values()) {
    if (files.size < 2) continue;
    const arr = [...files].sort();
    for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
      const key = `${arr[i]}|${arr[j]}`;
      pairs.set(key, (pairs.get(key) ?? 0) + 1);
    }
  }
  const exact = [];
  for (let i = 0; i < active.length; i++) for (let j = i + 1; j < active.length; j++) if (active[i].sha === active[j].sha) exact.push([active[i].path, active[j].path]);
  return {
    sharedLines: [...pairs].map(([k, n]) => ({ files: k.split("|"), sharedLines: n })).sort((a, b) => b.sharedLines - a.sharedLines),
    exactDuplicateFiles: exact,
  };
}

// Mixed-project heuristic: several sibling subtrees each carrying their own distinct project manifest.
export function detectMixed(root) {
  const signals = [];
  const consider = (rel, dirRel) => {
    const name = basename(rel);
    const hit = MANIFESTS.find(([n]) => n === name) ?? MANIFEST_GLOBS.find(([re]) => re.test(name));
    if (hit) signals.push({ dir: dirRel || ".", manifest: name, type: hit[1] });
  };
  for (const rel of walk(root, { maxDepth: 3, ignore: new Set([...DEFAULT_IGNORE, "docs", "tests", "test"]) })) {
    const d = toPosix(dirname(rel));
    consider(rel, d === "." ? "" : d);
  }
  const nestedGit = [];
  for (const e of safeDirs(root)) if (exists(join(root, e, ".git"))) nestedGit.push(e);
  const topDirs = new Map();
  for (const s of signals) {
    const top = s.dir === "." || s.dir === "" ? "." : s.dir.split("/")[0];
    if (!topDirs.has(top)) topDirs.set(top, new Set());
    topDirs.get(top).add(s.type);
  }
  const subtrees = [...topDirs].filter(([k]) => k !== ".").map(([dir, types]) => ({ dir, types: [...types] }));
  const rootTypes = [...(topDirs.get(".") ?? [])];
  const distinct = new Set([...subtrees.flatMap((s) => s.types), ...rootTypes]);
  const isMixed = subtrees.length >= 2 && distinct.size >= 2 || (subtrees.length >= 1 && rootTypes.length >= 1 && distinct.size >= 2) || nestedGit.length >= 1 && subtrees.length >= 1;
  return { isMixed, subtrees, rootTypes, nestedGit, signals: signals.slice(0, 40) };
}
const safeDirs = (root) => { try { return readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && !DEFAULT_IGNORE.has(e.name)).map((e) => e.name); } catch { return []; } };

function knowledgeSources(root, instr) {
  const skip = new Set(instr.map((f) => f.path));
  const sources = [];
  for (const rel of walk(root, { maxDepth: 6, skip: (r) => r.startsWith(".project/") || r.startsWith(".claude/") })) {
    if (!/\.(md|txt)$/i.test(rel) || skip.has(rel) || /^(README|LICENSE|CHANGELOG|CONTRIBUTING)/i.test(basename(rel))) continue;
    const top = rel.split("/")[0];
    if (!/^(docs?|knowledge|decisions?|artifacts?|notes|wiki|specs?|adr)$/i.test(top)) continue;
    const text = readText(join(root, rel));
    sources.push({ path: rel, bytes: Buffer.byteLength(text), lines: text.split(/\r?\n/).length, sha: sha256(text) });
  }
  return sources;
}

export function inspectProject(rootInput, { registryEntry = null } = {}) {
  const root = resolve(rootInput);
  const cls = classifyPath(root);
  const g = gitInfo(root);
  const instr = instructionFiles(root);
  const pins = findPins(root, instr);
  const refs = staleRefs(root, instr);
  const dup = duplicates(root, instr);
  const mixed = detectMixed(root);
  const stateFile = join(root, ".project", "migration", "state.json");
  const state = readJson(stateFile);
  const sources = knowledgeSources(root, instr);
  const active = instr.filter((f) => f.active);
  return {
    root, name: basename(root), registered: Boolean(registryEntry), registry: registryEntry,
    role: cls.role, roleReasons: cls.reasons, git: g,
    instructions: instr, alwaysLoadedBytes: active.filter((f) => f.kind !== "rule").reduce((n, f) => n + f.bytes, 0),
    pins, duplicates: dup, staleReferences: refs, mixed, knowledgeSources: sources,
    migration: state ? { status: state.status, id: state.id, target: state.target, at: state.updatedAt } : null,
    currentWork: g.isRepo ? { branch: g.branch, dirtyFiles: g.dirty.length, lastCommit: g.lastCommit } : null,
    hasSecretLikeInstructions: false,
  };
}

// Find candidate project roots under search roots without descending into found projects (nested .git still reported).
export function discoverRoots(searchRoots, { maxDepth = 3 } = {}) {
  const found = [];
  const seen = new Set();
  const isProject = (dir) => exists(join(dir, ".git")) || INSTRUCTION_NAMES.some((n) => isFile(join(dir, n)));
  const visit = (dir, depth) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    if (isProject(dir)) found.push(dir);
    if (depth >= maxDepth) return;
    for (const name of safeDirs(dir)) if (!name.startsWith(".")) visit(join(dir, name), depth + 1);
  };
  for (const r of searchRoots) if (isDir(r)) visit(resolve(r), 0);
  return found;
}

export function treeDigest(root, { skipPrefixes = [".git/"], report = null } = {}) {
  const files = walk(root, { ignore: new Set([...DEFAULT_IGNORE].filter((n) => n !== "build" && n !== "dist" && n !== "bin")), skip: (r) => skipPrefixes.some((p) => r === p.replace(/\/$/, "") || r.startsWith(p)), report });
  const map = {};
  for (const rel of files) {
    const full = join(root, rel);
    let mode = "";
    if (process.platform !== "win32") { try { mode = (statSync(full).mode & 0o111) ? "x" : ""; } catch { /* ignore */ } }
    map[rel] = sha256File(full) + mode;
  }
  return map;
}

export { sha256 };
