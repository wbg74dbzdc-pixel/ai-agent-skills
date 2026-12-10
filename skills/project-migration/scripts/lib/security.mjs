// Read-only ADVISORY report: do the user's permission rules mention the files that matter?
// It reports configuration only. It can never establish isolation: a deny rule says nothing about what a shell, another
// tool or another account can write, and this check cannot observe the effective sandbox. So `isolationVerified` is
// always false, and applying a move always needs the owner's explicit isolation-gap acceptance (an exception, not a control).
// See docs/project-migration/security.md.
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
    return { name, configured: hit.length > 0, detail: hit.length ? `denied by ${hit.join(", ")}` : `no Edit/Write deny rule mentions ${frag}` };
  });
  const bash = denies.some((d) => /^Bash\(/.test(d));
  findings.push({ name: "shell access", configured: bash, detail: bash ? "a Bash deny rule exists (review that it covers these paths)" : "no Bash deny rule: a shell command can still write these files; only a restricted shell, sandbox or separate OS account prevents that" });
  return { claudeDir, advisory: true, isolationVerified: false, rulesConfigured: findings.every((f) => f.configured), findings };
}
