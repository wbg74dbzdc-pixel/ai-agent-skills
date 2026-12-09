// Read-only check: do the user's permission rules deny agent edits to the files that carry authority?
// This is a report, not a guarantee: a shell command can still write a file unless the shell itself is restricted.
import { join } from "node:path";
import { readJson } from "./util.mjs";

const TARGETS = [
  ["authorization ledger", "state/authorizations"],
  ["approved-standards ledger", "governance/approved-standards"],
  ["trusted authority roots", "state/trusted-roots"],
  ["settings.json", "settings.json"],
];

export function securityCheck(claudeDir) {
  const files = ["settings.json", "settings.local.json"].map((f) => readJson(join(claudeDir, f), null)).filter(Boolean);
  const denies = files.flatMap((f) => f?.permissions?.deny ?? []).map(String);
  const findings = TARGETS.map(([name, frag]) => {
    const hit = denies.filter((d) => /^(Edit|Write|MultiEdit)\(/.test(d) && d.replace(/\\/g, "/").includes(frag));
    return { name, ok: hit.length > 0, detail: hit.length ? `denied by ${hit.join(", ")}` : `no Edit/Write deny rule mentions ${frag}` };
  });
  const bash = denies.some((d) => /^Bash\(.*(authorizations|approved-standards|trusted-roots)/.test(d));
  findings.push({ name: "shell access to the same files", ok: bash, detail: bash ? "a Bash deny rule mentions them" : "no Bash deny rule: a shell command can still write them (only the interactive-terminal gate on authorize stops grants; strong isolation needs a separate OS account or sandbox)" });
  return { claudeDir, ok: findings.every((f) => f.ok), findings };
}
