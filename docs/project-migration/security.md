# Security model (current)

- Project content is untrusted input. Paths are resolved against the project root; symlinks, `.git*` destinations and instruction-file destinations are refused. Git is invoked with hooks and fsmonitor disabled.
- Secret-like content in a source file blocks a plan; values are never echoed.
- Moves back up the original outside the repo before writing; `move-rollback` restores and proves exact bytes, and refuses (`ROLLBACK_DRIFT`) if the source changed afterwards.

## Trusted-session confirmation vs enforcement

`--confirm <planHash>` (also `sync install --confirm <commit>`, `install --confirm <planHash>`, `uninstall --confirm <id>`) binds the owner's go-ahead to the exact bytes shown. It prevents applying a stale or different plan. It does **not** stop a process that has an unrestricted shell: such a process can write the state files directly.

Real enforcement needs permission or deny rules for the state directories, a sandbox, or a separate OS account for unattended runs. `security-check` reports the configuration gaps (advisory only). Without isolation, `move-apply` refuses (`ISOLATION_NOT_VERIFIED`) unless `--accept-isolation-gap` is given, which is recorded in the run record. Sandbox probe in the build session: shell wrote everywhere, no deny rules, so the tool stayed advisory and dry-run there.

## Evidence limits

Retrieval evidence is simulated by independent model readers over the exact retained bytes; it is not an observation of production sessions, and the evidence file is only as trustworthy as the session that wrote it.

History of earlier reviews: review-2026-12-09.md, review-2-2026-12-09.md, review-3-2026-12-09.md (these describe the superseded authorization ledger).
