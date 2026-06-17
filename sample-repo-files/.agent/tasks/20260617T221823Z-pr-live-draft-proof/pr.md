# Pull Request Automation

Task: 20260617T221823Z-pr-live-draft-proof

Status: parent_ready_for_pr_finalization
Dry run: false
Mode: worktree
Base branch: main
Branch name: codex/job-20260617t221823z-pr-live-draft-proof

Parent-side notes:
- PR automation is enabled in live mode.
- Draft PR creation remains owned by the worker PR lane after parent Codex exits successfully.
- Parent Codex must not merge, deploy, touch secrets, or bypass the queued worker.
- Local validation command passed: `npm run check`.
- Reviewer outcome: `approved`.

No pull request has been created by parent Codex. The worker PR lane is expected to run validation again before commit and draft PR creation, then write `.agent/pr/opened/job-20260617T221823Z-pr-live-draft-proof.json` and update `.agent/pr/index.json`.
