---
name: agriculture-mas
description: >-
  Debug, implement, and independently verify Agriculture changes through the
  shared bounded MAS runner. Use for Agriculture debugging, scoped development,
  iteration, human handoff, and local verification. Does not deploy, upload,
  submit review, or publish; those remain agriculture-release requests.
---

# Agriculture development MAS

Use the repository-root `tooling/mas/runner.mjs` as the only workflow controller.
Do not recreate the team with ad-hoc child agents or maintain a second run state.

## Entry

1. Read `docs/development-mas/protocol.md` for the current state semantics.
2. Ensure dependencies exist with `npm ci --prefix tooling/mas` when needed.
3. Preview without model calls or state writes:

```bash
node tooling/mas/runner.mjs plan --mode debug --goal "<one diagnosable goal>"
node tooling/mas/runner.mjs plan --mode develop --goal "<one scoped implementation goal>"
```

4. Execute only the requested mode:

```bash
node tooling/mas/runner.mjs run --mode debug --goal "<goal>" --execute
node tooling/mas/runner.mjs run --mode develop --goal "<goal>" --execute
```

## Stop and resume

- Read `node tooling/mas/runner.mjs status --run <runId>` before another attempt.
- `awaiting_human` is not a code failure. Give the user the exact page/action and stop.
- Resume human completion with `run --resume <runId> --note "<observed completion>" --execute`.
- `invalidated` means the candidate changed; do not reuse old green evidence.
- `verification_failed` means the bounded repair budget is exhausted; do not loop until green.
- `quota_exhausted` means stop immediately: no retry, new run, model/account switch, or automatic next-day restart. Only resume after the user confirms restored quota with `--resume` and `--note`.
- `local_verified` does not authorize IDE, cloud, upload, review, or publication.

## Scope

The runner gives the investigator and verifier read-only threads and the builder
workspace-write access with network disabled. Do not replace those settings with
danger-full-access. Do not read credentials, change global models, or run two
writers against the same worktree.

Use `scripts/regression.js` for existing Agriculture acceptance and the separate
`agriculture-release` skill for any explicitly requested release stage.
