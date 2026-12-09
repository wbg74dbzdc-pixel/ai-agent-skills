# Continuity Hub integration

The Hub is git-first: agents add markdown under `docs/hub-notes/` with a `continuity_project_id`, and the Hub imports it. This skill therefore renders one note per project, `docs/hub-notes/<slug>-migration-status.md` with topic `migration status`, into `~/.claude/state/hub-outbox/`. With `--hub-repo <clone> --copy-to-hub` it copies the files into a clean local clone (no staging, commit or push; those need separate authorization).

- A project without a confirmed `continuity_project_id` gets no note; an id is never invented.
- An existing note's `continuity_note_id` is preserved on update.
- Machine-readable per-project state: `~/.claude/state/migrations/*.json` (one file per project, so concurrent runs never contend); `status` prints the portfolio.
- Local roots are not stored in the Hub; the machine-local map `~/.claude/state/project-roots.json` (`{"PROJECT-id": ["C:\\path"]}`) joins registry ids to folders.
- The note carries status, pin, verification result and project-relative report path only; no absolute paths or private project content.
