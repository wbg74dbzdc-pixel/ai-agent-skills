// Synthetic, non-sensitive fixture builders. Everything is generated into temp directories at test time.
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const PM = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills", "project-migration", "scripts", "pm.mjs");
export const SKILL_DIR = join(dirname(PM), "..");

export const tmp = (prefix = "pmtest-") => mkdtempSync(join(tmpdir(), prefix));
export function put(root, rel, content) {
  const f = join(root, ...rel.split("/"));
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, content);
  return f;
}
export function sh(cwd, cmd, args, env = {}) {
  const r = spawnSync(cmd, args, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t", ...env } });
  return { code: r.status, out: (r.stdout || "").trim(), err: (r.stderr || "").trim() };
}
export const gitInit = (root) => { sh(root, "git", ["init", "-q", "-b", "main"]); sh(root, "git", ["add", "-A"]); sh(root, "git", ["commit", "-q", "-m", "init"]); };

// pm CLI runner: returns parsed JSON when possible.
// A --claude-dir named .claude is treated as the default root of a fake home, exactly as for a real user.
export function homeEnvFor(args) {
  const i = args.indexOf("--claude-dir"); const cd = i >= 0 ? args[i + 1] : null;
  return cd && /[\\/]\.claude$/.test(cd) ? { HOME: dirname(cd), USERPROFILE: dirname(cd) } : {};
}
export function pm(args, { env = {}, cwd } = {}) {
  const homeEnv = homeEnvFor(args);
  const r = spawnSync(process.execPath, [PM, ...args], { encoding: "utf8", env: { ...process.env, ...homeEnv, ...env }, cwd });
  let json = null;
  const text = r.stdout || "";
  try { json = JSON.parse(text.slice(text.indexOf("{"))); } catch { /* not json */ }
  return { code: r.status, out: text, err: r.stderr || "", json };
}

export const ORDINARY_CLAUDE = `# Orbit Ledger

A synthetic bookkeeping toy used only for tests.

## Overview
Orbit Ledger tracks fictional orbital cargo manifests. The domain language is documented in docs/glossary.md.

## Architecture
The core lives in src/. Modules: ledger.js (accounting), manifest.js (cargo records), cli.js (entry point).
Prefer small pure functions. Keep side effects at the edges.

## Build and test
Run \`npm test\` before every commit. The build is \`npm run build\`.

## Safeguards
- Never commit directly to main.
- Do not delete files under data/ without explicit approval.
- Production deploys require explicit approval from the owner.

## Conventions
Use two-space indentation. Name files in kebab-case.
Write tests alongside code under tests/.

## Release gates
Releases require a passing test run and a changelog entry. Never publish without authorization.

## Governance
This project adopts the shared Constitution version \`1.5.0\` (adopted 2026-09-09).
`;

export function ordinaryProject(root = tmp("ordinary-")) {
  put(root, "CLAUDE.md", ORDINARY_CLAUDE);
  put(root, "src/ledger.js", "export const add = (a, b) => a + b;\n");
  put(root, "src/cli.js", "console.log('ledger');\n");
  put(root, "package.json", JSON.stringify({ name: "orbit-ledger", scripts: { test: "node -e \"process.exit(0)\"" } }, null, 2));
  put(root, "docs/glossary.md", "# Glossary\n\nManifest: a list of fictional cargo.\nLedger: the accounting record.\n");
  put(root, "docs/decisions/D-001.md", "# D-001 Use two-space indentation\n\nDecided on 2026-01-01. Status: approved.\n");
  put(root, "data/seed.csv", "id,name\n1,alpha\n2,beta\n");
  gitInit(root);
  return root;
}

export function standardsRepo(root = tmp("standards-"), { version = "4.0.0", status, manifest = {}, files = {} } = {}) {
  put(root, "governance/VERSION.json", JSON.stringify({ standards_version: version, published_path: "governance/ai-agent-standards", constitution: "governance/ai-agent-standards/constitution.md", ...(status ? { status } : {}), ...manifest }, null, 2));
  for (const [rel, content] of Object.entries(files)) put(root, rel, content);
  put(root, "governance/ai-agent-standards/constitution.md", `# Shared constitution\n\nSynthetic constitution v${version}.\n`);
  put(root, "governance/ai-agent-standards/claude-guide.md", `# Claude guide\n\nSynthetic guide v${version}.\n`);
  gitInit(root);
  return { root, commit: sh(root, "git", ["rev-parse", "HEAD"]).out };
}

export function claudeHome() {
  const dir = join(tmp("claudehome-"), ".claude"); // lives at <fake home>/.claude so it is the default authority root for that fake home
  mkdirSync(dir, { recursive: true });
  put(dir, "settings.json", JSON.stringify({ permissions: { allow: ["Bash(git status)"], deny: ["Read(./.env)"] }, model: "x" }, null, 2));
  put(dir, "CLAUDE.md", "# My global notes\n\nBe concise.\n");
  return dir;
}
