const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");

const root = path.resolve(__dirname, "..");
const sourceSample = path.join(root, "sample-repo-files");
const { agentAddInstructionAndQueue } = require("../mcp-server/server.js");
const { processQueuedJob } = require("../mcp-server/worker.js");

function fail(message) {
  process.stderr.write(`smoke-pr-dry-run failed: ${message}\n`);
  process.exit(1);
}

function assert(condition, message) {
  if (!condition) {
    fail(message);
  }
}

function run(command, args, cwd) {
  childProcess.execFileSync(command, args, {
    cwd,
    stdio: "pipe"
  });
}

async function main() {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "codex-agent-platform-pr-smoke-"));
  const tempSample = path.join(tempRoot, "sample-repo-files");
  fs.cpSync(sourceSample, tempSample, {
    recursive: true,
    force: true
  });

  run("git", ["init"], tempRoot);
  run("git", ["config", "user.name", "Codex Test"], tempRoot);
  run("git", ["config", "user.email", "codex@example.invalid"], tempRoot);
  run("git", ["add", "."], tempRoot);
  run("git", ["commit", "-m", "temp baseline"], tempRoot);
  run("git", ["branch", "-M", "main"], tempRoot);

  const queued = agentAddInstructionAndQueue({
    repoRoot: tempSample,
    title: "PR lane dry run",
    instructions: "Exercise the PR automation dry-run lane. Do not edit source code.",
    priority: "normal",
    metadata: {
      kind: "smoke-test",
      source: "scripts/smoke-pr-dry-run.js"
    },
    prAutomation: {
      enabled: true,
      dryRun: true,
      mode: "worktree",
      baseBranch: "main",
      branchPrefix: "codex/job-",
      validationCommands: ["npm run check"]
    },
    acceptanceCriteria: [
      "PR automation dry-run artifacts are created",
      "No branch, commit, push, or pull request is created",
      "v0.1.0 queue behavior is preserved"
    ]
  });

  const queuedJobPath = path.join(tempSample, queued.queuedJob);
  const result = await processQueuedJob(tempSample, queuedJobPath, {
    dryRun: true,
    allowPr: false
  });

  assert(result.status === "done", "dry-run worker should finish done");
  const doneJob = JSON.parse(fs.readFileSync(result.finalPath, "utf8"));
  assert(doneJob.prResult, "done job should include PR result");
  assert(doneJob.prResult.status === "dry-run", "PR result should be dry-run");
  assert(doneJob.prResult.dryRun === true, "PR result should report dryRun true");
  assert(doneJob.prResult.wouldRun.some((command) => command.includes("git worktree add")), "PR result should plan a worktree");

  const prJsonPath = path.join(tempSample, queued.taskDir, "pr.json");
  const prMdPath = path.join(tempSample, queued.taskDir, "pr.md");
  assert(fs.existsSync(prJsonPath), "pr.json should exist");
  assert(fs.existsSync(prMdPath), "pr.md should exist");
  assert(!fs.existsSync(path.join(tempSample, ".agent", "pr", "opened")), "dry-run should not write opened PR metadata");
  assert(!fs.existsSync(path.join(tempSample, ".agent", "pr", "failed")), "dry-run should not write failed PR metadata");

  const branches = childProcess.execFileSync("git", ["branch", "--list"], {
    cwd: tempRoot,
    encoding: "utf8"
  });
  assert(!branches.includes("codex/job-"), "dry-run should not create a branch");

  fs.rmSync(tempRoot, { recursive: true, force: true });

  process.stdout.write("smoke-pr-dry-run passed\n");
}

main().catch((error) => {
  process.stderr.write(`${error.stack || error.message}\n`);
  process.exitCode = 1;
});
