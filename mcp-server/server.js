const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
const { normalizePrAutomation } = require("./pr-lane");

const DEFAULT_REPO_ROOT = path.resolve(__dirname, "..", "sample-repo-files");
const SUBAGENTS = [
  {
    name: "code_researcher",
    required: true,
    timing: "before_implementation",
    purpose: "Map relevant files, symbols, execution paths, tests, and risks before edits."
  },
  {
    name: "test_triager",
    required: true,
    timing: "before_implementation",
    purpose: "Identify relevant tests, missing regression tests, and validation commands before edits."
  },
  {
    name: "docs_researcher",
    required: false,
    timing: "before_implementation_when_relevant",
    purpose: "Verify external API, package, framework, or platform behavior when docs or versions matter."
  },
  {
    name: "reviewer",
    required: true,
    timing: "after_implementation",
    purpose: "Review the final diff against acceptance criteria and return approved, needs_changes, or blocked."
  }
];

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

function appendText(filePath, text) {
  ensureDir(path.dirname(filePath));
  fs.appendFileSync(filePath, text, "utf8");
}

function normalizeRepoRoot(repoRoot) {
  return path.resolve(repoRoot || DEFAULT_REPO_ROOT);
}

function safeResolve(repoRoot, requestedPath) {
  if (!requestedPath || typeof requestedPath !== "string") {
    throw new Error("filePath is required");
  }

  const root = normalizeRepoRoot(repoRoot);
  const resolved = path.resolve(root, requestedPath);
  const relative = path.relative(root, resolved);

  if (relative.startsWith("..") || path.isAbsolute(relative)) {
    throw new Error(`Path escapes repo root: ${requestedPath}`);
  }

  return resolved;
}

function slugify(value) {
  const slug = String(value || "task")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);

  return slug || "task";
}

function timestampId(date = new Date()) {
  return date
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

function uniqueTaskId(repoRoot, title, date = new Date()) {
  const base = `${timestampId(date)}-${slugify(title)}`;
  let taskId = base;
  let suffix = 2;

  while (fs.existsSync(path.join(repoRoot, ".agent", "tasks", taskId))) {
    taskId = `${base}-${suffix}`;
    suffix += 1;
  }

  return taskId;
}

function asAcceptanceCriteria(criteria) {
  if (Array.isArray(criteria)) {
    return criteria.map((item) => String(item).trim()).filter(Boolean);
  }

  if (typeof criteria === "string" && criteria.trim()) {
    return criteria
      .split(/\r?\n/)
      .map((line) => line.replace(/^[-*]\s*/, "").trim())
      .filter(Boolean);
  }

  return [];
}

function normalizeMetadata(metadata) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return {};
  }

  return Object.fromEntries(
    Object.entries(metadata)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([key, value]) => [String(key), String(value)])
  );
}

function renderAcceptanceCriteria(criteria) {
  if (criteria.length === 0) {
    return "- No explicit acceptance criteria provided.";
  }

  return criteria.map((criterion) => `- ${criterion}`).join("\n");
}

function subagentReadiness(repoRoot) {
  return Object.fromEntries(
    SUBAGENTS.map((agent) => {
      const configPath = `.codex/agents/${agent.name}.toml`;
      return [
        agent.name,
        {
          required: agent.required,
          timing: agent.timing,
          configPath,
          configExists: fs.existsSync(path.join(repoRoot, configPath))
        }
      ];
    })
  );
}

function renderMetadata(metadata) {
  const entries = Object.entries(metadata);
  if (entries.length === 0) {
    return [];
  }

  return [
    "",
    "Metadata:",
    ...entries.map(([key, value]) => `- ${key}: ${value}`)
  ];
}

function renderInboxBlock({ taskId, jobId, title, instructions, priority, acceptanceCriteria, createdAt, metadata }) {
  return [
    "",
    `<!-- AGENT_TASK: ${taskId} -->`,
    `## AGENT_TASK ${taskId}`,
    "",
    `Title: ${title}`,
    `Priority: ${priority}`,
    `Status: queued`,
    `Created: ${createdAt}`,
    `Task Folder: .agent/tasks/${taskId}`,
    `Queued Job: .agent/jobs/queued/${jobId}.json`,
    "",
    "Acceptance Criteria:",
    renderAcceptanceCriteria(acceptanceCriteria),
    ...renderMetadata(metadata),
    "",
    "Instructions:",
    instructions.trim(),
    "",
    `<!-- /AGENT_TASK: ${taskId} -->`,
    ""
  ].join("\n");
}

function renderSubagentsMarkdown({ taskId, readiness }) {
  const rows = SUBAGENTS.map((agent) => {
    const ready = readiness[agent.name];
    const status = ready.configExists ? "ready" : "missing_config";
    return `| ${agent.name} | ${agent.required ? "yes" : "when relevant"} | ${agent.timing} | ${status} | ${agent.purpose} |`;
  });

  return [
    "# Subagent Plan",
    "",
    `Task: ${taskId}`,
    "",
    "| Agent | Required | Timing | Readiness | Purpose |",
    "| --- | --- | --- | --- | --- |",
    ...rows,
    "",
    "Parent Codex must wait for `code_researcher` and `test_triager` before editing source code.",
    "`docs_researcher` is used only when external docs, package behavior, APIs, frameworks, platforms, or version-specific behavior matters.",
    "After implementation, parent Codex must spawn `reviewer` and resolve real findings or mark the task blocked.",
    "All subagents are read-only. Only the parent Codex agent may edit source code.",
    ""
  ].join("\n");
}

function renderImplementationMarkdown(taskId) {
  return [
    "# Implementation Log",
    "",
    `Task: ${taskId}`,
    "",
    "Status: not_started",
    "",
    "Parent Codex owns all source-code edits. Record implementation notes here after subagent research completes.",
    ""
  ].join("\n");
}

function renderPrMarkdown(taskId, prAutomation) {
  return [
    "# Pull Request Automation",
    "",
    `Task: ${taskId}`,
    "",
    `Status: ${prAutomation.enabled ? "planned" : "disabled"}`,
    `Dry run: ${prAutomation.dryRun}`,
    `Mode: ${prAutomation.mode}`,
    `Base branch: ${prAutomation.baseBranch}`,
    `Branch name: ${prAutomation.branchName}`,
    "",
    "No pull request has been created yet.",
    ""
  ].join("\n");
}

function renderReviewMarkdown(taskId) {
  return [
    "# Review Log",
    "",
    `Task: ${taskId}`,
    "",
    "Status: not_started",
    "",
    "`reviewer` must run after implementation. Record reviewer status as `approved`, `needs_changes`, or `blocked`.",
    ""
  ].join("\n");
}

function renderPrPromptSection(prAutomation) {
  if (!prAutomation || !prAutomation.enabled) {
    return [];
  }

  return [
    "",
    "GitHub PR automation lane:",
    `- PR automation is enabled for this job in ${prAutomation.dryRun ? "dry-run" : "live"} mode.`,
    `- Intended branch: ${prAutomation.branchName}`,
    `- Intended base branch: ${prAutomation.baseBranch}`,
    "- Continue to use the parent Codex plus read-only subagent model.",
    "- Do not merge a pull request.",
    "- Do not deploy.",
    "- Record PR-related notes in `pr.md` and `pr.json`."
  ];
}

function renderParentPrompt({ taskId, jobId, title, instructions, priority, acceptanceCriteria, prAutomation }) {
  return [
    "You are the parent Codex agent for a queued background coding-agent job.",
    "",
    "Architecture:",
    "- ChatGPT writes instructions through MCP tools.",
    "- The MCP server appends `.agent/inbox.md` and creates `.agent/jobs/queued/*.json`.",
    "- `worker.js` runs exactly one parent `codex exec` job.",
    "- Parent Codex handles internal subagent orchestration.",
    "",
    "Hard safety rules:",
    "- Do not deploy.",
    "- Do not merge to main.",
    "- Do not delete data.",
    "- Do not rotate secrets.",
    "- Do not modify billing.",
    "- Do not touch production credentials.",
    "- Do not run destructive git commands.",
    "- Do not use unsafe sandbox bypass modes.",
    "- Do not install production dependencies without explicit approval.",
    "",
    "Subagent requirements:",
    "- Spawn `code_researcher` before implementation. It is read-only and maps relevant files, symbols, execution paths, tests, and risks.",
    "- Spawn `test_triager` before implementation. It is read-only and identifies relevant tests, missing regression tests, and validation commands.",
    "- Spawn `docs_researcher` only if external docs, package behavior, API behavior, framework behavior, platform behavior, or version-specific behavior matters. It is read-only.",
    "- Wait for the required read-heavy subagents before editing source code.",
    "- Only the parent Codex agent may edit code.",
    "- After implementation and local validation, spawn `reviewer`. It is read-only and must return `approved`, `needs_changes`, or `blocked`.",
    "- Fix real `reviewer` findings or mark the task blocked with evidence.",
    "",
    "Task metadata:",
    `- taskId: ${taskId}`,
    `- jobId: ${jobId}`,
    `- priority: ${priority}`,
    `- task folder: .agent/tasks/${taskId}`,
    "",
    "Task title:",
    title,
    "",
    "Instructions:",
    instructions.trim(),
    "",
    "Acceptance criteria:",
    renderAcceptanceCriteria(acceptanceCriteria),
    ...renderPrPromptSection(prAutomation),
    "",
    "Required task artifact updates:",
    `- Update .agent/tasks/${taskId}/subagents.md with subagent findings and readiness notes.`,
    `- Update .agent/tasks/${taskId}/implementation.md with implementation and validation notes.`,
    `- Update .agent/tasks/${taskId}/review.md with reviewer result and any follow-up fixes.`,
    `- Update .agent/tasks/${taskId}/pr.md and .agent/tasks/${taskId}/pr.json when PR automation is enabled.`,
    `- Update .agent/tasks/${taskId}/status.json with final status, timestamps, validation commands, and reviewer outcome.`,
    "- Append a concise status entry to .agent/status.md.",
    "",
    "Completion rule:",
    "Do not claim completion unless the acceptance criteria are met or the task is explicitly marked blocked with evidence.",
    ""
  ].join("\n");
}

function agentReadFile(args = {}) {
  const filePath = safeResolve(args.repoRoot, args.filePath);
  return fs.readFileSync(filePath, "utf8");
}

function agentAppendFile(args = {}) {
  const filePath = safeResolve(args.repoRoot, args.filePath);
  const content = String(args.content || "");
  appendText(filePath, content);
  return {
    filePath: path.relative(normalizeRepoRoot(args.repoRoot), filePath).replace(/\\/g, "/"),
    bytesAppended: Buffer.byteLength(content, "utf8")
  };
}

function agentAddInstructionAndQueue(args = {}) {
  const repoRoot = normalizeRepoRoot(args.repoRoot);
  const title = String(args.title || "").trim();
  const instructions = String(args.instructions || "").trim();
  const priority = String(args.priority || "normal").trim() || "normal";
  const acceptanceCriteria = asAcceptanceCriteria(args.acceptanceCriteria);
  const metadata = normalizeMetadata(args.metadata);

  if (!title) {
    throw new Error("title is required");
  }
  if (!instructions) {
    throw new Error("instructions are required");
  }

  const createdAt = new Date().toISOString();
  const taskId = uniqueTaskId(repoRoot, title);
  const jobId = `job-${taskId}`;
  const prAutomation = normalizePrAutomation(args.prAutomation || {}, { taskId, jobId, title });
  const taskDir = path.join(repoRoot, ".agent", "tasks", taskId);
  const queuedJobPath = path.join(repoRoot, ".agent", "jobs", "queued", `${jobId}.json`);
  const inboxPath = path.join(repoRoot, ".agent", "inbox.md");
  const readiness = subagentReadiness(repoRoot);
  const prompt = renderParentPrompt({
    taskId,
    jobId,
    title,
    instructions,
    priority,
    acceptanceCriteria,
    prAutomation
  });

  ensureDir(taskDir);
  ensureDir(path.dirname(queuedJobPath));

  const task = {
    schemaVersion: 1,
    taskId,
    jobId,
    title,
    instructions,
    priority,
    acceptanceCriteria,
    metadata,
    prAutomation,
    createdAt,
    status: "queued",
    subagentsEnabled: true,
    subagentReadiness: readiness,
    artifacts: {
      taskJson: `.agent/tasks/${taskId}/task.json`,
      subagentsMd: `.agent/tasks/${taskId}/subagents.md`,
      implementationMd: `.agent/tasks/${taskId}/implementation.md`,
      reviewMd: `.agent/tasks/${taskId}/review.md`,
      prMd: `.agent/tasks/${taskId}/pr.md`,
      prJson: `.agent/tasks/${taskId}/pr.json`,
      statusJson: `.agent/tasks/${taskId}/status.json`,
      promptMd: `.agent/tasks/${taskId}/prompt.md`,
      queuedJobJson: `.agent/jobs/queued/${jobId}.json`
    }
  };

  const status = {
    schemaVersion: 1,
    taskId,
    jobId,
    title,
    status: "queued",
    jobStatus: "queued",
    createdAt,
    updatedAt: createdAt,
    subagentsEnabled: true,
    subagentReadiness: readiness,
    metadata,
    prAutomation,
    validationCommands: [],
    reviewerOutcome: null,
    notes: []
  };

  const job = {
    schemaVersion: 1,
    jobId,
    taskId,
    title,
    priority,
    metadata,
    prAutomation,
    status: "queued",
    createdAt,
    repoRoot: ".",
    taskDir: `.agent/tasks/${taskId}`,
    taskFile: `.agent/tasks/${taskId}/task.json`,
    statusFile: `.agent/tasks/${taskId}/status.json`,
    subagentsEnabled: true,
    subagents: SUBAGENTS.map((agent) => agent.name),
    subagentReadiness: readiness,
    prompt
  };

  appendText(
    inboxPath,
    renderInboxBlock({ taskId, jobId, title, instructions, priority, acceptanceCriteria, createdAt, metadata })
  );
  writeJson(path.join(taskDir, "task.json"), task);
  fs.writeFileSync(path.join(taskDir, "subagents.md"), renderSubagentsMarkdown({ taskId, readiness }), "utf8");
  fs.writeFileSync(path.join(taskDir, "implementation.md"), renderImplementationMarkdown(taskId), "utf8");
  fs.writeFileSync(path.join(taskDir, "review.md"), renderReviewMarkdown(taskId), "utf8");
  fs.writeFileSync(path.join(taskDir, "pr.md"), renderPrMarkdown(taskId, prAutomation), "utf8");
  writeJson(path.join(taskDir, "pr.json"), {
    schemaVersion: 1,
    taskId,
    jobId,
    status: prAutomation.enabled ? "planned" : "disabled",
    dryRun: prAutomation.dryRun,
    prAutomation
  });
  writeJson(path.join(taskDir, "status.json"), status);
  fs.writeFileSync(path.join(taskDir, "prompt.md"), prompt, "utf8");
  writeJson(queuedJobPath, job);

  return {
    taskId,
    jobId,
    subagentsEnabled: true,
    taskDir: `.agent/tasks/${taskId}`,
    queuedJob: `.agent/jobs/queued/${jobId}.json`,
    subagentReadiness: readiness
  };
}

const TOOLS = {
  agent_read_file: {
    description: "Read a file from the configured sample repository.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string" },
        repoRoot: { type: "string" }
      },
      required: ["filePath"],
      additionalProperties: false
    },
    handler: agentReadFile
  },
  agent_append_file: {
    description: "Append text to a file inside the configured sample repository.",
    inputSchema: {
      type: "object",
      properties: {
        filePath: { type: "string" },
        content: { type: "string" },
        repoRoot: { type: "string" }
      },
      required: ["filePath", "content"],
      additionalProperties: false
    },
    handler: agentAppendFile
  },
  agent_add_instruction_and_queue: {
    description: "Append an AGENT_TASK block and create a subagent-enabled queued Codex job.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        instructions: { type: "string" },
        priority: { type: "string" },
        acceptanceCriteria: {
          oneOf: [
            { type: "string" },
            { type: "array", items: { type: "string" } }
          ]
        },
        metadata: {
          type: "object",
          additionalProperties: { type: "string" }
        },
        prAutomation: {
          type: "object",
          additionalProperties: true
        },
        repoRoot: { type: "string" }
      },
      required: ["title", "instructions"],
      additionalProperties: false
    },
    handler: agentAddInstructionAndQueue
  }
};

function listTools() {
  return Object.entries(TOOLS).map(([name, tool]) => ({
    name,
    description: tool.description,
    inputSchema: tool.inputSchema
  }));
}

function toolResult(value) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return {
    content: [
      {
        type: "text",
        text
      }
    ]
  };
}

async function handleJsonRpc(message) {
  if (!message || typeof message !== "object") {
    return null;
  }

  if (!("id" in message)) {
    return null;
  }

  try {
    if (message.method === "initialize") {
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          serverInfo: {
            name: "codex-agent-platform",
            version: "0.1.0"
          }
        }
      };
    }

    if (message.method === "tools/list") {
      return {
        jsonrpc: "2.0",
        id: message.id,
        result: { tools: listTools() }
      };
    }

    if (message.method === "tools/call") {
      const { name, arguments: toolArgs = {} } = message.params || {};
      const tool = TOOLS[name];
      if (!tool) {
        throw new Error(`Unknown tool: ${name}`);
      }

      return {
        jsonrpc: "2.0",
        id: message.id,
        result: toolResult(tool.handler(toolArgs))
      };
    }

    return {
      jsonrpc: "2.0",
      id: message.id,
      error: {
        code: -32601,
        message: `Method not found: ${message.method}`
      }
    };
  } catch (error) {
    return {
      jsonrpc: "2.0",
      id: message.id,
      error: {
        code: -32000,
        message: error.message
      }
    };
  }
}

function startServer() {
  const rl = readline.createInterface({
    input: process.stdin,
    crlfDelay: Infinity
  });

  rl.on("line", async (line) => {
    const trimmed = line.trim();
    if (!trimmed) {
      return;
    }

    let message;
    try {
      message = JSON.parse(trimmed);
    } catch (error) {
      process.stderr.write(`Invalid JSON-RPC message: ${error.message}\n`);
      return;
    }

    const response = await handleJsonRpc(message);
    if (response) {
      process.stdout.write(`${JSON.stringify(response)}\n`);
    }
  });
}

if (require.main === module) {
  startServer();
}

module.exports = {
  DEFAULT_REPO_ROOT,
  SUBAGENTS,
  agentReadFile,
  agentAppendFile,
  agentAddInstructionAndQueue,
  handleJsonRpc,
  listTools,
  readJson,
  renderParentPrompt,
  safeResolve,
  startServer
};
