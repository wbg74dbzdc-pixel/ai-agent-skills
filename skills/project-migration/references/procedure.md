# Migration procedure

State machine per project (`.project/migration/state.json`): `checkpointing → applying → verifying → complete | verify-failed`, with `rolled-back` and interrupted (`applying` + `interrupted`) as recovery states.

1. **Checkpoint**: tree digest of every file outside `.git` and the migration folder (`tree-before.json`); byte copies of files that will be modified; in git projects a snapshot commit of the working tree including untracked files under `refs/pm/checkpoints/<id>` (built with a temporary index, so the user's staged state is untouched).
2. **Apply** in four journaled steps: `preserve-originals` (verbatim copies in `.project/legacy/`), `write-knowledge` (one file per instruction section), `write-index`, `write-instructions` (minimal CLAUDE.md/AGENTS.md). Each operation is journaled before and after it happens.
3. **Verify** (all must pass): outputs match plan; nothing outside the plan changed; every original line is present in migrated files; safeguards retained verbatim; pin unchanged (or authorized); index matches files and retrieval works; writes are project-relative; no secret-like content written; optional project command passes.
4. **Idempotence**: a managed project whose files are unchanged plans zero operations. Hand edits to managed files block re-migration (`managed-drift`) until reconciled and `accept-drift` is run.

Safeguard rule: any section whose heading matches the profile's safeguard pattern, and any line containing a prohibition or approval modal, is copied verbatim into the minimal instruction file. Bias is toward keeping too much, never too little.

Refusals (plan blockers): not a primary project, mixed project, exclusion list, interrupted/failed prior migration, secret-like content, path collision, unapproved target, unauthorized or incompatible pin upgrade, partially managed instruction set.
