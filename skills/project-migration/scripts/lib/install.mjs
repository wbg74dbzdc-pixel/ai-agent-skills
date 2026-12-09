// Global installation into the user-level Claude directory (Windows: %USERPROFILE%\.claude). Copies rather than
// symlinks (symlinks need elevated rights on Windows). Every touched existing file is backed up; uninstall reverses
// the recorded manifest. settings.json is never modified.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PmError, atomicWrite, nowIso, randomId, readJson, readText, sha256, sha256File, walk, writeJson, rmEmptyDirs } from "./util.mjs";
import { withLock } from "./lock.mjs";
import { isAuthorized } from "./authz.mjs";

const SKILL_SRC = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const BEGIN = "<!-- pm:begin -->";
const END = "<!-- pm:end -->";
export const NAV_BLOCK = `${BEGIN}
## Organization standards (managed block; update with \`/project-migration install\`)
- Approved standards snapshot: see \`~/.claude/governance/current.json\`; open that snapshot's \`constitution.md\` and \`claude-guide.md\` once per session. Never copy them into projects.
- Project knowledge is file-first: use the project-migration skill's \`kb search\` / \`kb get\` on \`.project/knowledge/index.json\` instead of reading whole documents.
- Migrate or upgrade any project with \`/project-migration <path>\` (dry run unless \`--apply\`).
${END}
`;

function seedLedger(profileDir) { return readJson(join(profileDir, "approved-standards.seed.json"), { schema: 1, approved: [] }); }

export function planInstall(claudeDir) {
  const ops = [];
  const dest = join(claudeDir, "skills", "project-migration");
  for (const rel of walk(SKILL_SRC, { ignore: new Set(["node_modules", ".git"]) })) {
    const from = join(SKILL_SRC, rel);
    const to = join(dest, rel);
    const content = readText(from);
    const cur = existsSync(to) ? sha256(readText(to)) : null;
    if (cur !== sha256(content)) ops.push({ op: cur ? "modify" : "create", path: to, content });
  }
  const ledgerPath = join(claudeDir, "governance", "approved-standards.json");
  if (!existsSync(ledgerPath)) ops.push({ op: "create", path: ledgerPath, content: `${JSON.stringify(seedLedger(join(SKILL_SRC, "profiles")), null, 2)}\n` });
  const claudeMd = join(claudeDir, "CLAUDE.md");
  const existing = existsSync(claudeMd) ? readText(claudeMd) : "";
  let next;
  if (existing.includes(BEGIN) && existing.includes(END)) next = existing.replace(new RegExp(`${BEGIN}[\\s\\S]*?${END}\\n?`), NAV_BLOCK);
  else next = existing ? `${existing.replace(/\s*$/, "")}\n\n${NAV_BLOCK}` : NAV_BLOCK;
  if (next !== existing) ops.push({ op: existing ? "modify" : "create", path: claudeMd, content: next });
  return { claudeDir, ops, settingsUntouched: true };
}

export function applyInstall(claudeDir, { apply = false } = {}) {
  const plan = planInstall(claudeDir);
  const summary = { claudeDir, operations: plan.ops.map((o) => ({ op: o.op, path: o.path })), settingsUntouched: true };
  if (!apply) return { applied: false, ...summary };
  if (!isAuthorized(claudeDir, "global", "global-install")) throw new PmError("UNAUTHORIZED", "global install needs a recorded owner authorization: `authorize --scope global-install --by \"<owner instruction>\"`");
  return withLock(join(claudeDir, ".pm-install.lock"), "global install", () => {
    const id = randomId("install");
    const bdir = join(claudeDir, "backups", id);
    const manifest = { id, at: nowIso(), files: [] };
    for (const o of plan.ops) {
      const before = existsSync(o.path) ? sha256File(o.path) : null;
      if (before) { const b = join(bdir, "files", sha256(o.path)); mkdirSync(dirname(b), { recursive: true }); cpSync(o.path, b); manifest.files.push({ path: o.path, before, backup: b, after: sha256(o.content) }); }
      else manifest.files.push({ path: o.path, before: null, after: sha256(o.content) });
    }
    mkdirSync(bdir, { recursive: true });
    writeJson(join(bdir, "manifest.json"), manifest);
    const settingsBefore = existsSync(join(claudeDir, "settings.json")) ? sha256File(join(claudeDir, "settings.json")) : null;
    for (const o of plan.ops) atomicWrite(o.path, o.content);
    const settingsAfter = existsSync(join(claudeDir, "settings.json")) ? sha256File(join(claudeDir, "settings.json")) : null;
    if (settingsBefore !== settingsAfter) throw new PmError("SETTINGS_CHANGED", "settings.json changed unexpectedly during install");
    mkdirSync(join(claudeDir, "scripts"), { recursive: true });
    mkdirSync(join(claudeDir, "state"), { recursive: true });
    return { applied: true, installId: id, ...summary };
  });
}

export function uninstall(claudeDir, { id = null } = {}) {
  const root = join(claudeDir, "backups");
  const ids = existsSync(root) ? readdirSync(root).filter((d) => d.startsWith("install-")).sort() : [];
  const pick = id ?? ids[ids.length - 1];
  if (!pick) throw new PmError("NO_INSTALL", "no recorded installation to roll back");
  const manifest = readJson(join(root, pick, "manifest.json"));
  if (!manifest) throw new PmError("NO_MANIFEST", `manifest for ${pick} missing`);
  return withLock(join(claudeDir, ".pm-install.lock"), "global uninstall", () => {
    const actions = [];
    for (const f of [...manifest.files].reverse()) {
      const now = existsSync(f.path) ? sha256File(f.path) : null;
      if (now !== f.after && now !== null) { actions.push({ path: f.path, action: "skipped: changed since install" }); continue; }
      if (f.before === null) { rmSync(f.path, { force: true }); rmEmptyDirs(dirname(f.path), claudeDir); actions.push({ path: f.path, action: "removed" }); }
      else { cpSync(f.backup, f.path); actions.push({ path: f.path, action: "restored" }); }
    }
    return { rolledBack: pick, actions };
  });
}
