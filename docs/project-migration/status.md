# Release status: project-migration (merged, advisory and dry-run use only)

**Scope concluded.** The hybrid move-map engine, evidence gate and docs are complete at this milestone. No further architectural expansion is planned.

**Outcomes of real-project exercises (details private).** Plans were byte-exact; the retrieval gate correctly rejected moves that would hide standing rules, and one move was refused as no net saving. A rejected migration is a valid safety outcome; efficiently organized projects are left alone. One project with a history log that embeds standing rules is deferred to a separate recovery initiative and is not touched by this work.

## Remaining verification gaps

- Apply, verify and rollback were exercised on synthetic fixtures only, not on copies of real projects (the real-project plans never passed the gate).
- Retrieval evidence is simulated by model readers; no observation of production sessions.
- Not run on a real Windows machine (CI only). Global installation is unexercised and unauthorized.
- Sandbox has no deny rules, so `--confirm` is trusted-session confirmation, not enforcement.
- Independent reviews covered 3364e97 and the changes through 99a49e0; the fixes made after the second review are not re-reviewed.
- Fence parsing differs slightly from CommonMark for odd backtick info strings (lossless but may move unintended text); open, low severity.

## Release qualification (2026-12-09, after Candidate 2 compatibility)

| Item | Result | Kind of evidence |
| --- | --- | --- |
| Targeted independent review of changes since 3364e97 (to 99a49e0) | No high-severity findings; 4 medium and 3 low. Fixed after the review (not re-reviewed): prerelease detection via the semver parser (a leading `v` hid it), destination guard no longer rejects names that only contain an agent word, subdirectory project roots in the EOL check, evidence path normalisation and de-duplication of unrelated probes with a stricter over-retrieval threshold, case-insensitive marker detection, per-file duplicate pins. Left open (low): fence tracking ignores fence type, length and indentation and inline-code pins; lone-CR line endings in marker scanning; an obligation destination must be a full-tree path | worker report |
| Install and rollback, synthetic project, isolated config | Engine install/uninstall/idempotent reinstall and the simple global-payload procedure verified on Linux with an isolated config dir; Windows covered only by the CI runner (below) | direct observation + automated tests |
| Actual Candidate 2 `global/CLAUDE.md`, simple procedure (backup, copy, verify bytes, rollback by restoring the backup) | Installed byte-exact (2,717 bytes); engine navigation block coexists (payload bytes intact at the top, 1 managed block); engine uninstall restored the payload byte-exact; restoring the backup restored the original byte-exact | direct observation |
| Permissions (`security-check`, isolated config) | Reports 5 rule gaps. Corrected after Windows qualification finding D1: the check is advisory only and never verifies isolation; apply fails closed without the owner's explicit `--accept-isolation-gap`, recorded in the run record | direct observation + automated tests |
| Instruction loading | Vendor documentation checked 2026-12-09: user-level `~/.claude/CLAUDE.md` loads in every project; CLAUDE.md is context, not enforced configuration; block-level HTML comments are stripped from injected context; AGENTS.md is read only when no CLAUDE.md exists. Not observed in a live session: the CLI in the build container is not signed in | documentation, not observation |
| Actual Windows machine | **Blocked**: the session can stage and read files on the owner's Windows machine but has no shell there, so the installer could not be run on it | blocker |
| Windows CI runner (real Windows, temp config, synthetic projects) | Install, uninstall, idempotent reinstall, concurrent installs, path and lock tests pass | automated tests |

### Finding: the canonical pin is a block-level HTML comment

Claude Code strips block-level HTML comments before injecting CLAUDE.md into context. A pin written as `<!-- pm:pin ... -->` on its own line is therefore invisible to a session unless the file is opened with a tool, yet Candidate 2's global instructions tell the agent to identify the pin at session start. The same applies to `pm:safeguard` marker lines (the text between them is still loaded) and to this tool's `pm:moved` markers (their visible "Moved to ..." text is loaded, so retrieval pointers still work). Recommended resolution for the standards owner: keep the machine-readable comment but also state the pin as visible text on the same line or nearby; whether an inline comment inside a paragraph survives injection was not verified. No engine change was made.

### Not verified in this milestone

Behaviour in a live Claude Code session with the global payload; the Windows owner machine; Windows `CLAUDE_CONFIG_DIR` versus `%USERPROFILE%` resolution outside CI; the approved pilot; Hub canonical integration. The engine's seeded `profiles/v41-obligations.proposed.json` predates Candidate 2's `obligations.json` and is not consumed.

## D1 correction (isolation false positive)

Windows qualification found that deny rules in settings were treated as verified isolation, letting apply run without the gap acceptance. Corrected: `security-check` is advisory (`isolationVerified` is always false, exit 2); apply always requires the explicit acceptance, which is recorded as an exception; the library refuses any other isolation argument. Regression tests cover complete deny rules, an unrelated Bash rule, rules that only mention the paths, both settings files, the recorded exception and the old argument shape.

Targeted independent review of the D1 correction (29f254a..a7d2460): no high findings; one medium (`--accept-isolation-gap=false` was read as acceptance), three low (forged fields written to the run record, stale help text, loose test assertion). All four fixed afterwards: valued boolean flags are rejected with `BAD_FLAG`, the run record stores a normalised isolation object, the help text and the test assertion are corrected. Those follow-up fixes are small and not re-reviewed.

## Release (2026-12-09)

- **Merged:** PR #11 at the qualified revision `9f279fba6cf4f70480c7adf931b1c438e9e3dbd4`; merge commit `2b279b320474cc72d9ecfdd14123230d57955657`. The merged tree is byte-identical to the qualified revision.
- **Final Windows qualification:** reported passed by the owner on 2026-12-09. This session had no shell on the owner's Windows machine and did not observe that run, so its detail is not recorded here; the evidence this repository holds for Windows is the CI runner (install, uninstall, idempotent reinstall, concurrent installs, lock and path tests).
- **Released scope:** advisory and dry-run use only. `move-apply --apply` is not authorized for any project: it needs the owner's explicit `--accept-isolation-gap` for a specific run, and none has been accepted. No global installation and no live migration have been performed or authorized. Space Hoard remains deferred.
- **Known limitations preserved:** `security-check` cannot verify isolation; retrieval evidence is simulated by model readers; live instruction loading was not observed; the approved pilot and Hub canonical integration are not done; Candidate 2's pin comment is stripped from injected context (finding for the standards owner); open low findings listed above (fence tracking, lone-CR markers, full-tree obligation destinations).
