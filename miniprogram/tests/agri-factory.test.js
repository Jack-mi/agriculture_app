'use strict';
// agri factory 的静态契约测试：不依赖 Archon，只读文件。
// 目的是用现有全量回归守住几条不能被悄悄去掉的约束：
// 每个 agent 节点都声明沙箱；脚本节点和包脚本里没有 commit、push、上传、部署；
// 角色文件保留禁止条款；每个 lens 都有 policy；引擎版本 pin 是固定 commit。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..', '..');
const PACK = path.join(ROOT, '.archon', 'workflows', 'agri');
const read = file => fs.readFileSync(file, 'utf8');
const exists = file => fs.existsSync(file);

const WORKFLOWS = ['review/review.yaml', 'develop/develop.yaml', 'debug/debug.yaml', 'candidate/candidate.yaml', 'sandbox/sandbox-probe.yaml', 'plan/plan.yaml', 'build/build.yaml', 'headprobe/head-probe.yaml'];
const SANDBOX_DEFINITIONS = { 'review/review.yaml': 1, 'plan/plan.yaml': 1, 'build/build.yaml': 1, 'debug/debug.yaml': 4, 'sandbox/sandbox-probe.yaml': 2 };
const LENSES = ['scope', 'ledger', 'sync', 'lifecycle', 'claims'];
const FORBIDDEN_IN_AUTOMATION = [
  [/\bgit\s+(?:-[^\s]+\s+(?:[^\s]+\s+)?)*commit\b/, 'git commit（含 git -C <dir> commit 等带全局选项的写法）'],
  [/\bgit\s+(?:-[^\s]+\s+(?:[^\s]+\s+)?)*push\b/, 'git push（含 git -C <dir> push 等带全局选项的写法）'],
  [/wxrun\.sh/, '微信上传脚本'],
  [/deploy-records\.js/, '云函数部署脚本'],
  [/AGRICULTURE_UPLOAD_GATE/, '上传门开关'],
  [/check-release-version\.js\s+upload/, '上传命令'],
];

// 把节点列表切成「一个节点一块」。只认顶层的 `- id:`，不展开 YAML。
function nodeBlocks(yaml) {
  const lines = yaml.split('\n');
  const starts = [];
  lines.forEach((line, index) => {
    if (/^  - id:/.test(line)) starts.push(index);
  });
  return starts.map((start, position) => lines.slice(start, starts[position + 1] ?? lines.length).join('\n'));
}

function nodeField(block, field) {
  const match = block.match(new RegExp(`^    ${field}: (.+)$`, 'm'));
  return match ? match[1].trim() : undefined;
}

// 把 Claude 沙箱的每一处定义切成「一个锚点一块」：定义体是 sandbox: 行之后连续的 6 格缩进行。
function sandboxDefinitions(yaml) {
  return [...yaml.matchAll(/\n    sandbox: &(\w+)\n((?:      .*\n)+)/g)].map(match => ({ name: match[1], body: match[2] }));
}

test('agri 包的五条 workflow 都在，且都声明原地运行', () => {
  for (const workflow of WORKFLOWS) {
    const file = path.join(PACK, workflow);
    assert.ok(exists(file), `缺少 ${workflow}`);
    const yaml = read(file);
    assert.match(yaml, /\nworktree:\n  enabled: false\n/, `${workflow} 必须原地运行（worktree.enabled: false）`);
    assert.match(yaml, /^name: agri-[a-z]+(?:-[a-z]+)*$/m, `${workflow} 的 name 必须是 agri-*`);
  }
});

test('轻入口与兼容 develop：单 reviewer、默认 IDE off、无 repair 和第二轮', () => {
  const review = read(path.join(PACK, 'review/review.yaml'));
  assert.match(review, /ide:\n    default: 'off'/);
  assert.match(review, /fresh:\n    default: 'false'/);
  assert.match(review, /focus:\n    default: ''/);
  assert.doesNotMatch(review, /focus_more:|recheck:|rebuttal:/);
  const agents = nodeBlocks(review).filter(b => nodeField(b, 'command'));
  assert.equal(agents.length, 1);
  assert.equal(nodeField(agents[0], 'command'), 'review');
  assert.match(agents[0], /denied_tools: \[Bash, Agent, Task\]/);
  // 实测：286KB diff 的单 reviewer 读完并写完裁决要 $3.76（run 2e2d1c8c 在最后一条消息上被 $3 截断），见 docs/agri-factory-simplification.md。
  assert.match(agents[0], /maxBudgetUsd: 5/);
  assert.match(agents[0], /depends_on: \[select\]/, '模型与 R0 独立，不因 gate 失败而丢失发现');
  const develop = read(path.join(PACK, 'develop/develop.yaml'));
  for (const stage of ['plan', 'build', 'review']) assert.match(develop, new RegExp('include: agri-' + stage));
  assert.doesNotMatch(develop, /id: (?:repair|review2|head-guard-2)/);
  assert.match(develop, /focus: \$build\.output\.changed_files/);
});

test('每个 agent 节点都同时声明 Claude 沙箱和 Codex 沙箱，两条通路都不留裸跑节点', () => {
  for (const workflow of WORKFLOWS) {
    const yaml = read(path.join(PACK, workflow));
    for (const block of nodeBlocks(yaml)) {
      const id = block.match(/^  - id: (\S+)/)[1];
      const isAgent = nodeField(block, 'command') !== undefined || nodeField(block, 'prompt') !== undefined;
      if (!isAgent) continue;
      const sandbox = /\n    sandbox: (\*\w+)\n/.exec(block);
      assert.ok(/\n    sandbox: (&\w+\n      enabled: true|\*readonly|\*writable)\n/.test(block), `${workflow} 的 ${id} 缺少沙箱或其引用`);
      // 引用锚点的节点，网络规则在锚点定义处检查。
      const networkSource = sandbox ? (yaml.match(new RegExp(`\\n    sandbox: ${sandbox[1].replace('*', '&')}\\n((?:      .*\\n)+)`)) || ['', ''])[1] : block;
      const codex = nodeField(block, 'codex');
      // 别名节点引用锚点（*name），锚点定义节点带 &name，二者都必须指向一个 read-only / workspace-write。
      assert.match(codex ?? '', /^(&|\*)codex(Readonly|Writable)$/, `${workflow} 的 ${id} 的 codex 必须定义或引用沙箱锚点`);
      if (codex.startsWith('&')) {
        assert.match(block, /\n      sandbox: (read-only|workspace-write)\n/, `${workflow} 的 ${id} 的 codex 锚点缺少 sandbox`);
      }
      // 断网：只放行本地网关，不允许通配域名。
      assert.match(networkSource, /allowedDomains: \['127\.0\.0\.1'\]/, `${workflow} 的 ${id} 网络白名单只能是本地网关`);
      assert.doesNotMatch(networkSource, /allowedDomains: \[[^\]]*\*/, `${workflow} 的 ${id} 不允许通配域名`);
      assert.match(networkSource, /allowManagedDomainsOnly: true/, `${workflow} 的 ${id} 必须只放行受管域名`);
      assert.match(block, /settingSources: \[\]/, `${workflow} 的 ${id} 必须不加载本机的个人配置和钩子`);
      // 只读守卫与结构化输出重试：去掉任何一个，测试都要变红
      // 可写节点（Builder、repair）本来就会改检出，不声明 mutates_checkout: false；其余 agent 节点必须声明。
      if (!/codex: (?:&|\*)codexWritable/.test(block)) assert.match(block, /\n    mutates_checkout: false\n/, `${workflow} 的 ${id} 必须声明 mutates_checkout: false`);
      assert.match(block, /retry: \{ on_error: schema_unmet, max_attempts: 3 \}/, `${workflow} 的 ${id} 必须对结构化输出失败重试`);
      // 结构化输出：额度用完时网关返回的是一句中文说明，没有 output_format 就会被当成正常回答。
      assert.match(block, /\n    output_format: (?:&\w+|\*lensOutput|\*roleOutput|\*probeOutput)/, `${workflow} 的 ${id} 必须声明 output_format`);
    }
  }
});

test('脚本与 bash 节点都不改检出：必须声明 mutates_checkout: false', () => {
  for (const workflow of WORKFLOWS) {
    for (const block of nodeBlocks(read(path.join(PACK, workflow)))) {
      const id = block.match(/^  - id: (\S+)/)[1];
      const isAgent = nodeField(block, 'command') !== undefined || nodeField(block, 'prompt') !== undefined;
      const isCode = nodeField(block, 'bash') !== undefined || nodeField(block, 'script') !== undefined;
      if (isAgent || !isCode) continue;
      if (workflow === 'headprobe/head-probe.yaml' && id === 'advance-fixture') {
        assert.match(block, /mutates_checkout: true/);
        assert.match(block, /realpathSync\(os\.tmpdir\(\)\)/);
        assert.match(block, /startsWith\("agri-head-probe\."\)/);
        continue;
      }
      assert.match(block, /\n    mutates_checkout: false\n/, `${workflow} 的 ${id} 是脚本节点，必须声明 mutates_checkout: false`);
    }
  }
});

test('沙箱锚点的定义处必须是 enabled: true，防止引用了一个没启用的锚点', () => {
  for (const workflow of WORKFLOWS) {
    const yaml = read(path.join(PACK, workflow));
    for (const definition of yaml.matchAll(/\n    sandbox: &(\w+)\n((?:      .*\n)+)/g)) {
      assert.match(definition[2], /enabled: true/, `${workflow} 的锚点 ${definition[1]} 没有 enabled: true`);
    }
  }
});

test('只读锚点真的不可写（denyWrite / 且没有 allowWrite），可写锚点只放行检出目录', () => {
  for (const workflow of WORKFLOWS) {
    const yaml = read(path.join(PACK, workflow));
    for (const definition of yaml.matchAll(/\n    sandbox: &(\w+)\n((?:      .*\n)+)/g)) {
      const [, name, body] = definition;
      if (name === 'readonly') {
        assert.match(body, /denyWrite: \['\/'\]/, `${workflow} 的只读锚点必须 denyWrite: ['/']`);
        assert.doesNotMatch(body, /allowWrite:/, `${workflow} 的只读锚点不能有 allowWrite`);
      } else {
        assert.match(body, /allowWrite: \['\.'\]/, `${workflow} 的可写锚点只能放行检出目录（'.'）`);
        // allowWrite 的列表里只能有 '.'（检出目录）
        const allowed = /allowWrite: \[([^\]]*)\]/.exec(body)?.[1] ?? '';
        assert.deepEqual(allowed.split(',').map(item => item.trim().replace(/^['\"]|['\"]$/g, '')).filter(Boolean), ['.'], `${workflow} 的可写锚点不能放行检出目录以外的路径`);
      }
    }
  }
});

test('只有 Builder、repair 和沙箱探针是可写沙箱，其余 agent 节点全部只读', () => {
  const writable = new Set();
  for (const workflow of WORKFLOWS) {
    const yaml = read(path.join(PACK, workflow));
    for (const block of nodeBlocks(yaml)) {
      const id = block.match(/^  - id: (\S+)/)[1];
      const isAgent = nodeField(block, 'command') !== undefined || nodeField(block, 'prompt') !== undefined;
      if (!isAgent) continue;
      const codexWritable = /codex: &codexWritable/.test(block) || /codex: \*codexWritable/.test(block);
      // Claude 一侧同样判定：引用了哪个沙箱锚点，就按那个锚点定义处的 filesystem 规则判断是不是可写
      const claudeAnchor = /\n    sandbox: (&\w+|\*(?:readonly|writable))\n/.exec(block)?.[1] ?? '';
      const anchorName = claudeAnchor.slice(1);
      const definition = new RegExp(`\\n    sandbox: &${anchorName}\\n((?:      .*\\n)+)`).exec(yaml)?.[1] ?? '';
      const filesystem = claudeAnchor.startsWith('&') ? block.slice(block.indexOf(`sandbox: ${claudeAnchor}`)) : definition;
      // 引用 writable 锚点即为可写；锚点本身的形状由上一个测试守着。
      const claudeWritable = anchorName === 'writable';
      if (codexWritable || claudeWritable) {
        writable.add(`${workflow}#${id}`);
        assert.ok(codexWritable && claudeWritable, `${workflow} 的 ${id}：两个通路的沙箱必须同为可写或同为只读`);
      } else {
        assert.match(block, /codex: (?:&codexReadonly|\*codexReadonly)/, `${workflow} 的 ${id} 必须是只读沙箱`);
        assert.match(filesystem, /denyRead:/, `${workflow} 的 ${id} 是只读角色，Claude 沙箱必须保留 denyRead`);
        assert.match(filesystem, /denyWrite: \['\/'\]/, `${workflow} 的 ${id} 是只读角色，必须 denyWrite: ['/']`);
        assert.doesNotMatch(filesystem, /allowWrite:/, `${workflow} 的 ${id} 是只读角色，不能有 allowWrite`);
      }
    }
  }
  assert.deepEqual([...writable].sort(), ['build/build.yaml#builder', 'sandbox/sandbox-probe.yaml#writable']);
});

test('只读复核 workflow（agri-review）里没有任何可写节点', () => {
  assert.doesNotMatch(read(path.join(PACK, 'review/review.yaml')), /workspace-write/);
  assert.doesNotMatch(read(path.join(PACK, 'debug/debug.yaml')), /workspace-write/);
});

test('所有 agent 节点都用绝对真实路径拒绝读取敏感文件', () => {
  const root = fs.realpathSync(ROOT).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const rule = new RegExp(
    `denyRead: \\['${root}/\\.env', '${root}/project\\.private\\.config\\.json'\\]`,
  );
  for (const workflow of WORKFLOWS) {
    const yaml = read(path.join(PACK, workflow));
    if (!/command:|prompt:/.test(yaml)) continue;
    // 每处沙箱定义单独断言：对整份文件只匹配一次的话，可写节点（builder / repair / 探针）丢了 denyRead 也发现不了。
    // 定义数量写死，保证没有哪处定义因为缩进变化而漏出上面的切分。
    const definitions = sandboxDefinitions(yaml);
    assert.equal(definitions.length, SANDBOX_DEFINITIONS[workflow], `${workflow} 的沙箱定义数量变了，先确认每一处都要检查`);
    for (const { name, body } of definitions) {
      assert.match(body, rule, `${workflow} 的沙箱 &${name} 的敏感文件读取保护必须使用当前检出的绝对真实路径`);
    }
  }
});

test('内联 bash、包脚本和角色文件里没有 commit、push、上传、部署', () => {
  const files = [];
  for (const workflow of WORKFLOWS) files.push([workflow, read(path.join(PACK, workflow))]);
  const scriptsDir = path.join(PACK, '.shared', 'scripts');
  for (const entry of fs.readdirSync(scriptsDir, { withFileTypes: true }).filter(item => item.isFile())) files.push([`.shared/scripts/${entry.name}`, read(path.join(scriptsDir, entry.name))]);
  for (const name of fs.readdirSync(path.join(PACK, '.shared', 'roles'))) files.push([`.shared/roles/${name}`, read(path.join(PACK, '.shared', 'roles', name))]);
  for (const [name, text] of files) {
    // 角色文件里的禁令是「不 commit」这类否定句，只查脚本和 workflow。
    if (name.startsWith('.shared/roles/')) {
      assert.match(text, /commit/, `${name} 必须写明不得 commit`);
      assert.match(text, /\.env/, `${name} 必须写明不得读 .env`);
      continue;
    }
    for (const [pattern, label] of FORBIDDEN_IN_AUTOMATION) {
      assert.doesNotMatch(text, pattern, `${name} 里出现了 ${label}；factory 不做这些动作`);
    }
  }
});

test('保留五份 policy 作为同一个 reviewer 的检查清单；缓存按文件', () => {
  const common = read(path.join(PACK, '.shared/scripts/common.ts'));
  assert.match(common, /LENSES = \['scope', 'ledger', 'sync', 'lifecycle', 'claims'\]/);
  for (const lens of LENSES) assert.ok(exists(path.join(PACK, '.shared/policy', lens + '.md')));
  const prompt = read(path.join(PACK, 'review/commands/review.md'));
  assert.match(prompt, /files\[\]\.checks/);
  assert.match(read(path.join(PACK, '.shared/scripts/state.ts')), /state\.entries\[file\.path\]/);
});

test('人工核图是硬门：改了界面且 IDE 通过时必须经过 attention', () => {
  const yaml = read(path.join(PACK, 'review', 'review.yaml'));
  const block = nodeBlocks(yaml).find(item => /^  - id: ui_check/m.test(item));
  assert.ok(block, '缺少 ui_check 节点');
  assert.match(block, /when: \$select\.output\.ui_changed > 0 && \$ide_status\.output\.status == 'passed'/);
  // R2 的状态由回执里的 G2 决定，而不是 regression.js 的总退出码：G3 被阻塞时编译与四 TAB 其实已经通过
  const statusNode = nodeBlocks(yaml).find(item => /^  - id: ide_status/m.test(item));
  assert.ok(statusNode, '缺少 ide_status 节点');
  assert.match(statusNode, /script: ide-status/, 'ide_status 必须由 ide-status 脚本按回执判定');
  assert.doesNotMatch(read(path.join(PACK, 'review', 'review.yaml')), /\$ide\.output/, '不能再直接引用 ide 节点的输出');
  assert.match(block, /form: approval/);
  // 汇总必须把「拒绝」算作不通过。
  assert.match(read(path.join(PACK, '.shared', 'scripts', 'review.ts')), /uiDecision === 'reject'/);
});

test('游离发现仅在原子报告中承接，漏答与矛盾裁决不清除', () => {
  const yaml = read(path.join(PACK, 'review/review.yaml'));
  assert.match(yaml, /\$select\.output\.loose_pending > 0/);
  const report = read(path.join(PACK, '.shared/scripts/review.ts'));
  assert.match(report, /decisions\.length !== 1/);
  assert.match(report, /result\.findings\.some/);
  assert.match(read(path.join(PACK, '.shared/scripts/state.ts')), /renameSync/);
  assert.match(read(path.join(PACK, '.shared/scripts/settle.ts')), /if \(result\.shouldWrite\) writeReviewState/);
});

test('可写 build 前后有 HEAD/暂存内容守卫，失败也执行，缺基线拒绝', () => {
  const yaml = read(path.join(PACK, 'build/build.yaml'));
  const blocks = nodeBlocks(yaml);
  const guard = blocks.find(b => b.startsWith('  - id: head-guard\n'));
  assert.match(guard, /depends_on: \[head-in, builder\]/);
  assert.match(guard, /trigger_rule: all_done/);
  assert.match(guard, /phase: verify/);
  assert.match(blocks.find(b => b.startsWith('  - id: head-in\n')), /phase: record/);
  assert.match(blocks.find(b => b.startsWith('  - id: stop-on-commit\n')), /cancel:/);
  const source = read(path.join(PACK, '.shared/scripts/safety.ts'));
  assert.match(source, /indexHash/);
  assert.match(source, /'--cached', '--binary', '--full-index'/);
  assert.match(read(path.join(PACK, '.shared/scripts/head-guard.ts')), /缺少有效 HEAD\/暂存区基线/);
});

test('引擎版本固定到一个 commit，且指向带 Codex 沙箱补丁的检出', () => {
  const env = read(path.join(ROOT, 'tooling', 'factory', 'archon.env'));
  const commit = env.match(/^ARCHON_COMMIT="([0-9a-f]{40})"$/m);
  assert.ok(commit, 'archon.env 必须有 40 位的 ARCHON_COMMIT');
  assert.match(env, /^AGRI_GATEWAY_URL="\$\{AGRI_GATEWAY_URL:-[a-z]+:\/\/127\.0\.0\.1:\d+}"$/m, '网关地址必须是本机回环');
  const wrapper = read(path.join(ROOT, 'tooling', 'factory', 'agri.sh'));
  // 包装脚本是 factory 的一部分，同样不能出现 commit、push、上传、部署
  for (const [pattern, label] of FORBIDDEN_IN_AUTOMATION) assert.doesNotMatch(wrapper, pattern, `tooling/factory/agri.sh 里出现了 ${label}；factory 不做这些动作`);
  // 探针夹具只在 mktemp 假仓库里提交假标记，是 factory 唯一允许的例外；其他脚本仍禁 commit。
  const fixture = read(path.join(ROOT, 'tooling', 'factory', 'sandbox-probe-fixture.sh'));
  assert.match(fixture, /git -C "\$PROBE" commit -qm 'sandbox probe fixture'/, '夹具 commit 必须限定在 $PROBE 临时目录');
  assert.match(fixture, /agri-probe@invalid/, '夹具必须使用无效占位邮箱');
  // 豁免只给被钉死的那一行：去掉它之后，夹具仍受全部禁令约束（push、上传、部署等）。
  const fixtureRest = fixture.replace("git -C \"$PROBE\" commit -qm 'sandbox probe fixture'", '');
  for (const [pattern, label] of FORBIDDEN_IN_AUTOMATION) assert.doesNotMatch(fixtureRest, pattern, `夹具里出现了 ${label}；豁免只覆盖假仓库里的那一行 commit`);
  assert.match(wrapper, /ARCHON_TELEMETRY_DISABLED=1/, '必须关闭遥测');
  // Claude Code 的配置目录必须在仓库外；它在沙箱里跑过 Bash 后仍会在仓库里留空的 .claude/.cc-writes，run 结束要清掉
  assert.match(wrapper, /cleanup_scratch/, 'agri.sh 必须清理代理工具留下的空暂存目录');
  assert.match(wrapper, /export CLAUDE_CONFIG_DIR="\$FACTORY\/claude-config"/);
  assert.match(wrapper, /\[ "\$head" = "\$ARCHON_COMMIT" \]/, '必须核对引擎 commit');
});

test('包装脚本把两条通路都写成 Archon 别名，workflow 里不出现具体模型名', () => {
  const wrapper = read(path.join(ROOT, 'tooling', 'factory', 'agri.sh'));
  for (const role of ['investigator', 'builder', 'verifier']) assert.match(wrapper, new RegExp(`'@${role}': \\{ provider: claude`));
  assert.match(wrapper, /'@verifier': \{ provider: codex, model: friday-team\/gpt-6\.1-sol \}/);
  for (const workflow of WORKFLOWS) {
    assert.doesNotMatch(read(path.join(PACK, workflow)), /catpaw-cli|friday-team/, `${workflow} 不应写死模型，模型由通路决定`);
  }
});

test('拆分后的 factory 逻辑模块均不超过 300 行', () => {
  const dir = path.join(PACK, '.shared/scripts');
  for (const name of fs.readdirSync(dir).filter(n => n.endsWith('.ts'))) {
    assert.ok(read(path.join(dir, name)).split('\n').length <= 300, name);
  }
});
