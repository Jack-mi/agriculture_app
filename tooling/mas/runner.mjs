#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_STORE = path.join(os.homedir(), ".local", "share", "agriculture", "mas", "runs");
const MAX_RESULT_CHARS = 64_000;
const STATUSES = new Set(["completed", "needs_changes", "awaiting_human", "blocked"]);

export const RESULT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["status", "summary", "findings", "evidence", "changed_files", "next_action"],
  properties: {
    status: { type: "string", enum: [...STATUSES] },
    summary: { type: "string" },
    findings: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["severity", "kind", "file", "line", "detail"],
        properties: {
          severity: { type: "string", enum: ["P0", "P1", "P2", "P3"] },
          kind: { type: "string", enum: ["code", "test", "evidence", "environment"] },
          file: { type: "string" },
          line: { type: "integer", minimum: 0 },
          detail: { type: "string" },
        },
      },
    },
    evidence: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "ref", "status", "note"],
        properties: {
          kind: { type: "string", enum: ["file", "command", "receipt", "manual"] },
          ref: { type: "string" },
          status: { type: "string", enum: ["passed", "failed", "blocked", "unverified"] },
          note: { type: "string" },
        },
      },
    },
    changed_files: { type: "array", items: { type: "string" } },
    next_action: { type: "string" },
  },
};

function redact(value) {
  return String(value)
    .replace(/(bearer\s+)[A-Za-z0-9._~+/-]+/gi, "$1<redacted>")
    .replace(/((?:api[_-]?key|token|secret|password|credential)["'\s:=]+)[^\s,;"']+/gi, "$1<redacted>");
}

function sanitize(value) {
  if (typeof value === "string") return redact(value);
  if (Array.isArray(value)) return value.map(sanitize);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, sanitize(item)]));
  return value;
}

function quotaExhausted(message) {
  return /额度(?:已)?(?:使用完毕|用完|耗尽)|剩余额度(?:为|[:：])?\s*0|insufficient_quota|quota_exceeded|(?:daily|monthly|current) quota (?:exceeded|exhausted)|quota (?:has been )?(?:exceeded|exhausted)|exceeded your current quota|insufficient (?:credits|balance)/i.test(String(message || ""));
}

function isFridayModel(model) {
  const name = String(model || "");
  return name.startsWith("friday/") || [
    "gpt-6-astra",
    "gpt-6-sol",
    "gpt-6-luna",
    "gpt-6.1-sol",
    "gpt-6.2-sol",
    "gpt-5.6-terra",
    "gpt-image-2.5-sunburst",
  ].includes(name);
}

function quotaError(message) {
  const error = new Error(redact(message).slice(0, 2000));
  error.code = "quota_exhausted";
  return error;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temporary, file);
}

function appendEvent(directory, event) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  fs.appendFileSync(path.join(directory, "events.jsonl"), `${JSON.stringify(event)}\n`, { mode: 0o600 });
}

function runId(now = new Date()) {
  return `${now.toISOString().replace(/[:.]/g, "-")}-${randomUUID().slice(0, 8)}`;
}

function runDirectory(store, id) {
  if (!/^[\w.-]+$/.test(id || "") || id.includes("..")) throw new Error("Invalid run ID");
  return path.join(store, id);
}

function assertRoot(root) {
  const resolved = fs.realpathSync(root);
  for (const required of ["scripts/regression.js", "miniprogram/utils/build-version.js"]) {
    if (!fs.existsSync(path.join(resolved, required))) throw new Error(`Not an Agriculture root: ${resolved}`);
  }
  return resolved;
}

export function captureCandidate(root) {
  const require = createRequire(path.join(root, "package.json"));
  const { captureManifest } = require("./scripts/regression.js");
  return captureManifest(root).manifest.hash;
}

function acquireWorkflowLock(root, id) {
  const require = createRequire(path.join(root, "package.json"));
  const { acquireLock } = require("./scripts/regression.js");
  const locks = path.join(os.homedir(), ".local", "share", "agriculture", "regression", "locks");
  return acquireLock(locks, `mas:${root}`, { runId: id, candidateHash: "development-workflow" });
}

export function runLocalGate(root) {
  const result = spawnSync(process.execPath, ["scripts/regression.js", "--mode", "dev", "--run"], {
    cwd: root,
    encoding: "utf8",
    timeout: 240_000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: "1" },
  });
  const output = `${result.stdout || ""}\n${result.stderr || ""}`.trim();
  const receipt = output.match(/"receipt":\s*"([^"]+)"/)?.[1] || null;
  return {
    passed: result.status === 0 && !result.error,
    exitCode: result.status,
    receipt,
    output: redact(output.slice(-8000)),
    error: result.error ? String(result.error.message) : null,
  };
}

export function buildPlan({ root, mode, goal, maxRepairs = 1 }) {
  if (!["debug", "develop"].includes(mode)) throw new Error("mode must be debug or develop");
  if (!goal?.trim()) throw new Error("goal is required");
  if (goal.length > 12_000) throw new Error("goal exceeds 12000 characters");
  if (!Number.isInteger(maxRepairs) || maxRepairs < 0 || maxRepairs > 3) throw new Error("maxRepairs must be 0..3");
  const roles = mode === "debug" ? ["investigator", "verifier"] : ["investigator", "builder", "local-gate", "verifier"];
  return {
    schema: 1,
    root,
    mode,
    goal: goal.trim(),
    maxRepairs,
    roles,
    permissions: {
      investigator: "read-only; network disabled",
      builder: mode === "develop" ? "workspace-write; network disabled; sole writer" : "not_started",
      verifier: "read-only; fresh thread; network disabled",
    },
    forbidden: ["commit", "push", "deploy", "upload", "submit-review", "publish", "production writes", "credential reads"],
    completion: mode === "debug" ? "diagnosed" : "local_verified",
  };
}

async function defaultClientFactory() {
  const { Codex } = await import("@openai/codex-sdk");
  return new Codex({ codexPathOverride: process.env.CODEX_PATH_OVERRIDE || undefined });
}

function rolePrompt(role) {
  return fs.readFileSync(path.join(HERE, "roles", `${role}.md`), "utf8");
}

function validateResult(result) {
  if (!result || !STATUSES.has(result.status)) throw new Error("Invalid role status");
  if (JSON.stringify(result).length > MAX_RESULT_CHARS) throw new Error("Role result exceeds size budget");
  for (const key of ["summary", "next_action"]) {
    if (typeof result[key] !== "string" || !result[key].trim()) throw new Error(`Invalid ${key}`);
  }
  if (result.summary.length > 4000 || result.next_action.length > 1000) throw new Error("Role text exceeds size budget");
  for (const key of ["findings", "evidence", "changed_files"]) {
    if (!Array.isArray(result[key])) throw new Error(`Invalid ${key}`);
  }
  for (const file of result.changed_files) {
    if (path.isAbsolute(file) || file.split(/[\\/]/).includes("..")) throw new Error(`Invalid changed path: ${file}`);
  }
  for (const finding of result.findings) {
    if (!["P0", "P1", "P2", "P3"].includes(finding.severity)) throw new Error("Invalid finding severity");
    if (finding.file && (path.isAbsolute(finding.file) || finding.file.split(/[\\/]/).includes(".."))) {
      throw new Error(`Invalid finding path: ${finding.file}`);
    }
  }
  return result;
}

function publicActivity(items) {
  return items.slice(-80).flatMap(item => {
    if (item.type === "command_execution") {
      return [{ type: item.type, status: item.status, exitCode: item.exit_code, command: redact(item.command).slice(0, 240) }];
    }
    if (item.type === "file_change") {
      return [{ type: item.type, status: item.status, changes: (item.changes || []).map(change => ({ path: change.path, kind: change.kind })) }];
    }
    if (item.type === "error") return [{ type: item.type, message: redact(item.message).slice(0, 500) }];
    return [];
  });
}

async function invokeRole({ client, root, role, sandbox, model, quotaLimited, prompt, resumeThreadId, onThread, onEvent }) {
  const options = {
    workingDirectory: root,
    sandboxMode: sandbox,
    approvalPolicy: "never",
    networkAccessEnabled: false,
    webSearchMode: "disabled",
  };
  if (model) options.model = model;
  const thread = resumeThreadId ? client.resumeThread(resumeThreadId, options) : client.startThread(options);
  const timeout = Number(process.env.AGRICULTURE_MAS_ROLE_TIMEOUT_MS || 900_000);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("Role timed out")), timeout);
  timer.unref();
  try {
  const { events } = await thread.runStreamed(prompt, {
    outputSchema: RESULT_SCHEMA,
    signal: controller.signal,
  });
  const items = [];
  let finalResponse = "";
  let usage = null;
  let failure = null;
  for await (const event of events) {
    if (event.type === "thread.started") onThread(event.thread_id);
    const message = event.error?.message || event.message || (event.item?.type === "agent_message" ? event.item.text : event.item?.type === "error" ? event.item.message : "");
    if (quotaLimited && quotaExhausted(message)) {
      controller.abort();
      throw quotaError(message);
    }
    if (event.type === "item.completed") {
      items.push(event.item);
      if (event.item.type === "agent_message") finalResponse = event.item.text;
    }
    if (event.type === "turn.completed") usage = event.usage;
    if (event.type === "turn.failed") failure = new Error(event.error.message);
    if (event.type === "error") failure = new Error(event.message);
    onEvent?.(event.type);
  }
  if (failure) throw failure;
  if (!finalResponse) throw new Error("Role returned no final response");
  let parsed;
  try {
    parsed = JSON.parse(finalResponse);
  } catch {
    throw new Error("Role returned non-JSON structured output");
  }
  return { result: validateResult(sanitize(parsed)), usage, activity: publicActivity(items), threadId: thread.id };
  } finally {
    clearTimeout(timer);
  }
}

function resultText(value) {
  return JSON.stringify(sanitize(value), null, 2).slice(0, 20_000);
}

function blockingFindings(result) {
  return result.findings.filter(finding => ["P0", "P1", "P2"].includes(finding.severity));
}

function saveState(directory, state) {
  state.updatedAt = new Date().toISOString();
  writeJson(path.join(directory, "state.json"), state);
}

function newState(plan, directory) {
  return {
    ...plan,
    runId: path.basename(directory),
    status: "planned",
    candidateStartHash: null,
    repairCount: 0,
    steps: [],
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

export async function runWorkflow(options) {
  const root = assertRoot(options.root);
  const store = options.store || DEFAULT_STORE;
  const fingerprint = options.fingerprint || captureCandidate;
  const localGate = options.localGate || runLocalGate;
  const clientFactory = options.clientFactory || defaultClientFactory;
  const quotaLimited = !isFridayModel(options.model);
  const resumeId = options.resume || null;
  if (options.note && options.note.length > 8000) throw new Error("note exceeds 8000 characters");
  const directory = resumeId ? runDirectory(store, resumeId) : path.join(store, runId());
  let state;
  if (resumeId) {
    state = JSON.parse(fs.readFileSync(path.join(directory, "state.json"), "utf8"));
    if (state.root !== root) throw new Error("Cannot resume a run against a different root");
    if (state.status === "awaiting_human" && !options.note?.trim()) throw new Error("--note is required to resume human handoff");
    state.status = "planned";
  } else {
    const plan = buildPlan({ root, mode: options.mode, goal: options.goal, maxRepairs: options.maxRepairs ?? 1 });
    state = newState(plan, directory);
    state.candidateStartHash = fingerprint(root);
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    writeJson(path.join(directory, "plan.json"), plan);
    saveState(directory, state);
  }
  let client;
  const latestResults = new Map();
  const addStep = (id, role, extra = {}) => {
    const step = { id, role, status: "pending", threadId: null, ...extra };
    state.steps.push(step);
    saveState(directory, state);
    return step;
  };
  const finish = (status, nextAction) => {
    state.status = status;
    state.nextAction = nextAction;
    saveState(directory, state);
    return state;
  };
  const quotaStopPath = path.join(store, "quota-stop.json");
  const stopForQuota = () => {
    state.stopReason = "quota_exhausted";
    writeJson(quotaStopPath, { runId: state.runId, reason: state.stopReason, at: new Date().toISOString() });
    return finish("blocked", "Quota exhausted; stopped without retries. Resume only after confirmed quota restoration with --resume and --note.");
  };
  if (quotaLimited && fs.existsSync(quotaStopPath)) {
    if (!resumeId || !options.note?.trim()) return stopForQuota();
    fs.unlinkSync(quotaStopPath);
    delete state.stopReason;
  }
  let workflowLock = null;
  if (state.mode === "develop") {
    try {
      workflowLock = (options.lockFactory || acquireWorkflowLock)(root, state.runId);
    } catch (error) {
      return finish("blocked", `Development worktree is locked: ${redact(error.message).slice(0, 500)}`);
    }
  }
  try {
    try {
      client = await clientFactory();
    } catch (error) {
      if (quotaLimited && quotaExhausted(error.message)) return stopForQuota();
      return finish("blocked", `SDK initialization failed: ${redact(error.message).slice(0, 500)}`);
    }
  const executeStep = async (step, prompt, sandbox) => {
    step.status = "running";
    step.candidateBefore = fingerprint(root);
    step.startedAt = new Date().toISOString();
    saveState(directory, state);
    try {
      const response = await invokeRole({
        client,
        root,
        role: step.role,
        sandbox,
        model: options.model,
        quotaLimited,
        prompt: `${rolePrompt(step.role)}\n\n# Run\nMode: ${state.mode}\nGoal: ${state.goal}\n\n${prompt}\n\nReturn only the required structured output.`,
        resumeThreadId: step.threadId,
        onThread: id => {
          step.threadId = id;
          saveState(directory, state);
        },
        onEvent: type => appendEvent(directory, { at: new Date().toISOString(), step: step.id, type }),
      });
      step.candidateAfter = fingerprint(root);
      if (step.role !== "builder" && step.candidateAfter !== step.candidateBefore) {
        step.status = "invalidated";
        saveState(directory, state);
        return finish("invalidated", "Candidate changed during a read-only step; revalidate the new candidate");
      }
      const resultPath = path.join(directory, "results", `${step.id}.json`);
      writeJson(resultPath, sanitize(response));
      step.resultPath = resultPath;
      step.usage = response.usage;
      step.completedAt = new Date().toISOString();
      step.status = response.result.status === "completed" || response.result.status === "needs_changes" ? "completed" : response.result.status;
      step.nextAction = response.result.next_action;
      latestResults.set(step.role, response.result);
      saveState(directory, state);
      if (["awaiting_human", "blocked"].includes(response.result.status)) {
        return finish(response.result.status, response.result.next_action);
      }
      return null;
    } catch (error) {
      const exhausted = quotaLimited && (error.code === "quota_exhausted" || quotaExhausted(error.message));
      step.status = exhausted ? "blocked" : "interrupted";
      step.error = redact(error.message).slice(0, 2000);
      step.completedAt = new Date().toISOString();
      saveState(directory, state);
      if (exhausted) return stopForQuota();
      return finish("interrupted", "Inspect the current worktree and resume the recorded thread; do not replay unknown writes");
    }
  };
  const executeGate = step => {
    step.status = "running";
    step.candidateBefore = fingerprint(root);
    saveState(directory, state);
    let result;
    try {
      result = localGate(root);
    } catch (error) {
      step.status = "interrupted";
      step.error = redact(error.message).slice(0, 2000);
      saveState(directory, state);
      return finish("interrupted", "Inspect the local gate and candidate before resuming");
    }
    step.candidateAfter = fingerprint(root);
    const resultPath = path.join(directory, "results", `${step.id}.json`);
    writeJson(resultPath, sanitize(result));
    step.resultPath = resultPath;
    step.completedAt = new Date().toISOString();
    step.status = step.candidateAfter !== step.candidateBefore ? "invalidated" : result.passed ? "completed" : "failed";
    latestResults.set("local-gate", result);
    saveState(directory, state);
    if (step.status === "invalidated") return finish("invalidated", "Candidate changed during local gate");
    if (!result.passed) return null;
    return null;
  };
  const completed = id => state.steps.some(step => step.id === id && step.status === "completed" && step.candidateAfter === fingerprint(root));
  const reuse = step => {
    const saved = JSON.parse(fs.readFileSync(step.resultPath, "utf8"));
    latestResults.set(step.role, step.role === "local-gate" ? saved : saved.result);
  };
  const stale = step => step.status === "completed" && step.candidateAfter && step.candidateAfter !== fingerprint(root);
  const suffix = state.repairCount ? `-repair-${state.repairCount}` : "";
  const activeIds = new Set(state.mode === "debug"
    ? ["investigator", "verifier"]
    : [`builder${suffix}`, `local-gate${suffix}`, `verifier${suffix}`]);
  for (const step of state.steps) {
    if (activeIds.has(step.id) && stale(step)) return finish("invalidated", `Candidate changed after ${step.id}; do not replay its completed work`);
  }
  const diagnosis = state.steps.find(step => step.id === "investigator");
  const hasCurrentDevelopAttempt = state.steps.some(step => activeIds.has(step.id));
  if (state.mode === "develop" && !hasCurrentDevelopAttempt && diagnosis && stale(diagnosis)) {
    return finish("invalidated", "Candidate changed after diagnosis and before implementation; diagnose the new candidate");
  }

  let investigator = state.steps.find(step => step.id === "investigator");
  if (!investigator) investigator = addStep("investigator", "investigator");
  if (investigator.status !== "completed") {
      const terminal = await executeStep(investigator, `Inspect the current repository and establish the failing boundary and smallest next action.${options.note ? `\n\n# Human update\n${options.note}` : ""}`, "read-only");
    if (terminal) return terminal;
  } else {
    reuse(investigator);
  }

  if (state.mode === "debug") {
    let verifier = state.steps.find(step => step.id === "verifier");
    if (!verifier) verifier = addStep("verifier", "verifier");
    if (!completed(verifier.id)) {
      const terminal = await executeStep(verifier, `# Diagnosis to verify\n${resultText(latestResults.get("investigator"))}\nIndependently inspect the source and challenge this diagnosis.${options.note ? `\n\n# Human update\n${options.note}` : ""}`, "read-only");
      if (terminal) return terminal;
    } else {
      reuse(verifier);
    }
    const diagnosis = latestResults.get("verifier");
    if (diagnosis.status === "completed") {
      return finish("diagnosed", "Review the diagnosis; start a separate develop run for implementation");
    }
    return finish("verification_failed", "The independent verifier did not accept the diagnosis");
  }

  let verifierResult = null;
  while (true) {
    const suffix = state.repairCount ? `-repair-${state.repairCount}` : "";
    const builderId = `builder${suffix}`;
    let builder = state.steps.find(step => step.id === builderId);
    if (!builder) builder = addStep(builderId, "builder");
    if (!completed(builder.id)) {
      const prior = state.repairCount ? latestResults.get("verifier") : latestResults.get("investigator");
      const prompt = state.repairCount
        ? `# Independent verifier findings\n${resultText(prior)}\nInspect the current files and repair only these findings. Do not repeat unknown writes.`
        : `# Bounded diagnosis\n${resultText(prior)}\nImplement the smallest scoped fix with focused regression coverage.`;
      const terminal = await executeStep(builder, `${prompt}${options.note ? `\n\n# Human update\n${options.note}` : ""}`, "workspace-write");
      if (terminal) return terminal;
    } else {
      reuse(builder);
    }

    const gateId = `local-gate${suffix}`;
    let gate = state.steps.find(step => step.id === gateId);
    if (!gate) gate = addStep(gateId, "local-gate");
    if (!completed(gate.id)) {
      const terminal = executeGate(gate);
      if (terminal) return terminal;
    } else {
      reuse(gate);
    }

    const verifierId = `verifier${suffix}`;
    let verifier = state.steps.find(step => step.id === verifierId);
    if (!verifier) verifier = addStep(verifierId, "verifier");
    if (!completed(verifier.id)) {
      const terminal = await executeStep(verifier, `# Builder result\n${resultText(latestResults.get("builder"))}\n# Mechanical gate\n${resultText(latestResults.get("local-gate"))}\nVerify the current diff and evidence independently.${options.note ? `\n\n# Human update\n${options.note}` : ""}`, "read-only");
      if (terminal) return terminal;
    } else {
      reuse(verifier);
    }
    verifierResult = latestResults.get("verifier");
    const gatePassed = latestResults.get("local-gate")?.passed === true;
    if (gatePassed && verifierResult.status === "completed" && blockingFindings(verifierResult).length === 0) {
      return finish("local_verified", "Run the existing candidate/IDE/cloud acceptance required by the changed scope; release is separate");
    }
    if (state.repairCount >= state.maxRepairs) {
      return finish("verification_failed", "Repair budget exhausted; review the verifier findings before another run");
    }
    state.repairCount += 1;
    saveState(directory, state);
  }
  } finally {
    workflowLock?.release();
  }
}

function parseArgs(argv) {
  const [command, ...rest] = argv;
  const options = { command, execute: false };
  for (let index = 0; index < rest.length; index += 1) {
    const argument = rest[index];
    if (argument === "--execute") options.execute = true;
    else if (["--mode", "--goal", "--root", "--model", "--resume", "--note", "--run", "--store", "--max-repairs"].includes(argument)) {
      const key = { "--max-repairs": "maxRepairs", "--run": "run" }[argument] || argument.slice(2);
      options[key] = rest[++index];
    } else throw new Error(`Unknown argument: ${argument}`);
  }
  if (options.maxRepairs !== undefined) options.maxRepairs = Number(options.maxRepairs);
  return options;
}

async function main(argv) {
  const options = parseArgs(argv);
  const root = assertRoot(options.root || process.cwd());
  if (options.command === "status") {
    if (!options.run) throw new Error("status requires --run <runId>");
    const file = path.join(runDirectory(options.store || DEFAULT_STORE, options.run), "state.json");
    console.log(fs.readFileSync(file, "utf8"));
    return;
  }
  if (!["plan", "run"].includes(options.command)) throw new Error("Use plan, run, or status");
  if (options.command === "plan") {
    console.log(JSON.stringify(buildPlan({ root, mode: options.mode, goal: options.goal, maxRepairs: options.maxRepairs ?? 1 }), null, 2));
    return;
  }
  if (!options.execute) throw new Error("run requires --execute; use plan for a no-side-effect preview");
  const state = await runWorkflow({ ...options, root });
  console.log(JSON.stringify({ runId: state.runId, status: state.status, nextAction: state.nextAction }, null, 2));
  if (!["diagnosed", "local_verified"].includes(state.status)) process.exitCode = 2;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    console.error(redact(error.message));
    process.exitCode = 1;
  });
}
