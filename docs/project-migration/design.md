# project-migration: design record

Status: engineering draft on branch `feature/project-migration`; not merged, not installed on any real machine. Layout names are a proposal pending the finalized v4.1 standards.

## Goal

Permanent infrastructure that migrates any project to an owner-approved standards revision and a file-first knowledge layout, without a uniform destructive rewrite, and reports progress to Continuity Hub.

## Architecture

```
~/.claude/                      (Windows: %USERPROFILE%\.claude, or CLAUDE_CONFIG_DIR)
  CLAUDE.md                     existing text + one managed navigation block (~560 bytes)
  skills/project-migration/     SKILL.md (compact) + references/ + profiles/ + scripts/ (Node, zero dependencies)
  governance/
    approved-standards.json     owner approval ledger (only listed revisions can be installed or adopted)
    current.json                pointer to the active snapshot (+ previous, for rollback)
    <version>-<commit10>/       immutable snapshot of the approved published files + REVISION.json hashes
  state/                        authorizations.json, migrations/*.json, hub-outbox/, project-roots.json, pm-config.json
  backups/install-<id>/         pre-install copies + manifest
  settings.json                 never modified by this system
project/
  CLAUDE.md (+AGENTS.md)        minimal: pointer, pin, safeguards verbatim
  .project/knowledge/           modular files + index.json
  .project/legacy/              verbatim originals
  .project/migration/           state.json, per-run journal/backup/report
```

Pipeline: `discover/inventory` (read-only) -> `plan` (pure, lists blockers/warnings/operations) -> authorization check -> checkpoint -> journaled apply (4 steps) -> verify -> state + portfolio record + Hub note. Resume and rollback work from the journal alone.

## Decisions (see the ledger for status)

| ID | Decision | Why |
| --- | --- | --- |
| D-PM-01 | Node ESM, zero dependencies, scripts own all mechanics | Claude Code and Continuity Hub already require Node on the owner's machine; deterministic checks replace repeated model reasoning |
| D-PM-02 | Skill is self-contained in `skills/project-migration/`; install copies it | Matches the repo's skill convention; Windows symlinks need elevation |
| D-PM-03 | Layout migration and governance adoption are separate operations | A project's pin stays authoritative until separately authorized; migrating layout must not change policy |
| D-PM-04 | Approval ledger + manifest status gate every revision | Prevents silent adoption of unapproved or draft governance and detects a moved branch head |
| D-PM-05 | Only read-only commands are pre-approved in `allowed-tools` | Claude Code's permission prompt becomes the human gate for anything that writes |
| D-PM-06 | Originals are never deleted; verbatim copies stay in `.project/legacy/` | "No data silently lost"; deletion needs separate authorization |
| D-PM-07 | Safeguard extraction errs toward keeping too much | A lost safeguard is worse than a larger file |
| D-PM-08 | Shared AGENTS.md pattern: AGENTS.md holds the minimal block, CLAUDE.md is `@AGENTS.md` | Officially documented pattern; one copy for all agents |
| D-PM-09 | Hub integration renders compliant notes to a local outbox only | Hub is git-first and owns identity; pushing needs separate authorization |
| D-PM-10 | Hooks: none installed | No event-driven behavior is needed; skills and scripts cover every requirement (native capabilities first) |
| D-PM-11 | Subagents/agents: none shipped | Migration is sequential, deterministic and script-driven; an independent reviewer is used during development only |

## Reuse and compatibility findings

- **claude-code-efficiency skill**: its measure-first, smallest-change, script-over-model principles are applied; no duplicate skill was created. Its `/context` baselining is the way to turn this system's byte estimates into real token numbers.
- **ai-agent-standards-sync (account skill)**: it fetches `main/governance/VERSION.json` live every session. Two defects observed in this session: the fetch returned a cached 1.3.0 manifest while the repository was at 4.0.0, and it reads `main` rather than an approved pin, so it can load an unapproved revision. Proposed fix: prefer `~/.claude/governance/current.json` (the approved snapshot), fall back to the ledger's exact commit, and report any `main` drift instead of loading it. Presented as a skill proposal for the owner to save.
- **Central project hub (Continuity Hub)**: the hub stores neither project root paths nor a governance pin as structured data, so a machine-local roots map and per-project state files supply them; notes are delivered in the hub's documented `docs/hub-notes/` markdown contract. Details of the private hub repository are intentionally not reproduced here.
- **Claude Code docs checked (2026-12-09)**: user skills in `~/.claude/skills`, description listing budget 1,536 characters, `${CLAUDE_SKILL_DIR}`, `allowed-tools`; CLAUDE.md `@import` (max four hops, always eager), AGENTS.md read only when no CLAUDE.md exists, HTML comments stripped from context; settings arrays merge across scopes; user settings in `%USERPROFILE%\.claude\settings.json`.

## Limits stated plainly

- The authorization ledger records authorization; it cannot prove a human typed it. The permission prompt for write commands is the actual human gate, and it disappears if the owner runs Claude Code in a mode that auto-approves shell commands or allowlists the write commands.
- Safeguard extraction is pattern-based. It was tested on synthetic documents only; real projects need a dry run and owner review of the retained block.
- Byte counts are not token counts. Real token impact needs `/context` before and after.
- Native Claude Artifact content is not readable from the filesystem; migration maps repository snapshots only and lists Artifact updates as pending.
- Not exercised: a real Windows machine, real projects, Claude Code loading the migrated layout in a live session.

## Trust boundary (added after review)

Everything inside a project, including `.project/` state, plan, journal and index files, is untrusted input because a cloned repository can ship it. Paths are confined to the project and to an allow-list before any read, write or delete; migration ids are validated; applying re-derives the plan under the lock. See [review-2026-12-09.md](review-2026-12-09.md) for findings and open items.
