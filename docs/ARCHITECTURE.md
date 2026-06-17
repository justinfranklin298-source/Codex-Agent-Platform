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

v0.2.0 adds an opt-in GitHub PR automation lane. The default queue path remains v0.1.0-compatible unless a queued job includes `prAutomation.enabled = true`.

Expected frozen-state checks:

- `npm run check` passes.
- `node scripts/smoke-queue.js` creates a marked smoke task and queued job.
- `node scripts/cleanup-smoke-artifacts.js` dry-runs and reports only marked smoke artifacts as eligible.
- `node scripts/cleanup-smoke-artifacts.js --confirm` removes marked smoke artifacts only.
- `.agent/jobs/queued/` and `.agent/jobs/running/` are clean after confirmed smoke cleanup.
- `node_modules/` is absent.
- No secrets are stored in this repository.
- `npm run pr:validate` passes.
- `npm run smoke:pr:dry-run` passes without creating a branch, commit, push, or pull request.
- `npm run pr:validate` writes opened and failed PR metadata in temporary repositories only.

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
- `.agent/tasks/<taskId>/pr.md`: PR automation status and notes.
- `.agent/tasks/<taskId>/pr.json`: machine-readable PR automation status.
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

When `prAutomation.enabled` is true, `worker.js` prepares a PR lane before running the parent job. In dry-run mode, it records the intended branch/worktree/validation/commit/PR commands and skips Codex and all GitHub side effects. In live mode, the worker requires `--allow-pr`, creates an isolated worktree branch, runs one parent Codex job in that isolated workspace, runs configured validation commands, runs a high-confidence changed-file secret scan, commits the resulting changes only after validation passes, pushes the branch when configured, and opens a draft pull request when configured.

The worker still processes exactly one queued parent job at a time. PR automation is a lane around that parent job, not a replacement for the queue or a manual phase pipeline.

## GitHub PR Lane

PR automation is configured per queued job:

```json
{
  "prAutomation": {
    "enabled": true,
    "dryRun": true,
    "mode": "worktree",
    "baseBranch": "main",
    "branchPrefix": "codex/job-",
    "remote": "origin",
    "validationCommands": ["npm run check"]
  }
}
```

Safety defaults:

- `dryRun` defaults to `true`.
- Dry-run mode does not create branches, commits, pushes, or pull requests.
- Live mode requires worker flag `--allow-pr`.
- `gh` is required to open pull requests when `openPullRequest` is true.
- Pull requests are never merged automatically.
- Deployments are never run automatically.

The PR lane writes `.agent/tasks/<taskId>/pr.md` and `.agent/tasks/<taskId>/pr.json`.

For later ChatGPT/MCP inspection, live PR runs also write central machine-readable metadata:

- `.agent/pr/opened/<jobId>.json` for opened draft PRs.
- `.agent/pr/failed/<jobId>.json` for `validation_failed`, `codex_failed`, `secret_scan_failed`, `no_diff`, or `manual_review_required` outcomes.
- `.agent/pr/index.json` as the readable history index.
- `.agent/pr/reports/<jobId>-validation.json` for validation command results.
- `.agent/pr/patches/<jobId>.patch` when a failed worktree can be preserved as a patch.

Validation failures stop before `git add`, commit, push, or PR creation. The failed record includes blocking failures, safety flags, recovery guidance, and artifact paths. Opened PR records include branch/base data, commit SHA, changed files, diff stat, PR URL, validation summary, safety flags, and a human-review policy with `mergeAllowedByAgent: false`.

See `docs/PR_AUTOMATION.md` for the v0.2.0 metadata contract.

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
npm run pr:validate
npm run smoke:pr:dry-run
```

`npm run check` validates required files, JavaScript syntax, subagent config shape, absence of `node_modules`, and queue generation in a temp copy.

`node scripts/smoke-queue.js` creates a live smoke queue item in `sample-repo-files/`. It marks new smoke artifacts with metadata so `scripts/cleanup-smoke-artifacts.js` can find them safely.

`npm run smoke:pr:dry-run` runs `scripts/smoke-pr-dry-run.js`. It builds a temporary Git repository, queues a PR-enabled dry-run job, runs the worker in dry-run mode, verifies `pr.md` and `pr.json`, and confirms no branch is created.

## Known Risks

- The MCP server is intentionally dependency-free and minimal. A production ChatGPT connector may need stricter protocol compatibility testing against the actual client.
- Smoke tests are live when run against `sample-repo-files/`; they create queue artifacts unless cleaned up with the confirmed cleanup script.
- Existing legacy smoke artifacts created before v0.1.0 metadata are not cleanup-eligible by default.
- The retained first failed worker run records a Windows `spawn EPERM` diagnostic. It should remain unless it is explicitly reviewed and cleanup support is confirmed in dry-run output first. The retained job is `.agent/jobs/failed/job-20260608T081317Z-inspect-agent-queue-system.json`, with related task and run artifacts under `.agent/tasks/20260608T081317Z-inspect-agent-queue-system/` and `.agent/runs/20260608T081328Z-*`.
- Subagent execution depends on current Codex CLI/app behavior. The parent prompt and custom agent files request the intended model, but the worker should keep validating prompt names and task status evidence.
- Live PR opening depends on the GitHub CLI `gh` being installed and authenticated. The local environment used for v0.2.0 planning did not have `gh` installed, so live PR creation must be exercised separately after installing it.
- A real PR lane run can create a branch, worktree, commit, push, and pull request only when `prAutomation.dryRun = false` and the worker is started with `--allow-pr`.

## Next Milestone

The next milestone after v0.2.0 is a controlled live PR rehearsal using `gh`, a test queued job, and a human review gate. The automation should continue to stop at PR creation and never merge or deploy.
