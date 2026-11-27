---
name: agriculture-release
description: >-
  Run the verified Tianzuji/Guyuji Agriculture WeChat Mini Program release
  workflow: release checks, development/trial upload, public review submission,
  expedited review when requested, and publication after approval. Use for
  Agriculture release, submission for review, audit status, or production
  publishing requests. Documentation or workflow questions are read-only;
  an upload-only request does not authorize public review or publication.
---

# Agriculture release

## Scope and source of truth

- Project: the repository this skill lives in (`.codex/skills/agriculture-release/`,
  so three levels above this file). Do not
  trust a hard-coded path from an older machine; resolve it from the skill location
  or the user's current project directory.
- AppID: `wxd63b1265355b0538`; production CloudBase environment:
  `cloud1-d5gzevmwkdff99eb5`, Shanghai. Compare these with current project
  configuration and the authenticated account before any mutation.
- Read `docs/releases.md` for prior operations and unfinished upload task IDs.
  Read `miniprogram/utils/build-version.js` for the actual package version.
  The historical version numbers in deployment documents are not current state.
- Read `docs/deploy.md` only for a relevant deployment or compliance issue;
  its older location, plugin, filing, timer, and version snapshots are not
  instructions to revert current working behavior.
- The successful production precedent is 0.11.3 on 2026-10-30: upload,
  privacy update, public review, requested free expedited review, approval,
  administrator QR verification, then an observed online version at 19:07:39.
  Do not repeat the original exploration or assume those statuses persist.

## Select the requested endpoint

| Request | Finish condition |
| --- | --- |
| Explain/check the workflow | Inspect relevant local records; no upload or remote mutation |
| Upload/test/trial version | Successful upload and, when accessible, matching trial designation; no public review |
| Submit for public review | Target version appears in the review section with submitted time and status |
| Publish production | Target version appears in the online section with publication time |

Preserve any explicit choice of normal or expedited review. If no choice exists,
use normal review and disclose that choice before submission; do not cancel an
explicitly requested expedited review merely because its confirmation appears.
Free expedited review spends a limited quota; paid expedited review also spends
money. Confirm the current quota/cost and requested scope before consuming either.
Do not treat a past blanket confirmation authorization as permission to purchase,
withdraw unrelated reviews, change ownership, or publish an unrequested version.

## 1. Establish the release candidate

1. Read current project instructions and `git status --short`. Preserve the dirty
   working tree; uploading does not mean uploading only committed files. A release
   does not itself require a commit, but current task-scoped authorization may
   allow automatic commit/push. Never include unrelated dirty changes or replace
   the current deployed baseline with an older `HEAD`. Do not reset or clean data
   as a release step. Any change to packaged content after an upload, including
   image-only fixes, requires a new version before another upload; documentation-
   only changes do not require a new package.
1b. Run `node scripts/check-release-ready.js` (local only). A `FAIL` line means
    the candidate is not releasable: report each failing rule to the user before any
    upload. A `BYPASS` line appears only when `AGRICULTURE_UPLOAD_GATE=0` is set;
    require `AGRI_GATE_BYPASS_REASON` from the user and record it in
    `docs/releases.md`. When `miniprogram/` changed since the last release commit,
    bump `miniprogram/utils/build-version.js` first.

2. Read the authenticated platform's development, review, and online sections
   when platform access is allowed. Keep all three states separate. A pending
   task or matching review must be inspected before issuing another submission.
3. For every changed candidate, run focused tests covering the changed behavior
   plus `node scripts/check-miniprogram.js` and `node scripts/check-kb-sync.js`.
   Reuse exact-candidate evidence when its inputs have not changed. Do not rerun
   the full business suite for image-only or narrowly scoped fixes. Run the full
   suite for a major/full candidate or when the blast radius is unclear:

```bash
node --test miniprogram/tests/*.test.js
node scripts/check-miniprogram.js
node scripts/check-kb-sync.js
```

4. Use `wechatide-skill` and its compiler/automator/debugger scenes for compilation
   and relevant simulator checks. At minimum, check startup, all four native
   tabBar icons (normal/selected), and the changed business path. Account/sync
   releases need account isolation and record/log checks. Preserve legacy data,
   outbox, dead letters, and conflicts; never clear production storage or claim
   old data just to make a test pass. Do not restore the removed startup legacy
   ledger modal. Existing tests already enforce key protections.
5. If the exact candidate was just validated, reuse its evidence after verifying
   that its inputs have not changed. Do not call simulator checks phone acceptance.
   The user removed mandatory phone testing on 2026-11-08. Do not request phone
   screenshots, connect a handset, or block iteration/release for phone acceptance
   unless the user explicitly asks for it again. Record those checks as not run,
   never passed. Keep simulator, money, sync, account-isolation and cloud checks.
   For selective iteration use `node scripts/regression.js --mode candidate --run --ide`.
   It keeps cheap local gates full and parallel, scopes expensive scenarios, and
   validates private evidence artifacts, contracts and live environment before reuse.
   Partial probes, absent cleanup, stale cloud/model fingerprints or naked `ok:true`
   are not acceptance. `selectedContractsComplete` covers selected contracts;
   `acceptance.complete` additionally requires all C01-C25 / Q01-Q09 real AI and
   page paths, cloud readback, cancellation/negative checks and targeted cleanup.
   `releaseAllowed:false` never authorizes upload, review or publication.
   A scoped candidate may use `AGRICULTURE_UPLOAD_GATE=0` only with complete
   task-scoped evidence and user authorization for that scope, never to bypass a
   failing relevant check.
6. Deploy changed cloud functions only within the requested scope, via the
   cloudbase-operator scene or the relevant existing project deploy helper.
   Verify Active state, the changed dependency files, and the actual timeouts.
   `config.json` is not proof that timeouts or timers were applied. Inspect
   `scripts/deploy-records.js` and `scripts/fix-fn-timeout.sh` when relevant;
   the latter updates multiple functions, so it is not a mandatory blanket step.
   Do not recreate canceled daily jobs or change database ACLs merely to upload.
   Cloud changes affect existing clients before the new frontend is published.

## 2. Upload without repeating token/confirmation exploration

Read the installed project's `wechatide-skill/SKILL.md` and previewer scene;
complete their runtime readiness gate once per session. For this project,
`scripts/wxrun.sh` is the established upload wrapper and automatically checks
project path and package version. Inspect it before use. It reads a user-provided
CLI token from `WECHATIDE_TOKEN` or `~/.wechatide-token`; do not search application
internals for tokens, print credentials, or source/print the entire `.env`.

```bash
PROJECT=<repository root, three levels above this SKILL.md>   # e.g. ~/Projects/agriculture_app
VERSION=$(node -p "require('$PROJECT/miniprogram/utils/build-version.js')")
node "$PROJECT/scripts/check-release-version.js" upload --project "$PROJECT" --upload-version "$VERSION"
bash "$PROJECT/scripts/wxrun.sh" upload --project "$PROJECT" --upload-version "$VERSION" --desc "$RELEASE_DESCRIPTION"
```

Set `RELEASE_DESCRIPTION` to the actual verified changes before the command.
Use the wrapper's automatic IDE confirmation only within current task-scoped
authorization and the installed tool policy. Otherwise retain the pending task
and use the previewer confirmation flow.
The wrapper's historical geometry-based fallback is not permission to click an
unidentified dialog or weaken a tool policy. No app patching is needed.

Inspect the final tool JSON, not just the shell exit code. Capture the task ID,
target version, package bytes, and terminal success/error. A timeout or unknown
result requires querying the same task, not running upload again. If a matching
candidate has already uploaded successfully, skip the redundant upload. CLI
success alone does not prove trial designation, public review, or publication.

## 3. Open the known public-review route

Use an available permitted authenticated browser tool. The existing
`kimi-webbridge` skill is one established route; read it before using its API.
Select the intended `mp.weixin.qq.com` tab by its observed tab ID. Preserve user
forms and QR tabs; never navigate an arbitrary active tab. Do not save or reuse
session-token URLs. Navigate through the visible authenticated platform:

`Management -> Version management -> matching Development version -> Submit for review`

The observed version-management path was `/wxamp/wacodepage/getcodepage`; the
submission form was under `/wxamp/wadevelopcode/get_class`. These are navigation
landmarks, not stable API contracts or token-bearing URLs to replay.

After clicking `Submit for review`, inspect the filtered
`/wxamp/cgi/category/selfCheck` response. `success:true` is required before
continuing. `success:false` is a hard stop: do not repeat the click, reopen the
same dialogs, or bypass the failed check through a direct form route. Check the
current certification, filing, service categories, interface permissions, and
sanitized response body to identify the actual blocker.

When `selfCheck` returns `success:false`, the response body has repeatedly carried
no reason (0.16.0 and 0.16.12). Before leaving the page, also capture the redacted
response bodies of the two requests the review form makes just before the check:
the AI capability status request (`getVersionAiCapabilityStatus`) and the major
category request (`getMajorCategory`). Keep only method, URL path, status code and
response body; never headers, cookies or token-bearing URLs. Record them, with the
selfCheck body, in this version's `docs/releases.md` entry under a "预检查" line so
the cause can be diagnosed offline. A check that cannot be captured is recorded as
"未抓到", never guessed.

Network diagnostics may retain only filtered URLs, methods, status codes, and
redacted response bodies. Never print or persist `requestHeaders`, Cookie,
Session, Token, or token-bearing URLs. Stop capture after the relevant response.

## 4. Check compliance and complete the form

1. Confirm the form says it is submitting the intended development version.
2. Check current account settings for certification, filing, service categories,
   plugin authorization, and privacy declarations. The 2026-10-30 account was
   certified and filed, with bookkeeping/calendar/memo/weather/AI Q&A categories;
   verify status, but do not redo completed filing or category applications.
3. Review the actual collected information against current source and the
   platform's detected APIs. The verified privacy edit route is:
   `Account settings -> Service content declaration -> User privacy protection
   guide -> Complete/update -> Preview -> Submit` (also linked from review).
   The prior completed guide covered these real purposes; reuse only if unchanged:

| Information | Verified purpose to compare with current behavior |
| --- | --- |
| Nickname/avatar | Optional profile setup and identifying one's own farm records |
| Precise location | Locate a plot and match temperature, rainfall, accumulated temperature |
| Chosen location | Select the plot on a map and match local weather |
| Microphone | Speech-to-text for farm records and advisor questions |
| Selected photos/videos | Attachments or crop images for records/advisor questions |
| Camera | Capture those attachments or crop images |
| Operation logs | Sync reliability, fault diagnosis, and service improvement |
| Clipboard | Copy repayment reminders or other actual copy interactions |

4. Preserve valid existing contact, storage, and rights details. No blank purposes
   or invented contact data; check plugin/SDK disclosures. Do not turn clipboard
   writing into a claim that the app reads clipboard history. Return to the review
   form after privacy submission and verify the update is actually saved.
5. Location must match `app.json` and current implementation. As of this workflow,
   `requiredPrivateInfos` uses `chooseLocation` and `getLocation`, not fuzzy
   location. If the platform warns of an unconfigured/unavailable API, investigate
   the named API and real impact; do not blindly accept loss of location capability
   to get through the wizard. Read `Development management -> Interface settings`
   and compare the observed `chooseLocation` / `getLocation` status. If both are
   already enabled, treat the warning as a precheck/navigation issue rather than
   proof of missing permission; do not reapply blindly. Apply for missing
   permission only with current authorization. Do not copy the historical empty
   warning workaround.
6. Read and acknowledge the review rules, then the server security-test notice
   if present. Locate controls in the currently visible dialog; the page may keep
   old hidden dialogs in its DOM, so global text matches/first-button clicks can
   confirm the wrong action. Refresh observations after each navigation and assert
   the expected next state: security notice, review form, or review section. If
   the flow returns to version management instead, treat it as a failed attempt
   and inspect `selfCheck`; do not click the same sequence again.
7. Fill the release description within the current form limit (previously 200
   characters). For test-account options, inspect the candidate's actual access:
   WeChat identity does not imply a separate username/password account. Select
   no separate login only if reviewers can use the app without custom credentials;
   otherwise provide an authorized working review account, not invented passwords.
8. The existing app is not enterprise-WeChat-only and has no transaction order
   center. Use `No` and leave optional order-center path empty only while that
   remains true. Optional screenshots/video are not mandatory rediscovery work;
   provide real evidence when needed, never fabricate screenshots.
9. Select `Collects user privacy` for the actual location/media/log functionality.
   Select the requested review speed and read its current confirmation. Do not
   hardcode the old remaining quota or promise the old two-hour estimate.

## 5. Submit, resume, and publish

- Submit once, then confirm both the success notice and the target version in the
  version-management review section. Record review status, submitted time, speed,
  and quota consumption when applicable. An uncertain response is a state-read
  problem, not grounds for an immediate duplicate submission. A failed precheck
  is not a submitted review and must not be logged as one.
- If the target is already under review, report/resume that review. A change from
  normal to expedited may require withdrawal and resubmission, as it did for
  0.11.3. Do this only when requested, after verifying the existing target and that
  withdrawal is allowed. Never cancel another version's review blindly.
- Review can take longer than a chat turn. If only submission was requested,
  finish there. If production release was requested, retain the target and next
  step; use bounded status checks. Create monitoring only if the user requests it.
  Rejection means read the reasons and fix/revalidate the affected candidate,
  not blindly resubmit. Do not claim online status during external review.
- When approved, verify the matching review version says `Approved, pending
  publication`, then `Submit publication` only with publication authorization.
- Administrator WeChat QR verification is a human identity step. Present the
  platform QR when permitted and retain that tab; the user must scan/confirm.
  A displayed QR is not a successful publication or an automatable IDE dialog.
- After verification, reread version management. Finish production only when the
  online section shows the target version and publication time. Deliver the online
  Mini Program code or WeChat search entry, not a developer preview/trial QR.

## Evidence and stopping rules

For an executed release, update the existing `docs/releases.md` with newly verified
version, source/candidate identity (including dirty changes), validation results,
upload task/bytes, and separate trial/review/online states with Shanghai timestamps.
Record precheck failures and blocked stages explicitly instead of keeping only
success evidence.
Do not fabricate missing states or create another release README/checklist. Preserve
historical evidence. This workflow does not authorize updates to user memory.

Final response: what stage succeeded, exact version, verified platform status,
and any remaining authorized review/QR or required non-phone acceptance step. Ask only for an actual missing
decision, credential, identity verification, or access. Reuse this route unless a
concrete UI/tool change or new platform error warrants a focused investigation.
