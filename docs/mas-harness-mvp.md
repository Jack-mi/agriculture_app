# MAS Harness MVP

## Scope

The MVP handles explicit read-only, cross-domain advisor requests. It does not use LangGraph, ADP, a production CLI, or a general database tool. Existing draft, write, confirmation and `userRecords` behavior is unchanged.

The production path is:

```text
mini program auth -> advisorAgent -> Supervisor
  -> bounded read-only WorkPackets (max 2 parallel)
  -> existing experts and query tools
  -> authoritative synthesis checks -> advisorRequests result
```

Each packet has a stable ID, one attempt, an allowed-tool list, a versioned Markdown Skill and persisted status in `advisorRequests.mas.packets`. A draft returned by a read-only packet is an error. Any failed packet or contradictory financial synthesis fails the run instead of producing a success reply.

## Modules

- `cloudfunctions/advisorAgent/harness/mvp.js`: admission, packet preparation, scheduler and run summaries.
- `cloudfunctions/advisorAgent/harness/skills.js`: validated, versioned Skill loading.
- `cloudfunctions/advisorAgent/skills/`: Markdown-only domain procedures; Skills do not grant permissions.
- `cloudfunctions/advisorAgent/records.js`: owner-scoped checkpoint persistence and redacted MAS result metadata.
- `scripts/agent-run.js`: authenticated mini-program-to-production-cloud verification with complete before/after business snapshots.
- `scripts/mas-harness-cloud-probe.js`: isolated real-cloud/model probe with its own owner, fixtures and cleanup.

## Verification

```bash
node --test miniprogram/tests/mas-harness-mvp.test.js \
  miniprogram/tests/rich-agent-runtime.test.js \
  miniprogram/tests/request-records.test.js

node scripts/agent-run.js --req-id masmvp_cloud_20261111_c
node scripts/mas-harness-cloud-probe.js
```

`agent-run.js` requires the authorized test owner and the existing private fixture manifest. It never resubmits an unresolved original request. Its evidence is under `~/.local/share/agriculture/mas-harness-mvp/`.

The isolated probe is real cloud and real model evidence, not mini-program UI evidence. The authenticated `agent-run.js` path proves the production cloud function chain but does not click or visually validate chat cards.

## MVP limits

- Only explicit read-only cross-domain requests enter the new scheduler.
- Parallelism is limited to independent reads; writes remain serial and approval-gated.
- The current run record is recoverable by `reqId`; arbitrary workflow resume after a mid-packet process loss is not yet implemented.
- Long-running background workers, external MCP tools and full C/Q/T business acceptance are outside this MVP.

## Full-rollout evidence boundary (2026-11-11)

The MVP is complete. The full rollout additionally uses `mas-harness-draft/1` for serial, approval-gated packets and execution generations for explicit expired read-only resume. A stale execution cannot publish progress, checkpoints, results or assistant messages.

Evidence is kept separate for real model drafts, native page interactions, domain-service execution and native final-button acceptance. A service `cloudApplied` receipt does not prove that the corresponding native button worked. The native irreversible button currently has a separate automation limitation: AX clicks can dismiss without executing. That limitation is not relabeled as a product failure or as a successful click.

Current independent workstreams are profile-page guards, cleanup inventory, and native/business acceptance. Evidence under `~/.local/share/agriculture/mas-harness-mvp/` includes the original draft-to-cloud confirmation, high-risk drafts and review cancellation, actual service receipts, and native cancellation/readback files. Failed and superseded attempts remain in the same directory.

## Integrated rollout evidence (2026-11-11)

- The integrated `login`, `userRecords`, `advisorAgent`, and `advisorChat` packages were deployed and downloaded for per-file comparison. Later scoped fixes to `advisorAgent`, `advisorChat`, and `userRecords` were also read back with `Active` state.
- Real profile editing passed native temporary-save, refresh, original-restore, and second-refresh checks without changing the avatar.
- Real model-to-card-to-cloud checks passed month-end recurring rules, stock delta correction, configuration rename with preserved money, five ordinary drafts, nonempty plot removal, single cost/log purge, season purge, reviewed recycle-bin emptying, and recurring occurrence release followed by a real rerecord.
- Negative and recovery checks passed strict invalid snapshots, genuinely missing weather, real double-click deduplication, five runtime scenarios, an admitted in-flight request rejected after session rotation, and real-source weather with offline failure and late-session rejection.
- Full local verification is 976/976. Mini-program static checks, KB copies, all three domain files, and all four diagnostic contracts pass.
- Cleanup uses `capability-cleanup-inventory.js` for owner-bound handles and `capability-cleanup-execute.js` for conditional deletion/readback. A paginated-query timeout was resumed with collection-level reads, not by recreating fixtures or treating deletion as complete before the final receipt.

## Release candidate 0.15.0 (2026-11-12)

- Closed the remaining native stock-usage correction gap with a new isolated fixture: actual ActionSheet and editable modal changed the original usage from 2 to 3 jin, cloud readback changed stock from 8 to 7, and the fixture was then removed.
- Reran the six older AI-only paths on the current candidate: debt settlement, task creation, grain-sale update, stock-item removal, recurring update and recurring pause. All six used real model calls, original-card confirmation and `cloudApplied` readback. Failed first attempts were retained; the successful replacement requests and their cleanup are separate evidence.
- `finalize-capability-acceptance.js` merges only hash-bound evidence. It checks original command/action cleanup coverage, final native confirmations, per-fixture cleanup and the current candidate. It never resumes the stale `queryLedger` workflow or repeats completed deletion.
- `regression.js --business-evidence` explicitly imports that bundle without running the old workflow. Upload pointers include the bundle SHA-256; the upload gate rechecks source hashes, candidate identity and `login`, `userRecords`, `advisorAgent` code.
- Final full run `2026-11-12T02-51-45-899Z-b5fb134f` passed 59/59 capabilities, all G0-G3 gates and 976/976 local tests. Four native tabs and all selected compile contracts passed; no phone-only claim is made.
- Upload `confirmation_upload_382ad460-cd8b-41d3-8322-3f9f4974d603` finished `success / execution_success` with 1,385,173 bytes. Public-platform login then required a fresh administrator QR; review and production publication are not claimed here.
