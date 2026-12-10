# Standards synchronization

`sync check --source <dir|url> [--ref <sha>] [--version V]` validates a revision without installing it:
manifest present and semantic version; published files exist; constitution present; manifest `status` is not draft; the version is in the owner's approval ledger (`~/.claude/governance/approved-standards.json`); and, when the ledger records a commit, the source commit equals it. A silently edited branch head therefore fails; the exact approved commit still passes.

`sync install --apply` (needs `--confirm <commit>` (trusted-session confirmation)) copies the revision's published files from the git object store (not the working tree) into `~/.claude/governance/<version>-<commit10>/` with a `REVISION.json` hash manifest, then atomically moves `current.json`. Snapshots are immutable; `sync rollback` moves the pointer back and deletes nothing.


Compatibility requirements the v4.1 manifest should satisfy are in `docs/project-migration/v4.1-compatibility.md`.
