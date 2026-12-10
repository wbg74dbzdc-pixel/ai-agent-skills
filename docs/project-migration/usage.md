# Usage (compact)

Invocation: `/project-migration <path>`, or ask Claude to trim a project's instruction file. Everything is a dry run unless `--apply` is given with `--confirm <planHash>`.

```
pm=node "<claude dir>/skills/project-migration/scripts/pm.mjs"
$pm discover --roots D:\Projects                 # read-only inventory
$pm triage D:\Projects\app                       # section outline; leave-alone or candidate
$pm move-plan D:\Projects\app --map map.json     # exact byte ranges, retained size, plan hash, preview
$pm move-evidence D:\Projects\app --map map.json --file evidence.json
$pm move-apply D:\Projects\app --map map.json --apply --confirm <planHash> --accept-isolation-gap   # owner-accepted exception
$pm move-verify D:\Projects\app                  # re-derives every pointer from disk
$pm move-rollback D:\Projects\app                # exact restore, proven
$pm sync check --source <repo> --ref <sha>       # validate a standards revision against the ledger
$pm security-check                               # advisory only: reports rules, never verifies isolation (exit 2)
```

Exit codes: 0 ok, 1 error, 2 refused, 3 verification failed, 75 locked. Procedure: `skills/project-migration/SKILL.md`.
