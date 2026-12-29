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
 * 返回 id 集合与给用户看的识别备注。
 */
export function parseRequirement(text, items) {
  const raw = String(text || '').trim();
  const mustIds = new Set();
  const excludedIds = new Set();
  const bannedCats = new Set();
  const notes = [];

  if (!raw) return { mustIds, excludedIds, bannedCats, notes };

  // 12号 / #12
  const numRe = /(?:#|＃)?\s*(\d+)\s*号|\s*#(\d+)/g;
  let m;
  while ((m = numRe.exec(raw)) !== null) {
    const n = Number(m[1] || m[2]);
    const it = items.find((x) => Number(x.code) === n);
    if (it) {
      mustIds.add(it.id);
      notes.push(`想穿 No.${n}「${it.name}」`);
    } else {
      notes.push(`没有找到 No.${n}`);
    }
  }

  // 直接写名字（至少两个字，避免误伤）
  for (const it of items) {
    if (it.name && it.name.length >= 2 && raw.includes(it.name)) {
      if (!mustIds.has(it.id)) {
        mustIds.add(it.id);
        notes.push(`想穿「${it.name}」`);
      }
    }
  }

  // 否定句。按标点切成小段，哪段有「不要 / 不穿 / 别穿」就处理哪段
  const clauses = raw.split(/[，,。.；;\n]/);
  for (const clause of clauses) {
    const neg = clause.match(/不要|不穿|不想穿|别穿|去掉/);
    if (!neg) continue;
    const term = clause.slice(neg.index + neg[0].length).replace(/[的了呀啊]/g, '').trim();
    if (!term) continue;
    let hit = false;
    if (/裙/.test(term)) { bannedCats.add('dress'); hit = true; }
    if (/外套|大衣|羽绒/.test(term)) { bannedCats.add('outer'); hit = true; }
    if (/鞋/.test(term)) { bannedCats.add('shoes'); hit = true; }
    if (/配饰|围巾|帽|包/.test(term)) { bannedCats.add('accessory'); hit = true; }
    if (/上衣|上装|T恤|t恤|衬衫|毛衣|卫衣/.test(term)) { bannedCats.add('top'); hit = true; }
    if (/裤子|下装|裤/.test(term)) { bannedCats.add('bottom'); hit = true; }
    // 具体名字/颜色
    for (const it of items) {
      if (term.length >= 2 && (it.name.includes(term) || (it.color && term.includes(it.color)))) {
        excludedIds.add(it.id);
        hit = true;
      }
    }
    if (hit) notes.push(`不要${term}`);
  }

  // 说了「不要裙子」也可能只是提到「裙子」做排除，不加额外规则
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

/**
 * 生成一套搭配。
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
  const usable = items.filter((it) => !parsed.excludedIds.has(it.id) && !parsed.bannedCats.has(it.category));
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

  const canDress = (byCat.dress || []).length > 0;
  const canTopBottom = (byCat.top || []).length > 0 && (byCat.bottom || []).length > 0;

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

  const plan = tempPlan(temp);
  const useDressByDefault = mustDress || (!mustTop && !mustBottom && rng() < 0.22);

  let best = null;
  const tried = [];
  for (let attempt = 0; attempt < 36; attempt++) {
    const ids = [];
    let useful = false;
    let warmthError = 0;
    let useDress = useDressByDefault && canDress;

    if (mustTop || mustBottom) useDress = false;
    if (!canDress) useDress = false;
    if (!canTopBottom && canDress) useDress = true;

    if (useDress) {
      const d = mustDress
        ? mustByCat.dress[0]
        : weighted(scored(byCat.dress, plan.core, { scene, recentItemIds, rng, fit }), rng);
      if (!d) continue;
      ids.push(d.id);
      warmthError += Math.abs((Number(d.warmth) || 3) - plan.core);
    } else {
      if (!canTopBottom) continue;
      const t = mustTop
        ? mustByCat.top[0]
        : weighted(scored(byCat.top, plan.core, { scene, recentItemIds, rng, fit }), rng);
      const b = mustBottom
        ? mustByCat.bottom[0]
        : weighted(scored(byCat.bottom, plan.core, { scene, recentItemIds, rng, fit }), rng);
      if (!t || !b) continue;
      ids.push(t.id, b.id);
      warmthError += Math.abs((Number(t.warmth) || 3) - plan.core) + Math.abs((Number(b.warmth) || 3) - plan.core);
    }

    // 外套
    const mustOuter = mustByCat.outer && mustByCat.outer.length ? mustByCat.outer[0] : null;
    const wantOuter = plan.outer > 0 || !!mustOuter;
    if (wantOuter) {
      if (mustOuter) {
        ids.push(mustOuter.id);
        warmthError += Math.abs((Number(mustOuter.warmth) || 3) - plan.outer);
      } else if ((byCat.outer || []).length) {
        const o = weighted(scored(byCat.outer, plan.outer, { scene, recentItemIds, rng, fit }), rng);
        if (o) {
          ids.push(o.id);
          warmthError += Math.abs((Number(o.warmth) || 3) - plan.outer) * 0.6;
        }
      }
    } else if (mustOuter) {
      ids.push(mustOuter.id);
    }

    // 鞋（没有也不阻塞）
    if ((byCat.shoes || []).length) {
      const mustShoes = mustByCat.shoes && mustByCat.shoes.length ? mustByCat.shoes[0] : null;
      const sh = mustShoes || weighted(scored(byCat.shoes, Math.max(1, plan.core - 0.6), { scene, recentItemIds, rng, fit }), rng);
      if (sh) ids.push(sh.id);
    }

    // 配饰（最多一件，有就顺手加）
    if ((byCat.accessory || []).length) {
      const mustAcc = mustByCat.accessory && mustByCat.accessory.length ? mustByCat.accessory[0] : null;
      const acc = mustAcc || (rng() < 0.6 ? weighted(scored(byCat.accessory, 1, { scene, recentItemIds, rng, fit }), rng) : null);
      if (acc) ids.push(acc.id);
    }

    // 其它被指定、但上面没照顾到的类别（比如想穿某条下装配连衣裙的情况就跳过）
    for (const it of mustItems) {
      if (!ids.includes(it.id) && it.category !== 'top' && it.category !== 'bottom' && it.category !== 'dress') ids.push(it.id);
    }

    const uniqueIds = [...new Set(ids)];
    const sig = outfitSignature(uniqueIds);
    if (excludeSignatures.has(sig)) continue;
    tried.push(sig);

    // 总分 = 越不冷越好；同温档随机微调
    const total = -warmthError * 10 + rng() * 3;
    if (!best || total > best.total) best = { ids: uniqueIds, total, sig };
  }

  if (!best) {
    return { ok: false, reason: 'no-fit', message: '这次没搭出来，可能衣服不够多，试试加点单品或改一下要求。' };
  }

  const itemList = best.ids.map((id) => items.find((it) => it.id === id)).filter(Boolean);
  return {
    ok: true,
    itemIds: best.ids,
    signature: best.sig,
    temp,
    scene,
    explanation: describeOutfit(itemList, temp, scene),
    requestNotes: parsed.notes,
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
