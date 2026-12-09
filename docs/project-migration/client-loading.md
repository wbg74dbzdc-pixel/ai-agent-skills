# How instruction files load (verified against vendor documentation)

Checked 2026-12-09 against Claude Code's memory documentation (https://code.claude.com/docs/en/memory). Behavior is version dependent; re-check before changing the layout.

| Project contains | Claude Code reads |
| --- | --- |
| `AGENTS.md` only | `AGENTS.md` (Claude Code 2.1.277 or later; some sessions cannot read it) |
| `AGENTS.md` and a `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` in the working directory or above | the `CLAUDE.md` files only; `AGENTS.md` is ignored |
| `CLAUDE.md` that imports `AGENTS.md` (`@AGENTS.md`) | `CLAUDE.md` with `AGENTS.md` included through the import |

Other facts that shaped the design: imports are expanded alongside the importing file and do not reduce context cost (so no eager imports of knowledge files); import depth is capped at four hops; `CLAUDE.local.md` counts as a `CLAUDE.md` for the check above, so adding one to an AGENTS.md-only project hides `AGENTS.md` from Claude Code; Anthropic suggests under 200 lines per file.

Consequences implemented:

- Projects that had `AGENTS.md`: the single minimal block (safeguards verbatim, pin, pointer to the knowledge index) goes in `AGENTS.md`; `CLAUDE.md` is only `@AGENTS.md`. Claude Code and other tools therefore read the same text once. This is the pattern the vendor documents for sharing one file.
- The pointer text is client-neutral: it names the index file and says to open only matching files, so tools without the skill can still retrieve. `kb search` and `kb get` are mentioned only as a Claude Code option.
- `CLAUDE.local.md` is never migrated (it is personal and untracked).

Not verified: how other providers' tools load `AGENTS.md` (nesting, precedence, size limits). Their behavior was not tested here; the minimal block is plain Markdown with no tool-specific syntax apart from the single `@AGENTS.md` import in `CLAUDE.md`, which other tools treat as text.
