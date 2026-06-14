const fs = require("node:fs");
const path = require("node:path");

const { agentAddInstructionAndQueue } = require("../mcp-server/server.js");

const repoRoot = path.resolve(__dirname, "..", "sample-repo-files");
const result = agentAddInstructionAndQueue({
  repoRoot,
  title: "Inspect agent queue system",
  instructions: "Inspect the queue-worker sample repo. Do not edit source code. Report what files are involved and what validation commands should be run.",
  priority: "normal",
  metadata: {
    kind: "smoke-test",
    source: "scripts/smoke-queue.js",
    generatedBy: "npm run smoke:queue"
  },
  acceptanceCriteria: [
    "AGENT_TASK block is appended",
    ".agent/jobs/queued/*.json is created",
    "queued job has subagentsEnabled: true",
    "queued job prompt mentions code_researcher, test_triager, docs_researcher, reviewer"
  ]
});

const queuedJobPath = path.join(repoRoot, result.queuedJob);
const job = JSON.parse(fs.readFileSync(queuedJobPath, "utf8"));

process.stdout.write(`${JSON.stringify({
  ...result,
  promptMentions: {
    code_researcher: job.prompt.includes("code_researcher"),
    test_triager: job.prompt.includes("test_triager"),
    docs_researcher: job.prompt.includes("docs_researcher"),
    reviewer: job.prompt.includes("reviewer")
  }
}, null, 2)}\n`);
