const scenario = (id, stage, executor, testIds, assertions, resource) => ({
  id, stage, executor, testIds, assertions, resource, required: executor !== 'device',
  fixture: ['cloud-write', 'device', 'real-ai'].includes(executor) ? '唯一 runId 的隔离测试对象；不改旧业务数据' : '合成夹具或当前页面只读数据',
  version: 1
});

const scenarios = [
  scenario('startup-tabs', 'G2', 'ide', [], '启动成功；四个 Tab 图标、路由和返回均可达', 'ide'),
  scenario('home-workspace', 'G2', 'ide', ['T01', 'T02', 'T03', 'T04', 'T05'], '原顶图；待办 0/1/3/4/6；手工入口；最近原记录；返回位置；按已确认设计验证 AI 入口', 'ide'),
  scenario('ledger-range', 'G2', 'ide', ['T14', 'T15', 'T16', 'T17', 'T18', 'T20', 'T25', 'T28', 'T74'], '三视图、筛选、报表和 AI 快照同范围；金额尾差；原 ID 和返回位置', 'ide'),
  scenario('bookkeeping', 'G2', 'ide', ['T19', 'T20', 'T21', 'T22', 'T23', 'T24', 'T61', 'T62', 'T69', 'T84', 'T86'], '五计价、三分摊；编辑同 ID；结款核对；连续补账和模板；取消不写', 'ide'),
  scenario('finance', 'G2', 'ide', ['T25', 'T26', 'T27', 'T28', 'T29', 'T30', 'T35', 'T36', 'T37', 'T38', 'T39', 'T40', 'T77', 'T78', 'T83'], '报表四范围、欠款、预算、账户、资产与周期同口径；无CSV或第五范围；缺测和起点不猜', 'ide'),
  scenario('inventory', 'G2', 'ide', ['T31', 'T32', 'T33', 'T34', 'T48', 'T75', 'T76', 'T85', 'T86'], '单位一致；库存差额幂等；售粮数量不重复；删除不实物回库', 'ide'),
  scenario('plots-seasons', 'G2', 'ide', ['T41', 'T42', 'T43', 'T44', 'T45', 'T55', 'T56', 'T57', 'T58', 'T59', 'T60', 'T70', 'T73', 'T75'], '同地一在种；旧入口；原季更正；收获与售粮分开；删季恢复不误伤共用账', 'ide'),
  scenario('farm-tasks', 'G2', 'ide', ['T46', 'T47', 'T48', 'T49', 'T50', 'T51', 'T66', 'T79', 'T80'], '实际农事、待办和费用明确关联；不伪造执行；拒绝权限与未登记可回退', 'ide'),
  scenario('weather', 'G2', 'ide', ['T45', 'T51', 'T52', 'T53', 'T54', 'T80'], '负温、逐字段缺测；手工值保护；恢复真实自动来源；原季重算', 'ide'),
  scenario('advisor-ui', 'G2', 'ide', ['T04', 'T05', 'T06', 'T07', 'T08', 'T09', 'T10', 'T11', 'T12', 'T13', 'T18', 'T67', 'T71', 'T82'], '两个入口范围和历史；输入返回；草稿修改确认；停止等待、失败和迟到栅栏', 'ide'),
  scenario('account-data', 'G2', 'ide', ['T63', 'T64', 'T65', 'T67', 'T68', 'T71', 'T72'], '游客浏览、资料失败；账号隔离；离线重连；来源、冲突与回执', 'ide'),
  scenario('native-layout', 'G3', 'device', ['T04', 'T62', 'T63', 'T68'], '真实 iOS/Android 小屏、大字、键盘和安全区；输入与 Tab 不遮挡', 'device'),
  scenario('native-media', 'G3', 'device', ['T11', 'T12', 'T13'], '真实手机语音权限、取消、转写核对及图片失败；不宣称照片诊断', 'device'),
  scenario('native-location', 'G3', 'device', ['T01', 'T41', 'T51', 'T52'], '真实手机启动定位；定位拒绝后图标可重试、手动地图选点、权限设置与当前位置天气；不改地块或往季天气', 'device'),
  scenario('real-ai', 'G3', 'real-ai', ['T06', 'T07', 'T08', 'T09', 'T10', 'T11', 'T17', 'T18', 'T71', 'T82'], '真实模型双入口查询、拟稿与澄清；工具强制范围；取消、幂等和来源', 'cloud'),
  scenario('real-weather', 'G3', 'cloud-read', ['T52', 'T53', 'T54'], '真实接口逐字段核验；手工 overlay 不覆盖；实际时间与区间', 'cloud'),
  scenario('business-chain', 'G3', 'cloud-write', ['T09', 'T29', 'T32', 'T42', 'T45', 'T55', 'T56', 'T57', 'T58', 'T59', 'T60', 'T64', 'T65', 'T68', 'T70', 'T71', 'T72', 'T73', 'T74', 'T75', 'T76', 'T77', 'T78', 'T79', 'T81', 'T82', 'T83', 'T84', 'T85', 'T86'], '建地到原季更正、删恢复、离线同步完整链；只处理本轮测试对象，旧数据前后不变；清理读回', 'cloud')
];

module.exports = {
  version: 5,
  modes: ['dev', 'candidate', 'full'],
  localConcurrency: 4,
  localTimeoutMs: 120000,
  // agri factory 的 workflow 和包装脚本会改变复核结论，属于验收输入；改动会让已有验收回执作废，这是有意的
  roots: ['miniprogram', 'cloudfunctions', 'scripts', 'docs', '.codex/skills/agriculture-release', '.archon/workflows/agri', 'tooling/factory'],
  rootFiles: ['project.config.json', 'project.private.config.json', 'package.json', 'package-lock.json', 'AGENTS.md', '.gitignore', 'README.md'],
  privateConfigKeys: ['libVersion', 'simulatorLibVersion', 'setting'],
  scenarios,
  testFamilies: [
    { match: /(?:home|v5-pages|v5-native-layout)\.test\.js$/, scenarios: ['home-workspace'] },
    { match: /(?:ledger|rich-finance|money-flow)\.test\.js$/, scenarios: ['ledger-range', 'bookkeeping', 'finance'] },
    { match: /(?:farm-log|activity)\.test\.js$/, scenarios: ['farm-tasks'] },
    { match: /(?:weather|home-weather)\.test\.js$/, scenarios: ['weather', 'real-weather'] },
    { match: /(?:account|ownership|profile|data-status|local-backup|store-owner|sync|business|rich-data|rich-flow)[^/]*\.test\.js$/, full: true, scenarios: ['business-chain', 'account-data'] },
    { match: /(?:advisor|ai-|chat|rich-agent|rich-cloud)[^/]*\.test\.js$/, scenarios: ['advisor-ui', 'real-ai'] }
  ],
  // families 里的路径必须真实存在（miniprogram/tests/mp-platform.test.js 守卫）。
  // 2026-11-26 清理：pages/debt 已并入 pages/report（?view=debt）；pages/catchup 是 cost-edit?batch=1；
  // utils 下的 money-flow / recurring / accounts / ai-model / scope / money / split / backup / local-ownership 已不存在。
  families: [
    { id: 'home', match: /miniprogram\/pages\/index\//, scenarios: ['home-workspace'] },
    { id: 'ledger', match: /miniprogram\/pages\/ledger\//, scenarios: ['ledger-range'] },
    { id: 'bookkeeping', match: /miniprogram\/(?:pages\/cost-edit|subpackages\/finance\/(?:keypanel|tags)|components\/keypad|utils\/(?:keypad|pref))/, scenarios: ['bookkeeping'] },
    { id: 'reports', match: /miniprogram\/subpackages\/finance\/report/, scenarios: ['finance', 'ledger-range'] },
    { id: 'finance', match: /miniprogram\/subpackages\/finance\/(?:report|budget|funds|balance|recurring)/, scenarios: ['finance'] },
    { id: 'inventory', match: /miniprogram\/(?:subpackages\/finance\/stock|utils\/stock)/, scenarios: ['inventory', 'finance'] },
    { id: 'plots', match: /miniprogram\/(?:pages\/(?:plots|season|harvest)\/|subpackages\/finance\/trash\/|subpackages\/plot\/)/, scenarios: ['plots-seasons', 'inventory', 'finance'] },
    { id: 'tasks', match: /miniprogram\/(?:pages\/(?:log-edit|task|alert)|utils\/(?:advisor|submsg))/, scenarios: ['farm-tasks', 'home-workspace'] },
    { id: 'weather', match: /(?:miniprogram\/utils\/(?:weather|home-weather|growth)|cloudfunctions\/(?:weather|[^/]+\/meteo)|(?:miniprogram|cloudfunctions\/advisorAgent)\/kb\/stages)/, scenarios: ['weather'], cloud: ['real-weather'] },
    { id: 'location', match: /^miniprogram\/(?:utils\/(?:home-weather|weather|auth)\.js|pages\/(?:index|season-new)\/[^/]+\.js|subpackages\/plot\/(?:boundary|edit|locate)\.js)$/, scenarios: [], conditional: { patterns: /\b(?:getLocation|getFuzzyLocation|chooseLocation|userLocation)\b/, scenarios: ['native-location'] } },
    { id: 'advisor', match: /miniprogram\/(?:pages\/chat|components\/advisor-panel|utils\/(?:advisor-(?:runtime|entry|template)|chatlog|trace|md))/, scenarios: ['advisor-ui'], conditional: { patterns: /voice|record|microphone|permission|authorize|chooseImage|chooseMedia|camera|transcri/, scenarios: ['native-media'] } },
    { id: 'ai-cloud', match: /cloudfunctions\/(?:advisorAgent|advisorChat)|miniprogram\/kb\//, scenarios: ['advisor-ui', 'real-ai'] },
    { id: 'statistics', match: /miniprogram\/utils\/(?:stats|ledger-range)/, scenarios: ['home-workspace', 'ledger-range', 'finance', 'plots-seasons', 'inventory'] },
    { id: 'data-core', match: /(?:miniprogram\/(?:app\.js|utils\/(?:auth|store|sync|attach|business-))|cloudfunctions\/(?:userRecords|login|accountCleanup))/, full: true, scenarios: ['business-chain', 'account-data', 'real-ai'] },
    { id: 'mine', match: /miniprogram\/(?:pages\/(?:mine|profile-setup)|utils\/(?:data-status|activity|diagnostics))/, scenarios: ['account-data'] },
    { id: 'global-ui', match: /miniprogram\/(?:app\.(?:json|wxss)|components\/(?!keypad\/|advisor-panel\/))/, full: true, scenarios: ['native-layout'] },
    { id: 'release-tooling', match: /^(?:scripts\/|\.codex\/|project\.|(?:package(?:-lock)?\.json|AGENTS\.md|\.gitignore)$)|(?:^|\/)(?:package(?:-lock)?\.json|config\.json)$|\/build-version\.js$/, scenarios: [] },
    // agri factory 自身：只跑契约测试，不选业务场景
    { id: 'agri-factory', match: /^(?:\.archon\/|tooling\/factory\/)/, scenarios: [] },
    // 平台声明清单：被 mp-platform.test.js 读取，是运行输入而不是普通文档
    { id: 'platform-declarations', match: /^docs\/platform\//, scenarios: [] }
  ],
  // 静态守卫：这些输入一变，即使没有 require 依赖也必须重跑对应测试（regression.js 在 dev 选测时读取）
  staticGuards: [
    { test: 'miniprogram/tests/mp-platform.test.js', match: /^(?:miniprogram\/|cloudfunctions\/|docs\/platform\/|project\.config\.json$|scripts\/(?:regression-config|check-miniprogram|check-kb-sync|check-shared-sync)\.js$)/ },
    // agri factory 的契约（沙箱、禁止 commit/上传/部署）在 workflow 和包装脚本改动时重跑
    { test: 'miniprogram/tests/agri-factory.test.js', match: /^(?:\.archon\/|tooling\/factory\/)/ },
    { test: 'miniprogram/tests/agri-factory-select.test.js', match: /^\.archon\/workflows\/agri\/\.shared\/scripts\// },
    { test: 'miniprogram/tests/agri-factory-state.test.js', match: /^(?:\.archon\/workflows\/agri\/|tooling\/factory\/)/ },
    // 云函数超时表：deploy-records.js 读取并校验，表、部署脚本或函数目录下的 config.json 变了就重跑它的测试
    { test: 'miniprogram/tests/cloud-deploy-readback.test.js', match: /^(?:docs\/cloud\/|scripts\/deploy-records\.js$|cloudfunctions\/[^/]+\/config\.json$)/ },
    // 踩坑护栏与 PreToolUse / pre-commit Hook 契约
    { test: 'miniprogram/tests/pitfall-guard.test.js', match: /^(?:docs\/pitfalls\.md$|scripts\/pitfall-guard\.js$|\.agents\/hooks(?:\.json|\/)|\.githooks\/)/ }
  ],
  layoutPattern: /\.(?:wxml|wxss)$|\/keypad[^/]*\.js$|\/keypanel\/|\/app\.json$/,
  writePattern: /(?:cloudfunctions\/.*\.js$|miniprogram\/utils\/(?:business-|stock|store|sync|auth)|miniprogram\/pages\/(?:harvest|log-edit|stock)\/.*\.js$)/,
  fullPatterns: [/^scripts\/regression(?:-config)?\.js$/, /(?:^|\/)package(?:-lock)?\.json$/]
};
