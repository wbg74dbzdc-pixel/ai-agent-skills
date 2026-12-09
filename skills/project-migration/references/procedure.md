# Procedure details

**Move map** (JSON): `{"version":1,"source":"CLAUDE.md","moves":[{"heading":"## Status log","occurrence":1,"to":"docs/status-log.md","pointer":"<one line: what it is>","when":"<one line: when to open it>","stubs":["<standing rule that must stay visible>"]}]}`. Headings match exactly, outside code fences; a section runs to the next heading of the same or higher level. Destinations must be new `.md` files that are not instruction files.

**What the engine proves:** each moved slice equals the original bytes at the recorded range; retained and destination files equal the planned bytes; ordering has no overlap; retained plus destinations reassemble to the exact original; nothing else in the project changed; rollback restores exact bytes.

**What it does not prove:** that a moved rule will be noticed when it applies. That is behavioural and is checked with evidence:

1. *Probe writer*: sees only the original moved text; writes at least two realistic owner tasks per moved section where the content applies, plus unrelated tasks.
2. *Reader*: sees only `state/move-preview/<hash>/retained/...` and the file list; names the files it would open per task.
3. *Reviewer*: sees original, retained and destination; lists standing instructions not reliably reachable.
4. `move-evidence --file evidence.json` scores deterministically: every applicable probe must open the destination, a non-applicable probe must exist, the readers must have seen the exact retained bytes, and the reviewer's unreachable list must be empty.

The evidence is simulated retrieval by independent model readers, not observation of production sessions.
