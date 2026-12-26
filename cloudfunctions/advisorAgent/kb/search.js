// 农技知识库检索与农药合规校验（零外部依赖，小程序与 Node 双端通用）
const DOCS = require('./docs.js');
const PESTICIDES = require('./pesticides.js');
const BLOCKED = require('./blocked.js');

// 常见中文虚词/停用词（过滤检索噪声）
const STOPWORDS = new Set([
  '的', '了', '吗', '呢', '啊', '吧', '呀', '嘛', '哦', '哈', '哇', '哟', '咯',
  '什么', '怎么', '怎么办', '如何', '为什么', '为何', '怎样', '怎么样', '啥', '用啥', '打啥',
  '可以', '能不能', '能否', '有没有', '是不是', '是否', '应该', '需要', '还要', '不要', '不能',
  '一下', '一点', '一些', '有些', '有点', '很多', '非常', '比较', '特别', '大概', '左右',
  '现在', '最近', '今天', '明天', '昨天', '今年', '去年', '这个时候', '目前', '已经',
  '咱们', '我们', '你们', '他们', '我的', '你的', '这块', '那块', '这块地', '那块地',
  '地里', '田里', '田间', '庄稼', '作物', '请问', '帮我', '帮忙', '告诉', '看看', '查查',
  '还是', '或者', '以及', '因为', '所以', '但是', '如果', '要是', '的话', '这个', '那个',
  '怎么治', '怎么办好', '用什么', '打什么', '用什么药', '打什么药', '行不行', '好不好',
  '有没有用', '能不能用', '能不能打', '怎么处理', '怎么弄', '注意什么'
]);

// 首尾不可作为有效 2-gram 边界的高频虚字
const STOP_EDGE_CHARS = new Set([
  '的', '了', '吗', '呢', '啊', '吧', '呀', '嘛', '哦', '哈', '哇', '么', '啥',
  '在', '是', '被', '把', '给', '让', '就', '也', '还', '又', '很', '太', '都',
  '这', '那', '我', '你', '他', '它', '咱', '谁', '哪', '怎', '为', '和', '跟'
]);

// 农业口语 / 病虫症状 / 农事场景同义词展开（42 组高频映射）
const SYNONYMS = [
  { triggers: ['长白毛', '白毛', '白霉', '白色霉层', '起白霜', '白粉'], expand: ['白粉病', '白粉', '一喷三防'] },
  { triggers: ['钻心虫', '吃心叶', '心叶有虫', '啃心叶', '排虫粪', '花叶'], expand: ['玉米螟', '草地贪夜蛾', '大喇叭口'] },
  { triggers: ['黄斑', '黄粉', '掉黄粉', '条斑', '黄疱', '橙斑', '铁锈', '橘黄色'], expand: ['锈病', '条锈病', '南方锈病', '叶锈病'] },
  { triggers: ['白穗', '枯白', '枯白穗', '红霉', '粉红霉', '病粒'], expand: ['赤霉病', '茎基腐', '白穗'] },
  { triggers: ['发黄', '黄叶', '叶尖发黄', '苗黄', '麦苗黄', '发红'], expand: ['黄矮病', '冻害', '追肥', '纹枯病'] },
  { triggers: ['打草', '除草剂', '灭草', '杂草', '荒草', '草多', '化除'], expand: ['除草', '阔叶杂草', '禾本科杂草', '除草剂'] },
  { triggers: ['看麦娘', '野燕麦', '节节麦', '菵草', '马唐', '稗草', '狗尾草', '尖叶草'], expand: ['禾本科杂草', '除草'] },
  { triggers: ['播娘蒿', '荠菜', '猪殃殃', '藜', '反枝苋', '苘麻', '阔叶草'], expand: ['阔叶杂草', '除草'] },
  { triggers: ['旱了', '干了', '缺水', '干旱', '浇地', '灌溉', '抗旱', '保墒'], expand: ['浇水', '墒情', '吐丝'] },
  { triggers: ['虫子', '腻虫', '蜜虫', '油虫', '穗蚜', '麦蚜'], expand: ['蚜虫', '杀虫'] },
  { triggers: ['拉粮', '收割', '收麦', '掰棒子', '收玉米', '割麦', '抢收'], expand: ['收获', '机收', '晾晒'] },
  { triggers: ['黑层', '乳线', '苞叶黄', '熟了', '晚收'], expand: ['完熟', '收获', '晚收增产'] },
  { triggers: ['药害', '烧叶', '卷叶', '畸形', '熏了'], expand: ['药害', '除草剂', '施药', '飘移'] },
  { triggers: ['禁药', '高毒', '不让用', '违禁', '假药', '禁用', '限用'], expand: ['限用', '禁用', '禁限用', '标签'] },
  { triggers: ['倒了', '趴地', '刮倒', '压倒', '扶起', '倒伏'], expand: ['倒伏', '化控', '大风', '补救'] },
  { triggers: ['旺长', '疯长', '太旺', '个太高', '控旺'], expand: ['旺长', '镇压', '化控', '倒伏'] },
  { triggers: ['弱苗', '小老苗', '瘦弱', '晚播', '黄弱'], expand: ['弱苗', '追肥', '返青'] },
  { triggers: ['缺苗', '断垄', '出苗不齐', '不出苗', '查苗'], expand: ['补种', '播种', '查苗'] },
  { triggers: ['冻了', '上冻', '倒春寒', '霜打', '冻死', '冻害', '霜冻'], expand: ['冻害', '霜冻', '寒潮', '防冻', '越冬水'] },
  { triggers: ['涝了', '积水', '淹了', '泡水', '下雨不停', '连阴雨'], expand: ['排涝', '渍涝', '连阴雨'] },
  { triggers: ['干热风', '热风', '逼熟', '青枯'], expand: ['干热风', '灌浆', '一喷三防', '叶面肥'] },
  { triggers: ['上肥', '撒肥', '追氮', '底肥', '复合肥', '尿素', '二氢钾'], expand: ['追肥', '底肥', '氮肥', '施肥', '叶面肥'] },
  { triggers: ['烧苗', '烧根', '烧芽', '肥害', '种肥'], expand: ['烧苗', '种肥同播', '混配', '施肥'] },
  { triggers: ['拌种', '种衣剂', '地下虫', '蛴螬', '金针虫', '蝼蛄'], expand: ['拌种', '包衣', '地下害虫', '茎基腐'] },
  { triggers: ['烂根', '黑根', '黑脚', '茎基黑', '茎基变色', '死棵'], expand: ['茎基腐', '根腐', '纹枯病', '全蚀'] },
  { triggers: ['纹枯', '云纹', '花秆', '烂茎', '茎基部'], expand: ['纹枯病', '茎基腐'] },
  { triggers: ['大斑', '小斑', '梭形斑', '叶斑', '褐斑'], expand: ['大斑病', '小斑病', '叶斑', '锈病'] },
  { triggers: ['秃尖', '花粒', '授粉不好', '结粒少', '授粉'], expand: ['吐丝', '秃尖', '授粉', '浇水'] },
  { triggers: ['扬花', '见花'], expand: ['抽穗', '扬花', '赤霉病', '一喷三防'] },
  { triggers: ['抽穗', '开花'], expand: ['抽穗', '扬花'] },
  { triggers: ['灌浆', '籽粒饱满', '一喷三防'], expand: ['灌浆', '一喷三防', '叶面肥', '干热风'] },
  { triggers: ['打药', '喷药', '喷雾', '配药', '兑水', '二次稀释'], expand: ['施药', '打药', '风速', '安全间隔期', '配药'] },
  { triggers: ['间隔期', '安全期', '采收前', '残效期', 'phi'], expand: ['安全间隔期', '施药', '标签'] },
  { triggers: ['刮风', '大风天', '飘移', '风力', '风速'], expand: ['风速', '飘移', '施药', '大风'] },
  { triggers: ['混打', '混配', '桶混', '复配', '一起打', '一起用'], expand: ['混配', '施药', '配药'] },
  { triggers: ['包装', '三证', '登记证', '发票', '票据', '二维码', '防伪'], expand: ['农资', '标签', '农药登记证', '票据'] },
  { triggers: ['越冬', '冬水', '冬灌', '压麦', '镇压'], expand: ['越冬水', '镇压', '防冻'] },
  { triggers: ['返青', '起身', '拔节', '春季'], expand: ['返青', '拔节', '追肥', '化控'] },
  { triggers: ['喇叭口', '攻穗肥', '穗肥', '抽雄'], expand: ['大喇叭口', '追肥', '玉米螟', '抽雄'] },
  { triggers: ['晾晒', '烘干', '水分', '含水率', '入仓', '堆放'], expand: ['晾晒', '收获', '机收'] },
  { triggers: ['花生', '下针', '空荚', '瘪荚', '补钙', '果针', '结荚'], expand: ['下针', '结荚', '钙', '空荚', '果针'] },
  { triggers: ['粘虫', '黏虫', '夜蛾', '肉虫', '卵块'], expand: ['草地贪夜蛾', '玉米螟', '杀虫'] },
  { triggers: ['克芜踪', '呋喃丹', '3911', '1605', '24d', '2,4-d', '24滴', '神农丹', '万灵', '锐劲特', 'ddt', '666'], expand: ['禁用', '限用', '禁限用'] }
];

const BAN_KEYWORDS = ['禁用', '限用', '禁限用', '禁药', '违禁', '高毒'];

function normalizeName(value) {
  return String(value || '')
    .trim()
    .replace(/[\u3000\s]+/g, '')
    .replace(/[，]/g, ',')
    .replace(/[－—–]/g, '-')
    .replace(/[·•・]/g, '·')
    .toLowerCase();
}

// 预收集知识库内置词表（用于在长中文句中完整切出药名/病虫名/标签）
function buildKnownTerms() {
  const seen = new Set();
  const list = [];
  const add = term => {
    const t = String(term || '').trim();
    if (!t || t.length < 2) return;
    const key = normalizeName(t);
    if (!key || seen.has(key)) return;
    seen.add(key);
    list.push({ raw: t, norm: key });
  };
  Object.keys(DOCS).forEach(k => {
    const d = DOCS[k];
    (d.tags || []).forEach(add);
  });
  PESTICIDES.forEach(p => {
    add(p.name);
    add(p.target);
  });
  BLOCKED.forEach(b => {
    add(b.name);
    (b.aliases || []).forEach(add);
  });
  // 长词优先
  list.sort((a, b) => b.norm.length - a.norm.length);
  return list;
}

const KNOWN_TERMS = buildKnownTerms();

function tokenize(query) {
  const raw = String(query || '').trim();
  if (!raw) return [];
  const lower = raw.toLowerCase();
  const compact = normalizeName(raw);
  const tokens = [];
  const seen = new Set();

  const pushToken = tok => {
    const t = String(tok || '').trim();
    if (!t || t.length < 2) return;
    const norm = normalizeName(t);
    if (!norm || STOPWORDS.has(t) || STOPWORDS.has(norm) || seen.has(norm)) return;
    seen.add(norm);
    tokens.push(t);
  };

  // 1. 农业口语/症状同义词展开
  SYNONYMS.forEach(group => {
    const matched = group.triggers.some(tr => {
      const tn = normalizeName(tr);
      return lower.includes(tr.toLowerCase()) || (tn && compact.includes(tn));
    });
    if (matched) group.expand.forEach(pushToken);
  });

  // 2. 从整句中直接匹配知识库标准词（药名、别名、靶标、标签）
  KNOWN_TERMS.forEach(item => {
    if (compact.includes(item.norm)) pushToken(item.raw);
  });

  // 3. 保留含连字符/逗号的代号（如 2,4-D、2,4-D丁酯）
  const codeMatches = raw.match(/[a-zA-Z0-9]+(?:[,\-][a-zA-Z0-9]+)+/g) || [];
  codeMatches.forEach(pushToken);

  // 4. 标点/空白切分 + 过滤停用词 + 长中文段 2-gram 滑窗
  const segments = raw.split(/[^\u4e00-\u9fa5a-zA-Z0-9]+/).filter(Boolean);
  segments.forEach(seg => {
    const isAscii = /^[a-zA-Z0-9]+$/.test(seg);
    if (isAscii) {
      if (seg.length >= 2) pushToken(seg);
      return;
    }
    // 混合中英文按类型拆开
    const parts = seg.match(/[\u4e00-\u9fa5]+|[a-zA-Z0-9]+/g) || [];
    parts.forEach(part => {
      if (/^[a-zA-Z0-9]+$/.test(part)) {
        if (part.length >= 2) pushToken(part);
        return;
      }
      if (part.length >= 2 && part.length <= 4 && !STOPWORDS.has(part)) {
        pushToken(part);
      }
      if (part.length >= 2) {
        for (let i = 0; i <= part.length - 2; i++) {
          const gram = part.slice(i, i + 2);
          if (STOPWORDS.has(gram)) continue;
          if (STOP_EDGE_CHARS.has(gram[0]) || STOP_EDGE_CHARS.has(gram[1])) continue;
          pushToken(gram);
        }
      }
    });
  });

  return tokens;
}

function matchBlockedItem(normInput, item) {
  const candidates = [item.name].concat(item.aliases || []).map(normalizeName).filter(Boolean);
  return candidates.some(cand => {
    if (normInput === cand) return true;
    if (cand.length >= 2 && normInput.includes(cand)) return true;
    if (normInput.length >= 3 && cand.includes(normInput)) return true;
    return false;
  });
}

function checkPesticide(name, crop) {
  const norm = normalizeName(name);
  if (!norm) {
    return { level: 'unknown', msg: '登记表里没有这个药，以产品标签和当地农资店为准' };
  }
  const blocked = BLOCKED.find(item => matchBlockedItem(norm, item));
  if (blocked) {
    return { level: 'blocked', name: blocked.name, reason: blocked.reason };
  }
  // 优先精确匹配，避免如“戊唑醇”误先命中复配药“肟菌·戊唑醇”
  let record = PESTICIDES.find(r => normalizeName(r.name) === norm);
  if (!record) {
    record = PESTICIDES.find(r => {
      const rn = normalizeName(r.name);
      return norm.includes(rn) || (norm.length >= 2 && rn.includes(norm));
    });
  }
  if (record) {
    const cropMatched = !crop || (Array.isArray(record.crops) && record.crops.includes(crop));
    return Object.assign({ level: 'ok', cropMatched }, record);
  }
  return { level: 'unknown', msg: '登记表里没有这个药，以产品标签和当地农资店为准' };
}

function searchKb(query, options) {
  const opts = options || {};
  const crop = opts.crop || '';
  const limit = Number.isInteger(opts.limit) && opts.limit > 0 ? opts.limit : 4;
  const raw = String(query || '').trim();
  const compact = normalizeName(raw);
  const tokens = tokenize(raw);

  if (!raw || (!tokens.length && !compact)) {
    return { docs: [], pesticides: [], blocked: [], tokens };
  }

  // 1. DOCS 字段加权打分（标题×4、tags×3、crops匹配+2、正文×1 + 多词覆盖率奖励）
  const docs = Object.keys(DOCS).map(key => {
    const d = DOCS[key];
    const titleLower = String(d.title || '').toLowerCase();
    const tags = Array.isArray(d.tags) ? d.tags : [];
    const tagsLower = tags.map(t => String(t).toLowerCase());
    const tagsText = tagsLower.join(' ');
    const excerptLower = String(d.excerpt || '').toLowerCase();

    let score = 0;
    let matchedCount = 0;

    tokens.forEach(tok => {
      const t = tok.toLowerCase();
      const tn = normalizeName(tok);
      const isDirect = Boolean(tn && compact.includes(tn));
      const w = isDirect ? 1 : 0.65;
      let hit = false;
      if (titleLower.includes(t)) { score += 4 * w; hit = true; }
      if (tagsLower.some(tag => tag === t) || tagsText.includes(t)) { score += 3 * w; hit = true; }
      if (excerptLower.includes(t)) { score += 1 * w; hit = true; }
      if (hit) matchedCount++;
    });

    if (score > 0) {
      if (matchedCount >= 2) {
        const coverage = matchedCount / Math.max(1, tokens.length);
        score += (matchedCount - 1) * 1.5 + Math.round(coverage * 40) / 10;
      }
      if (crop && Array.isArray(d.crops) && d.crops.includes(crop)) {
        score += 2;
      }
    }

    return {
      key,
      title: d.title,
      org: d.org,
      year: d.year,
      crops: d.crops,
      stages: d.stages,
      tags: d.tags,
      excerpt: d.excerpt,
      score: Math.round(score * 100) / 100
    };
  })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);

  // 2. PESTICIDES 按品名 / 靶标 / 备注 / 混配提示 / 同义词 / crop 检索
  const pesticides = PESTICIDES.map(p => {
    const pNameNorm = normalizeName(p.name);
    const pTargetLower = String(p.target || '').toLowerCase();
    const pNoteLower = String(p.note || '').toLowerCase();
    const pMixLower = String(p.mixWarn || '').toLowerCase();
    const directNameHit = compact.includes(pNameNorm);
    const cropOk = !crop || (Array.isArray(p.crops) && p.crops.includes(crop));

    // 指定作物时，未登记用于该作物的药仅在用户直接点名时召回
    if (crop && !cropOk && !directNameHit) return { record: p, score: 0 };

    let score = 0;
    if (directNameHit) score += 10;
    if (pTargetLower && raw.toLowerCase().includes(pTargetLower)) score += 6;

    tokens.forEach(tok => {
      const t = tok.toLowerCase();
      const tn = normalizeName(tok);
      if (pNameNorm === tn) score += 6;
      else if (pNameNorm.includes(tn) || tn.includes(pNameNorm)) score += 4;
      if (pTargetLower === t) score += 5;
      else if (pTargetLower.includes(t)) score += 3;
      if (pNoteLower.includes(t)) score += 2;
      if (pMixLower.includes(t)) score += 1;
    });

    if (score > 0 && crop && cropOk) score += 2;
    return { record: p, score };
  })
    .filter(item => item.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map(item => item.record);

  // 3. BLOCKED 按品名 / 别名 / 禁限用关键词检索
  const askBan = BAN_KEYWORDS.some(kw => raw.includes(kw) || tokens.includes(kw));
  const matchedBlocked = BLOCKED.filter(b => matchBlockedItem(compact, b));
  const blocked = matchedBlocked.length > 0 ? matchedBlocked : (askBan ? BLOCKED.slice() : []);

  return { docs, pesticides, blocked, tokens };
}

module.exports = { tokenize, searchKb, checkPesticide };
