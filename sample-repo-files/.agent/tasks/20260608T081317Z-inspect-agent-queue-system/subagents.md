# Subagent Plan

Task: 20260608T081317Z-inspect-agent-queue-system

| Agent | Required | Timing | Readiness | Purpose |
| --- | --- | --- | --- | --- |
| code_researcher | yes | before_implementation | ready | Map relevant files, symbols, execution paths, tests, and risks before edits. |
| test_triager | yes | before_implementation | ready | Identify relevant tests, missing regression tests, and validation commands before edits. |
| docs_researcher | when relevant | before_implementation_when_relevant | ready | Verify external API, package, framework, or platform behavior when docs or versions matter. |
| reviewer | yes | after_implementation | ready | Review the final diff against acceptance criteria and return approved, needs_changes, or blocked. |

Parent Codex must wait for `code_researcher` and `test_triager` before editing source code.
`docs_researcher` is used only when external docs, package behavior, APIs, frameworks, platforms, or version-specific behavior matters.
After implementation, parent Codex must spawn `reviewer` and resolve real findings or mark the task blocked.
All subagents are read-only. Only the parent Codex agent may edit source code.
