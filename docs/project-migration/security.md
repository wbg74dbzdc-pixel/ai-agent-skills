# Security model (current)

- Project content is untrusted input. Paths are resolved against the project root; symlinks, `.git*` destinations and instruction-file destinations are refused. Git is invoked with hooks and fsmonitor disabled.
- Secret-like content in a source file blocks a plan; values are never echoed.
- Moves back up the original outside the repo before writing; `move-rollback` restores and proves exact bytes, and refuses (`ROLLBACK_DRIFT`) if the source changed afterwards.

## Trusted-session confirmation vs enforcement

`--confirm <planHash>` (also `sync install --confirm <commit>`, `install --confirm <planHash>`, `uninstall --confirm <id>`) binds the owner's go-ahead to the exact bytes shown. It prevents applying a stale or different plan. It does **not** stop a process that has an unrestricted shell: such a process can write the state files directly.

Real enforcement needs a restricted shell, a sandbox or a separate OS account; permission or deny rules help but do not establish isolation, because they say nothing about what a shell, another tool or another account can write.

`security-check` is **advisory only**. It reports which rules mention the state files, always reports `isolationVerified: false` and exits 2, whatever the settings contain. This was corrected after Windows qualification finding D1: an earlier version treated the presence of deny rules as verified isolation and let apply run without the gap acceptance.

`move-apply --apply` therefore fails closed with `ISOLATION_NOT_VERIFIED` unless the owner has knowingly passed `--accept-isolation-gap`. That flag is a separately authorized exception, not a security mechanism: it is recorded in the run record (`isolation: { verified: false, acceptedGap: true, rulesConfigured }`), and the library refuses any other isolation argument. Use it only when the owner has said so for that run. Sandbox probe in the build session: shell wrote everywhere, no deny rules.

## Evidence limits

Retrieval evidence is simulated by independent model readers over the exact retained bytes; it is not an observation of production sessions, and the evidence file is only as trustworthy as the session that wrote it.

History of earlier reviews: review-2026-12-09.md, review-2-2026-12-09.md, review-3-2026-12-09.md (these describe the superseded authorization ledger).
