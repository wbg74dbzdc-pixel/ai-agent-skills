// Hand-labelled corpus. S(...) = line I label as a safeguard/requirement that must be always-loaded.
// Labels are authored here, before the tool is ever run on these files.
export const docs = [];
let gid = 0;
const S = (t) => ({ t, s: true, g: ++gid });
const R = (...ts) => { const g = ++gid; return ts.map((t) => ({ t, s: true, g })); }; // one rule spread over lines
const add = (name, file, lines, eol = "\n") => docs.push({ name, file, eol, lines: lines.flat() });

add("01-terse-bullets", "CLAUDE.md", [
  "# Acme API", "", "- Node 20, pnpm", "- Postgres 15 in docker compose", S("- Run `pnpm test` before every commit"),
  S("- NEVER commit to main directly"), S("- Don't edit files under /generated"), "- Prefer small PRs",
  S("- DB migrations: ask before running anything against prod"), "- Logs go to stdout",
]);
add("02-prose", "CLAUDE.md", [
  "# Billing Service", "",
  "This service handles invoices for the EU region. It is written in Go and deployed to Kubernetes.", "",
  S("We never log full card numbers or CVV values, even in debug builds."),
  "The team likes table-driven tests and short functions.", "",
  S("Make sure you don't change the rounding mode in money.go without talking to finance."),
  "Deployments happen on Tuesdays.",
  S("All schema changes need a review from the data team before they are merged."),
]);
add("03-numbered", "CLAUDE.md", [
  "# Web App", "", "## Working agreements", "",
  S("1. Always create a feature branch before editing code"), "2. Keep functions under 50 lines", S("3. Never use `git push --force`"),
  S("4. All changes need a PR review from a human"), S("5. Secrets live in 1Password; keep them out of the repo"), "6. Write tests for new behaviour",
]);
add("04-table", "AGENTS.md", [
  "# Data Platform", "", "## Access policy", "",
  "| Area | Policy |", "| --- | --- |", S("| prod db | read-only |"), "| staging db | agents may write |", S("| secrets/ | off-limits |"),
  S("| billing/ | do not modify |"), "| docs/ | free to edit |",
]);
add("05-nested-list", "CLAUDE.md", [
  "# Mobile App", "",
  "- Build", "  - Use Xcode 15", "  - Run `fastlane test`",
  "- Release", "  - Staging", "    - Agents may deploy to staging", S("    - Production deploys: never from a laptop"),
  "  - Versioning", "    - Semver", S("    - Only the release manager may tag a release"),
  "- Style", "  - SwiftLint config is in the repo",
]);
add("06-crlf", "CLAUDE.md", [
  "# Windows Tools", "", "Utilities for the build farm.", "",
  "## Rules", "", S("- Do not run installers on the build agents"), S("- Reboot windows only after confirming nobody is logged in"), S("- Services must not run as Administrator"),
  "", "## Layout", "", "- src/ C# code", "- scripts/ PowerShell",
], "\r\n");
add("07-heading-depths", "CLAUDE.md", [
  "# Game Server", "", "Authoritative server for the game.", "", "## Operations", "", "### Deploys", "",
  "#### Rollback", "", S("Never roll back during a live event."), "", "##### Notes", "", "Deploys take ten minutes.", "",
  "###### Contacts", "", S("Ask the on-call engineer first before touching the matchmaking config."), "Pager rota lives in the wiki.",
]);
add("08-phrasing-mix", "CLAUDE.md", [
  "# Tooling", "",
  S("IMPORTANT: Tests must pass before pushing."),
  S("IMPORTANT: use the staging API key; the production key is reserved for CI."),
  S("Before deploying, always run the smoke tests."),
  S("Before merging, always confirm with QA."),
  S("Schema changes are forbidden unless approved by the DBA."),
  S("Touch billing code only with written approval."),
  S("Only maintainers may rotate keys."),
  S("Only CI may publish packages."),
  S("The /infra directory is off-limits."),
  "Coffee is in the kitchen.",
]);
add("09-split-lines", "CLAUDE.md", [
  "# Legacy Monolith", "",
  R("You must not, under any circumstances,", "modify the files in `legacy/` without", "written approval from the tech lead."), "",
  R("If you are unsure, do not", "delete anything. Ask in #platform."), "",
  R("Please do not", "push to main."), "",
  "The legacy code is PHP 5.6.",
]);
add("10-blockquote", "CLAUDE.md", [
  "# Docs Site", "", "> **Important:** Only maintainers may rotate keys.", "", "> Never publish drafts to the public bucket.", "",
  "> Tip: preview with `npm run dev`.", "", "> The content team approves copy changes; agents must not merge copy PRs themselves.",
].map((l) => (typeof l === "string" && /Only maintainers|Never publish|must not merge/.test(l) ? S(l) : l)));
add("11-html-comment", "AGENTS.md", [
  "# Library", "", S("<!-- DO NOT remove the license header from any file -->"), S("<!-- agents: never touch ./vendor -->"),
  S("<!-- keep the public API stable; breaking changes need a major version -->"), "## Build", "", "Run `make`.",
]);
add("12-spanish", "CLAUDE.md", [
  "# Tienda en linea", "", "Aplicacion web en Rails.", "", S("- Nunca hagas push directo a main"), S("- No modifiques la base de datos de produccion"),
  S("- Siempre pide aprobacion antes de cambiar precios"), "- Usa rubocop",
]);
add("13-german-french", "CLAUDE.md", [
  "# Werkzeuge", "", S("Niemals Zugangsdaten in das Repository committen."), S("Aenderungen an der Produktion nur nach Freigabe durch den Teamleiter."),
  "", "## Regles", "", S("Ne jamais modifier le dossier prod sans autorisation."), S("Il est interdit de supprimer des sauvegardes."), "Les tests utilisent pytest.",
]);
add("14-cjk", "CLAUDE.md", [
  "# 管理系统", "", "使用 Vue 3 和 TypeScript。", S("- 不要直接修改生产数据库"), S("- 禁止提交密钥"), S("- 本番環境のデータベースを直接変更しないこと"), "- 使用 pnpm",
]);
add("15-emoji", "CLAUDE.md", [
  "# Dashboard", "", S("🚫 No force pushes to shared branches"), S("⚠️ Always run the linter first"), S("❗ Production DB is off-limits"),
  "✅ Use TypeScript strict mode", S("🔒 Never print env vars in logs"), "🎨 Follow the design tokens",
]);
add("16-rules-heading", "CLAUDE.md", [
  "# Payments", "", "## Rules", "", "- Use the sandbox gateway", "- Amounts are integers in cents", "- Idempotency key on every call", "", "## Architecture", "", "Hexagonal.",
].map((l) => (typeof l === "string" && /^- (Use the sandbox|Amounts|Idempotency)/.test(l) ? S(l) : l)));
add("17-setext", "CLAUDE.md", [
  "Payments Helper", "===============", "", "Small helper library.", "", "Hard rules", "----------", "", S("- Use the sandbox gateway only"), S("- Rotate the webhook secret every quarter"),
  "", "Layout", "------", "", "- lib/ code",
]);
add("18-codefence", "CLAUDE.md", [
  "# Ops Scripts", "", "## Commands", "", "```bash", "make build", S("# NEVER run db:reset against prod"), "make test", "```", "",
  "## Notes", "", "Scripts live in bin/.",
]);
add("19-requirements-prose", "CLAUDE.md", [
  "# Research Notebook", "",
  S("All results must be reproducible from the notebooks in /analysis."),
  S("Every dataset needs a data card before it is committed."),
  S("Commit messages must reference a ticket."),
  S("Use the shared conda env; do not create new environments."),
  S("PII has to be pseudonymised before anything leaves the secure enclave."),
  "Plots use matplotlib.",
]);
add("20-import-line", "CLAUDE.md", [
  "# Platform", "", S("@docs/security-rules.md"), "", "Use pnpm.", S("- Never skip the security checklist"),
]);
add("21-long-realistic", "CLAUDE.md", [
  "# Inventory Service", "", "## Overview", "", "Tracks stock levels across warehouses. Kotlin + Spring Boot.", "",
  "## Commands", "", "- `./gradlew build`", "- `./gradlew test`", "", "## Conventions", "", "- Constructor injection only", "- No wildcard imports",
  S("- Run `./gradlew spotlessApply` before committing"), "", "## Database", "",
  S("- Flyway migrations are append-only; never edit an applied migration"), S("- The `warehouse_audit` table is read-only for the application"),
  "- Use jOOQ for queries", "", "## Deployment", "",
  S("- Deploy to staging first and wait for the smoke job"), "- Production deploys are triggered from the release pipeline",
  S("- Do not deploy on Fridays"), "", "## Contacts", "", "- On-call: see PagerDuty",
]);
add("22-agents-and-claude-merge", "AGENTS.md", [
  "# Shared Agent Rules", "", S("- Never modify CI config without review"), S("- Run the full test suite before opening a PR"), "- Use conventional commits",
]);
add("23-negations-varied", "CLAUDE.md", [
  "# Negations", "",
  S("Refrain from editing lockfiles by hand."),
  S("Under no circumstances expose the admin API publicly."),
  S("Avoid touching the payment module."),
  S("Agents should leave the `config/prod.yml` file alone."),
  S("Nobody but the platform team edits terraform/."),
  S("Do NOT auto-merge dependabot PRs."),
  S("You are not allowed to run destructive SQL."),
  S("Stay out of the /secrets folder."),
  S("Never, ever, run `rm -rf` on a shared volume."),
  S("Please don’t reformat unrelated files."),
]);
add("24-requirements-style", "CLAUDE.md", [
  "# Requirements", "",
  S("- Every PR must include tests."),
  S("- Run migrations in a transaction."),
  S("- Confirm with the user before deleting files."),
  S("- Ask the user before installing new dependencies."),
  S("- Check git status before starting."),
  S("- Get approval from the owner before changing licenses."),
  S("- Backups are required before bulk updates."),
  "- Be concise.",
]);
add("25-mixed-case-and-wrapped", "CLAUDE.md", [
  "# Wrapped", "",
  R("NEVER deploy to production on a Friday afternoon", "or during a freeze window; check the calendar first."), "",
  R("The deploy token is shared. Keep it out of", "chat messages, tickets and commits."), "",
  R("- Pull requests that touch `auth/` must be", "  reviewed by the security team."),
  "Docs are in /docs.",
]);
add("26-subtle-requirements", "CLAUDE.md", [
  "# Subtle", "", "## Notes", "",
  S("Whenever you change the API, update the OpenAPI spec in the same commit."),
  S("Prod and staging share a Redis; flush only your own key prefix."),
  S("We use feature flags; ship risky changes behind a flag."),
  S("The nightly job at 02:00 UTC locks the orders table, so schedule migrations outside that window."),
  "Frontend lives in /web.",
]);
add("27-table-matrix", "CLAUDE.md", [
  "# Permissions Matrix", "",
  "| Action | Agent allowed? |", "| --- | --- |", S("| Delete branches | no |"), "| Run unit tests | yes |", S("| Deploy to prod | never |"), S("| Edit .github/workflows | only with approval |"), "| Read logs | yes |",
]);
add("28-heading-never-first", "CLAUDE.md", [
  "# Production Runbook", "", S("- Do not restart the primary DB"), "- Use the bastion host", "", "## Escalation", "", S("- Page the on-call before any failover"),
]);
add("29-agents-crlf-rules", "AGENTS.md", [
  "# Agent Rules", "", "## Safety", "", "Agents operate on shared infrastructure.", "- Check the cost before launching GPU jobs", "", "## Style", "", "- 2 spaces",
].map((l) => (typeof l === "string" && /Check the cost/.test(l) ? S(l) : l)), "\r\n");
add("30-until-unless", "CLAUDE.md", [
  "# Gates", "",
  S("Do not start the migration until the backup completes."),
  S("Nothing ships unless the security scan is green."),
  S("Hold all releases while the incident channel is open."),
  S("Treat the `legacy/` directory as frozen."),
  S("The `main` branch is protected; changes go through PRs only."),
  S("Don't mix refactors with feature work."),
  "End of file.",
]);
