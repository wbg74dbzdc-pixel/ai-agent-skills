import { join } from "node:path";
import { cpSync, existsSync, readdirSync, readFileSync } from "node:fs";
import { treeDigest } from "../../skills/project-migration/scripts/lib/inventory.mjs";
import { pm, sh } from "./fixtures.mjs";
import * as authz from "../../skills/project-migration/scripts/lib/authz.mjs";

export const digest = (root) => treeDigest(root, { skipPrefixes: [".git/", ".project/migration/"] });
export const full = (root) => treeDigest(root, { skipPrefixes: [".git/"] });
// Grants go through the library: the CLI authorize command deliberately requires an interactive terminal.
export function authorize(home, root, scope = "layout", { planHash = null, extra = [] } = {}) {
  let ph = planHash;
  if (!ph && scope === "layout") { const p = pm(["plan", root, "--json", "--claude-dir", home, ...extra]); ph = p.json?.planHash ?? null; if (!ph) return { code: 1, out: p.out, err: p.err }; }
  authz.grant(home, { target: root, scope, by: "test fixture", planHash: ph });
  return { code: 0, out: "", err: "" };
}
export const migrate = (home, root, extra = [], env = {}) => pm(["migrate", root, "--apply", "--json", "--claude-dir", home, ...extra], { env });
export const read = (root, rel) => readFileSync(join(root, rel), "utf8");
export const has = (root, rel) => existsSync(join(root, rel));
export const gitStatus = (root) => sh(root, "git", ["status", "--porcelain=v1", "-uall"]).out;
export const state = (root) => JSON.parse(read(root, ".project/migration/state.json"));

// Portable replacements for ls/grep/find/cp so the suite runs on Windows without Git Bash utilities.
export const list = (root, rel) => readdirSync(join(root, rel));
export const walkFiles = (root, rel = ".") => readdirSync(join(root, rel), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walkFiles(root, join(rel, e.name)) : [join(rel, e.name)]));
export const grepFiles = (root, rel, re, { exclude = [] } = {}) => walkFiles(root, rel).filter((f) => !exclude.some((x) => f.endsWith(x)) && re.test(readFileSync(join(root, f), "utf8")));
export const copyDir = (src, dest) => cpSync(src, dest, { recursive: true });
