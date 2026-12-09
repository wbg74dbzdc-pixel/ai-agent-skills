---
name: project-migration
description: Safely migrate any project to the owner-approved standards revision and the file-first knowledge layout (dry-run, checkpoint, verify, rollback). Also inventories projects, checks standards drift, and searches migrated project knowledge. Use for migrate/upgrade/adopt-standards requests and stale or duplicate project instructions.
argument-hint: "[path | --roots a,b] [--apply]"
allowed-tools:
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" discover *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" inventory *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" plan *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" status *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" kb *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" sync check *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" benchmark *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" separation-report *)
---

# Project migration

Run everything through `node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" <command>` (zero dependencies; `--json` for machine output). Commands that change files (`migrate --apply`, `migrate-all`, `resume`, `rollback`, `authorize`, `install`, `sync install`) are deliberately not pre-approved: Claude Code's permission prompt is the owner's gate.

## Procedure

1. **Locate**: `discover --roots <dirs>` (or `inventory <path>`). Only `primary` projects are migrated; backups and worktrees are reported, never touched.
2. **Plan, always first**: `plan <path> [--target <approved version>]`. Report blockers and warnings to the owner in plain language. Blockers are refusals, not obstacles to route around.
3. **Authorize**: apply needs a recorded owner authorization per project (`authorize --scope layout --target <path> --by "<owner's words/date>"`). Record one only when the owner has explicitly authorized that project in this conversation or a cited record. Pin upgrades need a separate `pin:<version>` scope.
4. **Apply**: `migrate <path> --apply [--verify-cmd "<project test command>"]`. It checkpoints, journals every write, verifies, and writes `.project/migration/<id>/report.md`. Report the verification table, not a narrative.
5. **Recover**: interrupted → `resume <path>`; wrong or unwanted → `rollback <path>` (exact restore is verified by hash).
6. **Retrieve instead of reading**: `kb search <path> "<terms>"` then `kb get <path> <id>`; open whole documents only when the task needs them.
7. **Many projects**: `migrate-all --roots <dirs> --jobs N` (independent projects in parallel; projects sharing a repository run in sequence).

## Hard rules

- Never adopt a standards revision that is not in the approval ledger; draft governance (for example an unfinished v4.1) is refused by `sync check`. Layout migration never changes a project's governance pin.
- Never migrate a mixed project or one on the exclusion list; run `separation-report` and put the recommendation to the owner.
- Originals are never deleted: verbatim copies stay in `.project/legacy/`.
- Do not widen scope: no pushing, merging, publishing or access changes. The Hub integration only renders notes to a local outbox.

## Details (load only when needed)

[procedure](references/procedure.md) · [standards sync](references/standards-sync.md) · [recovery and rollback](references/recovery.md) · [Continuity Hub](references/hub-integration.md) · [layout profile](references/layout-profile.md) · [global install](references/install.md)
