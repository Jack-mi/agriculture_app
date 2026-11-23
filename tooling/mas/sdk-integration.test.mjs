import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const HERE = path.dirname(fileURLToPath(import.meta.url));

test("official Codex SDK drives the runner through structured JSONL", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agri-mas-sdk-root-")));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "agri-mas-sdk-store-"));
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(root, "miniprogram/utils"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts/regression.js"), "exports.captureManifest = () => ({ manifest: { hash: 'sdk-contract-candidate' } });\n");
  fs.writeFileSync(path.join(root, "miniprogram/utils/build-version.js"), "module.exports = 'test';\n");

  const fake = path.join(HERE, "fake-codex.mjs");
  fs.chmodSync(fake, 0o755);
  const log = path.join(store, "fake-codex.jsonl");
  const run = spawnSync(process.execPath, [
    path.join(HERE, "runner.mjs"),
    "run",
    "--mode", "debug",
    "--goal", "Verify the official SDK transport without a model call",
    "--root", root,
    "--store", store,
    "--execute",
  ], {
    encoding: "utf8",
    env: { ...process.env, CODEX_PATH_OVERRIDE: fake, FAKE_CODEX_LOG: log },
    timeout: 30_000,
  });
  assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);
  const summary = JSON.parse(run.stdout);
  assert.equal(summary.status, "diagnosed");

  const state = JSON.parse(fs.readFileSync(path.join(store, summary.runId, "state.json"), "utf8"));
  assert.equal(state.steps.length, 2);
  assert.ok(state.steps.every(step => step.threadId?.startsWith("fake-sdk-")));
  assert.ok(state.steps.every(step => step.status === "completed"));

  const calls = fs.readFileSync(log, "utf8").trim().split("\n").map(JSON.parse);
  assert.equal(calls.length, 2);
  for (const call of calls) {
    const args = call.argv.join(" ");
    assert.match(args, /exec --experimental-json/);
    assert.match(args, /--sandbox read-only/);
    assert.match(args, /--output-schema /);
    assert.match(args, /approval_policy="never"/);
    assert.match(args, /web_search="disabled"/);
    assert.match(args, /sandbox_workspace_write.network_access=false/);
    assert.ok(call.argv.includes("--cd"));
    assert.equal(call.argv[call.argv.indexOf("--cd") + 1], root);
  }
});

test("quota notice kills a hanging SDK child and prevents a fresh CLI run", () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agri-mas-quota-root-")));
  const store = fs.mkdtempSync(path.join(os.tmpdir(), "agri-mas-quota-store-"));
  fs.mkdirSync(path.join(root, "scripts"), { recursive: true });
  fs.mkdirSync(path.join(root, "miniprogram/utils"), { recursive: true });
  fs.writeFileSync(path.join(root, "scripts/regression.js"), "exports.captureManifest = () => ({ manifest: { hash: 'quota-candidate' } });\n");
  fs.writeFileSync(path.join(root, "miniprogram/utils/build-version.js"), "module.exports = 'test';\n");
  const fake = path.join(HERE, "fake-codex.mjs");
  const log = path.join(store, "fake-codex.jsonl");
  const args = [path.join(HERE, "runner.mjs"), "run", "--mode", "debug", "--goal", "Quota transport fixture", "--root", root, "--store", store, "--execute"];
  const options = {
    encoding: "utf8",
    env: { ...process.env, CODEX_PATH_OVERRIDE: fake, FAKE_CODEX_LOG: log, FAKE_CODEX_QUOTA: "1" },
    timeout: 5000,
  };
  const first = spawnSync(process.execPath, args, options);
  assert.equal(first.status, 2, `${first.stdout}\n${first.stderr}`);
  assert.equal(first.error, undefined);
  const summary = JSON.parse(first.stdout);
  assert.equal(summary.status, "blocked");
  const state = JSON.parse(fs.readFileSync(path.join(store, summary.runId, "state.json"), "utf8"));
  assert.equal(state.stopReason, "quota_exhausted");
  const pid = Number(state.steps[0].threadId.replace("fake-sdk-", ""));
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  const second = spawnSync(process.execPath, args, options);
  assert.equal(second.status, 2);
  assert.equal(JSON.parse(second.stdout).status, "blocked");
  assert.equal(fs.readFileSync(log, "utf8").trim().split("\n").length, 1);
});
