import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildPlan, RESULT_SCHEMA, runWorkflow } from "./runner.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

function temporaryRoot() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agri-mas-root-"));
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(root, "miniprogram/utils"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts/regression.js"), "module.exports = {};\n");
  fs.writeFileSync(path.join(root, "miniprogram/utils/build-version.js"), "module.exports = 'test';\n");
  return root;
}

function result(status = "completed", overrides = {}) {
  return {
    status,
    summary: `${status} summary`,
    findings: [],
    evidence: [{ kind: "file", ref: "miniprogram/example.js", status: "unverified", note: "contract fixture" }],
    changed_files: [],
    next_action: "next safe action",
    ...overrides,
  };
}

function fakeClient(script, calls) {
  const remaining = [...script];
  const makeThread = (id, options, resumeId = null) => ({
    id,
    async runStreamed(prompt, turnOptions) {
      const role = prompt.match(/^# (Investigator|Builder|Verifier)/)?.[1].toLowerCase();
      const index = remaining.findIndex(item => item.role === role);
      assert.notEqual(index, -1, `unexpected ${role} call`);
      const item = remaining.splice(index, 1)[0];
      item.onStart?.();
      calls.push({ id, resumeId, role, options, prompt, turnOptions });
      return {
        events: (async function* () {
          yield { type: "thread.started", thread_id: id };
          yield { type: "turn.started" };
          if (item.events) {
            for (const event of item.events) yield event;
            return;
          }
          if (item.error) {
            yield { type: "turn.failed", error: { message: item.error } };
            return;
          }
          const text = item.raw || JSON.stringify(item.result);
          yield { type: "item.completed", item: { id: "message", type: "agent_message", text } };
          yield {
            type: "turn.completed",
            usage: { input_tokens: 1, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 },
          };
        })(),
      };
    },
  });
  let sequence = 0;
  return {
    startThread(options) {
      const id = `fake-${++sequence}`;
      return makeThread(id, options);
    },
    resumeThread(id, options) {
      return makeThread(id, options, id);
    },
  };
}

function fixture(script, options = {}) {
  const root = temporaryRoot();
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "agri-mas-store-"));
  const calls = [];
  let candidate = "candidate-0";
  let gates = 0;
  return {
    root,
    store,
    calls,
    setCandidate(value) {
      candidate = value;
    },
    options: {
      root,
      store,
      goal: "contract fixture",
      clientFactory: async () => fakeClient(script, calls),
      fingerprint: () => candidate,
      localGate: () => {
        gates += 1;
        return { passed: true, exitCode: 0, receipt: "fake-receipt", output: "passed" };
      },
      gateCount: () => gates,
      lockFactory: () => ({ release() {} }),
      ...options,
    },
  };
}

test("plan separates debug and develop permissions", () => {
  const root = temporaryRoot();
  const debug = buildPlan({ root, mode: "debug", goal: "diagnose" });
  const develop = buildPlan({ root, mode: "develop", goal: "fix" });
  assert.deepEqual(debug.roles, ["investigator", "verifier"]);
  assert.equal(develop.permissions.builder, "workspace-write; network disabled; sole writer");
  assert.equal(develop.completion, "local_verified");
  assert.equal(RESULT_SCHEMA.additionalProperties, false);
});

test("debug stays read-only and finishes diagnosed", async () => {
  const fixtureData = fixture([
    { role: "investigator", result: result() },
    { role: "verifier", result: result("completed", { findings: [{ severity: "P1", kind: "code", file: "miniprogram/example.js", line: 8, detail: "confirmed application bug" }] }) },
  ]);
  const state = await runWorkflow({ ...fixtureData.options, mode: "debug" });
  assert.equal(state.status, "diagnosed");
  assert.deepEqual(fixtureData.calls.map(call => call.options.sandboxMode), ["read-only", "read-only"]);
  assert.ok(fixtureData.calls.every(call => call.options.networkAccessEnabled === false));
  assert.ok(fixtureData.calls.every(call => call.turnOptions.outputSchema === RESULT_SCHEMA));
  assert.equal(fixtureData.options.gateCount(), 0);
});

test("a completed repair resumes without treating historical hashes as stale", async () => {
  const fixtureData = fixture([
    { role: "investigator", result: result() },
    { role: "builder", result: result(), onStart: () => fixtureData.setCandidate("candidate-1") },
    { role: "verifier", result: result("needs_changes") },
    { role: "builder", result: result(), onStart: () => fixtureData.setCandidate("candidate-2") },
    { role: "verifier", result: result() },
  ]);
  const first = await runWorkflow({ ...fixtureData.options, mode: "develop" });
  assert.equal(first.status, "local_verified");
  const calls = [];
  const resumed = await runWorkflow({
    ...fixtureData.options,
    resume: first.runId,
    clientFactory: async () => fakeClient([], calls),
  });
  assert.equal(resumed.status, "local_verified");
  assert.equal(calls.length, 0);
  assert.equal(resumed.steps.length, first.steps.length);
});

test("develop lock contention blocks before any model call", async () => {
  const calls = [];
  const fixtureData = fixture([], {
    clientFactory: async () => fakeClient([], calls),
    lockFactory: () => { throw new Error("RESOURCE_LOCKED"); },
  });
  const state = await runWorkflow({ ...fixtureData.options, mode: "develop" });
  assert.equal(state.status, "blocked");
  assert.match(state.nextAction, /RESOURCE_LOCKED/);
  assert.equal(calls.length, 0);
});

test("develop releases its workflow lock on every terminal state", async () => {
  let released = 0;
  const fixtureData = fixture([
    { role: "investigator", result: result() },
    { role: "builder", result: result() },
    { role: "verifier", result: result() },
  ], { lockFactory: () => ({ release: () => { released += 1; } }) });
  const state = await runWorkflow({ ...fixtureData.options, mode: "develop" });
  assert.equal(state.status, "local_verified");
  assert.equal(released, 1);
});

test("SDK initialization failure is blocked and releases the lock", async () => {
  let released = 0;
  const fixtureData = fixture([], {
    clientFactory: async () => { throw new Error("SDK missing"); },
    lockFactory: () => ({ release: () => { released += 1; } }),
  });
  const state = await runWorkflow({ ...fixtureData.options, mode: "develop" });
  assert.equal(state.status, "blocked");
  assert.match(state.nextAction, /SDK missing/);
  assert.equal(released, 1);
});

test("develop runs sole writer, mechanical gate, and independent verifier", async () => {
  const fixtureData = fixture([
    { role: "investigator", result: result() },
    { role: "builder", result: result("completed", { changed_files: ["miniprogram/example.js"] }), onStart: () => fixtureData.setCandidate("candidate-1") },
    { role: "verifier", result: result() },
  ]);
  const state = await runWorkflow({ ...fixtureData.options, mode: "develop" });
  assert.equal(state.status, "local_verified");
  assert.equal(fixtureData.options.gateCount(), 1);
  assert.deepEqual(fixtureData.calls.map(call => call.options.sandboxMode), ["read-only", "workspace-write", "read-only"]);
  assert.equal(state.steps.find(step => step.id === "verifier").candidateBefore, "candidate-1");
});

test("one bounded repair loop handles verifier findings", async () => {
  const fixtureData = fixture([
    { role: "investigator", result: result() },
    { role: "builder", result: result(), onStart: () => fixtureData.setCandidate("candidate-1") },
    { role: "verifier", result: result("needs_changes", { findings: [{ severity: "P1", kind: "code", file: "miniprogram/example.js", line: 4, detail: "missing guard" }] }) },
    { role: "builder", result: result(), onStart: () => fixtureData.setCandidate("candidate-2") },
    { role: "verifier", result: result() },
  ]);
  const state = await runWorkflow({ ...fixtureData.options, mode: "develop" });
  assert.equal(state.status, "local_verified");
  assert.equal(state.repairCount, 1);
  assert.equal(fixtureData.options.gateCount(), 2);
  assert.equal(fixtureData.calls.filter(call => call.role === "builder").length, 2);
});

test("human handoff pauses without calling builder and resumes with note", async () => {
  const first = fixture([{ role: "investigator", result: result("awaiting_human") }]);
  const paused = await runWorkflow({ ...first.options, mode: "debug" });
  assert.equal(paused.status, "awaiting_human");
  assert.equal(first.calls.length, 1);

  const calls = [];
  const resumedClient = fakeClient([
    { role: "investigator", result: result() },
    { role: "verifier", result: result() },
  ], calls);
  const resumed = await runWorkflow({
    ...first.options,
    resume: paused.runId,
    note: "Entered 50 and pressed done in the simulator",
    clientFactory: async () => resumedClient,
  });
  assert.equal(resumed.status, "diagnosed");
  assert.equal(calls[0].resumeId, first.calls[0].id);
  assert.match(calls[0].prompt, /Entered 50 and pressed done/);
});

test("candidate drift invalidates read-only work", async () => {
  const fixtureData = fixture([
    { role: "investigator", result: result() },
    { role: "verifier", result: result(), onStart: () => fixtureData.setCandidate("candidate-changed") },
  ]);
  const state = await runWorkflow({ ...fixtureData.options, mode: "debug" });
  assert.equal(state.status, "invalidated");
});

test("malformed structured output becomes resumable interruption", async () => {
  const fixtureData = fixture([{ role: "investigator", raw: "not-json" }]);
  const state = await runWorkflow({ ...fixtureData.options, mode: "debug" });
  assert.equal(state.status, "interrupted");
  assert.equal(state.steps[0].threadId, "fake-1");
  assert.match(state.nextAction, /resume the recorded thread/);
});

test("quota notice aborts the stream and blocks subsequent runs without model calls", async () => {
  const fixtureData = fixture([{
    role: "investigator",
    events: [{ type: "item.updated", item: { type: "agent_message", text: "您的2026-11-23额度已使用完毕，当前剩余额度为 0。" } }],
  }]);
  const state = await runWorkflow({ ...fixtureData.options, mode: "develop" });
  assert.equal(state.status, "blocked");
  assert.equal(state.stopReason, "quota_exhausted");
  assert.equal(state.steps[0].status, "blocked");
  assert.equal(fixtureData.calls.length, 1);
  assert.equal(fixtureData.calls[0].turnOptions.signal.aborted, true);
  assert.equal(fixtureData.options.gateCount(), 0);
  let initialized = 0;
  const options = { ...fixtureData.options, clientFactory: async () => { initialized += 1; throw new Error("must not call"); } };
  assert.equal((await runWorkflow({ ...options, mode: "debug" })).stopReason, "quota_exhausted");
  assert.equal((await runWorkflow({ ...options, resume: state.runId })).stopReason, "quota_exhausted");
  assert.equal(initialized, 0);
  const calls = [];
  const resumed = await runWorkflow({
    ...fixtureData.options,
    resume: state.runId,
    note: "Quota restored; explicitly resume this run",
    clientFactory: async () => fakeClient([
      { role: "investigator", result: result() },
      { role: "builder", result: result() },
      { role: "verifier", result: result() },
    ], calls),
  });
  assert.equal(resumed.status, "local_verified");
  assert.equal(calls[0].resumeId, state.steps[0].threadId);
});

test("Friday models ignore non-Friday quota stops and quota notices", async () => {
  for (const model of ["friday/gpt-6.1-sol", "gpt-6.1-sol"]) {
    const fixtureData = fixture([
      {
        role: "investigator",
        events: [
          { type: "item.updated", item: { type: "agent_message", text: "您的2026-11-23额度已使用完毕，当前剩余额度为 0。" } },
          { type: "item.completed", item: { id: "message", type: "agent_message", text: JSON.stringify(result()) } },
          { type: "turn.completed", usage: { input_tokens: 1, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 } },
        ],
      },
      { role: "verifier", result: result() },
    ], { model });
    const marker = path.join(fixtureData.store, "quota-stop.json");
    fs.writeFileSync(marker, JSON.stringify({ reason: "quota_exhausted" }));
    const state = await runWorkflow({ ...fixtureData.options, mode: "debug" });
    assert.equal(state.status, "diagnosed");
    assert.equal(state.stopReason, undefined);
    assert.ok(fs.existsSync(marker));
    assert.ok(fixtureData.calls.every(call => call.options.model === model));
  }
});

test("quota transport errors stop while temporary rate limits remain interruptions", async () => {
  for (const message of ["insufficient_quota", "Monthly quota exceeded", "额度耗尽"]) {
    const fixtureData = fixture([{ role: "investigator", error: message }]);
    const state = await runWorkflow({ ...fixtureData.options, mode: "debug" });
    assert.equal(state.stopReason, "quota_exhausted");
    assert.equal(fixtureData.calls.length, 1);
  }
  const limited = fixture([{ role: "investigator", error: "429 Too Many Requests" }]);
  assert.equal((await runWorkflow({ ...limited.options, mode: "debug" })).status, "interrupted");
});

test("CLI plan has no model or state side effects", () => {
  const root = temporaryRoot();
  const store = path.join(root, "private-store");
  const result = spawnSync(process.execPath, [path.join(HERE, "runner.mjs"), "plan", "--mode", "debug", "--goal", "preview", "--root", root, "--store", store], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).completion, "diagnosed");
  assert.equal(fs.existsSync(store), false);
});
