#!/usr/bin/env node
import fs from "node:fs";

if (process.env.FAKE_CODEX_LOG) {
  fs.appendFileSync(process.env.FAKE_CODEX_LOG, `${JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() })}\n`);
}

for await (const _ of process.stdin) {
  // The SDK writes the prompt to stdin. The fake emits only deterministic JSONL.
}

if (process.env.FAKE_CODEX_QUOTA === "1") {
  console.log(JSON.stringify({ type: "thread.started", thread_id: `fake-sdk-${process.pid}` }));
  console.log(JSON.stringify({ type: "item.completed", item: { id: "quota-message", type: "agent_message", text: "额度已使用完毕，当前剩余额度为 0。" } }));
  await new Promise(() => setInterval(() => {}, 1000));
}

const response = {
  status: "completed",
  summary: "SDK fake completed the bounded role",
  findings: [],
  evidence: [{ kind: "manual", ref: "fake-cli", status: "unverified", note: "Transport contract only" }],
  changed_files: [],
  next_action: "No further fake action",
};
const events = [
  { type: "thread.started", thread_id: `fake-sdk-${process.pid}` },
  { type: "turn.started" },
  { type: "item.completed", item: { id: "fake-message", type: "agent_message", text: JSON.stringify(response) } },
  {
    type: "turn.completed",
    usage: { input_tokens: 1, cached_input_tokens: 0, cache_write_input_tokens: 0, output_tokens: 1, reasoning_output_tokens: 0 },
  },
];
for (const event of events) console.log(JSON.stringify(event));
