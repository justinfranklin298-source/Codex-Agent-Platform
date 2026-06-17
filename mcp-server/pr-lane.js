const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const {
  ensureDir,
  ensureInside,
  findGitRoot,
  isCommandAvailable,
  runGit
} = require("./git-utils");

const PR_SCHEMA = "codex-agent-pr/v1";
const PR_INDEX_SCHEMA = "codex-agent-pr-index/v1";
const VALIDATION_SCHEMA = "codex-agent-pr-validation/v1";
const OUTPUT_LIMIT = 20000;

const DEFAULT_PR_AUTOMATION = {
  enabled: false,
  dryRun: true,
  mode: "worktree",
  baseBranch: "main",
  branchPrefix: "codex/job-",
  remote: "origin",
  pushBranch: false,
  openPullRequest: false,
  validationCommands: ["npm run check"]
};

const SECRET_PATTERNS = [
  { name: "openai_api_key", regex: /\bsk-[A-Za-z0-9_-]{20,}\b/ },
  { name: "private_key", regex: /-----BEGIN (?:RSA |OPENSSH |EC |)?PRIVATE KEY-----/ },
  { name: "github_token", regex: /\b(?:ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { name: "slack_token", regex: /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/ },
  { name: "aws_access_key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "generic_secret_assignment", regex: /\b(?:password|api[_-]?key|secret|token)\b\s*[:=]\s*["']?[A-Za-z0-9_./+=-]{20,}/i }
];

function nowIso() {
  return new Date().toISOString();
}

function truncateOutput(value) {
  const text = String(value || "");
  if (text.length <= OUTPUT_LIMIT) {
    return text;
  }
  return `${text.slice(0, OUTPUT_LIMIT)}\n[truncated ${text.length - OUTPUT_LIMIT} bytes]`;
}

function toPosix(value) {
  return String(value || "").replace(/\\/g, "/");
}

function slugify(value) {
  return String(value || "job")
    .toLowerCase()
    .replace(/[^a-z0-9/_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^[-/]+|[-/]+$/g, "")
    .slice(0, 96) || "job";
}

function normalizeBoolean(value, fallback) {
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") {
      return true;
    }
    if (value.toLowerCase() === "false") {
      return false;
    }
  }
  return fallback;
}

function normalizeValidationCommands(value) {
  if (!value) {
    return [...DEFAULT_PR_AUTOMATION.validationCommands];
  }
  if (Array.isArray(value)) {
    return value.map((item) => String(item).trim()).filter(Boolean);
  }
  if (typeof value === "string") {
    return value
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
  }
  return [...DEFAULT_PR_AUTOMATION.validationCommands];
}

function normalizePrAutomation(input = {}, job = {}) {
  const enabled = normalizeBoolean(input.enabled, false);
  const dryRun = normalizeBoolean(input.dryRun, true);
  const mode = input.mode === "branch" ? "branch" : "worktree";
  const branchPrefix = String(input.branchPrefix || DEFAULT_PR_AUTOMATION.branchPrefix);
  const branchName = slugify(input.branchName || `${branchPrefix}${job.taskId || "task"}`);
  const baseBranch = slugify(input.baseBranch || DEFAULT_PR_AUTOMATION.baseBranch);
  const remote = String(input.remote || DEFAULT_PR_AUTOMATION.remote);
  const pushBranch = normalizeBoolean(input.pushBranch, enabled && !dryRun);
  const openPullRequest = normalizeBoolean(input.openPullRequest, enabled && !dryRun);

  return {
    enabled,
    dryRun,
    mode,
    baseBranch,
    branchPrefix,
    branchName,
    remote,
    pushBranch,
    openPullRequest,
    draftPullRequest: true,
    validationCommands: normalizeValidationCommands(input.validationCommands),
    commitMessage: String(input.commitMessage || `Codex job: ${job.title || job.taskId || "queued task"}`),
    prTitle: String(input.prTitle || `Codex job: ${job.title || job.taskId || "queued task"}`),
    prBody: String(input.prBody || defaultPrBody(job))
  };
}

function defaultPrBody(job) {
  return [
    `Automated Codex PR for queued job ${job.jobId || "unknown"}.`,
    "",
    `Task: ${job.taskId || "unknown"}`,
    "",
    "Safety:",
    "- This automation never merges PRs.",
    "- This automation never deploys.",
    "- Human review is required before merge."
  ].join("\n");
}

function safeGitStdout(args, cwd, fallback = null) {
  try {
    return runGit(args, cwd).stdout.trim();
  } catch (_error) {
    return fallback;
  }
}

function remoteInfo(context) {
  const remote = context.automation.remote;
  const remoteUrl = safeGitStdout(["remote", "get-url", remote], context.gitRoot, null);
  const parsed = parseRemoteUrl(remoteUrl);

  return {
    owner: parsed.owner,
    name: parsed.name,
    remote,
    remoteUrl,
    baseBranch: context.automation.baseBranch
  };
}

function parseRemoteUrl(remoteUrl) {
  if (!remoteUrl) {
    return { owner: null, name: null };
  }

  const cleaned = remoteUrl.trim().replace(/\.git$/, "");
  const match =
    cleaned.match(/^git@github\.com:([^/]+)\/(.+)$/) ||
    cleaned.match(/^https?:\/\/github\.com\/([^/]+)\/(.+)$/) ||
    cleaned.match(/^ssh:\/\/git@github\.com\/([^/]+)\/(.+)$/);

  if (!match) {
    return { owner: null, name: null };
  }

  return {
    owner: match[1],
    name: match[2]
  };
}

function relativeArtifact(repoRoot, filePath) {
  if (!filePath) {
    return null;
  }
  return toPosix(path.relative(repoRoot, filePath));
}

function prRoot(repoRoot) {
  return path.join(repoRoot, ".agent", "pr");
}

function prMetadataPath(repoRoot, bucket, jobId) {
  return path.join(prRoot(repoRoot), bucket, `${jobId}.json`);
}

function taskArtifactPaths(repoRoot, job) {
  if (!job.taskDir) {
    return {
      taskPrJson: null,
      taskPrMd: null
    };
  }

  return {
    taskPrJson: toPosix(path.join(job.taskDir, "pr.json")),
    taskPrMd: toPosix(path.join(job.taskDir, "pr.md"))
  };
}

function writeJson(filePath, value) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

function readJsonIfExists(filePath, fallback) {
  if (!fs.existsSync(filePath)) {
    return fallback;
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function updatePrIndex(repoRoot, bucket, record) {
  const indexPath = path.join(prRoot(repoRoot), "index.json");
  const index = readJsonIfExists(indexPath, {
    schema: PR_INDEX_SCHEMA,
    updatedAt: null,
    opened: [],
    failed: []
  });

  const entry = {
    jobId: record.jobId,
    taskId: record.taskId,
    status: record.status,
    title: record.title,
    branch: record.branch,
    baseBranch: record.baseBranch,
    updatedAt: record.updatedAt,
    artifactPath: record.artifactPaths.metadataJson,
    pullRequestUrl: record.pullRequest ? record.pullRequest.url : null
  };

  index.opened = (index.opened || []).filter((item) => item.jobId !== record.jobId);
  index.failed = (index.failed || []).filter((item) => item.jobId !== record.jobId);
  index[bucket] = [...(index[bucket] || []), entry].sort((left, right) => String(left.updatedAt).localeCompare(String(right.updatedAt)));
  index.updatedAt = nowIso();

  writeJson(indexPath, index);
}

function writeCentralPrRecord(repoRoot, bucket, record) {
  const metadataPath = prMetadataPath(repoRoot, bucket, record.jobId);
  record.artifactPaths.metadataJson = relativeArtifact(repoRoot, metadataPath);
  writeJson(metadataPath, record);
  updatePrIndex(repoRoot, bucket, record);
  return record.artifactPaths.metadataJson;
}

function planPrLane({ repoRoot, job, automationInput = {} }) {
  const gitRoot = findGitRoot(repoRoot);
  const relativeRepoRoot = path.relative(gitRoot, path.resolve(repoRoot)) || ".";
  const automation = normalizePrAutomation(automationInput, job);
  const worktreeRoot = path.join(gitRoot, ".agent-worktrees", automation.branchName.replace(/[\\/]/g, "__"));
  const codexRepoRoot = relativeRepoRoot === "." ? worktreeRoot : path.join(worktreeRoot, relativeRepoRoot);
  const baseSha = safeGitStdout(["rev-parse", automation.baseBranch], gitRoot, null);

  ensureInside(gitRoot, worktreeRoot);

  return {
    automation,
    gitRoot,
    relativeRepoRoot: toPosix(relativeRepoRoot),
    worktreeRoot,
    codexRepoRoot,
    baseSha,
    wouldRun: [
      `git worktree add -b ${automation.branchName} ${worktreeRoot} ${automation.baseBranch}`,
      `codex exec --sandbox workspace-write --cd ${codexRepoRoot} -`,
      ...automation.validationCommands.map((command) => `(cd ${worktreeRoot}) ${command}`),
      "git add -A",
      `git commit -m "${automation.commitMessage}"`,
      automation.pushBranch ? `git push -u ${automation.remote} ${automation.branchName}` : null,
      automation.openPullRequest ? `gh pr create --draft --base ${automation.baseBranch} --head ${automation.branchName}` : null
    ].filter(Boolean)
  };
}

function copyTaskContext(sourceRepoRoot, targetRepoRoot, job) {
  const sourceTaskDir = path.join(sourceRepoRoot, job.taskDir || "");
  const targetTaskDir = path.join(targetRepoRoot, job.taskDir || "");

  if (fs.existsSync(sourceTaskDir)) {
    ensureDir(path.dirname(targetTaskDir));
    fs.cpSync(sourceTaskDir, targetTaskDir, { recursive: true, force: true });
  }

  if (job.statusFile) {
    ensureDir(path.dirname(path.join(targetRepoRoot, job.statusFile)));
  }
}

function attachPrContextError(message, context) {
  const error = new Error(message);
  error.prContext = context;
  return error;
}

function preparePrLane({ repoRoot, job, workerOptions = {} }) {
  const plan = planPrLane({
    repoRoot,
    job,
    automationInput: job.prAutomation || {}
  });

  const effectiveDryRun = plan.automation.dryRun || workerOptions.dryRun === true;
  const allowed = workerOptions.allowPr === true;
  const plannedContext = {
    ...plan,
    enabled: plan.automation.enabled,
    effectiveDryRun,
    executionRepoRoot: effectiveDryRun ? repoRoot : plan.codexRepoRoot
  };

  if (!plan.automation.enabled) {
    return { ...plannedContext, enabled: false };
  }

  if (effectiveDryRun) {
    return plannedContext;
  }

  if (!allowed) {
    throw attachPrContextError("PR automation requires --allow-pr when dryRun is false", plannedContext);
  }

  if (fs.existsSync(plan.worktreeRoot)) {
    throw attachPrContextError(`planned worktree already exists: ${plan.worktreeRoot}`, plannedContext);
  }

  runGit(["worktree", "add", "-b", plan.automation.branchName, plan.worktreeRoot, plan.automation.baseBranch], plan.gitRoot);
  copyTaskContext(repoRoot, plan.codexRepoRoot, job);

  return plannedContext;
}

function runValidationCommands(commands, cwd, dryRun) {
  const startedAt = nowIso();
  const report = {
    schema: VALIDATION_SCHEMA,
    startedAt,
    completedAt: null,
    cwd,
    dryRun,
    passed: true,
    commands: [],
    blockingFailures: [],
    warnings: []
  };

  for (const command of commands) {
    if (dryRun) {
      report.commands.push({ command, cwd, result: "dry-run", exitCode: null });
      continue;
    }

    const commandStartedAt = nowIso();
    const result = childProcess.spawnSync(command, {
      cwd,
      encoding: "utf8",
      shell: true,
      stdio: "pipe"
    });
    const exitCode = result.status === null ? 1 : result.status;
    const commandResult = {
      command,
      cwd,
      result: exitCode === 0 && !result.error ? "passed" : "failed",
      exitCode,
      startedAt: commandStartedAt,
      completedAt: nowIso(),
      stdout: truncateOutput(result.stdout),
      stderr: truncateOutput(result.stderr),
      error: result.error ? result.error.message : null
    };

    report.commands.push(commandResult);

    if (commandResult.result !== "passed") {
      report.passed = false;
      report.blockingFailures.push({
        command,
        exitCode,
        error: commandResult.error,
        stderr: commandResult.stderr
      });
    }
  }

  report.completedAt = nowIso();
  return report;
}

function writeValidationReport(repoRoot, job, report) {
  const reportPath = path.join(prRoot(repoRoot), "reports", `${job.jobId}-validation.json`);
  report.reportPath = relativeArtifact(repoRoot, reportPath);
  writeJson(reportPath, report);
  return report.reportPath;
}

function parseStatusPorcelain(output) {
  return String(output || "")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const status = line.slice(0, 2);
      let filePath = line.length > 3 ? line.slice(3) : "";
      if (filePath.includes(" -> ")) {
        filePath = filePath.split(" -> ").pop();
      }
      return {
        status,
        path: filePath
      };
    });
}

function getWorktreeChangeSummary(worktreeRoot, baseSha = null) {
  const statusOutput = safeGitStdout(["status", "--porcelain"], worktreeRoot, "");
  let changedFiles = parseStatusPorcelain(statusOutput);
  let diffStat = safeGitStdout(["diff", "--stat"], worktreeRoot, "");

  if (baseSha) {
    const range = `${baseSha}..HEAD`;
    const names = safeGitStdout(["diff", "--name-only", range], worktreeRoot, "");
    const commitStat = safeGitStdout(["diff", "--stat", range], worktreeRoot, "");
    if (names) {
      changedFiles = names.split(/\r?\n/).filter(Boolean).map((filePath) => ({
        status: "committed",
        path: filePath
      }));
    }
    if (commitStat) {
      diffStat = commitStat;
    }
  }

  return {
    status: statusOutput,
    diffStat,
    changedFiles
  };
}

function scanChangedFilesForSecrets(worktreeRoot, changedFiles) {
  const findings = [];
  const skippedFiles = [];
  const scannedFiles = [];

  for (const file of changedFiles || []) {
    const relativePath = file.path;
    if (!relativePath || file.status.includes("D")) {
      continue;
    }

    const filePath = path.resolve(worktreeRoot, relativePath);
    const relative = path.relative(worktreeRoot, filePath);
    if (relative.startsWith("..") || path.isAbsolute(relative) || !fs.existsSync(filePath)) {
      continue;
    }

    const stat = fs.statSync(filePath);
    if (!stat.isFile()) {
      continue;
    }
    if (stat.size > 1024 * 1024) {
      skippedFiles.push({ path: toPosix(relativePath), reason: "larger than 1MB" });
      continue;
    }

    const text = fs.readFileSync(filePath, "utf8");
    scannedFiles.push(toPosix(relativePath));
    const lines = text.split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      for (const pattern of SECRET_PATTERNS) {
        if (pattern.regex.test(lines[index])) {
          findings.push({
            path: toPosix(relativePath),
            line: index + 1,
            pattern: pattern.name
          });
        }
      }
    }
  }

  return {
    passed: findings.length === 0,
    findings,
    scannedFiles,
    skippedFiles
  };
}

function capturePatch(repoRoot, job, context) {
  if (!context || !context.worktreeRoot || !fs.existsSync(context.worktreeRoot)) {
    return null;
  }

  const status = safeGitStdout(["status", "--porcelain"], context.worktreeRoot, "");
  const diff = safeGitStdout(["diff", "--binary"], context.worktreeRoot, "");
  if (!status && !diff) {
    return null;
  }

  const patchPath = path.join(prRoot(repoRoot), "patches", `${job.jobId}.patch`);
  ensureDir(path.dirname(patchPath));
  fs.writeFileSync(
    patchPath,
    [
      "# Preserved PR lane patch",
      `# jobId: ${job.jobId}`,
      `# taskId: ${job.taskId}`,
      `# createdAt: ${nowIso()}`,
      "",
      "# git status --porcelain",
      status || "(clean)",
      "",
      "# git diff --binary",
      diff || "(no tracked diff; untracked files may be listed in status above)",
      ""
    ].join("\n"),
    "utf8"
  );

  return relativeArtifact(repoRoot, patchPath);
}

function buildSafetyFlags(overrides = {}) {
  return {
    draftPr: true,
    committed: false,
    pushed: false,
    prOpened: false,
    merged: false,
    deployed: false,
    secretsTouched: false,
    billingTouched: false,
    productionCredentialsTouched: false,
    destructiveGitCommandsUsed: false,
    humanReviewRequired: true,
    ...overrides
  };
}

function humanReviewPolicy() {
  return {
    required: true,
    mergeAllowedByAgent: false
  };
}

function readSubagentSummaries(repoRoot, job) {
  const taskDir = job.taskDir ? path.join(repoRoot, job.taskDir) : null;
  if (!taskDir || !fs.existsSync(taskDir)) {
    return [];
  }

  return ["subagents.md", "review.md"]
    .map((fileName) => {
      const filePath = path.join(taskDir, fileName);
      if (!fs.existsSync(filePath)) {
        return null;
      }
      const text = fs.readFileSync(filePath, "utf8").trim();
      return {
        artifactPath: toPosix(path.join(job.taskDir, fileName)),
        summary: truncateOutput(text).slice(0, 2000)
      };
    })
    .filter(Boolean);
}

function compactValidation(report) {
  if (!report) {
    return {
      passed: false,
      reportPath: null,
      commands: [],
      blockingFailures: [],
      warnings: []
    };
  }

  return {
    passed: report.passed === true,
    reportPath: report.reportPath || null,
    commands: (report.commands || []).map((item) => ({
      command: item.command,
      result: item.result,
      exitCode: item.exitCode
    })),
    blockingFailures: report.blockingFailures || [],
    warnings: report.warnings || []
  };
}

function createCommitAndPullRequest(context) {
  const { automation, worktreeRoot } = context;
  const attempt = {
    commitCreated: false,
    commit: null,
    pushed: false,
    pullRequestOpened: false,
    pullRequestUrl: null,
    status: "running"
  };
  const status = runGit(["status", "--porcelain"], worktreeRoot).stdout.trim();

  if (!status) {
    return {
      ...attempt,
      status: "no_diff",
      notes: ["No worktree changes were available to commit."]
    };
  }

  try {
    runGit(["add", "-A"], worktreeRoot);
    runGit(["commit", "-m", automation.commitMessage], worktreeRoot);
    attempt.commitCreated = true;
    attempt.commit = runGit(["rev-parse", "HEAD"], worktreeRoot).stdout.trim();

    if (automation.pushBranch) {
      runGit(["push", "-u", automation.remote, automation.branchName], worktreeRoot);
      attempt.pushed = true;
    }

    if (automation.openPullRequest) {
      if (!isCommandAvailable("gh")) {
        throw new Error("gh CLI is required to open a pull request, but it is not installed");
      }

      const bodyPath = path.join(worktreeRoot, ".agent-pr-body.md");
      fs.writeFileSync(bodyPath, automation.prBody, "utf8");
      const ghArgs = [
        "pr",
        "create",
        "--draft",
        "--base",
        automation.baseBranch,
        "--head",
        automation.branchName,
        "--title",
        automation.prTitle,
        "--body-file",
        bodyPath
      ];
      const command = process.platform === "win32" ? process.env.ComSpec || "cmd.exe" : "gh";
      const args = process.platform === "win32" ? ["/d", "/s", "/c", "gh", ...ghArgs] : ghArgs;
      const result = childProcess.spawnSync(
        command,
        args,
        {
          cwd: worktreeRoot,
          encoding: "utf8",
          shell: false,
          stdio: "pipe"
        }
      );
      fs.rmSync(bodyPath, { force: true });

      if (result.error) {
        throw result.error;
      }
      if (result.status !== 0) {
        throw new Error(`gh pr create failed: ${(result.stderr || result.stdout || "").trim()}`);
      }

      attempt.pullRequestUrl = (result.stdout || "").trim();
      attempt.pullRequestOpened = Boolean(attempt.pullRequestUrl);
    }
  } catch (error) {
    error.prAttempt = attempt;
    throw error;
  }

  return {
    ...attempt,
    status: attempt.pullRequestOpened ? "opened" : "manual_review_required"
  };
}

function writePrArtifacts(repoRoot, job, payload) {
  const taskDir = path.join(repoRoot, job.taskDir);
  const prJsonPath = path.join(taskDir, "pr.json");
  const prMdPath = path.join(taskDir, "pr.md");

  writeJson(prJsonPath, payload);
  fs.writeFileSync(
    prMdPath,
    [
      "# Pull Request Automation",
      "",
      `Task: ${job.taskId}`,
      `Status: ${payload.status}`,
      `Dry run: ${payload.dryRun}`,
      `Branch: ${payload.branchName || payload.branch}`,
      `Base: ${payload.baseBranch}`,
      payload.commit ? `Commit: ${payload.commit}` : null,
      payload.pullRequestUrl ? `Pull Request: ${payload.pullRequestUrl}` : null,
      payload.validationReportPath ? `Validation Report: ${payload.validationReportPath}` : null,
      payload.patchPath ? `Patch: ${payload.patchPath}` : null,
      "",
      "Validation:",
      ...(payload.validationResults || []).map((item) => `- ${item.command}: ${item.result}`),
      "",
      "Notes:",
      ...(payload.notes || []).map((item) => `- ${item}`),
      ""
    ].filter((line) => line !== null).join("\n"),
    "utf8"
  );

  return {
    prJson: relativeArtifact(repoRoot, prJsonPath),
    prMd: relativeArtifact(repoRoot, prMdPath)
  };
}

function parsePullRequestNumber(url) {
  const match = String(url || "").match(/\/pull\/(\d+)(?:\D*)?$/);
  return match ? Number(match[1]) : null;
}

function defaultRecoveryGuidance(status) {
  const guidance = {
    validation_failed: "Inspect the preserved worktree, validation report, and patch. Fix the validation failures, then rerun the queued job or open a manual PR.",
    codex_failed: "Inspect the Codex stdout/stderr logs and preserved worktree. Rerun after fixing the parent Codex failure.",
    secret_scan_failed: "Inspect the findings, remove any secret-like material from the worktree, rotate any exposed real credential outside this automation if needed, then rerun.",
    no_diff: "Inspect the task output. No pull request was opened because the worktree had no changes to commit.",
    manual_review_required: "Inspect the branch/worktree and metadata. A human should decide whether to push, open, close, or repair the PR lane manually."
  };

  return guidance[status] || guidance.manual_review_required;
}

function writePrFailure({ repoRoot, job, context = null, status, error = null, validationReport = null, secretScan = null, commitAttempt = null, logs = null, notes = [] }) {
  const timestamp = nowIso();
  const automation = context ? context.automation : normalizePrAutomation(job.prAutomation || {}, job);
  const branch = automation.branchName;
  const patchPath = capturePatch(repoRoot, job, context);
  const changeSummary = context && context.worktreeRoot && fs.existsSync(context.worktreeRoot)
    ? getWorktreeChangeSummary(context.worktreeRoot)
    : { status: "", diffStat: "", changedFiles: [] };

  if (validationReport && !validationReport.reportPath) {
    writeValidationReport(repoRoot, job, validationReport);
  }

  const artifactPaths = {
    ...taskArtifactPaths(repoRoot, job),
    metadataJson: null,
    validationReport: validationReport ? validationReport.reportPath || null : null,
    patch: patchPath,
    logs: logs || null
  };
  const safety = buildSafetyFlags({
    committed: Boolean(commitAttempt && commitAttempt.commitCreated),
    pushed: Boolean(commitAttempt && commitAttempt.pushed),
    prOpened: Boolean(commitAttempt && commitAttempt.pullRequestOpened),
    secretsTouched: status === "secret_scan_failed"
  });
  const validation = compactValidation(validationReport);
  const record = {
    schema: PR_SCHEMA,
    status,
    createdAt: timestamp,
    updatedAt: timestamp,
    repo: context ? remoteInfo(context) : {
      owner: null,
      name: null,
      remote: automation.remote,
      remoteUrl: null,
      baseBranch: automation.baseBranch
    },
    taskId: job.taskId,
    jobId: job.jobId,
    title: job.title || job.taskId,
    branch,
    branchName: branch,
    baseBranch: automation.baseBranch,
    baseSha: context ? context.baseSha || null : null,
    commitSha: commitAttempt ? commitAttempt.commit || null : null,
    commit: commitAttempt ? commitAttempt.commit || null : null,
    worktree: context ? context.worktreeRoot || null : null,
    codexRepoRoot: context ? context.codexRepoRoot || null : null,
    diffStat: changeSummary.diffStat,
    changedFiles: changeSummary.changedFiles,
    pullRequest: {
      url: commitAttempt ? commitAttempt.pullRequestUrl || null : null,
      number: commitAttempt ? parsePullRequestNumber(commitAttempt.pullRequestUrl) : null,
      title: automation.prTitle,
      draft: true,
      state: commitAttempt && commitAttempt.pullRequestOpened ? "open" : "not_opened"
    },
    dryRun: false,
    validation,
    secretScan,
    blockingFailures: validation.blockingFailures,
    error: error ? error.message : null,
    logs,
    notes,
    recovery: {
      guidance: defaultRecoveryGuidance(status)
    },
    subagentSummaries: readSubagentSummaries(repoRoot, job),
    safety,
    artifactPaths,
    humanReview: humanReviewPolicy(),
    pullRequestUrl: commitAttempt ? commitAttempt.pullRequestUrl || null : null,
    validationResults: validation.commands,
    validationReportPath: artifactPaths.validationReport,
    patchPath,
    artifacts: artifactPaths
  };

  const taskArtifacts = writePrArtifacts(repoRoot, job, record);
  record.artifactPaths.taskPrJson = taskArtifacts.prJson;
  record.artifactPaths.taskPrMd = taskArtifacts.prMd;
  writeCentralPrRecord(repoRoot, "failed", record);
  record.artifacts = record.artifactPaths;
  return record;
}

function writeOpenedPrRecord(repoRoot, job, context, payload, validationReport) {
  const timestamp = nowIso();
  const artifactPaths = {
    ...taskArtifactPaths(repoRoot, job),
    metadataJson: null,
    validationReport: validationReport ? validationReport.reportPath || null : null,
    patch: null,
    logs: null
  };
  const record = {
    schema: PR_SCHEMA,
    status: "opened",
    createdAt: timestamp,
    updatedAt: timestamp,
    repo: remoteInfo(context),
    taskId: job.taskId,
    jobId: job.jobId,
    title: job.title || job.taskId,
    branch: context.automation.branchName,
    branchName: context.automation.branchName,
    baseBranch: context.automation.baseBranch,
    baseSha: context.baseSha || null,
    commitSha: payload.commit || null,
    commit: payload.commit || null,
    worktree: context.worktreeRoot,
    codexRepoRoot: context.codexRepoRoot,
    diffStat: payload.diffStat || "",
    changedFiles: payload.changedFiles || [],
    pullRequest: {
      url: payload.pullRequestUrl,
      number: parsePullRequestNumber(payload.pullRequestUrl),
      title: context.automation.prTitle,
      draft: true,
      state: "open"
    },
    dryRun: false,
    validation: compactValidation(validationReport),
    subagentSummaries: readSubagentSummaries(repoRoot, job),
    safety: buildSafetyFlags({
      committed: true,
      pushed: payload.pushed === true,
      prOpened: true
    }),
    artifactPaths,
    humanReview: humanReviewPolicy(),
    pullRequestUrl: payload.pullRequestUrl,
    validationResults: validationReport ? validationReport.commands || [] : [],
    validationReportPath: artifactPaths.validationReport,
    artifacts: artifactPaths
  };

  writeCentralPrRecord(repoRoot, "opened", record);
  record.artifacts = record.artifactPaths;
  return record;
}

function throwWithPrFailure(message, failure) {
  const error = new Error(message);
  error.prFailure = failure;
  return error;
}

function finalizePrLane({ repoRoot, job, context }) {
  if (!context || !context.enabled) {
    return null;
  }

  const dryRun = context.effectiveDryRun;
  const validationReport = runValidationCommands(context.automation.validationCommands, context.worktreeRoot, dryRun);
  const payload = {
    schemaVersion: 1,
    taskId: job.taskId,
    jobId: job.jobId,
    status: dryRun ? "dry-run" : "running",
    dryRun,
    mode: context.automation.mode,
    branchName: context.automation.branchName,
    branch: context.automation.branchName,
    baseBranch: context.automation.baseBranch,
    baseSha: context.baseSha || null,
    remote: context.automation.remote,
    worktreeRoot: context.worktreeRoot,
    codexRepoRoot: context.codexRepoRoot,
    validationResults: validationReport.commands,
    validation: compactValidation(validationReport),
    wouldRun: context.wouldRun,
    notes: []
  };

  if (dryRun) {
    payload.status = "dry-run";
    payload.notes.push("Dry run did not create a branch, worktree, commit, push, or pull request.");
    payload.artifacts = writePrArtifacts(repoRoot, job, payload);
    return payload;
  }

  writeValidationReport(repoRoot, job, validationReport);
  payload.validation = compactValidation(validationReport);
  payload.validationReportPath = validationReport.reportPath;

  if (!validationReport.passed) {
    const failure = writePrFailure({
      repoRoot,
      job,
      context,
      status: "validation_failed",
      validationReport,
      notes: ["Validation failed before git add, commit, push, or pull request creation."]
    });
    throw throwWithPrFailure("PR automation validation failed; no commit, push, or pull request was created", failure);
  }

  const preCommitSummary = getWorktreeChangeSummary(context.worktreeRoot);
  const secretScan = scanChangedFilesForSecrets(context.worktreeRoot, preCommitSummary.changedFiles);
  if (!secretScan.passed) {
    const failure = writePrFailure({
      repoRoot,
      job,
      context,
      status: "secret_scan_failed",
      validationReport,
      secretScan,
      notes: ["High-confidence secret scan failed before git add, commit, push, or pull request creation."]
    });
    throw throwWithPrFailure("PR automation secret scan failed; no commit, push, or pull request was created", failure);
  }

  let result;
  try {
    result = createCommitAndPullRequest(context);
  } catch (error) {
    const failure = writePrFailure({
      repoRoot,
      job,
      context,
      status: "manual_review_required",
      error,
      validationReport,
      secretScan,
      commitAttempt: error.prAttempt || null,
      notes: ["PR finalization failed after validation. Inspect the worktree and central PR metadata before retrying."]
    });
    throw throwWithPrFailure(error.message, failure);
  }

  if (result.status === "no_diff") {
    const failure = writePrFailure({
      repoRoot,
      job,
      context,
      status: "no_diff",
      validationReport,
      secretScan,
      commitAttempt: result,
      notes: result.notes || []
    });
    throw throwWithPrFailure("PR automation produced no diff; no commit, push, or pull request was created", failure);
  }

  if (!result.pullRequestOpened) {
    const failure = writePrFailure({
      repoRoot,
      job,
      context,
      status: "manual_review_required",
      validationReport,
      secretScan,
      commitAttempt: result,
      notes: ["Validation and commit completed, but no pull request was opened by this lane."]
    });
    throw throwWithPrFailure("PR automation did not open a pull request; manual review is required", failure);
  }

  const committedSummary = getWorktreeChangeSummary(context.worktreeRoot, context.baseSha);
  Object.assign(payload, result, {
    status: "opened",
    diffStat: committedSummary.diffStat,
    changedFiles: committedSummary.changedFiles,
    secretScan,
    validation: compactValidation(validationReport),
    validationResults: validationReport.commands,
    validationReportPath: validationReport.reportPath,
    pullRequestUrl: result.pullRequestUrl,
    notes: ["Draft pull request opened. Human review is required before merge."]
  });

  payload.artifacts = writePrArtifacts(repoRoot, job, payload);
  const openedRecord = writeOpenedPrRecord(repoRoot, job, context, payload, validationReport);
  payload.artifacts.openedPrJson = openedRecord.artifactPaths.metadataJson;
  payload.centralPrMetadata = openedRecord.artifactPaths.metadataJson;

  return payload;
}

module.exports = {
  DEFAULT_PR_AUTOMATION,
  finalizePrLane,
  normalizePrAutomation,
  planPrLane,
  preparePrLane,
  createCommitAndPullRequest,
  runValidationCommands,
  writePrArtifacts,
  writePrFailure
};
