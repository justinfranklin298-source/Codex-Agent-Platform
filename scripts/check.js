const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
const requiredFiles = [
  "README.md",
  "package.json",
  "mcp-server/server.js",
  "mcp-server/worker.js",
  "mcp-server/git-utils.js",
  "mcp-server/pr-lane.js",
  "docs/ARCHITECTURE.md",
  "docs/PR_AUTOMATION.md",
  "sample-repo-files/AGENTS.md",
  "sample-repo-files/.agent/inbox.md",
  "sample-repo-files/.agent/status.md",
  "sample-repo-files/.github/workflows/codex-agent-pr.yml",
  "sample-repo-files/.github/codex/prompts/agent-worker.md",
  "sample-repo-files/.codex/config.toml",
  "sample-repo-files/.codex/agents/code_researcher.toml",
  "sample-repo-files/.codex/agents/test_triager.toml",
  "sample-repo-files/.codex/agents/docs_researcher.toml",
  "sample-repo-files/.codex/agents/reviewer.toml"
];
const requiredAgents = ["code_researcher", "test_triager", "docs_researcher", "reviewer"];

function fail(message) {
  process.stderr.write(`check failed: ${message}\n`);
  process.exit(1);
}

function assert(condition, message) {
  if (!condition) {
    fail(message);
  }
}

function run(command, args) {
  childProcess.execFileSync(command, args, {
    cwd: root,
    stdio: "pipe"
  });
}

function copyDir(source, target) {
  fs.cpSync(source, target, {
    recursive: true,
    force: true,
    errorOnExist: false
  });
}

for (const file of requiredFiles) {
  assert(fs.existsSync(path.join(root, file)), `missing ${file}`);
}

for (const file of [
  "mcp-server/server.js",
  "mcp-server/worker.js",
  "mcp-server/git-utils.js",
  "mcp-server/pr-lane.js",
  "scripts/check.js",
  "scripts/docs-check.js",
  "scripts/validate-pr-lane.js",
  "scripts/smoke-pr-dry-run.js",
  "scripts/smoke-queue.js",
  "scripts/cleanup-smoke-artifacts.js"
]) {
  run("node", ["--check", file]);
}

assert(!fs.existsSync(path.join(root, "node_modules")), "node_modules must not be committed or present in the project root");

const config = fs.readFileSync(path.join(root, "sample-repo-files/.codex/config.toml"), "utf8");
assert(config.includes("[agents]"), ".codex/config.toml must include [agents]");
assert(config.includes("max_threads = 6"), ".codex/config.toml must set max_threads = 6");
assert(config.includes("max_depth = 1"), ".codex/config.toml must set max_depth = 1");
assert(config.includes("job_max_runtime_seconds = 1800"), ".codex/config.toml must set job_max_runtime_seconds = 1800");

for (const agent of requiredAgents) {
  const agentConfig = fs.readFileSync(path.join(root, `sample-repo-files/.codex/agents/${agent}.toml`), "utf8");
  assert(agentConfig.includes(`name = "${agent}"`), `${agent}.toml must define its name`);
  assert(agentConfig.includes("developer_instructions"), `${agent}.toml must define developer_instructions`);
  assert(agentConfig.includes('sandbox_mode = "read-only"'), `${agent}.toml must set read-only sandbox_mode`);
}

const sampleSource = path.join(root, "sample-repo-files");
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "codex-agent-platform-check-"));
const tempRepo = path.join(tempRoot, "sample-repo-files");
copyDir(sampleSource, tempRepo);

const { agentAddInstructionAndQueue } = require(path.join(root, "mcp-server/server.js"));
const result = agentAddInstructionAndQueue({
  repoRoot: tempRepo,
  title: "Inspect agent queue system",
  instructions: "Inspect the queue-worker sample repo. Do not edit source code. Report what files are involved and what validation commands should be run.",
  priority: "normal",
  metadata: {
    kind: "smoke-test",
    source: "scripts/smoke-queue.js",
    generatedBy: "scripts/check.js"
  },
  acceptanceCriteria: [
    "AGENT_TASK block is appended",
    ".agent/jobs/queued/*.json is created",
    "queued job has subagentsEnabled: true",
    "queued job prompt mentions code_researcher, test_triager, docs_researcher, reviewer"
  ]
});

assert(result.subagentsEnabled === true, "queue result must be subagent-enabled");
const queuedJobPath = path.join(tempRepo, result.queuedJob);
assert(fs.existsSync(queuedJobPath), "queued job JSON was not created");
const job = JSON.parse(fs.readFileSync(queuedJobPath, "utf8"));
assert(job.subagentsEnabled === true, "job JSON must include subagentsEnabled: true");
assert(job.metadata.kind === "smoke-test", "job JSON must include smoke-test metadata");
assert(job.metadata.source === "scripts/smoke-queue.js", "job JSON must include smoke source metadata");
for (const agent of requiredAgents) {
  assert(job.prompt.includes(agent), `job prompt must mention ${agent}`);
  assert(job.subagents.includes(agent), `job subagents must include ${agent}`);
}

const taskDir = path.join(tempRepo, result.taskDir);
for (const artifact of ["task.json", "subagents.md", "implementation.md", "review.md", "status.json", "prompt.md", "pr.md", "pr.json"]) {
  assert(fs.existsSync(path.join(taskDir, artifact)), `missing task artifact ${artifact}`);
}

const inbox = fs.readFileSync(path.join(tempRepo, ".agent/inbox.md"), "utf8");
assert(inbox.includes("AGENT_TASK"), "inbox must contain AGENT_TASK block");

fs.rmSync(tempRoot, { recursive: true, force: true });

run("node", ["scripts/validate-pr-lane.js"]);
run("node", ["scripts/smoke-pr-dry-run.js"]);

process.stdout.write("check passed\n");
