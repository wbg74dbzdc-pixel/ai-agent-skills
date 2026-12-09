# Recovering and separating a mixed project (generic procedure)

A mixed project holds several unrelated products, or products of different engines or toolchains, in one folder, repository or instruction set. Standard migration refuses these (`mixed-project`) because one knowledge index and one instruction file cannot serve them without mixing requirements.

1. **Freeze.** Do not restructure. Take a full copy or a git bundle outside the project and record its hash. Note uncommitted work with `git status`.
2. **Inventory (read-only).** `pm separation-report <path>` lists each subtree with its detected type, size, last commit, README, nested repositories and root-level manifests that need an owner. `pm inventory <path>` lists instruction files, duplicates and stale references.
3. **Map ownership.** For each subtree decide: its own repository (keep history with `git subtree split` or `git filter-repo` on a copy), a vendored dependency, shared tooling, or discard. Shared files (root manifests, CI, ignore files, instruction files) get an explicit owner and are copied, never moved, until each new home is verified.
4. **Split instructions.** Each product gets its own instruction file containing only its own safeguards verbatim. Safeguards that applied to the whole folder are copied into every product that was covered by them. Nothing is deleted from the original instruction file; it is preserved as a legacy copy.
5. **Rehearse on a copy.** Create the new repositories from the frozen copy, build and test each, and compare file sets: every original file must exist in exactly one new home or be listed as intentionally dropped by the owner.
6. **Owner decision.** The report, the mapping and the rehearsal result go to the owner; nothing consequential happens before approval. Only then migrate each separated product with the standard `migrate` flow, one at a time.
7. **Retire the old folder** only after all products are verified and the owner approves; keep the frozen copy.

The report for any real mixed project is private and is kept with that project, not in this public repository.
