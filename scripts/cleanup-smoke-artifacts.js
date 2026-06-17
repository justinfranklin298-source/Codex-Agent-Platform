const fs = require("node:fs");
const path = require("node:path");

const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..", "sample-repo-files");
const SMOKE_KIND = "smoke-test";
const SMOKE_SOURCE = "scripts/smoke-queue.js";

function parseArgs(argv) {
  const options = {
    repoRoot: DEFAULT_REPO_ROOT,
    confirm: false
  };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];

    if (arg === "--repo") {
      options.repoRoot = path.resolve(argv[index + 1]);
      index += 1;
    } else if (arg === "--confirm") {
      options.confirm = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return options;
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function exists(filePath) {
  return fs.existsSync(filePath);
}

function isMarkedSmoke(value) {
  const metadata = value && value.metadata;
  return Boolean(metadata && metadata.kind === SMOKE_KIND && metadata.source === SMOKE_SOURCE);
}

function listJsonFiles(dirPath) {
  if (!exists(dirPath)) {
    return [];
  }

  return fs
    .readdirSync(dirPath)
    .filter((name) => name.endsWith(".json"))
    .map((name) => path.join(dirPath, name));
}

function relative(repoRoot, filePath) {
  return path.relative(repoRoot, filePath).replace(/\\/g, "/");
}

function addTarget(targets, repoRoot, type, filePath, reason) {
  if (!exists(filePath)) {
    return;
  }

  targets.push({
    type,
    path: filePath,
    relativePath: relative(repoRoot, filePath),
    reason
  });
}

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function inboxPath(repoRoot) {
  return path.join(repoRoot, ".agent", "inbox.md");
}

function inboxContainsTask(repoRoot, taskId) {
  const filePath = inboxPath(repoRoot);
  if (!exists(filePath)) {
    return false;
  }

  return fs.readFileSync(filePath, "utf8").includes(`<!-- AGENT_TASK: ${taskId} -->`);
}

function addInboxTarget(targets, repoRoot, taskId, reason) {
  const filePath = inboxPath(repoRoot);
  if (!exists(filePath) || !inboxContainsTask(repoRoot, taskId)) {
    return;
  }
  if (targets.some((target) => target.type === "inbox-block" && target.taskId === taskId)) {
    return;
  }

  targets.push({
    type: "inbox-block",
    path: filePath,
    relativePath: `${relative(repoRoot, filePath)}#${taskId}`,
    taskId,
    reason
  });
}

function removeInboxBlock(repoRoot, taskId) {
  const filePath = inboxPath(repoRoot);
  if (!exists(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, "utf8");
  const escaped = escapeRegExp(taskId);
  const blockPattern = new RegExp(`\\n?<!-- AGENT_TASK: ${escaped} -->[\\s\\S]*?<!-- /AGENT_TASK: ${escaped} -->\\n?`, "g");
  const next = content.replace(blockPattern, "\n");
  fs.writeFileSync(filePath, next.replace(/\n{3,}/g, "\n\n"), "utf8");
}

function collectMarkedInboxBlocks(repoRoot, targets) {
  const filePath = inboxPath(repoRoot);
  if (!exists(filePath)) {
    return;
  }

  const content = fs.readFileSync(filePath, "utf8");
  const blockPattern = /<!-- AGENT_TASK: ([^ ]+) -->[\s\S]*?<!-- \/AGENT_TASK: \1 -->/g;
  let match;
  while ((match = blockPattern.exec(content)) !== null) {
    const block = match[0];
    const taskId = match[1];
    if (block.includes("kind: smoke-test") && block.includes(`source: ${SMOKE_SOURCE}`)) {
      addInboxTarget(targets, repoRoot, taskId, "inbox AGENT_TASK block is marked as a smoke-test artifact");
    }
  }
}

function collectSmokeArtifacts(repoRoot) {
  const taskRoot = path.join(repoRoot, ".agent", "tasks");
  const jobStates = ["queued", "running", "done", "failed"];
  const markedTaskIds = new Set();
  const markedJobIds = new Set();
  const targets = [];
  const retained = [];

  if (exists(taskRoot)) {
    for (const name of fs.readdirSync(taskRoot)) {
      const taskDir = path.join(taskRoot, name);
      const taskJson = path.join(taskDir, "task.json");
      if (!fs.statSync(taskDir).isDirectory() || !exists(taskJson)) {
        continue;
      }

      const task = readJson(taskJson);
      if (isMarkedSmoke(task)) {
        markedTaskIds.add(task.taskId);
        if (task.jobId) {
          markedJobIds.add(task.jobId);
        }
        addTarget(targets, repoRoot, "task", taskDir, "task.json metadata marks this as a smoke-test artifact");
        addInboxTarget(targets, repoRoot, task.taskId, "task.json metadata marks this inbox block as a smoke-test artifact");
      } else if (task.title === "Inspect agent queue system") {
        retained.push({
          type: "task",
          relativePath: relative(repoRoot, taskDir),
          reason: "legacy inspect task has no v0.1.0 smoke metadata"
        });
      }
    }
  }

  collectMarkedInboxBlocks(repoRoot, targets);

  for (const state of jobStates) {
    const dir = path.join(repoRoot, ".agent", "jobs", state);
    for (const jobPath of listJsonFiles(dir)) {
      const job = readJson(jobPath);
      const marked = isMarkedSmoke(job) || markedTaskIds.has(job.taskId) || markedJobIds.has(job.jobId);
      if (!marked) {
        if (job.title === "Inspect agent queue system") {
          retained.push({
            type: "job",
            relativePath: relative(repoRoot, jobPath),
            reason: "legacy inspect job has no v0.1.0 smoke metadata"
          });
        }
        continue;
      }

      markedJobIds.add(job.jobId);
      addTarget(targets, repoRoot, "job", jobPath, "job metadata or linked task marks this as a smoke-test artifact");

      for (const logPath of Object.values(job.logs || {})) {
        addTarget(targets, repoRoot, "run", path.join(repoRoot, logPath), "run log is referenced by a marked smoke-test job");
      }
    }
  }

  return { targets, retained };
}

function removeTarget(target) {
  if (target.type === "inbox-block") {
    removeInboxBlock(path.dirname(path.dirname(target.path)), target.taskId);
    return;
  }

  fs.rmSync(target.path, {
    recursive: true,
    force: false
  });
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const repoRoot = path.resolve(options.repoRoot);
  const { targets, retained } = collectSmokeArtifacts(repoRoot);

  if (options.confirm) {
    for (const target of targets) {
      removeTarget(target);
    }
  }

  process.stdout.write(`${JSON.stringify({
    mode: options.confirm ? "confirm" : "dry-run",
    repoRoot,
    removed: options.confirm ? targets.map((target) => target.relativePath) : [],
    wouldRemove: options.confirm ? [] : targets.map((target) => ({
      type: target.type,
      path: target.relativePath,
      reason: target.reason
    })),
    retained,
    summary: {
      eligibleCount: targets.length,
      retainedCount: retained.length
    }
  }, null, 2)}\n`);
}

if (require.main === module) {
  try {
    main();
  } catch (error) {
    process.stderr.write(`${error.stack || error.message}\n`);
    process.exitCode = 1;
  }
}

module.exports = {
  collectSmokeArtifacts,
  isMarkedSmoke,
  parseArgs
};
