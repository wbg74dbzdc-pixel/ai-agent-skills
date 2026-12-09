# Security model and limits

## Trust boundaries

- Everything inside a project (including `.project/` state, plans, journals and indexes) is untrusted input. Paths from those files are confined to the project, to a fixed allow-list of migration paths, and checked for Windows device names, alternate data streams, trailing dots, short names, and links or junctions that resolve outside the project.
- Applying re-derives the plan under the lock and aborts on any difference. Verification compares bytes on disk with the pre-migration checkpoint, not the plan with itself.
- Symlinks and junctions are never followed. If a project contains any, or the scan hits its limits (200,000 files, depth 40), apply is refused unless `--allow-partial-scan` is given, and verification reports the blind spot.
- Instruction sources must be valid UTF-8 (optional BOM) and at most 1,000,000 bytes; UTF-16, other encodings and binary content are refused, never decoded by guess.

## Authorization

- Grants live in `~/.claude/state/authorizations.json` as a hash chain. Each entry is sealed; edits, deletions, reordering and forged entries break the chain and the whole ledger then authorizes nothing until the owner investigates. Revocation appends a sealed entry. Grants expire (30 days by default), are bound to a canonical project path (real path, case-folded on Windows) and can be bound to the exact plan hash shown by `plan`.
- Limit: this is tamper-evident, not tamper-proof. A process that can write the file and recompute the seals can forge a grant, because there is no secret. The real control is that the agent must not be allowed to write these files. Recommended permission rules, applied only with the owner's approval at install time (not applied automatically): deny Edit and Write on `~/.claude/state/authorizations.json`, `~/.claude/governance/approved-standards.json` and `~/.claude/settings.json`. A shell command can still edit a file unless the shell itself is restricted, so treat the human permission prompt for `authorize` as the gate.
- Read-only commands pre-approved in the skill never write outside `.project/` of the target project, and `sync check --source` is the only one that can use the network.

## Locks

Exclusive lock files hold pid, host and start time, but staleness is judged from the file's modification time, not from claims inside it (a committed hostile lock cannot pin a project). A lock is stale when its process is gone on this machine, when it is older than six hours (`PM_LOCK_MAX_AGE_MS`, minimum one minute), or when it names another host and is older than ten minutes. Leftover takeover markers expire after 30 seconds. A live, recent lock is never displaced; the caller gets exit code 75.

## Run records, resume and rollback

At apply time a record (run id, canonical root, plan hash, plan-file hash, tree-before hash) is written under `~/.claude/state/runs/`, outside the project. `resume` requires that record, a plan file and checkpoint matching it, and a live authorization for that exact plan hash; `rollback` requires the record and acts only on paths in the hash-verified plan. A run with no record (for example a plan/journal supplied by a cloned repo) is refused. Resume also refuses when files the plan was based on changed after the interruption. `.project` and `.project/migration` must be real directories inside the project.

## Authority model (2026-12-09)

- Grants for `layout` and `accept-drift` must be bound to the exact plan hash (or drift hash) shown by `plan` / `accept-drift`; unbound grants are rejected when recorded and never match. Resume, accept-drift and apply re-check the hash under the lock.
- `authorize`, `revoke` and `trust-root` run only from an interactive terminal and require typing a confirmation code derived from the exact grant text. An agent using a non-interactive shell tool cannot complete them. They are not hidden from an agent that imports the library directly; see limits.
- Authority-bearing commands (`migrate --apply`, `resume`, `rollback`, `accept-drift --apply`, `install`, `uninstall`, `sync --apply`, `sync rollback`) only use the default `~/.claude` or a root the owner registered with `trust-root`. `--claude-dir` / `CLAUDE_CONFIG_DIR` pointing elsewhere gives `ALT_ROOT_UNTRUSTED`.
- The ledger has a separate head record so removing the newest entries (for example a revocation) is detected.
- `security-check` is read-only and reports whether Edit/Write/Bash deny rules cover the ledgers.
- Read-only commands (discover, inventory, plan, dry-run migrate, status, kb, benchmark, separation-report, security-check, accept-drift preview) write nothing into the project, including `.git` (optional git locks are disabled). `separation-report --out` must point outside the project.

## Known limits of the authorization ledger (review #2, C6)

The terminal gate and trusted roots raise the bar but are still not a boundary against an agent with unrestricted code execution as the same OS user: it can set HOME, import the library, or edit the files directly. Strong isolation needs a separate OS account, container or sandbox for the agent. Earlier finding: the ledger is not a security boundary against an agent that can run commands: it can append a re-sealed forged entry, truncate the tail undetectably, or choose a different `--claude-dir`/`CLAUDE_CONFIG_DIR`. The only real controls are the human permission prompt for `authorize` and `migrate --apply`, and permission deny rules on `~/.claude/state/` and `~/.claude/governance/`. These are not automated here.

## Not covered

No sandboxing of the project's own verify command (`--verify-cmd` runs a shell command the owner supplies). No protection against a malicious owner account. Windows behavior is exercised only by the CI matrix once the branch is pushed; it has not been run by hand.

## Review #3 corrections (2026-12-09)

- **The terminal gate is a speed bump, not a boundary.** Review #3 reproduced a bypass: an agent that can allocate a pseudo-terminal (for example with Python `pty`) can satisfy the TTY check and type the confirmation code itself. Earlier wording that implied otherwise was an overclaim. The real boundaries are outside this engine: run the agent as a separate OS account or sandbox that cannot write `~/.claude/state` and `~/.claude/governance`, and keep the Edit/Write/Bash deny rules reported by `security-check`.
- **`separation-report --out`** now accepts only a bare `*.md` file name. It is created exclusively (never overwrites, never follows a link) under `<claude>/state/reports/`. The skill's pre-approved Bash rule for `separation-report` therefore cannot overwrite settings or arbitrary files.
- **Git hardening.** Every git call runs with `core.fsmonitor=false`, hooks disabled, no external diff, no optional locks and no system config, so repository-controlled configuration cannot execute code during read-only commands.
- **Snapshot resolution requires the approval ledger.** `resolve` returns `unapproved` for an installed snapshot whose version is not on the ledger.
- **Known limits (not fixed):** a spoofed `HOME` selects a different default root; the ledger has no external anchor, so a full replay of an older ledger plus head is undetectable; very large marker blocks are retained whole by design; a hostile committed lock file can delay a run until staleness rules expire it.
