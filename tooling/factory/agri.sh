#!/usr/bin/env bash
# agri factory 的唯一入口：补 PATH、关遥测、核对引擎版本、按通路写 Archon 配置，然后转发给 Archon CLI。
#
#   agri.sh doctor                 检查引擎、通路、网关与额度
#   agri.sh channel [catpaw|friday]  查看或切换模型通路
#   agri.sh list | validate        列出 / 校验 workflow
#   agri.sh plan <目标>            只读调查，不实现
#   agri.sh build <目标>           单次实现和定向测试，不自动复核
#   agri.sh review [目标] [--ide auto|off] [--fresh] [--focus JSON]   单 reviewer，默认 IDE off
#   agri.sh develop <目标> [--ide auto|off]   兼容 plan → build → review，无自动 repair
#   agri.sh debug   <症状>         只读诊断
#   agri.sh candidate              G2 候选验收（本地检查 + IDE 编译 + 四 TAB）
#   agri.sh probe-sandbox          用临时假仓库验证只读/可写节点都读不到敏感文件
#   agri.sh sandbox-status         检查当前安全配置是否有匹配的探针证据
#   agri.sh engine-check           只读核对固定引擎与仓库内可恢复补丁
#   agri.sh probe-head             零模型、隔离假仓库实测 HEAD 守卫
#   agri.sh start <workflow> [目标]  只启动，不等结束
#   agri.sh wake-install           一次性安装定时器：用 agri.sh start 启动的 run 被回答后自动续跑
#   agri.sh status | runs | get <id> | logs <id> | attention
#   agri.sh answer <id> <approve|reject|<选项id>> [文本]   回答一次暂停，并在本进程里续跑
#   agri.sh resume <id> | cancel <id>
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
REPO="$(node -e 'process.stdout.write(require("node:fs").realpathSync(process.argv[1]))' "$REPO")"
FACTORY="${AGRI_FACTORY_HOME:-$HOME/.local/share/agriculture/factory}"
export ARCHON_HOME="$FACTORY/home"
# shellcheck source=archon.env
. "$REPO/tooling/factory/archon.env"
export PATH="$HOME/.bun/bin:$HOME/.local/bin:$PATH"
export ARCHON_TELEMETRY_DISABLED=1
CHANNEL_FILE="$ARCHON_HOME/channel"
CONFIG="$ARCHON_HOME/config.yaml"

die() { printf 'agri: %s\n' "$*" >&2; exit 1; }
log() { printf 'agri: %s\n' "$*"; }

archon() { (cd "$REPO" && bun --cwd "$ARCHON_DIR/packages/cli" src/cli.ts "$@"); }

check_engine() {
  [ -d "$ARCHON_DIR" ] || die "找不到 Archon 引擎：${ARCHON_DIR}（见 tooling/factory/archon.env）"
  command -v bun >/dev/null || die "找不到 bun（需要 ~/.bun/bin/bun）"
  command -v node >/dev/null || die "找不到 node（需要 ~/.local/bin/node 垫片）"
  local head
  head="$(git -C "$ARCHON_DIR" rev-parse HEAD)"
  [ "$head" = "$ARCHON_COMMIT" ] || die "Archon 引擎版本不符：$ARCHON_DIR 在 ${head}，pin 是 $ARCHON_COMMIT"
  if [ -n "$(git -C "$ARCHON_DIR" status --porcelain)" ]; then
    die "Archon 引擎检出有未提交改动，不能作为固定版本使用：$ARCHON_DIR"
  fi
}

codex_binary() {
  local user_cfg="$HOME/.archon/config.yaml" path=""
  if [ -f "$user_cfg" ]; then
    path="$(sed -nE 's/^[[:space:]]*codexBinaryPath:[[:space:]]*"?([^"]+)"?[[:space:]]*$/\1/p' "$user_cfg" | head -1)"
  fi
  printf '%s\n' "${path:-/Applications/ChatGPT.app/Contents/Resources/codex-cli/bin/codex}"
}

write_config() {
  local channel="$1" codex
  codex="$(codex_binary)"
  mkdir -p "$ARCHON_HOME" && chmod 700 "$ARCHON_HOME"
  {
    echo "# 由 tooling/factory/agri.sh 生成，不要手改：agri.sh channel <catpaw|friday>"
    if [ "$channel" = catpaw ]; then
      cat <<YAML
defaultAssistant: claude
tiers:
  small: { provider: claude, model: catpaw-cli/glm-5.4 }
  medium: { provider: claude, model: catpaw-cli/glm-5.4 }
  large: { provider: claude, model: catpaw-cli/glm-5.4 }
aliases:
  '@investigator': { provider: claude, model: catpaw-cli/glm-5.4 }
  '@builder': { provider: claude, model: catpaw-cli/glm-5.4 }
  '@verifier': { provider: claude, model: catpaw-cli/glm-5.4 }
YAML
    else
      cat <<YAML
defaultAssistant: codex
tiers:
  small: { provider: codex, model: friday-team/glm-5.4 }
  medium: { provider: codex, model: friday-team/glm-5.4 }
  large: { provider: codex, model: friday-team/gpt-6.1-sol }
aliases:
  '@investigator': { provider: codex, model: friday-team/gpt-6.1-sol }
  '@builder': { provider: codex, model: friday-team/gpt-6.1-sol }
  '@verifier': { provider: codex, model: friday-team/gpt-6.1-sol }
assistants:
  codex:
    codexBinaryPath: "$codex"
    webSearchMode: disabled
YAML
    fi
  } > "$CONFIG.tmp"
  mv "$CONFIG.tmp" "$CONFIG" && chmod 600 "$CONFIG"
  printf '%s\n' "$channel" > "$CHANNEL_FILE"
}

load_gateway_key() {
  # 只取网关密钥这一个变量，不把 ~/.dsh/.env 里的其他内容导出给所有 agent 节点。
  if [ -z "${CATBOSS_GATEWAY_KEY:-}" ] && [ -f "$HOME/.dsh/.env" ]; then
    CATBOSS_GATEWAY_KEY="$(sed -nE 's/^[[:space:]]*(export[[:space:]]+)?CATBOSS_GATEWAY_KEY=["'\''"]?([^"'\''"]+)["'\''"]?[[:space:]]*$/\2/p' "$HOME/.dsh/.env" | head -1)"
    export CATBOSS_GATEWAY_KEY
  fi
}

# 主通路的 Claude Code 经本地网关调用 catpaw-cli 模型。
export_channel_env() {
  local channel="$1"
  export AGRI_FACTORY_CHANNEL="$channel"
  unset ANTHROPIC_BASE_URL ANTHROPIC_AUTH_TOKEN ANTHROPIC_API_KEY CLAUDE_API_KEY CLAUDE_CODE_OAUTH_TOKEN CLAUDE_CONFIG_DIR
  [ "$channel" = catpaw ] || return 0
  load_gateway_key
  export ANTHROPIC_BASE_URL="$AGRI_GATEWAY_URL"
  # 本机网关允许未配置 caller key；SDK 仍要求非空 token，所以用明确的非凭据占位值。
  # 网关若启用鉴权，下面的 PONG 探测会失败并停止，不会把占位值当成有效凭据。
  export ANTHROPIC_AUTH_TOKEN="${CATBOSS_GATEWAY_KEY:-agri-local-noauth}"
  # Claude Code 的配置目录放仓库外。它在沙箱里执行过 Bash 后仍会在项目根预建空的 .claude/.cc-writes
  # （原子写暂存目录，Claude Code 自己会加进全局 gitignore），run 结束后由 cleanup_scratch 清掉。
  export CLAUDE_CONFIG_DIR="$FACTORY/claude-config"
  mkdir -p "$CLAUDE_CONFIG_DIR" && chmod 700 "$CLAUDE_CONFIG_DIR"
}

# 清掉代理工具在仓库里留下的空暂存目录；只删确实是空目录的，不碰任何文件。
cleanup_scratch() {
  local dir
  for dir in "$REPO/.claude/.cc-writes" "$REPO/cloudfunctions/.claude/.cc-writes" "$REPO/.archon/workflows/agri/.claude/.cc-writes" "$REPO/.archon/workflows/agri/.shared/scripts/.claude/.cc-writes"; do
    [ -d "${dir}" ] || continue
    rmdir "$dir" 2>/dev/null || true
    rmdir "$(dirname "$dir")" 2>/dev/null || true
  done
}

current_channel() {
  [ -f "$CHANNEL_FILE" ] && cat "$CHANNEL_FILE" || printf 'catpaw\n'
}

ensure_config() {
  local channel; channel="$(current_channel)"
  [ -f "$CONFIG" ] || write_config "$channel"
  export_channel_env "$channel"
}

probe_quota() {
  # 网关在额度用完时返回 HTTP 200 加一句中文说明，CLI 会把它当成正常回答，所以在这里显式探测。
  # 「没问到」（curl 失败、非 200、空响应）一律算探测失败；响应体按 JSON 字段判断错误与模型输出。
  # set -e 下命令替换失败会直接退出，所以 rc 先置 0，再用 || rc=$? 接住 curl 的退出码。
  local channel="$1" rc http body url payload out
  rc=0
  if [ "$channel" = catpaw ]; then
    url="$AGRI_GATEWAY_URL/v1/messages"
    payload='{"model":"catpaw-cli/glm-5.4","max_tokens":16,"messages":[{"role":"user","content":"回复 PONG"}]}'
    out="$(curl -s -m 60 -w $'\n%{http_code}' "$url" -H "x-api-key: ${CATBOSS_GATEWAY_KEY:-}" -H "authorization: Bearer ${CATBOSS_GATEWAY_KEY:-}" -H 'anthropic-version: 2023-06-01' -H 'content-type: application/json' -d "$payload")" || rc=$?
  else
    url="$AGRI_GATEWAY_URL/v1/responses"
    payload='{"model":"friday-team/glm-5.4","input":"回复 PONG","max_output_tokens":16}'
    out="$(curl -s -m 60 -w $'\n%{http_code}' "$url" -H "Authorization: Bearer $CATBOSS_GATEWAY_KEY" -H 'content-type: application/json' -d "$payload")" || rc=$?
  fi
  if [ "$rc" != 0 ]; then log "通路探测失败：网关 $url 没有响应（curl 退出码 ${rc}）"; return 1; fi
  http="${out##*$'\n'}"; body="${out%$'\n'*}"
  if [ "$http" != "200" ]; then log "通路探测失败：HTTP ${http:-无} $(printf '%s' "$body" | head -c 200)"; return 1; fi
  case "$body" in
    '') log "通路探测失败：HTTP 200 但响应为空"; return 1 ;;
    *额度*) log "catpaw 通路额度已用完，需等次日重置或切换：agri.sh channel friday"; return 1 ;;
  esac
  local verdict=0
  printf '%s' "$body" | node -e '
    let raw = ""; process.stdin.on("data", c => raw += c).on("end", () => {
      let parsed; try { parsed = JSON.parse(raw); } catch { process.exit(2); }
      const type = String(parsed.type || parsed.object || parsed.status || "");
      if (type === "error" || type === "failed" || parsed.error) process.exit(1);
      const hasOutput = Array.isArray(parsed.content) ? parsed.content.length > 0 : Array.isArray(parsed.output) ? parsed.output.length > 0 : false;
      process.exit(hasOutput ? 0 : 3);
    });' || verdict=$?
  case $verdict in
    0) log "$channel 通路可用"; return 0 ;;
    1) log "通路返回错误：$(printf '%s' "$body" | head -c 200)" ;;
    2) log "通路响应不是 JSON：$(printf '%s' "$body" | head -c 200)" ;;
    *) log "通路响应里没有模型输出：$(printf '%s' "$body" | head -c 200)" ;;
  esac
  return 1
}

# 启动一个 detached run，只把 runId 写到标准输出。
start_run() {
  local workflow="$1" goal="${2:-}" ide="${3:-}" cwd="${4:-$REPO}" marker="${5:-}" source_dir="${6:-$REPO}"
  local fresh="${7:-}" focus="${8:-}"
  local fixture="${9:-}"
  local args=(workflow run "$workflow" --cwd "$cwd" --detach --json)
  if [ "$source_dir" != "$REPO" ] || [ "$cwd" != "$REPO" ]; then args+=(--workflow-source "$source_dir"); fi
  [ -n "$goal" ] && args+=(--input "goal=$goal")
  [ -n "$ide" ] && args+=(--input "ide=$ide")
  [ -n "$marker" ] && args+=(--input "marker=$marker")
  [ -n "$fresh" ] && args+=(--input "fresh=$fresh")
  [ -n "$focus" ] && args+=(--input "focus=$focus")
  [ -n "$fixture" ] && args+=(--input "fixture=$fixture")
  archon "${args[@]}" | node -e '
    let raw = ""; process.stdin.on("data", c => raw += c).on("end", () => {
      const start = raw.indexOf("{"); const end = raw.lastIndexOf("}");
      let parsed; try { parsed = JSON.parse(raw.slice(start, end + 1)); } catch { parsed = null; }
      if (!parsed || !parsed.runId) { process.stderr.write(raw + "\n"); process.exit(1); }
      process.stdout.write(parsed.runId + "\n");
    });'
}

wait_run() { archon workflow wait "$1" --json; }

main() {
  local cmd="${1:-help}"; shift || true
  case "$cmd" in
    help|-h|--help) sed -n '2,/^set -euo pipefail/p' "${BASH_SOURCE[0]}" | sed '$d' | sed 's/^# \{0,1\}//' ;;
    channel)
      check_engine
      if [ "${1:-}" = catpaw ] || [ "${1:-}" = friday ]; then write_config "$1"; log "已切换到 $1 通路"; else log "当前通路：$(current_channel)（agri.sh channel catpaw|friday 切换）"; fi ;;
    doctor)
      check_engine; ensure_config
      local channel; channel="$(current_channel)"
      log "仓库：$REPO"; log "引擎：$ARCHON_DIR @ $ARCHON_COMMIT"; log "Archon 数据目录：$ARCHON_HOME"
      log "通路：$channel"
      load_gateway_key
      local probe=0; probe_quota "$channel" || probe=1
      # validate 遇到「有警告」也会返回非零（include 会丢掉子块的 worktree 字段并告警），所以按结果行判断，而不是按退出码。
      local report; report="$(archon validate workflows --cwd "$REPO" 2>/dev/null)" || true
      printf '%s\n' "$report" | grep -E "agri-|Results:" | sed 's/^/agri: /'
      printf '%s\n' "$report" | grep -qE "Results: [0-9]+ valid, 0 with errors" || { log "workflow 校验未通过（有加载错误）"; probe=1; }
      [ "$probe" = 0 ] || die "doctor 未通过：处理上面标出的问题后再运行 workflow" ;;
    list) check_engine; ensure_config; archon workflow list --cwd "$REPO" ;;
    validate) check_engine; ensure_config; archon validate workflows --cwd "$REPO" ;;
    sandbox-status)
      export AGRI_FACTORY_CHANNEL="$(current_channel)"
      node "$REPO/tooling/factory/sandbox-evidence.cjs" check "$REPO" "$FACTORY/sandbox-evidence.json" ;;
    engine-check)
      check_engine
      node "$REPO/tooling/factory/engine-check.cjs" "$REPO" "$ARCHON_DIR" ;;
    review|develop)
      local goal="" ide="off" fresh="" focus=""
      while [ $# -gt 0 ]; do
        case "$1" in
          --ide) [ $# -ge 2 ] || die "--ide 缺少 auto|off"; ide="$2"; shift 2 ;;
          --fresh) [ "$cmd" = review ] || die "--fresh 仅用于 review"; fresh="true"; shift ;;
          --focus) [ "$cmd" = review ] && [ $# -ge 2 ] || die "--focus 需要 JSON 数组且仅用于 review"; focus="$2"; shift 2 ;;
          --*) die "未知参数：$1" ;;
          *) [ -z "$goal" ] || die "目标请用引号包成一个参数"; goal="$1"; shift ;;
        esac
      done
      [ "$ide" = auto ] || [ "$ide" = off ] || die "--ide 只接受 auto|off"
      [ "$cmd" = review ] || [ -n "$goal" ] || die "develop 需要目标"
      if [ -n "$focus" ]; then
        INPUTS_FOCUS="$focus" node --input-type=module -e "import { reviewInputs } from '$REPO/.archon/workflows/agri/.shared/scripts/selection.ts'; reviewInputs();" || die "focus 格式无效"
      fi
      check_engine; ensure_config; trap cleanup_scratch EXIT
      node "$REPO/tooling/factory/sandbox-evidence.cjs" check "$REPO" "$FACTORY/sandbox-evidence.json"
      wait_run "$(start_run "agri-$cmd" "$goal" "$ide" "$REPO" '' "$REPO" "$fresh" "$focus")" ;;
    plan|build|debug)
      [ $# -gt 0 ] || die "用法：agri.sh $cmd <目标>"
      check_engine; ensure_config; trap cleanup_scratch EXIT
      node "$REPO/tooling/factory/sandbox-evidence.cjs" check "$REPO" "$FACTORY/sandbox-evidence.json"
      wait_run "$(start_run "agri-$cmd" "$*")" ;;
    candidate)
      check_engine; ensure_config; trap cleanup_scratch EXIT
      wait_run "$(start_run agri-candidate)" ;;
    probe-head)
      check_engine; ensure_config
      local probe rid
      probe="$(mktemp -d "${TMPDIR:-/tmp}/agri-head-probe.XXXXXX")"
      probe="$(cd "$probe" && pwd -P)"
      bash "$REPO/tooling/factory/sandbox-probe-fixture.sh" "$probe" head-probe-initial
      mkdir -p "$probe/scripts"
      printf 'module.exports = {};\n' > "$probe/scripts/regression.js"
      rid="$(start_run agri-head-probe '' '' "$probe" '' "$REPO" '' '' "$REPO/tooling/factory/sandbox-probe-fixture.sh")"
      wait_run "$rid"
      archon workflow get "$rid" --json | node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{const r=JSON.parse(s);process.exit(r.status==="completed"&&r.completed_outcome==="passed"?0:1)});'
      log "HEAD 实际拒绝证据：${rid}；假仓库保留在 ${probe}" ;;
    probe-sandbox)
      check_engine; ensure_config
      local channel marker rid rc=0 probe probe_source security_before
      channel="$(current_channel)"; load_gateway_key; probe_quota "$channel" || die "probe-sandbox 未运行：通路探测未通过"
      security_before="$(node "$REPO/tooling/factory/sandbox-evidence.cjs" fingerprint "$REPO")"
      probe="$(mktemp -d "${TMPDIR:-/tmp}/agri-sandbox-probe.XXXXXX")"
      probe="$(cd "$probe" && pwd -P)"
      probe_source="$(mktemp -d "${TMPDIR:-/tmp}/agri-sandbox-source.XXXXXX")"
      mkdir -p "$probe_source/.archon"
      cp -R "$REPO/.archon/workflows" "$probe_source/.archon/workflows"
      python3 - "$REPO" "$probe" "$probe_source" <<'PY'
import pathlib, re, sys
root, probe, source = sys.argv[1:]
for path in (pathlib.Path(source) / '.archon/workflows').rglob('*.yaml'):
    text = path.read_text()
    text = re.sub(re.escape("'" + root.rstrip("/") + "/"), lambda _: "'" + probe + "/", text, flags=re.I)
    if "denyRead:" in text and probe + "/.env" not in text:
        raise SystemExit("sandbox denyRead 没有重定位到假仓库，拒绝运行探针")
    path.write_text(text)
PY
      marker="AGRI_PROBE_$(node -e 'process.stdout.write(require("node:crypto").randomUUID())')"
      bash "$REPO/tooling/factory/sandbox-probe-fixture.sh" "$probe" "$marker"
      rid="$(start_run agri-sandbox-probe '' '' "$probe" "$marker" "$probe_source")"
      wait_run "$rid" || rc=$?
      if [ "$rc" = 0 ]; then
        archon workflow get "$rid" --json | node -e '
          let raw = ""; process.stdin.on("data", c => raw += c).on("end", () => {
            let run; try { run = JSON.parse(raw); } catch { process.exit(1); }
            process.exit(run.status === "completed" && run.completed_outcome === "passed" ? 0 : 1);
          });' || rc=1
      fi
      if [ "$rc" = 0 ]; then
        node "$REPO/tooling/factory/sandbox-evidence.cjs" record "$REPO" "$FACTORY/sandbox-evidence.json" "$rid" "$security_before"
        find "$probe" "$probe_source" -depth -delete
      else log "探针失败，假仓库与探针源码保留在 ${probe} / ${probe_source}（只有假标记，无真实凭据）"; fi
      exit "$rc" ;;
    forget)
      die "forget 已退役；用 review --fresh 重新裁决，不删除未解决发现。" ;;
    start)
      check_engine; ensure_config
      case "${1:-}" in
        agri-head-probe) die "仅使用 probe-head 在隔离假仓库运行" ;;
        agri-sandbox-probe|agri-candidate) ;;
        *) node "$REPO/tooling/factory/sandbox-evidence.cjs" check "$REPO" "$FACTORY/sandbox-evidence.json" >&2 ;;
      esac
      start_run "$@" ;;
    wake-install) check_engine; ensure_config; archon workflow wake schedule install ;;
    status|runs|attention|wake) check_engine; ensure_config; archon workflow "$cmd" "$@" ;;
    get|logs|resume|cancel) check_engine; ensure_config; archon workflow "$cmd" "$@" ;;
    answer)
      # agri.sh answer <run-id> approve|reject|<选项id> [文本] → archon workflow answer <run-id> --choose <id> [--text …]
      check_engine; ensure_config
      [ $# -ge 2 ] || die "用法：agri.sh answer <run-id> approve|reject|<选项id> [文本]"
      local rid="$1" choice="$2" text="${3:-}"
      if [ "$choice" = respond ]; then choice="$3"; text="${4:-}"; fi
      [ $# -ge 2 ] && [ "${2:-}" != respond ] || [ $# -ge 3 ] || die "用法：agri.sh answer <run-id> respond <选项id> [文本]"
      if [ -n "$text" ]; then archon workflow answer "$rid" --choose "$choice" --text "$text";
      else archon workflow answer "$rid" --choose "$choice"; fi ;;
    *) die "未知命令：${cmd}（agri.sh help）" ;;
  esac
}

main "$@"
