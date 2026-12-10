---
name: project-migration
description: Trim an always-loaded project instruction file safely by moving reference material or history into separate files, with byte-exact proof, rollback and retrieval evidence. Also inventories projects and checks standards pins. Advisory and dry-run by default.
argument-hint: "[path]"
allowed-tools:
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" discover *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" inventory *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" triage *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" move-plan *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" move-verify *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" status *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" sync check *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" resolve *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" separation-report *)
  - Bash(node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" security-check *)
---

# Project migration

Run everything through `node "${CLAUDE_SKILL_DIR}/scripts/pm.mjs" <command>` (zero dependencies; `--json` for machine output). Claude decides what belongs in always-loaded text; the engine proves nothing is lost and that the change can be undone. Nothing is written without `--apply`.

## Procedure

1. **Triage** (`triage <path>`): small files are left alone. Only files with large reference or history sections are candidates. Efficient projects are never restructured.
2. **Decide semantically**: read the largest sections. Move only history, reference or narrative. Standing rules, prohibitions and owner decisions stay in the file unless a one-line `stubs` entry keeps the rule visible. Text marked `<!-- pm:safeguard -->` never moves.
3. **Write a move map** (`move-plan --map map.json`; format in `references/procedure.md`) and review the plan: exact byte ranges, retained size, plan hash. A preview of the exact retained bytes is written outside the project.
4. **Collect retrieval evidence** from independent readers (see `references/procedure.md`): probes written by an agent that saw only the original moved text, answers from a reader that saw only the retained file and the file list, and a reviewer's list of standing instructions that would not be reliably reached. `move-evidence` scores it. Any miss or flagged rule fails the gate: keep that text in the file or strengthen the pointer.
5. **Apply** (`move-apply --apply --confirm <planHash>`): only after the owner has seen the plan and evidence passes. `security-check` is advisory and can never verify isolation, so apply additionally needs the owner's explicit `--accept-isolation-gap` for that run; without it, stay in dry-run mode.
6. **Undo**: `move-rollback` restores the original bytes and proves it.

## Hard rules

- Never overwrite or append to an existing file; never create or edit an instruction file as a destination.
- Never move marked, secret-containing or uncommitted source text; blockers are refusals, not obstacles.
- Escalate to the owner when the reviewer flags a rule, probes miss, or the change is consequential. Routine restructuring that passes the gates needs no per-project review.
- `--confirm` is trusted-session confirmation, not security enforcement. Real isolation is a restricted shell, sandbox or separate OS account (`docs/project-migration/security.md`).
- No pushing, merging, publishing, global install or access changes.

## Details

[procedure](references/procedure.md) · [recovery](references/recovery.md) · [standards sync](references/standards-sync.md) · [global install (deferred)](references/install.md) · [Continuity Hub](references/hub-integration.md)
