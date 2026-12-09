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

Exclusive lock files hold pid, host and start time. A lock is stale when its process is gone on this machine, or when it is older than six hours (`PM_LOCK_MAX_AGE_MS`), which covers reused pids and locks left by other machines on synced folders. Leftover takeover markers expire after 30 seconds. A live, recent lock is never displaced; the caller gets exit code 75.

## Not covered

No sandboxing of the project's own verify command (`--verify-cmd` runs a shell command the owner supplies). No protection against a malicious owner account. Windows behavior is exercised only by the CI matrix once the branch is pushed; it has not been run by hand.
