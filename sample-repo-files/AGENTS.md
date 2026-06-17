# Agent Queue Sample Repo Instructions

## Subagent Policy

- Parent Codex owns all source-code edits.
- Subagents are read-only and must not edit files.
- Parent Codex must spawn `code_researcher` before implementation to map relevant files, symbols, execution paths, tests, and risks.
- Parent Codex must spawn `test_triager` before implementation to identify relevant tests, missing regression tests, and validation commands.
- Parent Codex must spawn `docs_researcher` only when external docs, package behavior, API behavior, framework behavior, platform behavior, or version-specific behavior matters.
- Parent Codex must wait for required read-heavy subagents before editing.
- Parent Codex must spawn `reviewer` after implementation.
- Parent Codex must fix real reviewer findings or mark the task blocked with evidence.
- When PR automation is enabled, parent Codex still owns implementation and must not bypass the queued worker or subagent policy.

## Safety Rules

- Do not deploy.
- Do not merge to main.
- Do not delete data.
- Do not rotate secrets.
- Do not modify billing.
- Do not touch production credentials.
- Do not run destructive git commands.
- Do not use unsafe sandbox bypass modes.
- Do not install production dependencies without explicit approval.
- Do not merge pull requests automatically.
- Do not deploy from PR automation.

## Queue Artifacts

- Read `.agent/inbox.md` and `.agent/tasks/<taskId>/task.json` before working.
- Update `.agent/tasks/<taskId>/subagents.md`, `implementation.md`, `review.md`, and `status.json`.
- Update `.agent/tasks/<taskId>/pr.md` and `pr.json` when PR automation is enabled.
- Treat `.agent/pr/opened/`, `.agent/pr/failed/`, and `.agent/pr/index.json` as the machine-readable PR history written by the worker.
- Append concise lifecycle updates to `.agent/status.md`.
- Keep raw task instructions and generated artifacts as source-of-truth records.
