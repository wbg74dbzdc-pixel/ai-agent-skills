# Recovery

- **Interrupted** (crash, power loss, injected failure): the journal lists every operation as `begin` and `done`. `resume <path>` re-verifies completed operations against their recorded hashes, redoes any half-done operation, and continues. If a completed file was changed meanwhile it refuses (`RESUME_DRIFT`).
- **Rollback** works from the journal and backups, in any state except already rolled back: modified files are restored from verified backups, created files are removed if still byte-identical to what was written, files someone edited afterwards are quarantined or kept and reported, and the result is compared with `tree-before.json`. `exactRestore: true` means every file outside the migration folder is byte-identical to before.
- **Git**: `refs/pm/checkpoints/<id>` holds a snapshot commit of the whole working tree, including uncommitted and untracked files. Remove it with `git update-ref -d` only after the owner accepts the migration.
- **Locks**: `.project/migration/.lock` is released on exit; a lock whose process no longer exists is taken over atomically; a live holder is never displaced (exit 75).
