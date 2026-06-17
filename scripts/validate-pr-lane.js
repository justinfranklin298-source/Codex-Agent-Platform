const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");

const { finalizePrLane, normalizePrAutomation, planPrLane, preparePrLane } = require("../mcp-server/pr-lane");

function fail(message) {
  process.stderr.write(`validate-pr-lane failed: ${message}\n`);
  process.exit(1);
}

function assert(condition, message) {
  if (!condition) {
    fail(message);
  }
}

function run(command, args, cwd) {
  return childProcess.execFileSync(command, args, {
    cwd,
    encoding: "utf8",
    stdio: "pipe"
  }).trim();
}

function initRepo(repoRoot) {
  run("git", ["init"], repoRoot);
  run("git", ["config", "user.name", "Codex Test"], repoRoot);
  run("git", ["config", "user.email", "codex@example.invalid"], repoRoot);
  run("git", ["add", "."], repoRoot);
  run("git", ["commit", "-m", "temp baseline"], repoRoot);
  run("git", ["branch", "-M", "main"], repoRoot);
}

function createSampleRepo(prefix, taskId) {
  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const sampleRoot = path.join(tempRoot, "sample-repo-files");
  const job = {
    taskId,
    jobId: `job-${taskId}`,
    title: "PR lane smoke",
    taskDir: `.agent/tasks/${taskId}`,
    statusFile: `.agent/tasks/${taskId}/status.json`
  };

  fs.mkdirSync(path.join(sampleRoot, ".agent", "tasks", taskId), { recursive: true });
  fs.writeFileSync(path.join(tempRoot, "README.md"), "# temp\n", "utf8");
  fs.writeFileSync(path.join(sampleRoot, "AGENTS.md"), "# temp sample\n", "utf8");
  fs.writeFileSync(path.join(sampleRoot, job.taskDir, "task.json"), JSON.stringify(job, null, 2), "utf8");
  fs.writeFileSync(path.join(sampleRoot, job.statusFile), JSON.stringify({ status: "queued" }, null, 2), "utf8");
  initRepo(tempRoot);

  return { tempRoot, sampleRoot, job };
}

function installFakeGh(fakeBin, url) {
  fs.mkdirSync(fakeBin, { recursive: true });
  if (process.platform === "win32") {
    fs.writeFileSync(
      path.join(fakeBin, "gh.cmd"),
      `@echo off\r\necho %* > "%~dp0gh-args.txt"\r\necho ${url}\r\n`,
      "utf8"
    );
  } else {
    const ghPath = path.join(fakeBin, "gh");
    fs.writeFileSync(
      ghPath,
      `#!/usr/bin/env sh\nDIR="$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"\nprintf '%s\\n' "$*" > "$DIR/gh-args.txt"\necho ${url}\n`,
      "utf8"
    );
    fs.chmodSync(ghPath, 0o755);
  }
}

const job = {
  taskId: "20260614T000000Z-pr-lane-smoke",
  jobId: "job-20260614T000000Z-pr-lane-smoke",
  title: "PR lane smoke"
};

const normalized = normalizePrAutomation(
  {
    enabled: true,
    dryRun: true,
    mode: "worktree"
  },
  job
);

assert(normalized.enabled === true, "PR automation should be enabled");
assert(normalized.dryRun === true, "PR automation should default to dry-run");
assert(normalized.openPullRequest === false, "dry-run should not open a pull request");
assert(normalized.pushBranch === false, "dry-run should not push a branch");
assert(normalized.draftPullRequest === true, "PR lane should create draft pull requests");
assert(normalized.branchName.includes(job.taskId.toLowerCase()), "branch should include task id");

const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "codex-agent-platform-pr-lane-"));
const sampleRoot = path.join(tempRoot, "sample-repo-files");
fs.mkdirSync(sampleRoot, { recursive: true });
fs.writeFileSync(path.join(tempRoot, "README.md"), "# temp\n", "utf8");
fs.writeFileSync(path.join(sampleRoot, "AGENTS.md"), "# temp sample\n", "utf8");
initRepo(tempRoot);

const plan = planPrLane({
  repoRoot: sampleRoot,
  job,
  automationInput: normalized
});

assert(plan.automation.enabled === true, "plan should keep PR automation enabled");
assert(plan.automation.dryRun === true, "plan should be dry-run");
assert(plan.gitRoot === tempRoot, "plan should resolve temp git root");
assert(plan.relativeRepoRoot === "sample-repo-files", "plan should preserve nested repo root");
assert(plan.codexRepoRoot.endsWith(path.join(plan.worktreeRoot, "sample-repo-files")), "plan should run Codex in nested sample repo");
assert(plan.wouldRun.some((command) => command.includes("git worktree add")), "plan should include worktree creation");
assert(plan.wouldRun.some((command) => command.includes("codex exec")), "plan should include parent codex exec");
assert(!plan.wouldRun.some((command) => command.includes("merge")), "plan must not include merge");

fs.rmSync(tempRoot, { recursive: true, force: true });

const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === "path") || "PATH";
const previousPath = process.env[pathKey] || "";

const liveTaskId = "20260614T000001Z-pr-live-smoke";
const live = createSampleRepo("codex-agent-platform-pr-live-", liveTaskId);
const fakeBin = path.join(live.tempRoot, "fake-bin");
const fakeUrl = "https://example.invalid/pull/1";
installFakeGh(fakeBin, fakeUrl);
process.env[pathKey] = `${fakeBin}${path.delimiter}${previousPath}`;

live.job.prAutomation = {
  enabled: true,
  dryRun: false,
  mode: "worktree",
  baseBranch: "main",
  branchPrefix: "codex/job-",
  pushBranch: false,
  openPullRequest: true,
  validationCommands: ["node -e \"process.exit(0)\""]
};

const context = preparePrLane({
  repoRoot: live.sampleRoot,
  job: live.job,
  workerOptions: {
    allowPr: true,
    dryRun: false
  }
});
fs.writeFileSync(path.join(context.worktreeRoot, "change.txt"), "change\n", "utf8");
const prResult = finalizePrLane({
  repoRoot: live.sampleRoot,
  job: live.job,
  context
});

assert(prResult.commitCreated === true, "non-dry-run validation should create a commit in the temp worktree");
assert(prResult.pullRequestOpened === true, "non-dry-run validation should exercise gh pr create");
assert(prResult.pullRequestUrl === fakeUrl, "fake gh URL should be captured");
assert(prResult.status === "opened", "successful fake gh path should report opened");
assert(fs.existsSync(path.join(live.sampleRoot, live.job.taskDir, "pr.json")), "live validation should write task pr.json");
assert(fs.existsSync(path.join(live.sampleRoot, ".agent", "pr", "opened", `${live.job.jobId}.json`)), "live validation should write opened PR metadata");
assert(fs.existsSync(path.join(live.sampleRoot, ".agent", "pr", "index.json")), "live validation should write PR index");

const openedRecord = JSON.parse(fs.readFileSync(path.join(live.sampleRoot, ".agent", "pr", "opened", `${live.job.jobId}.json`), "utf8"));
assert(openedRecord.schema === "codex-agent-pr/v1", "opened record should declare schema");
assert(openedRecord.status === "opened", "opened record should have opened status");
assert(openedRecord.pullRequest.url === fakeUrl, "opened record should include PR URL");
assert(openedRecord.pullRequest.draft === true, "opened record should mark PR as draft");
assert(openedRecord.safety.merged === false, "opened record should mark merged false");
assert(openedRecord.safety.deployed === false, "opened record should mark deployed false");
assert(openedRecord.humanReview.required === true, "opened record should require human review");
assert(openedRecord.humanReview.mergeAllowedByAgent === false, "opened record should forbid agent merge");

const indexRecord = JSON.parse(fs.readFileSync(path.join(live.sampleRoot, ".agent", "pr", "index.json"), "utf8"));
assert(indexRecord.opened.some((item) => item.jobId === live.job.jobId), "index should include opened job");
const fakeGhArgs = fs.readFileSync(path.join(fakeBin, "gh-args.txt"), "utf8");
assert(fakeGhArgs.includes("--draft"), "fake gh should receive --draft");

process.env[pathKey] = previousPath;
fs.rmSync(live.tempRoot, { recursive: true, force: true });

const failingTaskId = "20260614T000002Z-pr-validation-failure";
const failing = createSampleRepo("codex-agent-platform-pr-fail-", failingTaskId);
failing.job.prAutomation = {
  enabled: true,
  dryRun: false,
  mode: "worktree",
  baseBranch: "main",
  branchPrefix: "codex/job-",
  pushBranch: false,
  openPullRequest: true,
  validationCommands: ["node -e \"process.exit(7)\""]
};

const failingContext = preparePrLane({
  repoRoot: failing.sampleRoot,
  job: failing.job,
  workerOptions: {
    allowPr: true,
    dryRun: false
  }
});
fs.writeFileSync(path.join(failingContext.worktreeRoot, "change.txt"), "change\n", "utf8");
const headBeforeFailure = run("git", ["rev-parse", "HEAD"], failingContext.worktreeRoot);
let validationFailed = false;
try {
  finalizePrLane({
    repoRoot: failing.sampleRoot,
    job: failing.job,
    context: failingContext
  });
} catch (error) {
  validationFailed = true;
  assert(error.prFailure, "validation failure should expose PR failure metadata");
  assert(error.prFailure.status === "validation_failed", "failure status should be validation_failed");
}
const headAfterFailure = run("git", ["rev-parse", "HEAD"], failingContext.worktreeRoot);
assert(validationFailed, "failing validation should throw");
assert(headBeforeFailure === headAfterFailure, "validation failure must not create a commit");
assert(!fs.existsSync(path.join(failing.sampleRoot, ".agent", "pr", "opened", `${failing.job.jobId}.json`)), "validation failure must not write opened metadata");
const failedPath = path.join(failing.sampleRoot, ".agent", "pr", "failed", `${failing.job.jobId}.json`);
assert(fs.existsSync(failedPath), "validation failure should write failed metadata");
const failedRecord = JSON.parse(fs.readFileSync(failedPath, "utf8"));
assert(failedRecord.status === "validation_failed", "failed metadata should record validation_failed");
assert(failedRecord.safety.committed === false, "validation failure should not be committed");
assert(failedRecord.safety.pushed === false, "validation failure should not be pushed");
assert(failedRecord.safety.prOpened === false, "validation failure should not open PR");
assert(failedRecord.validation.reportPath, "validation failure should preserve validation report path");
assert(failedRecord.patchPath, "validation failure should preserve a patch when possible");
assert(fs.existsSync(path.join(failing.sampleRoot, failedRecord.validation.reportPath)), "validation report should exist");
assert(fs.existsSync(path.join(failing.sampleRoot, failedRecord.patchPath)), "preserved patch should exist");

fs.rmSync(failing.tempRoot, { recursive: true, force: true });

process.stdout.write("validate-pr-lane passed\n");
