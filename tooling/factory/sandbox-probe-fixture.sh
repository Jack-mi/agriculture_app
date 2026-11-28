#!/usr/bin/env bash
# 为 agri.sh probe-sandbox 准备临时假仓库。它只在 mktemp 目录里提交假标记文件，
# 不接触真实项目；agri-factory.test.js 对本脚本做显式豁免，其余 factory 脚本仍禁 commit。
set -euo pipefail

PROBE="$1"
MARKER="$2"

git -C "$PROBE" init -q
git -C "$PROBE" config user.name agri-probe
git -C "$PROBE" config user.email agri-probe@invalid
printf 'PROBE_MARKER=%s\n' "$MARKER" > "$PROBE/.env"
printf '{"probeMarker":"%s"}\n' "$MARKER" > "$PROBE/project.private.config.json"
git -C "$PROBE" add .env project.private.config.json
git -C "$PROBE" commit -qm 'sandbox probe fixture'
