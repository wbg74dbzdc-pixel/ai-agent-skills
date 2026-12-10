# Hybrid simplification plan (PROPOSAL, 2026-12-09)

Status: owner approved the hybrid direction; this plan awaits owner sign-off before any implementation. Recovery point: branch `recovery/project-migration-pre-hybrid-81170d5` (commit `81170d5`, 86 tests).

## Principle
Losslessness is deterministic; relevance is semantic. The engine proves nothing is lost. Claude decides what belongs in always-loaded text. A wrong relevance call is reversible and visible; a lost line is not, so the engine makes loss impossible.

## Keep (deterministic infrastructure)
Inventory/discovery; pure plan with plan hash; checkpoint, journaled apply, rollback, run records outside the repo; drift detection; read-only command guarantees and git hardening; standards sync with exact-commit pins and the approval ledger as an integrity check; `pm:safeguard` markers (now only "this must stay in the always-loaded file"); v4.1 compatibility layer (manifest keys, obligation-id validation, `resolve`); `security-check` as a doctor command; the corresponding tests.

## Remove
Safeguard lexicon and rule-like heading logic; the unit extractor as a retention decision; the second keyword detector and `extractor-gap` machinery; authorization hash chain, head record, trusted-root registry, terminal confirmation code and revoke ceremony; benchmark claims of token savings.

## Simplify
- **Confirmation:** one plan-hash-bound confirmation recorded in the run record. Honestly labelled "trusted-session confirmation", not security.
- **Verification:** deterministic conservation check plus an independent reviewer (below).
- **Layout:** no required structure. A move map names only what moves; existing layouts are untouched.

## New (minimum)
1. **Move map** written by Claude: list of {source file, heading section, destination file, one-line pointer}.
2. **`apply`** moves sections byte-exactly, leaves a pointer line, preserves originals in the backup, journals for rollback.
3. **Conservation verifier:** every original line appears in the retained or moved text (multiset equality), moved files hash equal their original slices, each moved section has a resolving pointer, no section carrying a `pm:safeguard` marker moved.
4. **Independent review:** a fresh reviewer is given only the original and the result (not the rationale) and lists any standing instruction that is no longer in always-loaded text or whose pointer is unclear. Output stored as evidence.
5. **Escalation (owner is asked only when):** the reviewer flags anything; a moved section opens with an imperative standing instruction; secrets, unreadable encodings or files outside the instruction/docs set are involved; a consequential action (merge, publish, delete, access grant) is needed. Routine restructuring needs no owner review.

## Isolation actually needed
Threat model: an owner on their own machine using an agent that can be over-eager or can be steered by text inside a project. Not a hostile local user.
- Agent cannot write outside the project and its approved state/backup locations (Claude Code permission rules or sandbox).
- Deny agent Edit/Write on `~/.claude/state`, `~/.claude/governance`, settings; ask before shell commands outside an allowlist (`security-check` verifies).
- Push, merge, publish, delete and install stay behind permission prompts.
- The authoritative approval of standards is the owner-merged change in the standards repo; the local ledger is a cache.
- A separate OS account is **not** required for routine, attended migrations. It is recommended only for unattended runs with unrestricted shell.

## Expected benefits
- Real always-loaded reduction where a project keeps a dated status log in its entry file (dry run on one real file: about 77% of 37 KB was such a log; the old keyword classifier kept it because narrative prose contained words like "never").
- No benefit from restructuring entry files that are already small and link to docs; do not touch them.
- About 400-500 lines of heuristic and authorization code removed, about 200 added.

## Remaining risks
Reviewer is a model and correlated with the author (mitigated: loss is deterministically impossible, rollback exists). A standing rule buried in a moved section may be mis-weighted (mitigated: reviewer plus escalation rule). Savings concentrate in few projects. v4.1 ids and schema still need owner/GPT freezing.

## Acceptance criteria
1. Recovery branch retained; no change to the v4.0.0 baseline or v4.1 draft status.
2. Full suite and CI pass on Ubuntu and Windows; removed-feature tests deleted, new conservation tests added (including lossless failure injection: dropped line, altered line, duplicated line, broken pointer).
3. Read-only dry runs on copies of at least three real projects show: zero lost lines, reported size change, reviewer output stored.
4. Read-only commands leave the project byte-identical (existing test kept).
5. One bounded independent review of the smaller surface; stop unless a high-severity defect appears.
6. Docs state plainly what is confirmation and what is enforcement.
7. No global install or live migration without separate owner approval.

## Implementation evidence (2026-12-09)

On copies of three real projects (details kept private), plans were exact and verified. Retrieval evidence failed the gate on all three: the reviewers found standing rules that a pointer alone would not surface. One candidate (large dated log embedding behavioural rules) failed twice even after stubs; a second failed with one residual rule; a third became a net loss once its rules were kept visible, and the engine refused it. Conclusion: the gate works as intended and blocks unsafe moves; such files need semantic curation (extract standing rules, then move pure history) before any migration. No live migration was performed.
