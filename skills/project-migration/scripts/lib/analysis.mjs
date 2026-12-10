// Read-only analysis helpers: separation recommendation for mixed projects.
import { join } from "node:path";
import { detectMixed } from "./inventory.mjs";
import { git, readJson, readText, walk } from "./util.mjs";
import { statSync } from "node:fs";

export function separationReport(root) {
  const mixed = detectMixed(root);
  const rows = mixed.subtrees.map((s) => {
    const files = walk(join(root, s.dir), { maxDepth: 8 });
    const bytes = files.reduce((n, f) => { try { return n + statSync(join(root, s.dir, f)).size; } catch { return n; } }, 0);
    const last = git(root, ["log", "-1", "--format=%cI", "--", s.dir]);
    const readme = files.find((f) => /^readme(\.md)?$/i.test(f)) ?? null;
    return { dir: s.dir, types: s.types, files: files.length, bytes, lastCommit: last.ok && last.out ? last.out : null, readme };
  });
  const lines = [
    "# Separation recommendation (read-only; nothing was moved)", "",
    mixed.isMixed ? `Detected ${rows.length} distinct subtree(s) with their own project manifests in one repository.` : "No mixed-project signals found.", "",
    "| Subtree | Types | Files | Bytes | Last commit | README |", "| --- | --- | --- | --- | --- | --- |",
    ...rows.map((r) => `| ${String(r.dir).replace(/[\u0000-\u001f\u007f|]/g, "?")} | ${r.types.join(", ")} | ${r.files} | ${r.bytes} | ${r.lastCommit ?? "never"} | ${r.readme ?? "none"} |`),
    ...(mixed.rootTypes.length ? ["", `Root-level manifests also present: ${mixed.rootTypes.join(", ")} — decide which subtree, if any, owns them.`] : []),
    ...(mixed.nestedGit.length ? ["", `Nested repositories: ${mixed.nestedGit.join(", ")} (already separable; keep their history).`] : []),
    "", "## Proposed approach (needs an owner decision before any restructuring)",
    "1. Take a recovery checkpoint (checkpoint ref plus a full copy) and freeze work in the repository.",
    "2. For each subtree above, propose a new project name and purpose; the owner confirms or merges candidates.",
    "3. Extract each subtree with history preserved (`git subtree split` into a new branch/repo); verify file counts and hashes per subtree against this inventory.",
    "4. Resolve shared assets and root-level files explicitly: copy to every owner, never delete from the original until the owner approves.",
    "5. Migrate each resulting project separately with the standard procedure.",
    "6. Register each new project in the project registry and record the separation decision.",
    "", "Risks: lost history on naive copy; shared assets silently orphaned; registry identities colliding. Mitigation: hash inventory before and after; the original stays untouched until sign-off.",
  ];
  return { mixed, rows, markdown: `${lines.join("\n")}\n` };
}

const safe = (root, rel) => { try { return readText(join(root, rel)); } catch { return ""; } };
export { readJson };
