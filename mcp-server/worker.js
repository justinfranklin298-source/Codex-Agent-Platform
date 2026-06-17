const { spawn } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");
const { finalizePrLane, preparePrLane, writePrFailure } = require("./pr-lane");

const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..", "sample-repo-files");
const REQUIRED_SUBAGENTS = ["code_researcher", "test_triager", "docs_researcher", "reviewer"];

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function writeJson(filePath, value) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function appendStatus(repoRoot, text) {
  const statusPath = path.join(repoRoot, ".agent", "status.md");
  ensureDir(path.dirname(statusPath));
  fs.appendFileSync(statusPath, `${text}\n`, "utf8");
}

function updateTaskStatus(repoRoot, job, patch) {
  if (!job.statusFile) {
    return;
  }

  const statusPath = path.join(repoRoot, job.statusFile);
  const current = fs.existsSync(statusPath) ? readJson(statusPath) : {};
  writeJson(statusPath, {
    ...current,
    ...patch,
    updatedAt: new Date().toISOString()
  });
}

function parseArgs(argv) {
  const options = {
    repoRoot: DEFAULT_REPO_ROOT,
    once: false,
    dryRun: false,
    allowPr: false,
    intervalMs: 5000
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--repo") {
      options.repoRoot = path.resolve(argv[index + 1]);
      index += 1;
    } else if (arg === "--once") {
      options.once = true;
    } else if (arg === "--dry-run") {
      options.dryRun = true;
    } else if (arg === "--allow-pr") {
      options.allowPr = true;
    } else if (arg === "--interval-ms") {
      options.intervalMs = Number(argv[index + 1]);
      index += 1;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

function jobsDir(repoRoot, state) {
  return path.join(repoRoot, ".agent", "jobs", state);
}

function listQueuedJobs(repoRoot) {
  const queuedDir = jobsDir(repoRoot, "queued");
  ensureDir(queuedDir);

  return fs
    .readdirSync(queuedDir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => path.join(queuedDir, name));
}

function validateJob(job) {
  if (!job.jobId || !job.taskId || !job.prompt) {
    throw new Error("Job is missing jobId, taskId, or prompt");
  }
  if (job.subagentsEnabled !== true) {
    throw new Error("Job must include subagentsEnabled: true");
  }

  for (const name of REQUIRED_SUBAGENTS) {
    if (!job.prompt.includes(name)) {
      throw new Error(`Job prompt must reference ${name}`);
    }
  }
}

function runCodexExec({ repoRoot, prompt, stdoutPath, stderrPath, lastMessagePath }) {
  return new Promise((resolve, reject) => {
    const codexArgs = [
      "exec",
      "--sandbox",
      "workspace-write",
      "-c",
      "approval_policy=never",
      "--cd",
      repoRoot,
      "--output-last-message",
      lastMessagePath,
      "-"
    ];
    const command = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "codex";
    const args = process.platform === "win32" ? ["/d", "/s", "/c", "codex", ...codexArgs] : codexArgs;

    const child = spawn(command, args, {
      cwd: repoRoot,
      stdio: ["pipe", "pipe", "pipe"],
      shell: false
    });

    const stdout = fs.createWriteStream(stdoutPath, { flags: "a" });
    const stderr = fs.createWriteStream(stderrPath, { flags: "a" });

    child.stdout.pipe(stdout);
    child.stderr.pipe(stderr);

    child.on("error", (error) => {
      stdout.end();
      stderr.end();
      reject(error);
    });

    child.on("close", (code) => {
      stdout.end();
      stderr.end();
      resolve(code);
    });

    child.stdin.write(prompt);
    child.stdin.end();
  });
}

async function processQueuedJob(repoRoot, queuedJobPath, options = {}) {
  ensureDir(jobsDir(repoRoot, "running"));
  ensureDir(jobsDir(repoRoot, "done"));
  ensureDir(jobsDir(repoRoot, "failed"));
  ensureDir(path.join(repoRoot, ".agent", "runs"));

  const fileName = path.basename(queuedJobPath);
  const runningPath = path.join(jobsDir(repoRoot, "running"), fileName);
  fs.renameSync(queuedJobPath, runningPath);

  const job = readJson(runningPath);
  validateJob(job);

  const runId = `${new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z")}-${job.jobId}`;
  const runDir = path.join(repoRoot, ".agent", "runs");
  const stdoutPath = path.join(runDir, `${runId}.stdout.log`);
  const stderrPath = path.join(runDir, `${runId}.stderr.log`);
  const promptPath = path.join(runDir, `${runId}.prompt.md`);
  const lastMessagePath = path.join(runDir, `${runId}.last-message.md`);
  const startedAt = new Date().toISOString();

  const runningJob = {
    ...job,
    status: "running",
    runId,
    startedAt,
    logs: {
      stdout: `.agent/runs/${path.basename(stdoutPath)}`,
      stderr: `.agent/runs/${path.basename(stderrPath)}`,
      prompt: `.agent/runs/${path.basename(promptPath)}`,
      lastMessage: `.agent/runs/${path.basename(lastMessagePath)}`
    }
  };

  writeJson(runningPath, runningJob);
  fs.writeFileSync(promptPath, runningJob.prompt, "utf8");
  appendStatus(repoRoot, `- ${startedAt} started ${job.jobId} for ${job.taskId}`);
  updateTaskStatus(repoRoot, runningJob, {
    status: "running",
    jobStatus: "running",
    runId,
    startedAt
  });

  let exitCode = 0;
  let errorMessage = null;
  let prContext = null;
  let prFailure = null;
  let executionRepoRoot = repoRoot;

  try {
    if (runningJob.prAutomation && runningJob.prAutomation.enabled) {
      prContext = preparePrLane({
        repoRoot,
        job: runningJob,
        workerOptions: options
      });
      executionRepoRoot = prContext.executionRepoRoot || repoRoot;
      appendStatus(repoRoot, `- ${new Date().toISOString()} prepared PR lane ${runningJob.jobId} branch=${prContext.automation.branchName} dryRun=${prContext.effectiveDryRun}`);
      updateTaskStatus(repoRoot, runningJob, {
        prAutomationStatus: prContext.effectiveDryRun ? "dry-run-prepared" : "prepared",
        prBranch: prContext.automation.branchName,
        prDryRun: prContext.effectiveDryRun
      });
    }
  } catch (error) {
    exitCode = 1;
    errorMessage = error.message;
    fs.appendFileSync(stderrPath, `${error.message}\n`, "utf8");
    if (runningJob.prAutomation && runningJob.prAutomation.enabled) {
      try {
        prFailure = writePrFailure({
          repoRoot,
          job: runningJob,
          context: error.prContext || prContext,
          status: "manual_review_required",
          error,
          logs: runningJob.logs,
          notes: ["PR lane preparation failed before Codex ran."]
        });
      } catch (metadataError) {
        fs.appendFileSync(stderrPath, `failed to write PR failure metadata: ${metadataError.message}\n`, "utf8");
      }
    }
  }

  if (exitCode !== 0) {
    // Preparation failed. Preserve the error and move the job to failed below.
  } else if (options.dryRun || (prContext && prContext.effectiveDryRun)) {
    fs.writeFileSync(stdoutPath, "dry run: codex exec was not invoked\n", "utf8");
    fs.writeFileSync(stderrPath, "", "utf8");
    fs.writeFileSync(lastMessagePath, "Dry run completed without invoking Codex.\n", "utf8");
  } else {
    try {
      exitCode = await runCodexExec({
        repoRoot: executionRepoRoot,
        prompt: runningJob.prompt,
        stdoutPath,
        stderrPath,
        lastMessagePath
      });
    } catch (error) {
      exitCode = 1;
      errorMessage = error.message;
      fs.appendFileSync(stderrPath, `${error.message}\n`, "utf8");
    }
  }

  if (exitCode !== 0 && prContext && prContext.enabled && !prFailure) {
    try {
      prFailure = writePrFailure({
        repoRoot,
        job: runningJob,
        context: prContext,
        status: "codex_failed",
        error: errorMessage ? new Error(errorMessage) : null,
        logs: runningJob.logs,
        notes: ["Parent Codex exited non-zero before PR validation, commit, push, or pull request creation."]
      });
      appendStatus(repoRoot, `- ${new Date().toISOString()} PR lane failed ${runningJob.jobId} status=${prFailure.status}`);
    } catch (metadataError) {
      fs.appendFileSync(stderrPath, `failed to write PR failure metadata: ${metadataError.message}\n`, "utf8");
    }
  }

  let prResult = null;
  if (exitCode === 0 && prContext && prContext.enabled) {
    try {
      prResult = finalizePrLane({
        repoRoot,
        job: runningJob,
        context: prContext
      });
      appendStatus(repoRoot, `- ${new Date().toISOString()} PR lane ${prResult.status} ${runningJob.jobId} branch=${prResult.branchName}`);
      updateTaskStatus(repoRoot, runningJob, {
        prAutomationStatus: prResult.status,
        prBranch: prResult.branchName,
        prDryRun: prResult.dryRun,
        prUrl: prResult.pullRequestUrl || null,
        prCommit: prResult.commit || null,
        prArtifacts: prResult.artifacts || null
      });
    } catch (error) {
      exitCode = 1;
      errorMessage = error.message;
      prFailure = error.prFailure || null;
      if (!prFailure) {
        try {
          prFailure = writePrFailure({
            repoRoot,
            job: runningJob,
            context: prContext,
            status: "manual_review_required",
            error,
            logs: runningJob.logs,
            notes: ["PR finalization failed before a complete opened-PR record was produced."]
          });
        } catch (metadataError) {
          fs.appendFileSync(stderrPath, `failed to write PR failure metadata: ${metadataError.message}\n`, "utf8");
        }
      }
      fs.appendFileSync(stderrPath, `${error.message}\n`, "utf8");
      if (prFailure) {
        appendStatus(repoRoot, `- ${new Date().toISOString()} PR lane failed ${runningJob.jobId} status=${prFailure.status}`);
        updateTaskStatus(repoRoot, runningJob, {
          prAutomationStatus: prFailure.status,
          prBranch: prFailure.branchName || prFailure.branch || null,
          prDryRun: prFailure.dryRun,
          prUrl: prFailure.pullRequestUrl || null,
          prCommit: prFailure.commit || null,
          prArtifacts: prFailure.artifacts || prFailure.artifactPaths || null
        });
      }
    }
  }

  const completedAt = new Date().toISOString();
  const finalState = exitCode === 0 ? "done" : "failed";
  const finalPath = path.join(jobsDir(repoRoot, finalState), fileName);
  const prOutcome = prResult || prFailure;
  const finalJob = {
    ...runningJob,
    status: finalState,
    completedAt,
    exitCode,
    error: errorMessage,
    prResult: prOutcome
  };

  writeJson(runningPath, finalJob);
  fs.renameSync(runningPath, finalPath);
  appendStatus(repoRoot, `- ${completedAt} ${finalState} ${job.jobId} for ${job.taskId} exitCode=${exitCode}`);
  const finalTaskPatch = {
    status: finalState,
    jobStatus: finalState,
    completedAt,
    exitCode,
    error: errorMessage,
    logs: finalJob.logs
  };
  if (prOutcome) {
    Object.assign(finalTaskPatch, {
      prAutomationStatus: prOutcome.status,
      prBranch: prOutcome.branchName || prOutcome.branch || null,
      prDryRun: prOutcome.dryRun,
      prUrl: prOutcome.pullRequestUrl || null,
      prCommit: prOutcome.commit || null,
      prArtifacts: prOutcome.artifacts || prOutcome.artifactPaths || null
    });
  }
  updateTaskStatus(repoRoot, finalJob, finalTaskPatch);

  return {
    jobId: job.jobId,
    taskId: job.taskId,
    status: finalState,
    exitCode,
    finalPath
  };
}

async function runWorker(options) {
  const repoRoot = path.resolve(options.repoRoot);
  const queued = listQueuedJobs(repoRoot);

  if (queued.length === 0) {
    return null;
  }

  return processQueuedJob(repoRoot, queued[0], options);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));

  do {
    const result = await runWorker(options);
    if (result) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else if (options.once) {
      process.stdout.write("No queued jobs found.\n");
    }

    if (options.once) {
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, options.intervalMs));
  } while (true);
}

if (require.main === module) {
  main().catch((error) => {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  DEFAULT_REPO_ROOT,
  listQueuedJobs,
  parseArgs,
  processQueuedJob,
  runCodexExec,
  runWorker,
  validateJob
};
