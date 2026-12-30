// 一身的搭配逻辑。纯函数，不依赖 DOM，可以在 Node 里直接测试。

export const CATS = [
  { id: 'top', label: '上装' },
  { id: 'bottom', label: '下装' },
  { id: 'dress', label: '连衣裙' },
  { id: 'outer', label: '外套' },
  { id: 'shoes', label: '鞋' },
  { id: 'accessory', label: '配饰' },
];

export const CAT_LABEL = Object.fromEntries(CATS.map((c) => [c.id, c.label]));

export const WARMTHS = [
  { v: 1, label: '很薄', hint: '盛夏 / 26℃+' },
  { v: 2, label: '薄', hint: '初夏 / 20–28℃' },
  { v: 3, label: '适中', hint: '春秋 / 12–24℃' },
  { v: 4, label: '厚', hint: '深秋初冬 / 4–16℃' },
  { v: 5, label: '很厚', hint: '深冬 / 0℃ 以下' },
];

export const WARMTH_LABEL = Object.fromEntries(WARMTHS.map((w) => [w.v, w.label]));

export const COLORS = ['米色', '白色', '黑色', '灰色', '棕色', '蓝色', '绿色', '红色', '粉色', '黄色', '紫色', '花色', '其他'];

export const SCENES = ['日常', '通勤', '约会', '运动', '面试'];

export const DEFAULT_TEMP = 20;

export function clamp(n, min, max) {
  return Math.min(max, Math.max(min, n));
}

/** 温度 → 需要的「厚度档位」。1 很薄，5 很厚。 */
export function tempPlan(temp) {
  const t = Number(temp);
  if (t >= 30) return { core: 1.1, outer: 0, band: 'hot', tip: '大热天：轻薄透气为主。' };
  if (t >= 26) return { core: 1.5, outer: 0, band: 'warm', tip: '26℃ 上下：短袖或薄长袖就够了。' };
  if (t >= 22) return { core: 2.2, outer: 0, band: 'mild', tip: '22℃ 左右：单穿一件薄的刚刚好。' };
  if (t >= 18) return { core: 2.7, outer: 1.6, band: 'cool', tip: '18–21℃：长袖打底，外面搭一件薄的。' };
  if (t >= 14) return { core: 3.2, outer: 2.6, band: 'cool', tip: '14℃ 上下：长袖 + 外套，早晚和阴影里会凉。' };
  if (t >= 10) return { core: 3.7, outer: 3.1, band: 'chilly', tip: '10–13℃：内搭要保暖，外套也要有一点厚度。' };
  if (t >= 5) return { core: 4.2, outer: 3.7, band: 'cold', tip: '5–9℃：厚内搭 + 厚外套，别只穿一件卫衣。' };
  if (t >= 0) return { core: 4.7, outer: 4.4, band: 'cold', tip: '0–4℃：厚内搭、厚外套，脖子和脚踝要照顾到。' };
  return { core: 5, outer: 5, band: 'freezing', tip: '零下：很厚的内搭 + 防风外套，帽子围巾手套都安排上。' };
}

export function weatherLabel(code) {
  const c = Number(code);
  if (c === 0) return '晴';
  if (c === 1) return '晴间多云';
  if (c === 2) return '多云';
  if (c === 3) return '阴';
  if (c === 45 || c === 48) return '有雾';
  if (c >= 51 && c <= 57) return '毛毛雨';
  if (c >= 61 && c <= 67) return '下雨';
  if (c >= 71 && c <= 77) return '下雪';
  if (c >= 80 && c <= 82) return '阵雨';
  if (c === 85 || c === 86) return '阵雪';
  if (c >= 95 && c <= 99) return '雷阵雨';
  return '';
}

export function describeOutfit(itemList, temp, scene = '') {
  const t = Number(temp);
  const plan = tempPlan(t);
  const hasOuter = itemList.some((i) => i.category === 'outer');
  let s = plan.tip;
  if (plan.outer > 0 && !hasOuter) s += ' 衣橱里还没有合适的外套，先叠穿吧。';
  if (!itemList.some((i) => i.category === 'shoes')) s += ' 还没录鞋，先不配鞋。';
  if (scene) s += `（${scene}）`;
  return s;
}

/**
 * 从一句自然语言里识别：
 *  - 指定单品： "12号" / "#12" / 直接写出名字（"想穿燕麦色毛衣"）
 *  - 排除： "不要裙子" / "不穿外套" / "不要羽绒"
 *    · 只有真正的大类词（上衣、裤子、裙子、外套、鞋、配饰等）才排除整个分类；
 *    · 具体品类/款式词（卫衣、毛衣、T恤、衬衫、长款大衣等）只排除名字包含该词的单品；
 *    · 具体颜色词（米色、白色…）只排除颜色字段精确等于该词的单品；
 *    · 否定句里出现的单品不会再被按名字加进 must；明确编号优先于否定。
 * 返回 id 集合与给用户看的识别备注。
 */
const NEG_WORD_SOURCE = '不要|不穿|不想要|不想穿|别穿|去掉';
const POSITIVE_CUE_RE = /想穿|想要|要穿|换一套|换一件|改穿|改要/;
const NEG_CATEGORY_WORD_SOURCE =
  '连衣裙|上衣|上装|裤子|下装|裙子|外套|大衣|羽绒服|羽绒|鞋子|配饰|围巾|帽子|鞋|裙|裤|帽|包';
const NEG_CATEGORY_BY_WORD = {
  上衣: 'top',
  上装: 'top',
  裤子: 'bottom',
  下装: 'bottom',
  裤: 'bottom',
  裙子: 'dress',
  连衣裙: 'dress',
  裙: 'dress',
  外套: 'outer',
  大衣: 'outer',
  羽绒: 'outer',
  羽绒服: 'outer',
  鞋: 'shoes',
  鞋子: 'shoes',
  配饰: 'accessory',
  围巾: 'accessory',
  帽: 'accessory',
  帽子: 'accessory',
  包: 'accessory',
};

function normalizeNegationTerm(term) {
  return String(term || '')
    .trim()
    .replace(/[的了呀啊呢吧嘛]/g, '')
    .replace(/^(?:搭配|穿|戴|那件|这件|那条|这条|那双|这双|那个|这个|那种|这种|那|这|我的)+/, '')
    .trim();
}

/**
 * 把一个否定片段按并列连接词拆成子项（「T恤和衬衫」→「T恤」「衬衫」）。
 * 尽量少误伤名字里本来就带连接字的单品：
 *  - 句首的「和 / 及 / 跟 / 与」当一个词的一部分（如「和风外套」「及膝裙」）；
 *  - 「高跟鞋 / 低跟鞋 / 粗跟靴」里的「跟」不是连接词。
 */
function splitNegationSubterms(term) {
  const chars = [...String(term || '')];
  const parts = [];
  let current = '';
  const pushCurrent = () => {
    const t = current.trim();
    if (t) parts.push(t);
    current = '';
  };
  for (let i = 0; i < chars.length; i++) {
    const ch = chars[i];
    if (ch === '或' && chars[i + 1] === '者') {
      pushCurrent();
      i++;
      continue;
    }
    const isConnector = '和与及跟、/\\或'.includes(ch);
    if (!isConnector) {
      current += ch;
      continue;
    }
    if (ch === '跟' && '高低粗细平中坡厚薄松紧内外后前尖圆方猫'.includes(chars[i - 1] || '')) {
      current += ch;
      continue;
    }
    if (!current.trim() && ch !== '或' && ch !== '、' && ch !== '/' && ch !== '\\') {
      // 句首的「和 / 与 / 及 / 跟」保留在子项里，避免拆坏「和风外套」「及膝裙」。
      current += ch;
      continue;
    }
    pushCurrent();
  }
  pushCurrent();
  return parts;
}

export function parseRequirement(text, items) {
  const raw = String(text || '').trim();
  const itemList = Array.isArray(items) ? items : [];
  const mustIds = new Set();
  const excludedIds = new Set();
  const bannedCats = new Set();
  const notes = [];

  if (!raw) return { mustIds, excludedIds, bannedCats, notes };

  const numericNotes = [];
  const nameNotes = [];
  const negNotes = [];
  const seenNotes = new Set();
  const negatedItemIds = new Set();
  const colorWords = new Set(COLORS);

  const addNote = (bucket, note) => {
    if (!note || seenNotes.has(note)) return;
    seenNotes.add(note);
    bucket.push(note);
  };

  // 按标点切成小段，哪段有「不要 / 不穿 / 别穿」就处理哪段。
  // 同一句里允许出现多段否定（如「不要裙子不要毛衣」）。
  const clauses = raw.split(/[，,。.；;\n]/);
  const positiveParts = [];
  const negTerms = [];
  for (const clause of clauses) {
    const negRe = new RegExp(NEG_WORD_SOURCE, 'g');
    const negs = [...clause.matchAll(negRe)];
    if (!negs.length) {
      if (clause.trim()) positiveParts.push(clause);
      continue;
    }
    // 否定词前面如果还有正面描述（如「12号不要裙子」），仍然按明确要求处理。
    const before = clause.slice(0, negs[0].index);
    if (before.trim()) positiveParts.push(before);
    for (let i = 0; i < negs.length; i++) {
      const start = negs[i].index + negs[i][0].length;
      const end = i + 1 < negs.length ? negs[i + 1].index : clause.length;
      const term = normalizeNegationTerm(clause.slice(start, end));
      if (!term) continue;
      // 「不要裙子想穿12号」这类没加标点的输入：把「想穿…」之后的正面要求拆出来。
      const cue = term.match(POSITIVE_CUE_RE);
      if (cue && cue.index > 0) {
        const negPart = term.slice(0, cue.index).trim();
        const posPart = term.slice(cue.index).trim();
        if (negPart) negTerms.push(negPart);
        if (posPart) positiveParts.push(posPart);
      } else {
        negTerms.push(term);
      }
    }
  }

  // 1) 明确的编号（12号 / #12）：只认正面描述里的编号为必须单品
  const numRe = /(?:#|＃)\s*(\d+)|(\d+)\s*号/g;
  for (const part of positiveParts) {
    let m;
    while ((m = numRe.exec(part)) !== null) {
      const n = Number(m[1] || m[2]);
      const it = itemList.find((x) => Number(x.code) === n);
      if (it) {
        if (!mustIds.has(it.id)) {
          mustIds.add(it.id);
          addNote(numericNotes, `想穿 No.${n}「${it.name}」`);
        }
      } else {
        addNote(numericNotes, `没有找到 No.${n}`);
      }
    }
  }

  // 2) 先解析否定，记录被否定项，后面按名字匹配 must 时跳过它们。
  // 并列的否定词拆成子项分别处理（T恤和衬衫、毛衣和外套、卫衣或毛衣……）。
  const negSubterms = [];
  for (const term of negTerms) negSubterms.push(...splitNegationSubterms(term));
  for (const term of negSubterms) {
    let working = term;
    let noteTerm = term;
    let hit = false;

    // 2a) 否定句里的编号，按 code 精确排除（如「不要12号」）
    const codeRe = /(?:#|＃)\s*(\d+)|(\d+)\s*号/g;
    const codeMatches = [...working.matchAll(codeRe)];
    if (codeMatches.length) {
      // 编号紧跟在否定词后（「不要12号」）才算被否定；
      // 前面还有别的内容（「不要裙子 12号」）则按明确编号的要求保留。
      const leading = working.slice(0, codeMatches[0].index).trim();
      if (leading) {
        for (const cm of codeMatches) {
          const n = Number(cm[1] || cm[2]);
          const it = itemList.find((x) => Number(x.code) === n);
          if (it) {
            if (!mustIds.has(it.id)) {
              mustIds.add(it.id);
              addNote(numericNotes, `想穿 No.${n}「${it.name}」`);
            }
          } else {
            addNote(numericNotes, `没有找到 No.${n}`);
          }
        }
      } else {
        for (const cm of codeMatches) {
          const n = Number(cm[1] || cm[2]);
          const it = itemList.find((x) => Number(x.code) === n);
          if (it) {
            excludedIds.add(it.id);
            negatedItemIds.add(it.id);
            hit = true;
          }
        }
      }
      working = working.replace(codeRe, '').trim();
      // 编号被当作正面要求时，它不属于否定内容，备注里也不应写成「不要 12号」。
      if (leading) noteTerm = working.replace(/[和与及跟、\/\\\s]+$/g, '').trim();
    }

    if (!working) {
      if (hit) addNote(negNotes, `不要${noteTerm || term}`);
      continue;
    }

    // 2b) 真正的大类词：整段都由大类词组成（可用「和/、」等连接）才屏蔽整个分类
    const categoryRe = new RegExp(NEG_CATEGORY_WORD_SOURCE, 'g');
    const catChunks = working.match(categoryRe) || [];
    const leftover = working
      .replace(categoryRe, '')
      .replace(/或者|或|和|与|及|跟|、|\/|\\|\s/g, '');
    if (catChunks.length && !leftover) {
      for (const chunk of catChunks) {
        const cat = NEG_CATEGORY_BY_WORD[chunk];
        if (cat) bannedCats.add(cat);
      }
      hit = true;
    } else if (colorWords.has(working)) {
      // 2c) 纯颜色词：只按颜色字段精确匹配，不做名称子串匹配
      for (const it of itemList) {
        if (it.color === working) {
          excludedIds.add(it.id);
          negatedItemIds.add(it.id);
          hit = true;
        }
      }
    } else if (catChunks.length && colorWords.has(leftover)) {
      // 2d) 颜色 + 大类（如「黑色连衣裙」）：只排除该分类下颜色精确等于该词的，
      // 不因为带了颜色就把整个分类都屏蔽掉。
      const cats = new Set(catChunks.map((chunk) => NEG_CATEGORY_BY_WORD[chunk]).filter(Boolean));
      for (const it of itemList) {
        if (cats.has(it.category) && it.color === leftover) {
          excludedIds.add(it.id);
          negatedItemIds.add(it.id);
          hit = true;
        }
      }
    } else if (working.length >= 2) {
      // 2e) 具体品类/款式/单品名：只排除 name 包含该词的单品，不升级成整个分类
      const needle = working.toLowerCase();
      for (const it of itemList) {
        const name = String(it.name || '').toLowerCase();
        if (name.includes(needle)) {
          excludedIds.add(it.id);
          negatedItemIds.add(it.id);
          hit = true;
        }
      }
    }
    if (hit) addNote(negNotes, `不要${noteTerm || term}`);
  }

  // 3) 按名字匹配 must：只看正面描述，跳过被否定的单品（明确编号的已经保留）
  const positiveText = positiveParts.join('\n').toLowerCase();
  for (const it of itemList) {
    if (!it.name || it.name.length < 2) continue;
    if (mustIds.has(it.id) || negatedItemIds.has(it.id)) continue;
    if (positiveText.includes(String(it.name).toLowerCase())) {
      mustIds.add(it.id);
      addNote(nameNotes, `想穿「${it.name}」`);
    }
  }

  // 4) 明确编号与否定冲突时按编号保留：excludedIds 与 mustIds 求差
  for (const id of mustIds) excludedIds.delete(id);

  notes.push(...numericNotes, ...nameNotes, ...negNotes);
  return { mustIds, excludedIds, bannedCats, notes };
}

function weighted(list, rng) {
  if (!list.length) return null;
  const poolArr = list.slice(0, 4);
  const weights = poolArr.map((_, i) => poolArr.length - i);
  let r = rng() * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < poolArr.length; i++) {
    r -= weights[i];
    if (r <= 0) return poolArr[i].item;
  }
  return poolArr[0].item;
}

// 版型偏好只从名称/备注里找很轻的关键词线索，作为同温同场合下的小权重；
// 温度仍然优先，也不会根据身高/体型去评判或限制穿什么。
const FIT_KEYWORDS = {
  relaxed: ['宽松', '阔腿', '直筒', '开衫', '卫衣', '工装', '落肩', 'oversize', '休闲', '束脚'],
  tailored: ['修身', '西装', '风衣', '大衣', '高领', '衬衫', '半裙', '收腰', '利落'],
};

function scored(itemsOfCat, target, opts) {
  const { scene, recentItemIds, rng, fit } = opts;
  return itemsOfCat
    .map((item) => {
      let score = 50 - Math.abs((Number(item.warmth) || 3) - target) * 22;
      if (scene && (item.occasions || []).includes(scene)) score += 12;
      if (recentItemIds && recentItemIds.has(item.id)) score -= 16;
      if (fit && FIT_KEYWORDS[fit]) {
        const text = `${item.name || ''} ${item.note || ''}`;
        if (FIT_KEYWORDS[fit].some((word) => text.includes(word))) score += 6;
      }
      score += rng() * 14;
      return { item, score };
    })
    .sort((a, b) => b.score - a.score);
}

// 温标硬约束的容差：内搭/下装/连衣裙可比 core 低 0.8，外套可比 outer 低 0.8。
// 留一点余量，让「4 档厚外套 + 3 档内搭」这类常见组合在 9℃ 仍然可行；
// 同时 2 档的薄针织连衣裙不会混进 9℃ 的方案。
const WARMTH_TOLERANCE = { core: 0.8, outer: 0.8 };

function minWarmthFor(category, plan) {
  if (category === 'outer') return plan.outer - WARMTH_TOLERANCE.outer;
  if (category === 'top' || category === 'bottom' || category === 'dress') {
    return plan.core - WARMTH_TOLERANCE.core;
  }
  return null;
}

function warmthOf(item) {
  return Number(item && item.warmth) || 3;
}

/**
 * 生成一套搭配。
 *
 * 约束优先级（非 must 单品）：
 *  1. 场合硬过滤：只从 occasions 包含 scene 的单品里选。
 *  2. 温标硬过滤：内搭/下装/连衣裙 >= core - 0.8，外套 >= outer - 0.8。
 *  3. 某个品类没有候选时才放宽：先放宽厚薄（保留场合，且只取现有最厚的一档），
 *     没有符合场合的单品时再放宽场合；连衣裙只有在上装+下装都搭不出来时才放宽厚薄。
 * 用户明确指定的 must 单品始终保留，并在 requestNotes 中提示它与场合/温标不符。
 * 发生的放宽会写进 explanation，同时在 relaxNotes / relaxed 中返回。
 *
 * @param {object[]} items
 * @param {{temp?:number, scene?:string, requirement?:string,
 *          excludeSignatures?:string[], recentItemIds?:Iterable<string>,
 *          fit?:'relaxed'|'regular'|'tailored', rng?:() => number}} options
 */
export function recommend(items, options = {}) {
  const temp = Number.isFinite(Number(options.temp)) ? Number(options.temp) : DEFAULT_TEMP;
  const scene = options.scene || '';
  const requirement = options.requirement || '';
  const excludeSignatures = new Set(options.excludeSignatures || []);
  const recentItemIds = new Set(options.recentItemIds || []);
  const fit = options.fit === 'relaxed' || options.fit === 'tailored' ? options.fit : '';
  const rng = options.rng || Math.random;

  if (!Array.isArray(items) || items.length === 0) {
    return { ok: false, reason: 'empty', message: '衣橱还是空的，先添加几件常穿的衣服吧。' };
  }

  const parsed = parseRequirement(requirement, items);
  // 明确指定的 must 单品始终保留，不因否定词命中它的分类而被筛掉。
  const usable = items.filter(
    (it) =>
      parsed.mustIds.has(it.id) ||
      (!parsed.excludedIds.has(it.id) && !parsed.bannedCats.has(it.category))
  );
  if (!usable.length) {
    return { ok: false, reason: 'empty', message: '按你的要求筛完没有衣服了，换个说法试试。' };
  }

  const byCat = {};
  for (const c of CATS) byCat[c.id] = [];
  for (const it of usable) (byCat[it.category] || (byCat[it.category] = [])).push(it);

  const mustItems = usable.filter((it) => parsed.mustIds.has(it.id));
  const mustByCat = {};
  for (const it of mustItems) (mustByCat[it.category] || (mustByCat[it.category] = [])).push(it);

  const mustDress = mustByCat.dress && mustByCat.dress.length > 0;
  const mustTop = mustByCat.top && mustByCat.top.length > 0;
  const mustBottom = mustByCat.bottom && mustByCat.bottom.length > 0;

  const plan = tempPlan(temp);

  // 为每个品类建立候选池，并记录是否放宽了场合 / 厚薄。
  const buildPool = (category, { relaxWarmth = true } = {}) => {
    const list = byCat[category] || [];
    const meta = { sceneRelaxed: false, warmthRelaxed: false, warmthShort: false };
    if (!list.length) return { pool: [], meta };

    let base = list;
    if (scene) {
      const inScene = list.filter((it) => (it.occasions || []).includes(scene));
      if (inScene.length) base = inScene;
      else meta.sceneRelaxed = true;
    }

    const min = minWarmthFor(category, plan);
    if (min === null) return { pool: base, meta };
    const warm = base.filter((it) => warmthOf(it) >= min);
    if (warm.length) return { pool: warm, meta };

    meta.warmthShort = true;
    if (!relaxWarmth) return { pool: [], meta };
    meta.warmthRelaxed = true;
    // 放宽时只保留现有最厚的一档，避免「放宽」变成随便拿一件薄的。
    const maxWarmth = Math.max(...base.map(warmthOf));
    return { pool: base.filter((it) => warmthOf(it) >= maxWarmth), meta };
  };

  const topPool = buildPool('top');
  const bottomPool = buildPool('bottom');
  let dressPool = buildPool('dress', { relaxWarmth: false });
  const outerPool = buildPool('outer');
  const shoesPool = buildPool('shoes');
  const accessoryPool = buildPool('accessory');

  const canTopBottom = topPool.pool.length > 0 && bottomPool.pool.length > 0;
  // 连衣裙是整套替代方案：有上装+下装时，9℃ 不会退而求其次选薄连衣裙；
  // 只有上装/下装搭不出来时，才放宽连衣裙的厚薄限制。
  if (!canTopBottom && dressPool.meta.warmthShort && (byCat.dress || []).length) {
    dressPool = buildPool('dress', { relaxWarmth: true });
  }
  const canDress = mustDress || dressPool.pool.length > 0;

  if (!mustTop && !mustBottom && !canDress && !canTopBottom) {
    return { ok: false, reason: 'missing', missing: ['top', 'bottom'], message: '还差上装和下装（或者一条连衣裙），去衣橱加两件吧。' };
  }
  if ((mustTop || mustBottom) && !canTopBottom) {
    const missing = [];
    if ((byCat.top || []).length === 0) missing.push('top');
    if ((byCat.bottom || []).length === 0) missing.push('bottom');
    return { ok: false, reason: 'missing', missing, message: '想穿的那件需要配齐上装和下装，衣橱里还缺一件。' };
  }
  if (mustDress && !canDress) {
    return { ok: false, reason: 'missing', missing: ['dress'], message: '没有找到那条裙子。' };
  }
  if (!canDress && !canTopBottom) {
    return { ok: false, reason: 'missing', missing: ['top', 'bottom'], message: '还差上装和下装（或者一条连衣裙）。' };
  }

  const useDressByDefault = mustDress || (!mustTop && !mustBottom && rng() < 0.22);

  let best = null;
  for (let attempt = 0; attempt < 36; attempt++) {
    const ids = [];
    let warmthError = 0;
    let useDress = useDressByDefault && canDress;
    const flags = { scene: new Set(), warmth: new Set() };
    const track = (cat, meta) => {
      if (meta.sceneRelaxed) flags.scene.add(cat);
      if (meta.warmthRelaxed) flags.warmth.add(cat);
    };

    if (mustTop || mustBottom) useDress = false;
    if (!canDress) useDress = false;
    if (!canTopBottom && canDress) useDress = true;

    if (useDress) {
      const d = mustDress
        ? mustByCat.dress[0]
        : weighted(scored(dressPool.pool, plan.core, { scene, recentItemIds, rng, fit }), rng);
      if (!d) continue;
      ids.push(d.id);
      warmthError += Math.abs(warmthOf(d) - plan.core);
      if (!mustDress) track('dress', dressPool.meta);
    } else {
      if (!canTopBottom) continue;
      const t = mustTop
        ? mustByCat.top[0]
        : weighted(scored(topPool.pool, plan.core, { scene, recentItemIds, rng, fit }), rng);
      const b = mustBottom
        ? mustByCat.bottom[0]
        : weighted(scored(bottomPool.pool, plan.core, { scene, recentItemIds, rng, fit }), rng);
      if (!t || !b) continue;
      ids.push(t.id, b.id);
      warmthError += Math.abs(warmthOf(t) - plan.core) + Math.abs(warmthOf(b) - plan.core);
      if (!mustTop) track('top', topPool.meta);
      if (!mustBottom) track('bottom', bottomPool.meta);
    }

    // 外套
    const mustOuter = mustByCat.outer && mustByCat.outer.length ? mustByCat.outer[0] : null;
    const wantOuter = plan.outer > 0 || !!mustOuter;
    if (wantOuter) {
      if (mustOuter) {
        ids.push(mustOuter.id);
        warmthError += Math.abs(warmthOf(mustOuter) - plan.outer);
      } else if (outerPool.pool.length) {
        const o = weighted(scored(outerPool.pool, plan.outer, { scene, recentItemIds, rng, fit }), rng);
        if (o) {
          ids.push(o.id);
          warmthError += Math.abs(warmthOf(o) - plan.outer) * 0.6;
          track('outer', outerPool.meta);
        }
      }
    }

    // 鞋（没有也不阻塞）
    if (shoesPool.pool.length) {
      const mustShoes = mustByCat.shoes && mustByCat.shoes.length ? mustByCat.shoes[0] : null;
      const sh = mustShoes || weighted(scored(shoesPool.pool, Math.max(1, plan.core - 0.6), { scene, recentItemIds, rng, fit }), rng);
      if (sh) {
        ids.push(sh.id);
        if (!mustShoes) track('shoes', shoesPool.meta);
      }
    }

    // 配饰（最多一件，有就顺手加）
    if (accessoryPool.pool.length) {
      const mustAcc = mustByCat.accessory && mustByCat.accessory.length ? mustByCat.accessory[0] : null;
      const acc = mustAcc || (rng() < 0.6 ? weighted(scored(accessoryPool.pool, 1, { scene, recentItemIds, rng, fit }), rng) : null);
      if (acc) {
        ids.push(acc.id);
        if (!mustAcc) track('accessory', accessoryPool.meta);
      }
    }

    // 用户明确指定的单品一律保留，包括与连衣裙/其它 must 冲突的情况。
    for (const it of mustItems) {
      if (!ids.includes(it.id)) ids.push(it.id);
    }

    const uniqueIds = [...new Set(ids)];
    const sig = outfitSignature(uniqueIds);
    if (excludeSignatures.has(sig)) continue;

    // 总分 = 越不冷越好；同温档随机微调
    const total = -warmthError * 10 + rng() * 3;
    if (!best || total > best.total) best = { ids: uniqueIds, total, sig, flags };
  }

  if (!best) {
    return { ok: false, reason: 'no-fit', message: '这次没搭出来，可能衣服不够多，试试加点单品或改一下要求。' };
  }

  const itemList = best.ids.map((id) => items.find((it) => it.id === id)).filter(Boolean);

  // 放宽说明只在真正用到放宽后的单品时出现。
  const sceneRelaxedCats = [...best.flags.scene];
  const warmthRelaxedCats = [...best.flags.warmth];
  const relaxNotes = [];
  if (sceneRelaxedCats.length) {
    const labels = sceneRelaxedCats.map((c) => CAT_LABEL[c] || c).join('、');
    relaxNotes.push(`已放宽场合限制：${labels}里没有符合「${scene}」场合的单品，临时从其它场合补选。`);
  }
  if (warmthRelaxedCats.length) {
    const labels = warmthRelaxedCats.map((c) => CAT_LABEL[c] || c).join('、');
    relaxNotes.push(`已放宽厚薄限制：${labels}没有达到 ${temp}℃ 的保暖要求，已从现有单品里选最厚的。`);
  }

  // 用户指定单品与场合/温标不符时，保留它并说明原因。
  const mustOverrideNotes = [];
  for (const it of mustItems) {
    const reasons = [];
    if (scene && !(it.occasions || []).includes(scene)) reasons.push(`不符合「${scene}」场合`);
    const min = minWarmthFor(it.category, plan);
    if (min !== null && warmthOf(it) < min) reasons.push(`${temp}℃ 下偏薄`);
    if (reasons.length) {
      mustOverrideNotes.push(`已按你的要求保留「${it.name}」：${reasons.join('，')}。`);
    }
  }

  const explanation = [describeOutfit(itemList, temp, scene), ...relaxNotes].filter(Boolean).join(' ');
  return {
    ok: true,
    itemIds: best.ids,
    signature: best.sig,
    temp,
    scene,
    explanation,
    requestNotes: [...parsed.notes, ...mustOverrideNotes],
    relaxNotes,
    // relaxed 只表示「这次有没有放宽」；具体放宽了哪些品类看 relaxedCategories / relaxNotes。
    relaxed: sceneRelaxedCats.length > 0 || warmthRelaxedCats.length > 0,
    relaxedCategories: { scene: sceneRelaxedCats, warmth: warmthRelaxedCats },
  };
}

export function outfitSignature(itemIds) {
  return [...itemIds].sort().join('|');
}

/** 今日生活小签。为后续的「生活说明书」占个位。 */
export const LIFE_TIPS = [
  {
    tag: '吃',
    title: '蛋白质一天吃多少？',
    body: '健康成年人大约按体重 0.8–1.0 g/kg/天，60 kg 约 48–60 g；常运动可到 1.2–1.6 g/kg。孕产、肾病等特殊情况听医生的。',
    source: '参考：中国居民膳食营养素参考摄入量',
  },
  {
    tag: '睡',
    title: '今晚空调开几度？',
    body: '夏天 26℃ 左右，冬天取暖 20–22℃，湿度 40%–60% 会舒服很多。别只按季节选被子，要看房间温度。',
    source: '参考：公共场所节能倡议与常见舒适建议',
  },
  {
    tag: '吃',
    title: '一个鸡蛋有多少蛋白质？',
    body: '1 个鸡蛋约 6 g；100 g 鸡胸肉约 20–24 g；250 ml 牛奶约 8 g；100 g 北豆腐约 12 g。',
    source: '参考：中国食物成分表',
  },
  {
    tag: '穿',
    title: '保暖不是越厚越好',
    body: '贴身层排汗、中间层锁温、外层挡风。三件薄衣服叠起来，常常比一件厚衣服更暖。',
    source: '参考：分层穿衣法',
  },
  {
    tag: '住',
    title: '冰箱冷藏开多少度？',
    body: '冷藏 0–4℃，冷冻 −18℃ 以下。剩菜尽量 2 小时内放进冰箱，再吃时一定要热透。',
    source: '参考：GB 31621 食品经营过程卫生规范与常见家庭储存建议',
  },
  {
    tag: '睡',
    title: '床单多久洗一次？',
    body: '枕套约一周一次，床单被套 1–2 周一次。容易出汗、有宠物或换季时，可以更勤一点。',
    source: '参考：常见家庭卫生建议',
  },
  {
    tag: '睡',
    title: '被子按室温换，不按季节换',
    body: '室温 26℃ 以上：夏凉被；22–26℃：薄被；18–22℃：春秋被；18℃ 以下：冬被或加厚被。有暖气就看室温。',
    source: '参考：常见纺织品使用建议',
  },
  {
    tag: '吃',
    title: '一天的水怎么喝够？',
    body: '一般成年人每天喝水约 1500–1700 ml（中国居民膳食指南 2022），出汗多、天热要再加。别等口渴再喝。',
    source: '参考：中国居民膳食指南（2022）',
  },
];

export function tipForDay(offset = 0) {
  const now = new Date();
  const start = new Date(now.getFullYear(), 0, 0);
  const day = Math.floor((now - start) / 86400000);
  const n = LIFE_TIPS.length;
  return LIFE_TIPS[(((day + offset) % n) + n) % n];
}
