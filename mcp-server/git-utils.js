const childProcess = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const SAFE_GIT_COMMANDS = new Set([
  "add",
  "branch",
  "commit",
  "diff",
  "log",
  "push",
  "remote",
  "rev-parse",
  "status",
  "worktree"
]);

function run(command, args, options = {}) {
  const result = childProcess.spawnSync(command, args, {
    cwd: options.cwd,
    encoding: "utf8",
    shell: false,
    stdio: options.stdio || "pipe"
  });

  if (result.error) {
    throw result.error;
  }

  if (result.status !== 0) {
    const stderr = (result.stderr || "").trim();
    const stdout = (result.stdout || "").trim();
    throw new Error(`${command} ${args.join(" ")} failed with ${result.status}${stderr ? `: ${stderr}` : stdout ? `: ${stdout}` : ""}`);
  }

  return {
    stdout: result.stdout || "",
    stderr: result.stderr || "",
    status: result.status
  };
}

function assertSafeGitArgs(args) {
  if (!Array.isArray(args) || args.length === 0) {
    throw new Error("git command arguments are required");
  }

  const command = args[0];
  if (!SAFE_GIT_COMMANDS.has(command)) {
    throw new Error(`git ${command} is not allowed in PR automation`);
  }

  const text = args.join(" ");
  const blocked = ["reset", "checkout", "clean", "merge", "rebase", "tag -d", "push --force", "push -f"];
  if (blocked.some((item) => text === item || text.startsWith(`${item} `) || text.includes(` ${item} `))) {
    throw new Error(`blocked destructive git command: git ${text}`);
  }
}

function runGit(args, cwd, options = {}) {
  assertSafeGitArgs(args);
  return run("git", args, { cwd, stdio: options.stdio });
}

function findGitRoot(startDir) {
  const result = runGit(["rev-parse", "--show-toplevel"], startDir);
  return path.resolve(result.stdout.trim());
}

function isCommandAvailable(command) {
  const checker = process.platform === "win32" ? "where.exe" : "which";
  const result = childProcess.spawnSync(checker, [command], {
    encoding: "utf8",
    shell: false,
    stdio: "pipe"
  });

  return result.status === 0;
}

function ensureInside(parent, child) {
  const resolvedParent = path.resolve(parent);
  const resolvedChild = path.resolve(child);
  const relative = path.relative(resolvedParent, resolvedChild);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`${resolvedChild} is outside ${resolvedParent}`);
  }
}

function ensureDir(dirPath) {
  fs.mkdirSync(dirPath, { recursive: true });
}

module.exports = {
  ensureDir,
  ensureInside,
  findGitRoot,
  isCommandAvailable,
  run,
  runGit
};
