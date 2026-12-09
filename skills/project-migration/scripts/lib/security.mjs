// Read-only advisory check: do the user's permission rules deny agent edits to the files that matter?
// This reports configuration; it does not enforce anything. A shell command can still write a file unless the shell
// itself is restricted (separate OS account or sandbox). See docs/project-migration/security.md.
import { join } from "node:path";
import { readJson } from "./util.mjs";

const TARGETS = [
  ["approved-standards ledger", "governance/approved-standards"],
  ["move records and backups", "state/moves"],
  ["move evidence", "state/move-evidence"],
  ["settings.json", "settings.json"],
];

export function securityCheck(claudeDir) {
  const files = ["settings.json", "settings.local.json"].map((f) => readJson(join(claudeDir, f), null)).filter(Boolean);
  const denies = files.flatMap((f) => f?.permissions?.deny ?? []).map(String);
  const findings = TARGETS.map(([name, frag]) => {
    const hit = denies.filter((d) => /^(Edit|Write|MultiEdit)\(/.test(d) && d.replace(/\\/g, "/").includes(frag));
    return { name, ok: hit.length > 0, detail: hit.length ? `denied by ${hit.join(", ")}` : `no Edit/Write deny rule mentions ${frag}` };
  });
  const bash = denies.some((d) => /^Bash\(/.test(d));
  findings.push({ name: "shell access", ok: bash, detail: bash ? "a Bash deny rule exists (review that it covers these paths)" : "no Bash deny rule: a shell command can still write these files; only a restricted shell, sandbox or separate OS account prevents that" });
  return { claudeDir, ok: findings.every((f) => f.ok), findings };
}
