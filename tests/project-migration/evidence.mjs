// Generates measured evidence from synthetic fixtures: node tests/project-migration/evidence.mjs > docs/project-migration/evidence/benchmark.json
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { performance } from "node:perf_hooks";
import { SKILL_DIR, claudeHome, gitInit, pm, put, tmp } from "./fixtures.mjs";
import { authorize } from "./helpers.mjs";
import { NAV_BLOCK } from "../../skills/project-migration/scripts/lib/install.mjs";

const bytes = (p) => statSync(p).size;
const sections = ["Overview", "Architecture", "Networking", "Persistence", "Rendering", "Audio", "Input handling", "Save format", "Modding API", "Localization", "Telemetry", "Packaging", "Testing", "Release process", "Troubleshooting"];
const big = `# Synthetic Large Project\n\n${sections.map((s) => `## ${s}\n${Array.from({ length: 30 }, (_, i) => `- ${s} rule ${i + 1}: the ${s.toLowerCase()} subsystem follows documented conventions and keeps state local to its module.`).join("\n")}\n`).join("\n")}\n## Safeguards\n- Never ship without the release checklist.\n- Do not delete saves without approval.\n- Production deploys require explicit approval.\n`;
function heavy() {
  // Worst case for minimization: one in three lines is a prohibition, so most content is retained as safeguards.
  const doc = `# Heavy Safeguard Project\n\n${sections.map((s) => `## ${s}\n${Array.from({ length: 30 }, (_, i) => (i % 3 === 0 ? `- Do not change ${s.toLowerCase()} behavior without approval (rule ${i + 1}).` : `- ${s} note ${i + 1}: keep module state local.`)).join("\n")}\n`).join("\n")}`;
  const r = tmp("heavy-"); put(r, "CLAUDE.md", doc); put(r, "src/a.js", "1\n"); gitInit(r);
  const h = claudeHome(); authorize(h, r);
  pm(["migrate", r, "--apply", "--json", "--claude-dir", h]);
  return pm(["benchmark", r, "--queries", "audio;persistence", "--json"]).json;
}
const root = tmp("bench-");
put(root, "CLAUDE.md", big);
for (let i = 0; i < 400; i++) put(root, `src/m${i % 20}/f${i}.js`, `export const v${i} = ${i};\n`);
for (let i = 0; i < 25; i++) put(root, `docs/topic-${i}.md`, `# Topic ${i}\n\nSynthetic reference page ${i}.\n`);
gitInit(root);
const home = claudeHome();
authorize(home, root);
const t = (fn) => { const s = performance.now(); const r = fn(); return [r, Math.round(performance.now() - s)]; };
const [, planMs] = t(() => pm(["plan", root, "--json", "--claude-dir", home]));
const [mig, migMs] = t(() => pm(["migrate", root, "--apply", "--json", "--claude-dir", home]));
const [, reMs] = t(() => pm(["migrate", root, "--apply", "--json", "--claude-dir", home]));
const queries = ["save format", "audio", "modding api", "release process", "persistence"];
const bench = pm(["benchmark", root, "--queries", queries.join(";"), "--json"]).json;
const perTask = queries.map((q) => {
  const s = pm(["kb", "search", root, ...q.split(" "), "--json"]);
  const top = s.json.results[0];
  const g = pm(["kb", "get", root, top.id]);
  return { task: q, toolCalls: 2, searchOutputBytes: Buffer.byteLength(s.out), sectionBytes: Buffer.byteLength(g.out), totalBytes: Buffer.byteLength(s.out) + Buffer.byteLength(g.out), baselineFullReadBytes: bytes(join(root, ".project/legacy", readdirSync(join(root, ".project/legacy"))[0])), baselineToolCalls: 1, topHit: top.id };
});
const skillMd = readFileSync(join(SKILL_DIR, "SKILL.md"), "utf8");
const desc = /^description:\s*(.+)$/m.exec(skillMd)[1];
const refs = readdirSync(join(SKILL_DIR, "references")).map((f) => [f, bytes(join(SKILL_DIR, "references", f))]);
const install = pm(["install", "--json", "--claude-dir", claudeHome()]);
const out = {
  generatedFrom: "synthetic fixture (15 instruction sections, 400 source files, 25 docs); token figures are bytes/4 estimates, not tokenizer counts",
  wallClockMs: { plan: planMs, migrateApply: migMs, rerunNoop: reMs },
  migrationFilesWritten: mig.json.changed,
  alwaysLoadedInstructions: bench.alwaysLoaded,
  perTaskRetrieval: perTask,
  perTaskSummary: { medianBytes: perTask.map((p) => p.totalBytes).sort((a, b) => a - b)[Math.floor(perTask.length / 2)], baselineBytes: perTask[0].baselineFullReadBytes },
  skillContextCost: { alwaysLoadedListingBytes: Buffer.byteLength(`project-migration: ${desc}`), invokedSkillMdBytes: Buffer.byteLength(skillMd), onDemandReferences: Object.fromEntries(refs) },
  globalClaudeMdBlockBytes: Buffer.byteLength(NAV_BLOCK),
  heavySafeguardVariant: heavy(),
};
console.log(JSON.stringify(out, null, 2));
