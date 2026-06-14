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

## Next Milestone

The next milestone is GitHub PR automation. Do not build the GitHub PR workflow in this baseline freeze.
