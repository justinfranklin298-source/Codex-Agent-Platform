# PR Automation

v0.2.0 adds an opt-in GitHub PR lane around the existing queued-worker flow.

The architecture remains:

```text
MCP queue
  -> worker.js
  -> one parent codex exec job
  -> read-only Codex subagents
  -> optional isolated PR lane
```

The worker still processes one queued parent job at a time. PR automation is not a manual phase pipeline.

## Opt-In Controls

Queued jobs enable the lane with `prAutomation.enabled = true`.

Safety defaults:

- `dryRun` defaults to `true`.
- Dry-run mode creates no branch, commit, push, or pull request.
- Live mode requires `prAutomation.dryRun = false`.
- Live mode also requires the worker flag `--allow-pr`.
- Pull requests are opened as draft PRs.
- The agent never merges PRs.
- The agent never deploys.

## Live Flow

When live mode is explicitly enabled, the worker:

1. Creates an isolated worktree branch.
2. Copies the queued task context into the worktree.
3. Runs one parent `codex exec` job in that workspace.
4. Runs configured validation commands.
5. Runs a high-confidence changed-file secret scan.
6. Creates a commit only if validation and secret scan pass.
7. Pushes only when `pushBranch` is true.
8. Opens a draft PR only when `openPullRequest` is true.

Validation or secret-scan failure stops the lane before `git add`, commit, push, or PR creation.

## Metadata

The PR lane writes task-local artifacts:

- `.agent/tasks/<taskId>/pr.md`
- `.agent/tasks/<taskId>/pr.json`

It also writes central history for ChatGPT/MCP inspection:

- `.agent/pr/opened/<jobId>.json`
- `.agent/pr/failed/<jobId>.json`
- `.agent/pr/index.json`
- `.agent/pr/reports/<jobId>-validation.json`
- `.agent/pr/patches/<jobId>.patch` when a patch can be preserved

Opened and failed records use:

```json
{
  "schema": "codex-agent-pr/v1"
}
```

Opened records include repository metadata, task and job ids, branch/base data, commit SHA, worktree, changed files, diff stat, PR URL, validation summary, safety flags, artifact paths, and a human-review policy.

Failed records include the failure status, preserved validation report, blocking failures, patch path when available, safety flags showing whether commit/push/PR happened, and recovery guidance.

## Failure States

The lane can write failed PR metadata with these statuses:

- `validation_failed`
- `codex_failed`
- `secret_scan_failed`
- `no_diff`
- `manual_review_required`

For validation failures, the lane preserves the worktree, saves a validation report, saves a patch when possible, writes `.agent/pr/failed/<jobId>.json`, and does not commit, push, or open a PR.

## Validation

Use:

```powershell
npm run pr:validate
npm run smoke:pr:dry-run
npm run check
```

`npm run pr:validate` uses temporary repositories and a fake local `gh` executable. It proves opened and failed metadata paths without touching live GitHub.
