---
name: agriculture-mas
description: >-
  Run Agriculture's review and development through the agri factory (Archon-backed
  workflow pack). Use for review-before-commit, scoped development, read-only
  debugging, IDE candidate acceptance, and resuming a paused run. Does not commit,
  push, deploy, upload, submit review, or publish; those remain explicit requests.
---

# Agriculture agri factory

The only controller is `tooling/factory/agri.sh`. Do not create ad-hoc subagent teams,
do not keep a second run state, and do not replace the node sandboxes with unrestricted
access. Background and the review stages are in `docs/agri-factory.md`.

## Before the first run

```bash
tooling/factory/agri.sh doctor          # engine pin, channel, gateway quota, workflow validation
tooling/factory/agri.sh channel         # catpaw (primary) or friday (backup)
```

`doctor` failing means stop and fix; it names the cause. A quota-exhausted gateway is
reported there: wait for the reset or switch channel only after the user agrees.

## Map the request to one workflow

| Request | Command |
| --- | --- |
| Review the current uncommitted changes | `tooling/factory/agri.sh review "本次改动的目标"` |
| Same, without touching the WeChat IDE | add `--ide off` |
| Implement one bounded goal | `tooling/factory/agri.sh develop "一个可验收目标"` |
| Diagnose a symptom, read-only | `tooling/factory/agri.sh debug "症状与已有证据"` |
| G2 candidate acceptance through the IDE | `tooling/factory/agri.sh candidate` |
| See what is running or waiting | `tooling/factory/agri.sh status`, `tooling/factory/agri.sh attention` |
| Answer a paused run | `tooling/factory/agri.sh answer <run-id> approve\|reject\|<option-id> [text]` |
| Continue after an interruption | `tooling/factory/agri.sh resume <run-id>` |

Run `plan`-level work first: `tooling/factory/agri.sh list` shows the workflows; review
without a goal string is allowed but gives the lenses less context.

## Read the outcome, not the exit code

- `passed` / `local_verified`: local checks and independent review passed. It does not
  authorize IDE, cloud, upload, review or publication.
- `needs_changes`: read `$ARTIFACTS_DIR/agri/report.json` (path is in the run's output).
  Fix, then run `review` again; only files whose content changed are re-reviewed.
- `gate_failed`: the mechanical gate (`scripts/regression.js --mode dev`) failed first.
- `invalidated`: the candidate changed while it was being reviewed. Rerun.
- `verification_failed` (develop only): one repair round was used and review still fails.
  Do not loop until green; report the findings.
- `blocked`: missing environment or evidence; it is not a code failure.

## Rules that hold for every caller

- One goal per run. Do not pack "UI redesign + all bugs + release" into one request.
- A paused run is waiting for a person (native keyboard, QR, account, platform form, a
  business decision). `attention` shows the exact question; answer it with facts, not
  with a blanket authorization.
- The review ledger lives under the Archon state directory and is keyed by file content
  hash plus policy hash. Editing a lens policy under
  `.archon/workflows/agri/.shared/policy/` re-reviews every file for that lens.
- Never pass `AGRICULTURE_UPLOAD_GATE=0` or call upload/deploy scripts from a factory run.
