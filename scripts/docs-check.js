const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const docsPath = path.join(root, "docs", "ARCHITECTURE.md");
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
  "job-20260608T081317Z-inspect-agent-queue-system.json"
];

function fail(message) {
  process.stderr.write(`docs check failed: ${message}\n`);
  process.exit(1);
}

if (!fs.existsSync(docsPath)) {
  fail("docs/ARCHITECTURE.md is missing");
}

const docs = fs.readFileSync(docsPath, "utf8");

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

process.stdout.write("docs check passed\n");
