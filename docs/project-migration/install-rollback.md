# Global installation and rollback

Preconditions: Node 20+ on the machine (Claude Code environments already have it); a reviewed copy of this skill; the owner's authorization for `global-install`.

1. Dry run (no writes): `node skills/project-migration/scripts/pm.mjs install` (uses `%USERPROFILE%\.claude` or `CLAUDE_CONFIG_DIR`; pass `--claude-dir` to test elsewhere). It lists every file operation; `settings.json` is never in the list.
2. Record the authorization: `authorize --scope global-install --by "<owner instruction and date>"`.
3. Apply: `install --apply`. Output includes a rollback id. Backups: `backups/install-<id>/`.
4. Verify: start Claude Code, run `/reload-skills` if needed, confirm `/project-migration` is listed, run `sync check` against the approved source, then `plan` on a throwaway project.
5. Install a standards snapshot (separate, also authorized): `sync install --source <repo> --ref <approved commit> --apply`.

Rollback: `uninstall [--id <rollback id>]` restores backed-up files, removes files it created, and skips (and reports) any file changed since install. `sync rollback` moves the active standards pointer back without deleting snapshots. Remove authorizations with `revoke <id>`.

Concurrent installs are serialized by `.pm-install.lock`; the second gets exit 75. Not yet exercised on a real Windows machine.
