// 农药登记表 · 胶东小麦 / 夏玉米常用药剂
// 来源：中国农药信息网（ICAMA）公开登记信息整理（2026 年复核）。
// 口径：rate 为常见登记用量区间，**具体产品以标签为准**；只收仍在登记有效期内的常见剂型。
// crops 用作物 key（wheat/corn）；target 与参谋任务/规则的防治对象对齐：
//   阔叶杂草 / 禾本科杂草 / 蚜虫 / 玉米螟 / 赤霉病 / 锈病 / 大斑病 / 纹枯病 / 地下害虫
// 参考字段：phiDays（安全间隔期/天）、waterLPerMu（常规喷雾兑水量区间，升/亩）、windMax（建议施药风速上限，m/s）、mixWarn（混配或敏感提示）
const PESTICIDES = [
  // ---- 小麦田除草 ----
  { name: '双氟磺草胺', form: '50克/升悬浮剂', crops: ['wheat'], target: '阔叶杂草', rate: [5, 6], unit: 'ml/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '严防飘移至周边阔叶作物；低温霜冻前后慎用', note: '' },
  { name: '氯氟吡氧乙酸', form: '200克/升乳油', crops: ['wheat'], target: '阔叶杂草', rate: [50, 60], unit: 'ml/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '激素类除草剂，严防飘移至果树、棉花、花生等阔叶作物', note: '' },
  { name: '苯磺隆', form: '10%可湿性粉剂', crops: ['wheat'], target: '阔叶杂草', rate: [10, 15], unit: 'g/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '忌与有机磷杀虫剂混用；施药后彻底清洗药械防伤阔叶作物', note: '对后茬阔叶作物有残留风险，按标签间隔期安排' },
  { name: '炔草酯', form: '15%可湿性粉剂', crops: ['wheat'], target: '禾本科杂草', rate: [20, 30], unit: 'g/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '勿与强碱性药剂或激素类阔叶除草剂随意混配防拮抗', note: '主防看麦娘、野燕麦' },
  { name: '甲基二磺隆', form: '30克/升可分散油悬浮剂', crops: ['wheat'], target: '禾本科杂草', rate: [20, 35], unit: 'ml/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '严禁随意与其它除草剂、有机磷药剂或叶面肥混配，易产生药害', note: '主防节节麦，含安全剂；弱苗、寒潮前后不用' },
  { name: '唑啉草酯', form: '5%乳油', crops: ['wheat'], target: '禾本科杂草', rate: [60, 80], unit: 'ml/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '勿与激素类阔叶除草剂随意混配防拮抗或药害；低温寒潮前后慎用', note: '主防看麦娘、日本看麦娘、野燕麦、菵草' },
  // ---- 玉米田除草 ----
  { name: '烟嘧磺隆', form: '40克/升可分散油悬浮剂', crops: ['corn'], target: '禾本科杂草', rate: [80, 100], unit: 'ml/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '严禁与有机磷杀虫剂混用，前后间隔至少 7 天；甜玉米糯玉米禁用', note: '玉米 3–5 叶期用，甜玉米糯玉米禁用' },
  { name: '硝磺草酮', form: '15%悬浮剂', crops: ['corn'], target: '阔叶杂草', rate: [100, 150], unit: 'ml/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '忌与有机磷、氨基甲酸酯类杀虫剂混用（前后间隔 7 天以上）', note: '' },
  { name: '莠去津', form: '38%悬浮剂', crops: ['corn'], target: '阔叶杂草', rate: [200, 300], unit: 'ml/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '高量使用对下茬小麦、油菜、大豆有残留风险，切忌超量', note: '多与烟嘧磺隆复配' },
  { name: '乙草胺', form: '900克/升乳油', crops: ['corn'], target: '禾本科杂草', rate: [100, 150], unit: 'ml/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '播后苗前土壤封闭用，沙质土或播后大雨积水易产生药害', note: '播后苗前封闭，需墒情好' },
  { name: '苯唑草酮', form: '30%悬浮剂', crops: ['corn'], target: '禾本科杂草', rate: [6, 8], unit: 'ml/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '常与莠去津复配并加专用助剂；严防飘移至大豆、棉花等敏感作物', note: '玉米 3–5 叶期茎叶喷雾，对多种玉米安全性较好' },
  { name: '精异丙甲草胺', form: '960克/升乳油', crops: ['corn'], target: '禾本科杂草', rate: [60, 90], unit: 'ml/亩', times: 1, phiDays: 60, waterLPerMu: [30, 45], windMax: 3, mixWarn: '播后苗前土壤封闭用，沙土地取低量，勿在积水田使用', note: '播后苗前土壤封闭，需土壤墒情良好' },
  // ---- 杀虫 ----
  { name: '吡虫啉', form: '70%水分散粒剂', crops: ['wheat'], target: '蚜虫', rate: [2, 4], unit: 'g/亩', times: 2, phiDays: 14, waterLPerMu: [30, 45], windMax: 4, mixWarn: '对蜜蜂高毒，花期慎用；勿与强碱性农药混用', note: '' },
  { name: '啶虫脒', form: '5%乳油', crops: ['wheat'], target: '蚜虫', rate: [24, 36], unit: 'ml/亩', times: 2, phiDays: 14, waterLPerMu: [30, 45], windMax: 4, mixWarn: '勿与石硫合剂、波尔多液等碱性药剂混用；注意轮换用药', note: '' },
  { name: '噻虫嗪', form: '25%水分散粒剂', crops: ['wheat', 'corn'], target: '蚜虫', rate: [6, 10], unit: 'g/亩', times: 2, phiDays: 14, waterLPerMu: [30, 45], windMax: 4, mixWarn: '对蜜蜂高毒，花期慎用；不宜与强碱性物质混配', note: '内吸传导好，兼防灰飞虱、蓟马' },
  { name: '高效氯氟氰菊酯', form: '2.5%水乳剂', crops: ['wheat', 'corn'], target: '蚜虫', rate: [20, 40], unit: 'ml/亩', times: 2, phiDays: 14, waterLPerMu: [30, 45], windMax: 4, mixWarn: '对蜜蜂、鱼类高毒，远离水源；勿与强碱性农药混用', note: '兼治玉米螟、粘虫' },
  { name: '氯虫苯甲酰胺', form: '200克/升悬浮剂', crops: ['corn'], target: '玉米螟', rate: [5, 10], unit: 'ml/亩', times: 2, phiDays: 14, waterLPerMu: [30, 45], windMax: 4, mixWarn: '勿与强碱性药剂混配；按抗性管理要求每季限用不超过 2 次', note: '大喇叭口期用最关键' },
  { name: '甲维盐', form: '5%水分散粒剂', crops: ['corn'], target: '玉米螟', rate: [4, 8], unit: 'g/亩', times: 2, phiDays: 14, waterLPerMu: [30, 45], windMax: 4, mixWarn: '严禁与百菌清、代森锰锌及强碱性药剂混用；见光易分解宜傍晚施药', note: '兼治草地贪夜蛾、粘虫，低龄幼虫期对准心叶喷雾' },
  { name: '乙基多杀菌素', form: '60克/升悬浮剂', crops: ['corn'], target: '玉米螟', rate: [15, 25], unit: 'ml/亩', times: 2, phiDays: 14, waterLPerMu: [30, 45], windMax: 4, mixWarn: '对蜜蜂有毒，散粉期避开蜜蜂活动时段；避免与强碱性药剂混配', note: '对草地贪夜蛾、玉米螟低龄幼虫速效性好' },
  // ---- 杀菌 ----
  { name: '戊唑醇', form: '430克/升悬浮剂', crops: ['wheat'], target: '赤霉病', rate: [15, 20], unit: 'ml/亩', times: 2, phiDays: 21, waterLPerMu: [30, 45], windMax: 4, mixWarn: '高量对作物有抑长作用，按标签用量使用；勿与碱性药剂混用', note: '兼治锈病、白粉病' },
  { name: '氰烯菌酯', form: '25%悬浮剂', crops: ['wheat'], target: '赤霉病', rate: [100, 150], unit: 'ml/亩', times: 2, phiDays: 21, waterLPerMu: [30, 45], windMax: 4, mixWarn: '单用易产生抗性，推荐与戊唑醇等轮换或复配；勿与强碱性药剂混用', note: '' },
  { name: '丙硫菌唑', form: '30%可分散油悬浮剂', crops: ['wheat'], target: '赤霉病', rate: [35, 45], unit: 'ml/亩', times: 2, phiDays: 28, waterLPerMu: [30, 45], windMax: 4, mixWarn: '避免与强碱性药剂混用；花期施药避开蜜蜂采粉高峰', note: '对赤霉病、白粉病、锈病防效突出，扬花初期用药' },
  { name: '氟唑菌酰羟胺', form: '200克/升悬浮剂', crops: ['wheat'], target: '赤霉病', rate: [50, 65], unit: 'ml/亩', times: 2, phiDays: 28, waterLPerMu: [30, 45], windMax: 4, mixWarn: '可与丙环唑、戊唑醇等复配延缓抗性；避免与强碱性药剂混用', note: '小麦抽穗扬花初期预防赤霉病，兼治白粉病、叶枯病' },
  { name: '吡唑醚菌酯', form: '25%悬浮剂', crops: ['wheat', 'corn'], target: '锈病', rate: [30, 40], unit: 'ml/亩', times: 2, phiDays: 21, waterLPerMu: [30, 45], windMax: 4, mixWarn: '忌与乳油类、有机硅助剂或强碱性药剂混配，防产生药害', note: '兼治玉米大斑病' },
  { name: '肟菌·戊唑醇', form: '75%水分散粒剂', crops: ['wheat', 'corn'], target: '锈病', rate: [10, 15], unit: 'g/亩', times: 2, phiDays: 21, waterLPerMu: [30, 45], windMax: 4, mixWarn: '不宜与强碱性农药或高浓度乳油类药剂混配', note: '兼治小麦白粉病、玉米南方锈病及大小斑病' },
  { name: '苯醚甲环唑', form: '10%水分散粒剂', crops: ['wheat'], target: '纹枯病', rate: [40, 60], unit: 'g/亩', times: 2, phiDays: 21, waterLPerMu: [30, 45], windMax: 4, mixWarn: '勿与铜制剂及强碱性农药混配；防纹枯病需足水喷淋茎基部', note: '' },
  { name: '噻呋酰胺', form: '240克/升悬浮剂', crops: ['wheat'], target: '纹枯病', rate: [20, 30], unit: 'ml/亩', times: 2, phiDays: 21, waterLPerMu: [30, 45], windMax: 4, mixWarn: '对准小麦茎基部足水喷淋；不宜与强碱性农药混配', note: '返青拔节初期防治纹枯病持效期长' }
];

module.exports = PESTICIDES;
