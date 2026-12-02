# Planning and Execution

## Standard loop

1. Inspect instructions, source of truth, current state, and related tests.
2. Reproduce the problem or establish a baseline when applicable.
3. Write a plan for multi-step, risky, cross-cutting, or long work.
4. Implement through verified checkpoints until the full authorized outcome is complete or genuinely blocked.
5. Test the changed behavior, then broaden validation based on risk.
6. Inspect the diff and generated artifacts.
7. Update authoritative documentation and decisions.
8. Leave a clean, evidence-based handoff.

## Planning rules

- Plans describe outcomes and verification, not ceremonial steps.
- Track dependencies and update the plan as evidence changes. Independent work may proceed concurrently.
- Record decisions and surprises that a future agent would otherwise rediscover.
- Prefer an end-to-end vertical slice before implementing every subsystem.
- Make migrations reversible and releases staged when failure impact warrants it.
- Pause affected work and revisit the task contract if material scope, authority, or assumptions change.

## Engineering boundaries

- Preserve established architecture unless changing it is part of the approved goal.
- Keep durable domain truth separate from presentation.
- Prefer deterministic, inspectable core behavior where feasible.
- Externalize legitimate tunables without turning invariants into casual configuration.
- Version persistent schemas and provide migrations or an explicit compatibility policy.
