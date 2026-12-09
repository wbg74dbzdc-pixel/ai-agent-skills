# Decision and question ledger (project-migration)

Stable IDs; original wording preserved; status: open / proposed / approved / delegated / superseded.

## Decisions

| ID | Decision | Status | Source |
| --- | --- | --- | --- |
| D-PM-01..11 | Engineering decisions in [design.md](design.md) | delegated (routine engineering, lead owns) | assignment 2026-12-09 |
| D-PM-12 | Public repo contains only synthetic fixtures and no private project names or paths | approved | assignment section 8 |
| D-PM-13 | v4.0.0 is the only approved revision; v4.1 is draft and is not activated | approved | assignment section 2 and 8 |
| D-PM-14 | Projects that mix several unrelated products are excluded from standard migration; they use a separate recovery and separation process | approved | assignment section 6 |

## Questions for the owner (batched, with recommendations)

| ID | Question | Recommendation | Unlocks | Status |
| --- | --- | --- | --- | --- |
| Q-PM-01 | May the tool run read-only `discover`/`plan` against the owner's real project folders on your computer (grant folder access)? | Yes, read-only, the folders that hold your projects | A real portfolio baseline and dry-run reports | open |
| Q-PM-02 | May I push `feature/project-migration` to the public standards repo and open a pull request (no merge)? | Yes | GPT review of v4.1 compatibility; CI on a clean runner | open |
| Q-PM-03 | Approve global installation on the owner's Windows machine after the owner has read the dry-run output? | Yes after the dry run | The skill available in every session | open |
| Q-PM-04 | AGENTS.md pattern: rewrite AGENTS.md to the minimal block and make CLAUDE.md import it, or leave AGENTS.md untouched and only migrate CLAUDE.md? | Rewrite (one copy for every agent; originals preserved) | Final duplicate-instruction behavior | open |
| Q-PM-05 | Confirm the seed ledger entry for v4.0.0 (commit 298a406f) as your approval, and that only you add ledger entries | Confirm | Installing the approved snapshot | open |
| Q-PM-06 (superseded by hybrid plan: no lexicon heuristic) | Keep the conservative (keep-whole-unit, lexicon-driven) safeguard heuristic until v4.1 defines a marker? | Yes | Nothing blocks; avoids silent loss | open |
| Q-PM-07 | Save the proposed update to the ai-agent-standards-sync skill (prefer the approved local snapshot over reading `main`)? | Yes | Removes the stale/unapproved-revision risk in that skill | open |

## Hybrid plan (2026-12-09)

| ID | Decision | Status |
| --- | --- | --- |
| D-PM-15 | Hybrid: keep deterministic infrastructure; Claude owns what stays always-loaded; byte-exact move engine plus behavioural retrieval evidence | approved |
| D-PM-16 | Triage; efficient projects are left alone; a project whose history log embeds standing rules needs separate curation first | approved |
| D-PM-17 | No global install, merge or live migration until separately authorized | approved |
