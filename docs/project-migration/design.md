# project-migration: design record

Status: draft on `feature/project-migration`; not merged, not installed anywhere. Replaces the earlier file-first knowledge-base design (recovery branch `recovery/project-migration-pre-hybrid-81170d5`). Rationale: `hybrid-plan.md`.

**Principle:** losslessness is deterministic; relevance is semantic. The engine proves nothing is lost and the change is reversible. Claude decides what belongs in always-loaded text, checked by independent readers and a reviewer.

**Flow:** `triage` (leave small files alone) → Claude writes a move map → `move-plan` (exact byte ranges, preview, plan hash) → retrieval evidence → `move-apply --confirm <hash>` → `move-verify` → `move-rollback` if needed.

**Proven by bytes:** each moved slice equals the original range; retained and destination files equal the plan; no overlaps; retained plus destinations reassemble to the original; no unplanned file changed; rollback restores exact bytes and refuses on drift.

**Not proven by bytes:** that a relocated rule is noticed when it applies. The evidence gate (probes, an independent reader, a reviewer) measures this by simulation; it is not observation of production sessions.

**Refusals:** not a primary project, mixed project, non-instruction source, link, unsupported encoding, uncommitted changes, secret-like content, missing heading, `pm:safeguard` inside a moved section, overlap, unsafe or existing destination, instruction file as destination, no net saving.

**Kept infrastructure:** inventory, locks, git hardening, standards sync with an owner approval ledger and exact-commit pins, install/uninstall (deferred), `security-check`, `separation-report`.

**Trust model:** `--confirm` binds the owner's go-ahead to exact bytes in a trusted session; it is not enforcement. Real isolation needs permission rules, a sandbox or a separate OS account (`security.md`). `security-check` is advisory and never verifies isolation; apply always needs the owner's explicit, recorded `--accept-isolation-gap`.
