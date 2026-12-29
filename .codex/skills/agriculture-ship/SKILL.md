---
name: agriculture-ship
description: >-
  One-shot Agriculture release: commit all local changes, bump the mini program
  version, run the release gates, upload a WeChat development/trial package,
  append the upload receipt to docs/releases.md, commit it and push main. Use
  when the user says 发版, 一键发版, 上传体验版, 上传开发包, ship, or otherwise
  explicitly asks to upload a trial build and push code. This skill never
  submits public review and never publishes production.
---

# Agriculture ship

唯一用途：用户明确说「全部提交 + 上传体验版/开发包 + push」时，一次做完
提交、上传、记录和推送。提审和发布不在范围内，由用户自己操作。

先读 `.codex/skills/agriculture-release/SKILL.md` 的上传与证据规则；本 skill
只编排那一天里最常用的一条链路。

## 前置

- 在仓库根目录执行；确认 `git remote -v` 指向本项目的 origin。
- 读 `miniprogram/utils/build-version.js` 与 `docs/releases.md` 的已上传最高版本。
- 只允许跳过一条门禁：`check-release-ready.js` 的 `acceptance-receipt`。
  这需要用户已授权本次范围；其它 FAIL（版本、发布记录、隐私声明）必须修好，
  不允许绕过。任何云函数、数据、权限改动都另按 `agriculture-release` 处理。

## 1. 版本

若 `miniprogram/` 相对上次发布提交有改动且当前版本不高于已上传最高版本，
把 `build-version.js` 的 patch 加一。不要复用已经上传过的版本号。

```bash
node scripts/check-release-ready.js
```

## 2. 门禁

```bash
node scripts/pitfall-guard.js check --stage mp-upload
node --test miniprogram/tests/*.test.js
node scripts/check-miniprogram.js
node scripts/check-kb-sync.js
git diff --check
```

改动涉及云函数、游客白名单、声纹授权或发版脚本时，对照 `docs/pitfalls.md` 对应条款。

纯前端改动用全量 Node 测试 + 静态检查 + 改动页面的 WXML/WXSS 编译和模拟器路径；
涉及云函数、数据或权限时按 `agriculture-release` 补齐部署和真实链路证据。
保留失败记录，不把模拟器检查说成真机验收。

## 3. 提交候选

```bash
git add -A
git commit -m "准备<版本>正式候选：<本次改动一句话>"
```

只提交本仓库内容；`output/`、`tmp/` 等被忽略的运行产物不入库。提交主题必须带
`准备<版本>`，下次发版依赖这个基线。

## 4. 上传开发包（体验版）

```bash
VERSION=$(node -p "require('./miniprogram/utils/build-version.js')")
AGRICULTURE_UPLOAD_GATE=0 \
AGRI_GATE_BYPASS_REASON="<本次范围 + 测试结果 + 未重跑的矩阵>" \
WECHATIDE_AUTO_CONFIRM=1 \
bash scripts/wxrun.sh upload --project "$PWD" --upload-version "$VERSION" --desc "<真实改动说明>"
```

- `WECHATIDE_AUTO_CONFIRM=1` 只用于本次已授权的「覆盖体验版」确认。
- 读最终 JSON：任务 ID、目标版本、包体字节、`success` / `execution_success`。
- 超时或结果未知时只查同一任务，不重复上传。
- 上传成功不等于体验版标记、提审或上线；不要操作公众平台提审。

## 5. 记录并推送

在 `docs/releases.md` 顶部新增一条 `## <日期> <主题> <版本>（开发包上传成功，用户自行提审）`，
写清候选提交、改动、门禁结果与 bypass 原因、任务 ID/时间/字节、开发版/审核/线上三态。

```bash
git add docs/releases.md
git commit -m "记录<版本>开发包上传：<主题>"
git push origin main
```

## 结束条件

只有「上传任务 success + 记录已提交 + push 成功」才算完成。向用户报告版本号、
任务 ID、包体字节、当前仅是开发/体验版，以及提审需要用户自己在公众平台操作。
