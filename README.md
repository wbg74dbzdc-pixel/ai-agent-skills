# AI Agent Skills

Portable, vendor-neutral skills and public AI-agent operating standards for Claude, Codex, ChatGPT, Gemini, and compatible systems.

## Current agent instructions

[constitution.md](governance/ai-agent-standards/constitution.md) · [claude-guide.md](governance/ai-agent-standards/claude-guide.md) · [claude-instructions.txt](governance/ai-agent-standards/claude-instructions.txt) · [gpt-instructions.md](governance/ai-agent-standards/gpt-instructions.md) · [artifacts.md](governance/ai-agent-standards/artifacts.md)

Copy the complete Claude text file for account settings.

## Start here

A web-enabled agent can use this single public repository for governance and reusable skills:

1. Read the [public AI Agent Standards](governance/README.md), beginning with the [universal constitution](governance/ai-agent-standards/AGENTS.md).
2. Load only the standards modules relevant to the current task.
3. For software or a release, use the [checklist router](governance/ai-agent-standards/checklists/README.md) to select applicable product, security, accessibility, and legal checklists.
4. Load any relevant reusable skill from the catalog below.

Standards and reusable skills are maintained together here, in separate directories. The [version manifest](governance/VERSION.json) records the original seed revision and publication history.

Each skill lives in `skills/<skill-name>/` and uses `SKILL.md` as its entry point. Agents should load only the skill that matches the current task, then read linked references only when needed.

## Available skills

| Skill | Purpose |
| --- | --- |
| [`claude-code-efficiency`](skills/claude-code-efficiency/SKILL.md) | Audit and reduce Claude Code context and usage based on measured causes, without weakening verification. |
| [`ai-council`](skills/ai-council/SKILL.md) | Pressure-test consequential decisions using independent perspectives, peer review, dissent-preserving synthesis, and verification. |

See [CATALOG.md](CATALOG.md) for triggers, boundaries, and compatibility notes.

## Installation

Clone the repository, then copy or link the desired skill directory into your agent's skill directory. Platform paths vary, so see [docs/installation.md](docs/installation.md). A capable agent can also read the standards and a skill directly from this repository when repository access is available.

## Design rules

- Skills must be portable and self-contained.
- Keep `SKILL.md` concise; put conditional detail in `references/`.
- Preserve user intent, authorization boundaries, and final decision authority.
- Do not include secrets, private project information, personal data, or unlicensed material.
- Distinguish facts, estimates, assumptions, proposals, and unknowns.
- Never treat model agreement as evidence; verify claims that control a decision.
- Check for duplicate or superseded guidance before adding or changing a skill.

## Contributing

Read [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). This repository is licensed under Apache-2.0; third-party adaptations must retain compatible licensing and attribution.
