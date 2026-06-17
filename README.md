# Codex Agent Platform

This repository contains a local-first sample for a ChatGPT-controlled background coding-agent queue.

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

The MCP server exposes three tools:

- `agent_read_file`
- `agent_append_file`
- `agent_add_instruction_and_queue`

The queue tool creates structured `AGENT_TASK` inbox blocks, task artifact folders, queued job JSON files, and a parent Codex prompt. Every queued job is subagent-enabled:

- `code_researcher` runs before implementation.
- `test_triager` runs before implementation.
- `docs_researcher` runs only when external docs or version-specific behavior matters.
- `reviewer` runs after implementation.

Only the parent Codex agent may edit source code. Custom subagents are configured as read-only project-scoped agents under `sample-repo-files/.codex/agents/`.

## Commands

```powershell
npm run check
node scripts/smoke-queue.js
node mcp-server/worker.js --repo sample-repo-files --once
```

The worker invokes `codex exec` with `--sandbox workspace-write` and an explicit noninteractive approval policy. It does not use unsafe bypass flags.

## v0.1.0 Status

The current baseline is frozen for local queue/MCP validation and ready to prepare for a v0.1.0 git tag after review. The queue and running folders should be clean after confirmed smoke cleanup.

Retained diagnostic artifacts:

- `.agent/jobs/failed/job-20260608T081317Z-inspect-agent-queue-system.json`
- `.agent/tasks/20260608T081317Z-inspect-agent-queue-system/`
- associated `.agent/runs/20260608T081328Z-*` logs

Those artifacts record the first Windows `spawn EPERM` worker diagnostic and are intentionally retained because they are legacy/unmarked, not confirmed smoke cleanup targets.

## Smoke Cleanup

```powershell
node scripts/cleanup-smoke-artifacts.js
node scripts/cleanup-smoke-artifacts.js --confirm
```

The cleanup script is dry-run by default and only removes tasks, jobs, and run logs clearly marked as smoke-test artifacts.

## v0.2.0 PR Automation

v0.2.0 adds an opt-in GitHub PR automation lane while preserving v0.1.0 queue behavior.

Default behavior is unchanged: queued jobs still run through `worker.js` as one parent `codex exec` job and parent Codex still handles subagent orchestration.

PR automation is enabled per job with `prAutomation`:

```json
{
  "prAutomation": {
    "enabled": true,
    "dryRun": true,
    "mode": "worktree",
    "baseBranch": "main",
    "branchPrefix": "codex/job-",
    "validationCommands": ["npm run check"]
  }
}
```

Dry-run is the default. A dry-run plans the branch/worktree, validation, commit, push, and PR commands but does not run Codex, create a branch, create a commit, push, or open a pull request.

Live PR automation requires all of the following:

- queued job `prAutomation.enabled = true`
- queued job `prAutomation.dryRun = false`
- worker started with `--allow-pr`
- GitHub CLI `gh` installed and authenticated when `openPullRequest` is true

The lane opens draft PRs only. It never merges PRs and never deploys.

Live PR runs write machine-readable history for ChatGPT/MCP inspection:

- `.agent/pr/opened/<jobId>.json`
- `.agent/pr/failed/<jobId>.json`
- `.agent/pr/index.json`
- `.agent/pr/reports/<jobId>-validation.json`
- `.agent/pr/patches/<jobId>.patch` when a failed worktree can be preserved

If validation fails, the lane stops before `git add`, commit, push, or PR creation and writes a `validation_failed` record. See `docs/PR_AUTOMATION.md` for the v0.2.0 PR metadata contract.

Live proof: `docs/releases/v0.2.0-live-proof.md` records the first controlled draft PR run through GitHub CLI.

## PR Validation

```powershell
npm run pr:validate
npm run smoke:pr:dry-run
npm run check
```

`npm run check` includes the PR lane validation scripts.

## Next Milestone

The next milestone after v0.2.0 is exercising the live PR lane on a controlled test branch with `gh` installed. Human review remains the merge gate.
