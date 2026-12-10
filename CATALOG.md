# Skill Catalog

## claude-code-efficiency

- **Path:** `skills/claude-code-efficiency/SKILL.md`
- **Use when:** The user asks to reduce Claude Code usage/context, inspect Claude Code skills or instructions, or automate recurring work.
- **Do not use for:** Routine coding tasks unrelated to Claude Code usage or configuration.
- **Method:** Measure first, fix the largest observed source of waste, and verify correctness and any usage change; use scripts for repeatable mechanics and delegate sparingly.
- **Status:** Stable initial release.

## ai-council

- **Path:** `skills/ai-council/SKILL.md`
- **Use when:** The user explicitly requests a council, pressure test, stress test, or war room; or a costly, uncertain, high-impact, or hard-to-reverse decision merits independent review.
- **Do not use for:** Routine implementation, simple facts, low-stakes reversible choices, or emergencies where deliberation would delay containment.
- **Modes:** Quick, Standard, Deep, and Sequential Fallback.
- **Compatibility:** Works with one model sequentially; gains genuine independence only when the host can isolate multiple agents or model sessions.
- **Status:** Stable initial release.


## project-migration

- **Path:** `skills/project-migration/SKILL.md`
- **Use when:** Migrating or upgrading a project to the owner-approved standards revision and file-first knowledge layout; inventorying projects; checking standards drift; searching migrated project knowledge.
- **Do not use for:** Adopting unapproved or draft governance, migrating backups, worktrees or mixed projects, or changing a project's governance pin without a recorded per-project authorization.
- **Method:** Dry-run plan, recorded authorization, checkpoint, journaled apply, verification report, resume and exact rollback; Node scripts with no dependencies.
- **Status:** Draft on `feature/project-migration`; see [design record](docs/project-migration/design.md).
