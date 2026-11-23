import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("OpenCode discovers the primary agent and the command template is well formed", () => {
  const output = execFileSync("opencode", ["--standalone", "debug", "agents"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
  });
  const agents = JSON.parse(output);
  const agent = agents.find(item => item.id === "agriculture-orchestrator");
  assert.ok(agent);
  assert.equal(agent.mode, "primary");
  assert.ok(agent.permissions.some(rule => rule.action === "edit" && rule.resource === "*" && rule.effect === "deny"));
  assert.ok(agent.permissions.some(rule => rule.resource === "node tooling/mas/runner.mjs run*" && rule.effect === "ask"));

  const command = fs.readFileSync(path.join(ROOT, ".opencode/commands/agri.md"), "utf8");
  assert.match(command, /agent: agriculture-orchestrator/);
  assert.match(command, /\$ARGUMENTS/);
  assert.doesNotMatch(command, /!`/);
});
