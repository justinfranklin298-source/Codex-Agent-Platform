# Codex Agent Platform Architecture

## System Overview

Codex Agent Platform v0.1.0 is a local-first sample for running background Codex jobs from ChatGPT-controlled MCP tools.

The intended flow is:

```text
ChatGPT
  -> MCP server tools
  -> sample-repo-files/.agent/inbox.md
  -> sample-repo-files/.agent/jobs/queued/*.json
  -> mcp-server/worker.js
  -> codex exec
  -> Codex updates .agent/status.md and task artifacts
```

The repository root contains the MCP server, worker, validation scripts, and docs. `sample-repo-files/` is the sample target repo that contains `.agent/`, `.codex/`, `AGENTS.md`, and sample workflow files.

## Current Status

v0.1.0 is the frozen local baseline for the MCP queue, subagent-enabled parent prompts, worker execution, smoke validation, and safe cleanup tooling.

Expected frozen-state checks:

- `npm run check` passes.
- `node scripts/smoke-queue.js` creates a marked smoke task and queued job.
- `node scripts/cleanup-smoke-artifacts.js` dry-runs and reports only marked smoke artifacts as eligible.
- `node scripts/cleanup-smoke-artifacts.js --confirm` removes marked smoke artifacts only.
- `.agent/jobs/queued/` and `.agent/jobs/running/` are clean after confirmed smoke cleanup.
- `node_modules/` is absent.
- No secrets are stored in this repository.

## MCP Tools

`mcp-server/server.js` exposes three tools:

- `agent_read_file`: reads a file under the configured repo root.
- `agent_append_file`: appends text to a file under the configured repo root.
- `agent_add_instruction_and_queue`: appends a structured `AGENT_TASK` block and creates task, status, prompt, and queued job artifacts.

The server uses Node built-ins only. It speaks a minimal JSON-RPC-over-stdio shape for MCP clients and also exports handlers for validation and smoke scripts.

## Queue Lifecycle

`agent_add_instruction_and_queue` writes:

- `.agent/inbox.md`: receives an `AGENT_TASK` block.
- `.agent/tasks/<taskId>/task.json`: immutable task metadata and acceptance criteria.
- `.agent/tasks/<taskId>/subagents.md`: subagent readiness and findings.
- `.agent/tasks/<taskId>/implementation.md`: parent implementation notes.
- `.agent/tasks/<taskId>/review.md`: reviewer outcome and findings.
- `.agent/tasks/<taskId>/status.json`: machine-readable lifecycle status.
- `.agent/tasks/<taskId>/prompt.md`: parent Codex prompt.
- `.agent/jobs/queued/<jobId>.json`: queued worker job.

Queued jobs move through `.agent/jobs/queued`, `.agent/jobs/running`, and then `.agent/jobs/done` or `.agent/jobs/failed`. Run logs are written under `.agent/runs/`.

## Worker Flow

`mcp-server/worker.js` processes one queued job at a time.

1. Read the oldest queued job JSON.
2. Validate `subagentsEnabled: true`.
3. Validate the parent prompt mentions `code_researcher`, `test_triager`, `docs_researcher`, and `reviewer`.
4. Rename the job from `queued` to `running`.
5. Append a start entry to `.agent/status.md`.
6. Run one parent Codex job with:

```text
codex exec --sandbox workspace-write -c approval_policy=never --cd <repoRoot> --output-last-message <file> -
```

7. Write stdout, stderr, prompt, and final-message artifacts to `.agent/runs/`.
8. Move the job to `done` or `failed`.
9. Update `.agent/tasks/<taskId>/status.json`.

The worker does not implement a manual phase pipeline. Codex handles subagent orchestration inside the parent job.

## Subagent Model

Project-scoped custom agents live under `sample-repo-files/.codex/agents/`.

- `code_researcher`: read-only, runs before implementation to map files, symbols, execution paths, tests, and risks.
- `test_triager`: read-only, runs before implementation to identify validation commands and regression coverage.
- `docs_researcher`: read-only, runs only when external docs, package behavior, API behavior, framework behavior, platform behavior, or version-specific behavior matters.
- `reviewer`: read-only, runs after implementation and returns `approved`, `needs_changes`, or `blocked`.

Only the parent Codex agent may edit code. Subagents are configured with `sandbox_mode = "read-only"` and are also constrained by prompt and `AGENTS.md` policy.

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

`worker.js` uses `workspace-write`, not an unsafe bypass mode. Cleanup tooling is dry-run by default and requires `--confirm` before deleting marked smoke artifacts.

## Validation Commands

```powershell
npm install --package-lock-only
npm run check
npm run docs:check
node scripts/smoke-queue.js
node scripts/cleanup-smoke-artifacts.js
node mcp-server/worker.js --repo sample-repo-files --once
```

`npm run check` validates required files, JavaScript syntax, subagent config shape, absence of `node_modules`, and queue generation in a temp copy.

`node scripts/smoke-queue.js` creates a live smoke queue item in `sample-repo-files/`. It marks new smoke artifacts with metadata so `scripts/cleanup-smoke-artifacts.js` can find them safely.

## Known Risks

- The MCP server is intentionally dependency-free and minimal. A production ChatGPT connector may need stricter protocol compatibility testing against the actual client.
- Smoke tests are live when run against `sample-repo-files/`; they create queue artifacts unless cleaned up with the confirmed cleanup script.
- Existing legacy smoke artifacts created before v0.1.0 metadata are not cleanup-eligible by default.
- The retained first failed worker run records a Windows `spawn EPERM` diagnostic. It should remain unless it is explicitly reviewed and cleanup support is confirmed in dry-run output first. The retained job is `.agent/jobs/failed/job-20260608T081317Z-inspect-agent-queue-system.json`, with related task and run artifacts under `.agent/tasks/20260608T081317Z-inspect-agent-queue-system/` and `.agent/runs/20260608T081328Z-*`.
- Subagent execution depends on current Codex CLI/app behavior. The parent prompt and custom agent files request the intended model, but the worker should keep validating prompt names and task status evidence.

## Next Milestone

The next milestone is GitHub PR automation: use the stable queue and worker baseline to create PR-ready automation around job output, validation evidence, and review status. Do not build that workflow as part of the v0.1.0 freeze.
