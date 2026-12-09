# Layout profile: file-first-v1

Engineering proposal, not governance. Defined in `profiles/file-first-v1.json`; names and budgets are data so finalized v4.1 conventions can replace them without code changes.

```
CLAUDE.md                      minimal: identity, pointer to knowledge, governance pin, safeguards (verbatim)
AGENTS.md                      when present, holds the same minimal block; CLAUDE.md then contains only @AGENTS.md
.project/knowledge/*.md        one file per original instruction section, with source/line provenance
.project/knowledge/index.json  searchable catalog (terms, titles, hashes)
.project/legacy/               verbatim originals (never loaded routinely)
.project/migration/            state, per-run journal, backups, tree digest, report
```
Existing `.claude/rules/*`, `CLAUDE.local.md` and non-instruction documents are left where they are; documents under `docs/`-style folders are indexed in place, not moved.
