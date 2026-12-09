// Read-only analysis helpers: separation recommendation for mixed projects and context-efficiency benchmark.
import { join } from "node:path";
import { detectMixed } from "./inventory.mjs";
import { git, readJson, readText, walk } from "./util.mjs";
import { search } from "./knowledge.mjs";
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

const tokens = (bytes) => Math.round(bytes / 4); // rough estimate (about 4 bytes per token); real counts need the model tokenizer or /context

export function benchmark(root, profile, { queries = [] } = {}) {
  const readSize = (rel) => { try { return Buffer.byteLength(readText(join(root, rel))); } catch { return 0; } };
  const legacy = walk(join(root, profile.legacyDir), { maxDepth: 2 });
  const legacySize = (prefix) => legacy.filter((f) => f.startsWith(prefix)).reduce((n, f) => n + readSize(`${profile.legacyDir}/${f}`), 0);
  const legacyBytes = legacy.reduce((n, f) => n + readSize(`${profile.legacyDir}/${f}`), 0);
  // What a session auto-loads: CLAUDE.md (plus AGENTS.md when imported); AGENTS.md alone when there is no CLAUDE.md.
  const loaded = (read) => { const c = read("CLAUDE.md"); const a = read("AGENTS.md"); return c ? c + (/@AGENTS\.md/.test(safe(root, "CLAUDE.md")) ? a : 0) : a; };
  const alwaysAfter = loaded(readSize);
  const alwaysBefore = legacySize("CLAUDE.md.") || legacySize("AGENTS.md.");
  const results = queries.map((q) => {
    const r = search(root, profile.indexFile, q, { limit: 3 });
    const retrieved = r.results.reduce((n, x) => n + x.bytes, 0);
    return { query: q, hits: r.results.length, bytesRetrieved: retrieved, bytesFullRead: legacyBytes, reductionVsFullRead: legacyBytes ? Math.round((1 - retrieved / legacyBytes) * 1000) / 10 : null };
  });
  return {
    method: "bytes of instruction/knowledge text a session would load; token figures are bytes/4 estimates, not model-tokenizer counts",
    alwaysLoaded: { beforeBytes: alwaysBefore, afterBytes: alwaysAfter, beforeTokensEst: tokens(alwaysBefore), afterTokensEst: tokens(alwaysAfter) },
    queries: results,
  };
}
const safe = (root, rel) => { try { return readText(join(root, rel)); } catch { return ""; } };
export { readJson };
