import { join } from "node:path";
import { readFileSync, existsSync } from "node:fs";
import { treeDigest } from "../../skills/project-migration/scripts/lib/inventory.mjs";
import { pm, sh } from "./fixtures.mjs";

export const digest = (root) => treeDigest(root, { skipPrefixes: [".git/", ".project/migration/"] });
export const full = (root) => treeDigest(root, { skipPrefixes: [".git/"] });
export const authorize = (home, root, scope = "layout") => pm(["authorize", "--scope", scope, "--target", root, "--by", "test fixture", "--claude-dir", home]);
export const migrate = (home, root, extra = [], env = {}) => pm(["migrate", root, "--apply", "--json", "--claude-dir", home, ...extra], { env });
export const read = (root, rel) => readFileSync(join(root, rel), "utf8");
export const has = (root, rel) => existsSync(join(root, rel));
export const gitStatus = (root) => sh(root, "git", ["status", "--porcelain=v1", "-uall"]).out;
export const state = (root) => JSON.parse(read(root, ".project/migration/state.json"));
