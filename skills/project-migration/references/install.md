# Global installation (deferred; not authorized)

`install` is a dry run unless `--apply --confirm <planHash>` (the hash printed by the dry run). It copies this skill to `<claude dir>/skills/project-migration/`, seeds `governance/approved-standards.json` if absent, and adds one navigation block to `CLAUDE.md`. `settings.json` is never touched. `uninstall --id <id> --confirm <id>` restores backups and skips files changed since install. Not yet exercised on a real Windows machine; do not run until the owner authorizes installation.
