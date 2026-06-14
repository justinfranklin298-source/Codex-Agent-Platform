# Codex Agent Platform Instructions

## Safety

- Do not deploy, merge to main, rotate secrets, modify billing, touch production credentials, or run destructive git commands.
- Do not use unsafe sandbox bypass modes.
- Do not install production dependencies without explicit approval.

## Architecture

- Preserve the queued-worker architecture: MCP tools write inbox/task/job artifacts, and `mcp-server/worker.js` runs one parent `codex exec` job at a time.
- Do not replace the worker with a manual phase pipeline.
- Parent Codex owns all source-code edits.
- Read-heavy subagents must remain read-only and return concise findings to the parent.
- The parent waits for `code_researcher` and `test_triager` before implementation.
- The parent uses `docs_researcher` only when external documentation, package behavior, API behavior, or version-specific behavior matters.
- The parent spawns `reviewer` after implementation and fixes real findings or marks the task blocked.

## Validation

- Run `npm run check` after changing MCP, worker, queue, or sample-repo files.
- For queue changes, verify queued job JSON includes `subagentsEnabled: true` and the parent prompt names `code_researcher`, `test_triager`, `docs_researcher`, and `reviewer`.

