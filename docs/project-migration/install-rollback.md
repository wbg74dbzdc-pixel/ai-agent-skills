# Global installation and rollback (deferred; not authorized)

Do not run until the owner authorizes installation. Dry run: `pm.mjs install` (lists every operation; `settings.json` is never touched). Apply: `install --apply --confirm <planHash>`. Rollback: `uninstall --id <id> --confirm <id>` restores backups and skips files changed since install. `sync rollback --confirm <previous commit>` moves the standards pointer back. Concurrent installs are serialized by a lock (exit 75). Not exercised on a real Windows machine.
