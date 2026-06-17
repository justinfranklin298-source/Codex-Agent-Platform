const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const docsPath = path.join(root, "docs", "ARCHITECTURE.md");
const prDocsPath = path.join(root, "docs", "PR_AUTOMATION.md");
const requiredHeadings = [
  "## System Overview",
  "## Current Status",
  "## MCP Tools",
  "## Queue Lifecycle",
  "## Worker Flow",
  "## Subagent Model",
  "## Safety Rules",
  "## Validation Commands",
  "## Known Risks",
  "## Next Milestone"
];
const requiredTerms = [
  "agent_read_file",
  "agent_append_file",
  "agent_add_instruction_and_queue",
  "code_researcher",
  "test_triager",
  "docs_researcher",
  "reviewer",
  "workspace-write",
  "cleanup-smoke-artifacts.js",
  "GitHub PR automation",
  "job-20260608T081317Z-inspect-agent-queue-system.json",
  "prAutomation",
  "smoke-pr-dry-run.js",
  "--allow-pr",
  ".agent/pr/opened",
  ".agent/pr/failed",
  ".agent/pr/index.json",
  "docs/PR_AUTOMATION.md"
];
const requiredPrTerms = [
  "codex-agent-pr/v1",
  "validation_failed",
  "codex_failed",
  "secret_scan_failed",
  "no_diff",
  "manual_review_required",
  "fake local `gh`"
];

function fail(message) {
  process.stderr.write(`docs check failed: ${message}\n`);
  process.exit(1);
}

if (!fs.existsSync(docsPath)) {
  fail("docs/ARCHITECTURE.md is missing");
}
if (!fs.existsSync(prDocsPath)) {
  fail("docs/PR_AUTOMATION.md is missing");
}

const docs = fs.readFileSync(docsPath, "utf8");
const prDocs = fs.readFileSync(prDocsPath, "utf8");

for (const heading of requiredHeadings) {
  if (!docs.includes(heading)) {
    fail(`missing heading ${heading}`);
  }
}

for (const term of requiredTerms) {
  if (!docs.includes(term)) {
    fail(`missing term ${term}`);
  }
}

for (const term of requiredPrTerms) {
  if (!prDocs.includes(term)) {
    fail(`missing PR automation term ${term}`);
  }
}

process.stdout.write("docs check passed\n");
