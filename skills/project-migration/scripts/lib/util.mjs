// Shared zero-dependency helpers. Windows-safe: path.join everywhere, no symlinks, atomic write-then-rename.
import { createHash, randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  closeSync, copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readSync, readdirSync,
  renameSync, rmSync, rmdirSync, statSync, writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export class PmError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

export const sha256 = (data) => createHash("sha256").update(data).digest("hex");
export const toPosix = (p) => p.split(sep).join("/");
export const nowIso = () => new Date().toISOString();
export const randomId = (prefix) => `${prefix}-${Date.now().toString(36)}-${randomBytes(3).toString("hex")}`;

export function sha256File(path) {
  const hash = createHash("sha256");
  const fd = openSync(path, "r");
  try {
    const buf = Buffer.allocUnsafe(1 << 16);
    for (;;) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (!n) break;
      hash.update(buf.subarray(0, n));
    }
  } finally { closeSync(fd); }
  return hash.digest("hex");
}

export function readText(path) {
  let text = readFileSync(path, "utf8");
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  return text;
}
// Raw-byte reader for instruction sources. Never guesses: text is returned only for valid UTF-8 (optional BOM).
export function readSource(path) {
  const buffer = readFileSync(path);
  const utf16 = (buffer[0] === 0xff && buffer[1] === 0xfe) || (buffer[0] === 0xfe && buffer[1] === 0xff);
  let text = null;
  let problem = null;
  if (utf16) problem = "utf-16";
  else if (buffer.includes(0)) problem = "binary-or-utf-16-without-bom";
  else {
    try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(buffer); } catch { problem = "not-valid-utf-8"; }
    if (text && text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  }
  return { buffer, text, problem, sha: sha256(buffer) };
}

// Confine a repo-supplied relative path to the project root. Throws on anything that could escape.
export function safeJoin(root, rel) {
  if (typeof rel !== "string" || !rel || rel.includes("\0") || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.startsWith("\\") || rel.split(/[\\/]+/).includes("..")) throw new PmError("UNSAFE_PATH", `refusing unsafe path: ${JSON.stringify(String(rel)).slice(0, 120)}`);
  const full = resolve(root, rel);
  const back = relative(resolve(root), full);
  if (!back || back.startsWith("..") || isAbsolute(back)) throw new PmError("UNSAFE_PATH", `path escapes the project: ${JSON.stringify(rel).slice(0, 120)}`);
  return full;
}
export const MIG_ID = /^m-[a-z0-9]+-[a-f0-9]{6}$/;
export function assertMigId(id) { if (typeof id !== "string" || !MIG_ID.test(id)) throw new PmError("UNSAFE_ID", `invalid migration id in project state: ${JSON.stringify(String(id)).slice(0, 60)}`); return id; }
// Op content may be text or exact bytes (base64).
export const opBytes = (op) => (op.encoding === "base64" ? Buffer.from(op.content, "base64") : op.content);
export const exists = (p) => existsSync(p);
export const isDir = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
export const isFile = (p) => { try { return statSync(p).isFile(); } catch { return false; } };

export function readJson(path, fallback = null) {
  try { return JSON.parse(readText(path)); } catch { return fallback; }
}

export function atomicWrite(path, content) {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmp, content);
    renameSync(tmp, path);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}
export const writeJson = (path, value) => atomicWrite(path, `${JSON.stringify(value, null, 2)}\n`);

export function copyInto(src, dest) {
  mkdirSync(dirname(dest), { recursive: true });
  copyFileSync(src, dest);
}

export function appendLine(path, obj) {
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, "a");
  try { writeFileSync(fd, `${JSON.stringify(obj)}\n`); } finally { closeSync(fd); }
}
export function readJsonLines(path) {
  if (!existsSync(path)) return [];
  return readText(path).split(/\r?\n/).filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

export const DEFAULT_IGNORE = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", "dist", "build", ".godot", ".import", "Library", "obj", "bin", "target", ".gradle", ".idea", ".vs"]);

// Deterministic recursive file listing. Returns posix-relative paths. Never follows symlinks.
export function walk(root, { ignore = DEFAULT_IGNORE, maxDepth = 12, skip = () => false, maxFiles = 50000 } = {}) {
  const out = [];
  const visit = (dir, depth) => {
    if (depth > maxDepth || out.length >= maxFiles) return;
    let entries;
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const full = join(dir, e.name);
      const rel = toPosix(relative(root, full));
      if (skip(rel, e)) continue;
      if (e.isSymbolicLink()) continue;
      if (e.isDirectory()) { if (!ignore.has(e.name)) visit(full, depth + 1); }
      else if (e.isFile()) out.push(rel);
    }
  };
  visit(root, 0);
  return out;
}

export function git(cwd, args, { env = {}, input } = {}) {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, GIT_TERMINAL_PROMPT: "0", ...env }, input, maxBuffer: 64 << 20 });
  return { ok: r.status === 0, code: r.status, out: (r.stdout || "").trimEnd(), err: (r.stderr || "").trim() };
}

export function parseArgs(argv, { booleans = [] } = {}) {
  const flags = {};
  const positional = [];
  const boolSet = new Set(booleans);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("=");
      const key = eq > 0 ? a.slice(2, eq) : a.slice(2);
      if (eq > 0) flags[key] = a.slice(eq + 1);
      else if (boolSet.has(key) || i + 1 >= argv.length || argv[i + 1].startsWith("--")) flags[key] = true;
      else flags[key] = argv[++i];
    } else positional.push(a);
  }
  return { flags, positional };
}

export const slugify = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "item";

export function semver(v) {
  const m = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(v ?? "").trim());
  return m ? { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ?? null, raw: `${m[1]}.${m[2]}.${m[3]}${m[4] ? `-${m[4]}` : ""}` } : null;
}
export function cmpSemver(a, b) {
  for (const k of ["major", "minor", "patch"]) if (a[k] !== b[k]) return a[k] < b[k] ? -1 : 1;
  if (a.pre && !b.pre) return -1;
  if (!a.pre && b.pre) return 1;
  return 0;
}

export function detectEol(text) { return text.includes("\r\n") ? "\r\n" : "\n"; }
export const normalizeLine = (l) => l.replace(/\s+/g, " ").trim().toLowerCase();

export function claudeDir(flags = {}) {
  return flags["claude-dir"] || process.env.CLAUDE_CONFIG_DIR || join(process.env.USERPROFILE || process.env.HOME || ".", ".claude");
}

// Secret-like content must never be copied into new files; callers fail closed.
const SECRET_PATTERNS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bgh[pousr]_[A-Za-z0-9]{30,}\b/,
  /\bsk-[A-Za-z0-9_-]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/,
  /\b(?:password|passwd|secret|api[_-]?key|token)\s*[:=]\s*["']?[A-Za-z0-9/+_=-]{12,}/i,
];
export function findSecretLike(text) {
  const hits = [];
  text.split(/\r?\n/).forEach((line, i) => { if (SECRET_PATTERNS.some((p) => p.test(line))) hits.push(i + 1); });
  return hits;
}

export function rmEmptyDirs(start, stopAt) {
  let dir = start;
  while (dir.length > stopAt.length && dir.startsWith(stopAt)) {
    try { if (readdirSync(dir).length) break; rmdirSync(dir); } catch { break; }
    dir = dirname(dir);
  }
}
