# Usage (compact)

Universal invocation (any project, any session): `/project-migration <path>`; or say "Migrate this project to the approved standards". Claude runs the plan first and reports blockers.

```
pm=node "<claude dir>/skills/project-migration/scripts/pm.mjs"
$pm discover --roots D:\Projects              # inventory: roles, pins, instructions, mixed, state
$pm plan D:\Projects\app --target 4.0.0       # dry run; shows blockers, warnings, steps
$pm authorize --scope layout --target D:\Projects\app --by "owner, 2026-12-10 chat"
$pm migrate D:\Projects\app --apply --verify-cmd "npm test"
$pm rollback D:\Projects\app                  # exact restore; resume if interrupted
$pm kb search D:\Projects\app "save format"   # targeted retrieval
$pm migrate-all --roots D:\Projects --jobs 3 --apply
$pm sync check --source <repo> --ref <sha>    # validate a revision against the ledger
$pm install            # dry run; add --apply after authorizing global-install
```

Exit codes: 0 ok, 1 error, 2 refused, 3 verification failed, 75 locked.
See `skills/project-migration/SKILL.md` for the agent procedure and `references/` for details.
