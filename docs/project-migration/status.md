# Milestone status: hybrid implementation (concluded)

**Scope concluded.** The hybrid move-map engine, evidence gate and docs are complete at this milestone. No further architectural expansion is planned.

**Outcomes of real-project exercises (details private).** Plans were byte-exact; the retrieval gate correctly rejected moves that would hide standing rules, and one move was refused as no net saving. A rejected migration is a valid safety outcome; efficiently organized projects are left alone. One project with a history log that embeds standing rules is deferred to a separate recovery initiative and is not touched by this work.

## Remaining verification gaps

- Apply, verify and rollback were exercised on synthetic fixtures only, not on copies of real projects (the real-project plans never passed the gate).
- Retrieval evidence is simulated by model readers; no observation of production sessions.
- Not run on a real Windows machine (CI only). Global installation is unexercised and unauthorized.
- Sandbox has no deny rules, so `--confirm` is trusted-session confirmation, not enforcement.
- Reviewed commit 3364e97; later commits ed47369 and dbc33fe are not re-reviewed.
- Fence parsing differs slightly from CommonMark for odd backtick info strings (lossless but may move unintended text); open, low severity.
- v4.1 Candidate 2 compatibility testing not yet performed (package pending).
