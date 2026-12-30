import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CATS,
  tempPlan,
  weatherLabel,
  parseRequirement,
  recommend,
  outfitSignature,
} from '../js/logic.js';
import { makeSampleItems } from '../js/sample.js';

function seeded(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const wardrobe = [
  { id: 't1', code: 1, name: '白色棉T', category: 'top', color: '白色', warmth: 1, occasions: ['日常', '运动'] },
  { id: 't2', code: 2, name: '雾蓝衬衫', category: 'top', color: '蓝色', warmth: 2, occasions: ['通勤', '面试'] },
  { id: 't3', code: 12, name: '燕麦色圆领毛衣', category: 'top', color: '米色', warmth: 3, occasions: ['日常', '通勤', '约会'] },
  { id: 'b1', code: 3, name: '浅灰卫裤', category: 'bottom', color: '灰色', warmth: 3, occasions: ['日常', '运动'] },
  { id: 'b2', code: 4, name: '黑色阔腿裤', category: 'bottom', color: '黑色', warmth: 3, occasions: ['通勤', '面试'] },
  { id: 'b3', code: 5, name: '蓝色牛仔裤', category: 'bottom', color: '蓝色', warmth: 2, occasions: ['日常', '约会'] },
  { id: 'd1', code: 6, name: '黑色连衣裙', category: 'dress', color: '黑色', warmth: 2, occasions: ['约会'] },
  { id: 'o1', code: 7, name: '卡其色风衣', category: 'outer', color: '棕色', warmth: 3, occasions: ['通勤', '约会'] },
  { id: 'o2', code: 8, name: '米白羽绒服', category: 'outer', color: '米色', warmth: 5, occasions: ['日常', '通勤'] },
  { id: 'o3', code: 9, name: '深蓝牛仔外套', category: 'outer', color: '蓝色', warmth: 3, occasions: ['日常'] },
  { id: 's1', code: 10, name: '白色小白鞋', category: 'shoes', color: '白色', warmth: 2, occasions: ['日常', '通勤'] },
  { id: 's2', code: 11, name: '黑色短靴', category: 'shoes', color: '黑色', warmth: 4, occasions: ['约会', '通勤'] },
  { id: 'a1', code: 13, name: '灰色围巾', category: 'accessory', color: '灰色', warmth: 4, occasions: ['日常', '通勤'] },
];

test('温度分档是连续的，不会漏档', () => {
  assert.equal(tempPlan(30).band, 'hot');
  assert.equal(tempPlan(26).band, 'warm');
  assert.equal(tempPlan(22).band, 'mild');
  assert.equal(tempPlan(18).band, 'cool');
  assert.equal(tempPlan(14).band, 'cool');
  assert.equal(tempPlan(10).band, 'chilly');
  assert.equal(tempPlan(5).band, 'cold');
  assert.equal(tempPlan(0).band, 'cold');
  assert.equal(tempPlan(-5).band, 'freezing');
});

test('天气代码能翻译成中文', () => {
  assert.equal(weatherLabel(0), '晴');
  assert.equal(weatherLabel(61), '下雨');
  assert.equal(weatherLabel(95), '雷阵雨');
  assert.equal(weatherLabel(999), '');
});

test('14℃ 会从衣橱里搭出有外套的完整一套', () => {
  const r = recommend(wardrobe, { temp: 14, scene: '日常', rng: seeded(42) });
  assert.equal(r.ok, true);
  assert.ok(r.itemIds.length >= 3);
  const picked = r.itemIds.map((id) => wardrobe.find((x) => x.id === id));
  assert.ok(picked.some((x) => x.category === 'outer'), '应该带外套');
  assert.ok(picked.some((x) => x.category === 'shoes'), '应该带鞋');
  assert.ok(picked.some((x) => x.category === 'top'));
  assert.ok(picked.some((x) => x.category === 'bottom'));
  assert.ok(r.explanation.length > 0);
});

test('30℃ 不会硬加外套', () => {
  const r = recommend(wardrobe, { temp: 30, scene: '日常', rng: seeded(7) });
  assert.equal(r.ok, true);
  const picked = r.itemIds.map((id) => wardrobe.find((x) => x.id === id));
  assert.ok(!picked.some((x) => x.category === 'outer'));
});

test('「想穿 12 号」会强制选那件毛衣', () => {
  const r = recommend(wardrobe, { temp: 14, requirement: '想穿12号', rng: seeded(3) });
  assert.equal(r.ok, true);
  assert.ok(r.itemIds.includes('t3'), 't3 就是 No.12 燕麦色圆领毛衣');
  assert.ok(r.requestNotes.some((n) => n.includes('12')));
});

test('「不要裙子」会排除连衣裙', () => {
  const r = recommend(wardrobe, { temp: 22, requirement: '不要裙子', rng: seeded(5) });
  assert.equal(r.ok, true);
  const picked = r.itemIds.map((id) => wardrobe.find((x) => x.id === id));
  assert.ok(!picked.some((x) => x.category === 'dress'));
});

test('「不要外套」会真的不选外套', () => {
  const r = recommend(wardrobe, { temp: 14, requirement: '不要外套', rng: seeded(9) });
  assert.equal(r.ok, true);
  const picked = r.itemIds.map((id) => wardrobe.find((x) => x.id === id));
  assert.ok(!picked.some((x) => x.category === 'outer'));
});

test('缺下装时给出缺什么，而不是瞎搭', () => {
  const onlyTops = wardrobe.filter((x) => x.category === 'top');
  const r = recommend(onlyTops, { temp: 20 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'missing');
  assert.ok(r.missing.includes('bottom'));
});

test('空衣橱有友好提示', () => {
  const r = recommend([], { temp: 20 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'empty');
});

test('只有连衣裙也能搭成一套', () => {
  const onlyDress = wardrobe.filter((x) => ['dress', 'shoes', 'outer'].includes(x.category));
  const r = recommend(onlyDress, { temp: 22, rng: seeded(11) });
  assert.equal(r.ok, true);
  assert.ok(r.itemIds.includes('d1'));
});

test('「换一套」能给出不同的搭配', () => {
  const first = recommend(wardrobe, { temp: 14, scene: '日常', rng: seeded(42) });
  const second = recommend(wardrobe, {
    temp: 14,
    scene: '日常',
    excludeSignatures: [first.signature],
    rng: seeded(43),
  });
  assert.equal(second.ok, true);
  assert.notEqual(outfitSignature(second.itemIds), first.signature);
});

test('版型偏好只调整同温同场合下的小权重：宽松选卫衣、利落选修身衬衫', () => {
  const fitWardrobe = [
    { id: 't-loose', code: 1, name: '灰色宽松卫衣', category: 'top', color: '灰色', warmth: 3, occasions: ['日常'] },
    { id: 't-fitted', code: 2, name: '白色修身衬衫', category: 'top', color: '白色', warmth: 3, occasions: ['日常'] },
    { id: 'b1', code: 3, name: '黑色直筒裤', category: 'bottom', color: '黑色', warmth: 3, occasions: ['日常'] },
    { id: 's1', code: 4, name: '白色小白鞋', category: 'shoes', color: '白色', warmth: 2, occasions: ['日常'] },
  ];
  const rng = () => 0.5;
  const relaxed = recommend(fitWardrobe, { temp: 18, scene: '日常', fit: 'relaxed', rng });
  const tailored = recommend(fitWardrobe, { temp: 18, scene: '日常', fit: 'tailored', rng });
  assert.equal(relaxed.ok, true);
  assert.equal(tailored.ok, true);
  assert.ok(relaxed.itemIds.includes('t-loose'), '宽松偏好应优先带「宽松」的上装');
  assert.ok(tailored.itemIds.includes('t-fitted'), '利落偏好应优先带「修身」的上装');
});

test('parseRequirement 能识别名字和排除词', () => {
  const parsed = parseRequirement('想穿燕麦色圆领毛衣，不要裙子', wardrobe);
  assert.ok(parsed.mustIds.has('t3'));
  assert.ok(parsed.bannedCats.has('dress'));
  assert.ok(parsed.notes.length >= 2);
});

test('每个 CATS 分类 id 都不重复', () => {
  const ids = CATS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
});

function pickedOf(items, r) {
  return r.itemIds.map((id) => items.find((x) => x.id === id)).filter(Boolean);
}

test('9℃ + 面试：示例衣橱不会给出卫衣/工装裤/运动鞋/薄连衣裙，且说明放宽', () => {
  const sample = makeSampleItems('logic');
  const r = recommend(sample, { temp: 9, scene: '面试', rng: seeded(21) });
  assert.equal(r.ok, true);
  const picked = pickedOf(sample, r);
  const names = picked.map((x) => x.name);
  for (const banned of ['灰色连帽卫衣', '卡其色工装裤', '白色小白鞋', '黑色针织连衣裙']) {
    assert.ok(!names.includes(banned), `9℃ + 面试不应默认选「${banned}」，实际：${names.join('、')}`);
  }
  // 场合是硬过滤：非 must 的单品都应属于面试；若确实没有面试单品才会放宽并提示。
  const sceneMismatch = picked.filter((x) => !(x.occasions || []).includes('面试'));
  if (sceneMismatch.length) {
    assert.ok(r.relaxedCategories.scene.length > 0);
    assert.ok(r.relaxNotes.some((n) => n.includes('已放宽场合限制')));
    assert.ok(r.explanation.includes('已放宽场合限制'));
  } else {
    assert.equal(r.relaxedCategories.scene.length, 0);
  }
  // 示例衣橱没有 4 档以上的内搭/下装，9℃ 必然放宽厚薄；提示必须可见。
  assert.equal(r.relaxed, true);
  assert.ok(r.relaxedCategories.warmth.length > 0);
  assert.ok(r.explanation.includes('已放宽厚薄限制'), '放宽厚薄时应写进 explanation');
  assert.ok(r.relaxNotes.some((n) => n.includes('已放宽厚薄限制')));
  assert.ok(picked.some((x) => x.category === 'outer'), '9℃ 应带外套');
  assert.ok(picked.some((x) => x.category === 'top'));
  assert.ok(picked.some((x) => x.category === 'bottom'));
});

test('衣橱里只有不符合场合的单品时仍能出结果，并明确标记放宽场合', () => {
  const dailyOnly = wardrobe.filter((x) => (x.occasions || []).includes('日常'));
  const r = recommend(dailyOnly, { temp: 20, scene: '面试', rng: seeded(13) });
  assert.equal(r.ok, true);
  assert.ok(r.itemIds.length >= 2);
  assert.equal(r.relaxed, true);
  assert.ok(r.relaxedCategories.scene.length > 0);
  assert.ok(r.relaxNotes.some((n) => n.includes('已放宽场合限制')));
  assert.ok(r.explanation.includes('已放宽场合限制'));
});

test('9℃ 默认不把薄连衣裙作为连衣裙方案，厚连衣裙则可行', () => {
  const make = () => [
    { id: 'thin-dress', code: 30, name: '薄针织连衣裙', category: 'dress', color: '黑色', warmth: 2, occasions: ['约会'] },
    { id: 'thick-dress', code: 31, name: '厚毛呢连衣裙', category: 'dress', color: '黑色', warmth: 4, occasions: ['约会'] },
    { id: 'thick-top', code: 32, name: '厚毛衣', category: 'top', color: '米色', warmth: 4, occasions: ['约会'] },
    { id: 'thick-bottom', code: 33, name: '厚直筒裤', category: 'bottom', color: '黑色', warmth: 4, occasions: ['约会'] },
    { id: 'shoe', code: 34, name: '黑色短靴', category: 'shoes', color: '黑色', warmth: 4, occasions: ['约会'] },
  ];

  // 有上装+下装、但连衣裙只有薄款时，rng 恒为 0（优先走连衣裙分支）也不能选薄连衣裙。
  const withAlternatives = make().filter((x) => x.id !== 'thick-dress');
  const r1 = recommend(withAlternatives, { temp: 9, scene: '约会', rng: () => 0 });
  assert.equal(r1.ok, true);
  assert.ok(!r1.itemIds.includes('thin-dress'), '9℃ 默认不应选薄连衣裙');
  const picked1 = pickedOf(withAlternatives, r1);
  assert.ok(picked1.some((x) => x.category === 'top') && picked1.some((x) => x.category === 'bottom'));

  // 连衣裙里有厚款时，厚连衣裙满足温标，应能作为方案（薄款仍不入选）。
  const onlyDress = make().filter((x) => ['dress', 'shoes'].includes(x.category));
  const r2 = recommend(onlyDress, { temp: 9, scene: '约会', rng: () => 0 });
  assert.equal(r2.ok, true);
  assert.ok(r2.itemIds.includes('thick-dress'), '9℃ 应可选厚连衣裙');
  assert.ok(!r2.itemIds.includes('thin-dress'));
  assert.equal(r2.relaxed, false);
});

test('9℃ 只有薄连衣裙且没有上装下装时，才放宽厚薄并提示', () => {
  const onlyThin = [
    { id: 'thin-dress', code: 30, name: '薄针织连衣裙', category: 'dress', color: '黑色', warmth: 2, occasions: ['约会'] },
    { id: 'shoe', code: 34, name: '黑色短靴', category: 'shoes', color: '黑色', warmth: 4, occasions: ['约会'] },
  ];
  const r = recommend(onlyThin, { temp: 9, scene: '约会', rng: () => 0 });
  assert.equal(r.ok, true);
  assert.ok(r.itemIds.includes('thin-dress'), '没有其它方案时才保留薄连衣裙');
  assert.equal(r.relaxed, true);
  assert.ok(r.relaxedCategories.warmth.includes('dress'));
  assert.ok(r.relaxNotes.some((n) => n.includes('已放宽厚薄限制')));
  assert.ok(r.explanation.includes('已放宽厚薄限制'));
});

test('9℃ 有厚内搭/下装时不会选薄款，也不标记放宽厚薄', () => {
  const mini = [
    { id: 'thin-top', code: 1, name: '薄衬衫', category: 'top', color: '白色', warmth: 2, occasions: ['日常'] },
    { id: 'thick-top', code: 2, name: '厚毛衣', category: 'top', color: '米色', warmth: 4, occasions: ['日常'] },
    { id: 'thin-bottom', code: 3, name: '薄直筒裤', category: 'bottom', color: '黑色', warmth: 2, occasions: ['日常'] },
    { id: 'thick-bottom', code: 4, name: '厚直筒裤', category: 'bottom', color: '黑色', warmth: 4, occasions: ['日常'] },
    { id: 'shoe', code: 5, name: '白色小白鞋', category: 'shoes', color: '白色', warmth: 3, occasions: ['日常'] },
  ];
  const r = recommend(mini, { temp: 9, scene: '日常', rng: () => 0.5 });
  assert.equal(r.ok, true);
  assert.ok(r.itemIds.includes('thick-top'), '应选达到温标的厚内搭');
  assert.ok(r.itemIds.includes('thick-bottom'), '应选达到温标的下装');
  assert.ok(!r.itemIds.includes('thin-top'));
  assert.ok(!r.itemIds.includes('thin-bottom'));
  assert.equal(r.relaxed, false);
  assert.equal(r.relaxNotes.some((n) => n.includes('已放宽厚薄限制')), false);
});

test('显式指定薄单品时 must 仍保留，并提示场合/厚薄不符', () => {
  const sample = makeSampleItems('must');
  const tee = sample.find((x) => x.name === '白色棉质T恤');
  const r = recommend(sample, {
    temp: 9,
    scene: '面试',
    requirement: '想穿白色棉质T恤',
    rng: seeded(17),
  });
  assert.equal(r.ok, true);
  assert.ok(r.itemIds.includes(tee.id), '显式指定时薄 T 恤也必须保留');
  const notes = [...r.requestNotes, ...(r.relaxNotes || [])].join(' ');
  assert.ok(notes.includes('已按你的要求保留'), '应提示该单品被保留');
  assert.ok(notes.includes('面试') && notes.includes('偏薄'), '应说明与场合/厚薄不符');
  // 其余单品仍按面试场合选，不能因为 must 放宽就回到卫衣/工装裤/运动鞋。
  const picked = pickedOf(sample, r);
  assert.ok(!picked.some((x) => ['灰色连帽卫衣', '卡其色工装裤', '白色小白鞋'].includes(x.name)));
});

test('「不要卫衣」只排除卫衣本身，不排除其它上装', () => {
  const sample = makeSampleItems('neg-hoodie');
  const hoodie = sample.find((x) => x.name === '灰色连帽卫衣');
  const parsed = parseRequirement('不要卫衣', sample);
  assert.ok(parsed.excludedIds.has(hoodie.id));
  assert.equal(parsed.bannedCats.has('top'), false, '不能把「卫衣」升级成整个上装分类');
  assert.equal(parsed.bannedCats.size, 0);
  for (const top of sample.filter((x) => x.category === 'top' && x.id !== hoodie.id)) {
    assert.ok(!parsed.excludedIds.has(top.id), `其它上装「${top.name}」不应被排除`);
  }
  assert.equal(parsed.mustIds.size, 0, '否定句中的单品不能进入 mustIds');
  assert.ok(!parsed.notes.some((n) => n.startsWith('想穿')), '否定句不应出现「想穿」备注');
  const r = recommend(sample, {
    temp: 7,
    scene: '日常',
    requirement: '不要卫衣',
    rng: seeded(53),
  });
  assert.equal(r.ok, true);
  const picked = pickedOf(sample, r);
  const top = picked.find((x) => x.category === 'top');
  assert.ok(top, '排除卫衣后仍应选到其它上装');
  assert.notEqual(top.name, '灰色连帽卫衣');
  assert.ok(!picked.some((x) => x.category === 'dress'), '不应因为没有上装而退化成连衣裙');
});

test('「不要燕麦色圆领毛衣」只排除该件，不误伤米色，也不进 mustIds', () => {
  const sample = makeSampleItems('neg-sweater');
  const sweater = sample.find((x) => x.name === '燕麦色圆领毛衣');
  const parsed = parseRequirement('不要燕麦色圆领毛衣', sample);
  assert.deepEqual([...parsed.excludedIds], [sweater.id], '只应排除这一件毛衣');
  assert.equal(parsed.mustIds.size, 0, '否定句里的毛衣不能同时成为 must');
  assert.equal(parsed.bannedCats.size, 0);
  // 其它同色（颜色字段=米色）的单品不受影响
  for (const item of sample.filter((x) => x.color === '米色' && x.id !== sweater.id)) {
    assert.ok(!parsed.excludedIds.has(item.id), `米色单品「${item.name}」不应被误伤`);
  }
  assert.ok(parsed.notes.some((n) => n.includes('不要燕麦色圆领毛衣')));
  assert.ok(!parsed.notes.some((n) => n.startsWith('想穿')), '不应出现误导性的「想穿」备注');
});

test('「不要米色」只按颜色精确排除米色单品', () => {
  const sample = makeSampleItems('neg-beige');
  const parsed = parseRequirement('不要米色', sample);
  const expected = sample.filter((x) => x.color === '米色').map((x) => x.id);
  assert.ok(expected.length >= 2);
  assert.equal(parsed.excludedIds.size, expected.length);
  for (const id of expected) assert.ok(parsed.excludedIds.has(id), '所有颜色字段为米色的单品都应排除');
  for (const item of sample.filter((x) => x.color !== '米色')) {
    assert.ok(!parsed.excludedIds.has(item.id), `非米色单品「${item.name}」不应被排除`);
  }
  assert.equal(parsed.bannedCats.size, 0, '颜色否定不应屏蔽整个分类');
  assert.equal(parsed.mustIds.size, 0);
  const r = recommend(sample, { temp: 14, requirement: '不要米色', rng: seeded(19) });
  assert.equal(r.ok, true);
  const picked = pickedOf(sample, r);
  assert.ok(picked.every((x) => x.color !== '米色'));
  assert.ok(picked.some((x) => x.category === 'top'));
});

test('明确编号与否定冲突时按编号保留 must，其它被否定的单品仍排除', () => {
  // 1) 编号 + 具体单品否定：must 保留，excludedIds 与 mustIds 求差
  const sample = makeSampleItems('neg-code');
  const sweater = sample.find((x) => x.name === '燕麦色圆领毛衣');
  const parsedCode = parseRequirement('1号；不要燕麦色圆领毛衣', sample);
  assert.ok(parsedCode.mustIds.has(sweater.id), '明确编号的 must 应保留');
  assert.ok(!parsedCode.excludedIds.has(sweater.id), 'excludedIds 应与 mustIds 求差');
  assert.ok(!parsedCode.bannedCats.size);
  const rCode = recommend(sample, {
    temp: 9,
    scene: '面试',
    requirement: '1号；不要燕麦色圆领毛衣',
    rng: seeded(31),
  });
  assert.equal(rCode.ok, true);
  assert.ok(rCode.itemIds.includes(sweater.id), '明确编号指定时即使被否定也必须保留');

  // 2) 编号 + 大类否定：bannedCats 不能把 must 单品从推荐里筛掉，其它同类单品仍排除
  const conflictItems = [
    { id: 'd-must', code: 14, name: '黑色连衣裙', category: 'dress', color: '黑色', warmth: 4, occasions: ['面试'] },
    { id: 'd-other', code: 15, name: '红色连衣裙', category: 'dress', color: '红色', warmth: 4, occasions: ['面试'] },
    { id: 't1', code: 1, name: '白色衬衫', category: 'top', color: '白色', warmth: 4, occasions: ['面试'] },
    { id: 'b1', code: 2, name: '黑色阔腿裤', category: 'bottom', color: '黑色', warmth: 4, occasions: ['面试'] },
    { id: 's1', code: 3, name: '黑色短靴', category: 'shoes', color: '黑色', warmth: 4, occasions: ['面试'] },
    { id: 'o1', code: 4, name: '黑色大衣', category: 'outer', color: '黑色', warmth: 4, occasions: ['面试'] },
  ];
  const parsedDress = parseRequirement('14号；不要裙子', conflictItems);
  assert.ok(parsedDress.mustIds.has('d-must'));
  assert.ok(parsedDress.bannedCats.has('dress'), '「不要裙子」仍应屏蔽连衣裙分类');
  assert.ok(!parsedDress.excludedIds.has('d-must'));
  const rDress = recommend(conflictItems, {
    temp: 9,
    scene: '面试',
    requirement: '14号；不要裙子',
    rng: seeded(37),
  });
  assert.equal(rDress.ok, true);
  assert.ok(rDress.itemIds.includes('d-must'), 'bannedCats 不应筛掉明确编号的 must 连衣裙');
  assert.ok(!rDress.itemIds.includes('d-other'), '同一分类里未被指定的连衣裙仍应排除');
});

test('大类词才屏蔽分类，具体款式词（大衣款式等）只排除对应单品', () => {
  const sample = makeSampleItems('neg-cat');
  const pOuter = parseRequirement('不要外套', sample);
  assert.deepEqual([...pOuter.bannedCats], ['outer']);
  assert.equal(pOuter.excludedIds.size, 0);
  const pSkirt = parseRequirement('不要裙子', sample);
  assert.deepEqual([...pSkirt.bannedCats], ['dress']);
  assert.equal(pSkirt.excludedIds.size, 0);

  const longCoat = sample.find((x) => x.name === '黑色长款大衣');
  const pLong = parseRequirement('不要长款大衣', sample);
  assert.equal(pLong.bannedCats.size, 0, '「长款大衣」是具体款式，不应屏蔽整个外套分类');
  assert.deepEqual([...pLong.excludedIds], [longCoat.id]);

  const sweater = sample.find((x) => x.name === '燕麦色圆领毛衣');
  const pSweater = parseRequirement('不要毛衣', sample);
  assert.equal(pSweater.bannedCats.size, 0, '「毛衣」是具体品类，不应屏蔽整个上装分类');
  assert.deepEqual([...pSweater.excludedIds], [sweater.id]);
});

test('7℃ + 面试 + 不要卫衣：仍选剩余上装，不退化薄连衣裙，放宽理由真实', () => {
  const sample = makeSampleItems('neg-7c');
  const r = recommend(sample, {
    temp: 7,
    scene: '面试',
    requirement: '不要卫衣',
    rng: seeded(41),
  });
  assert.equal(r.ok, true);
  const picked = pickedOf(sample, r);
  const names = picked.map((x) => x.name);
  assert.ok(!names.includes('灰色连帽卫衣'), '不能选被否定的卫衣');
  assert.ok(!picked.some((x) => x.category === 'dress'), `不应退化成薄连衣裙：${names.join('、')}`);
  const top = picked.find((x) => x.category === 'top');
  assert.ok(top, '应选到剩余的上装');
  assert.ok((top.occasions || []).includes('面试'), '上装应符合面试场合');
  assert.ok(picked.some((x) => x.category === 'bottom'));

  // 示例衣橱里面试可用的上装/下装达不到 7℃ 的厚度要求（core 4.2 - 容差 0.8 = 3.4），
  // 因此厚薄放宽是真实的；但面试有可用单品，场合没有放宽，只应出现一条放宽说明。
  const interviewTops = sample.filter(
    (x) => x.category === 'top' && (x.occasions || []).includes('面试') && x.name !== '灰色连帽卫衣'
  );
  const interviewBottoms = sample.filter(
    (x) => x.category === 'bottom' && (x.occasions || []).includes('面试')
  );
  assert.ok(interviewTops.length > 0 && interviewTops.every((x) => x.warmth < 3.4));
  assert.ok(interviewBottoms.length > 0 && interviewBottoms.every((x) => x.warmth < 3.4));
  assert.equal(r.relaxedCategories.scene.length, 0, '面试有可用单品，不应放宽场合');
  assert.ok(r.relaxedCategories.warmth.includes('top'));
  assert.ok(r.relaxedCategories.warmth.includes('bottom'));
  assert.equal(r.relaxNotes.length, 1, '不应再同时出现「场合 + 厚薄」两条放宽说明');
  assert.ok(r.relaxNotes[0].includes('已放宽厚薄限制'));
  assert.ok(r.explanation.includes('已放宽厚薄限制'));
  assert.ok(!r.explanation.includes('已放宽场合限制'));
  assert.ok(!r.requestNotes.some((n) => n.startsWith('想穿')), '否定句不应产生想穿 note');
});

test('所有真正的大类词仍屏蔽整个分类', () => {
  const sample = makeSampleItems('neg-cat-words');
  const cases = [
    ['上衣', 'top'],
    ['上装', 'top'],
    ['裤子', 'bottom'],
    ['下装', 'bottom'],
    ['裤', 'bottom'],
    ['裙子', 'dress'],
    ['连衣裙', 'dress'],
    ['裙', 'dress'],
    ['外套', 'outer'],
    ['大衣', 'outer'],
    ['羽绒', 'outer'],
    ['鞋', 'shoes'],
    ['鞋子', 'shoes'],
    ['配饰', 'accessory'],
    ['围巾', 'accessory'],
    ['帽', 'accessory'],
    ['包', 'accessory'],
  ];
  for (const [word, cat] of cases) {
    const p = parseRequirement(`不要${word}`, sample);
    assert.ok(p.bannedCats.has(cat), `「${word}」应屏蔽 ${cat} 分类`);
    assert.equal(p.bannedCats.size, 1, `「${word}」只应屏蔽一个分类`);
    assert.equal(p.excludedIds.size, 0);
  }
});

test('具体品类词只按名字排除，不升级为分类；大衣款式不屏蔽外套', () => {
  const sample = makeSampleItems('neg-words');
  const tee = sample.find((x) => x.name === '白色棉质T恤');
  const pTee = parseRequirement('不要T恤', sample);
  assert.equal(pTee.bannedCats.size, 0);
  assert.deepEqual([...pTee.excludedIds], [tee.id]);

  const shirts = sample.filter((x) => x.name.includes('衬衫')).map((x) => x.id);
  const pShirt = parseRequirement('不要衬衫', sample);
  assert.equal(pShirt.bannedCats.size, 0);
  assert.deepEqual(new Set(pShirt.excludedIds), new Set(shirts));
  assert.equal(shirts.every((id) => sample.find((x) => x.id === id).category === 'top'), true);

  const pStyle = parseRequirement('不要大衣款式', sample);
  assert.equal(pStyle.bannedCats.size, 0, '「大衣款式」不是纯大类词，不能屏蔽外套分类');
  assert.equal(pStyle.excludedIds.size, 0);
});

test('否定句里的编号按 code 排除；编号在其它内容前仍按明确编号保留', () => {
  const sample = makeSampleItems('neg-code-only');
  const item12 = sample.find((x) => x.code === 12);
  const p1 = parseRequirement('不要12号', sample);
  assert.ok(p1.excludedIds.has(item12.id));
  assert.equal(p1.mustIds.size, 0, '被否定的编号不应加入 mustIds');
  assert.ok(!p1.bannedCats.size);
  const p2 = parseRequirement('12号 不要裙子', sample);
  assert.ok(p2.mustIds.has(item12.id), '编号写在否定内容前时仍应保留 must');
  assert.ok(p2.bannedCats.has('dress'));
  assert.ok(!p2.excludedIds.has(item12.id));
  assert.ok(p2.notes.some((n) => n.includes('想穿 No.12')));
  assert.ok(p2.notes.some((n) => n.includes('不要裙子')));
});

test('并列的具体品类词：T恤和衬衫只排对应单品，卫衣或毛衣也只排对应单品', () => {
  const sample = makeSampleItems('neg-and');
  const tee = sample.find((x) => x.name === '白色棉质T恤');
  const shirts = sample.filter((x) => x.name.includes('衬衫')).map((x) => x.id);
  const p = parseRequirement('不要T恤和衬衫', sample);
  assert.equal(p.bannedCats.size, 0, '并列的具体品类不能升级成整个 top 分类');
  assert.deepEqual(new Set(p.excludedIds), new Set([tee.id, ...shirts]));
  assert.equal(p.mustIds.size, 0);
  assert.ok(p.notes.some((n) => n.includes('不要T恤')));
  assert.ok(p.notes.some((n) => n.includes('不要衬衫')));

  const hoodie = sample.find((x) => x.name === '灰色连帽卫衣');
  const sweater = sample.find((x) => x.name === '燕麦色圆领毛衣');
  const pOr = parseRequirement('不要卫衣或毛衣', sample);
  assert.equal(pOr.bannedCats.size, 0);
  assert.deepEqual(new Set(pOr.excludedIds), new Set([hoodie.id, sweater.id]));
  assert.equal(pOr.mustIds.size, 0);
});

test('并列否定：毛衣和外套排毛衣并禁外套；颜色+大类在并列中仍只排对应颜色', () => {
  const sample = makeSampleItems('neg-and-outer');
  const sweater = sample.find((x) => x.name === '燕麦色圆领毛衣');
  const p = parseRequirement('不要毛衣和外套', sample);
  assert.ok(p.excludedIds.has(sweater.id), '并列里的「毛衣」只排对应单品');
  assert.ok(p.bannedCats.has('outer'), '并列里的「外套」仍应屏蔽整个外套分类');
  assert.equal(p.bannedCats.has('top'), false, '「毛衣」不应屏蔽上装分类');
  assert.ok(!p.excludedIds.has(sample.find((x) => x.name === '白色棉质T恤').id));
  assert.equal(p.mustIds.size, 0);

  const r = recommend(sample, {
    temp: 9,
    scene: '面试',
    requirement: '不要毛衣和外套',
    rng: seeded(61),
  });
  assert.equal(r.ok, true);
  const picked = pickedOf(sample, r);
  assert.ok(!picked.some((x) => x.category === 'outer'), '并列否定里的外套应整个分类排除');
  assert.ok(!picked.some((x) => x.name === '燕麦色圆领毛衣'));
  assert.ok(picked.some((x) => x.category === 'top'));

  // 具体款式词「长款大衣」与纯大类词「外套」并列时，两者仍分别按名字 / 分类处理
  const longCoat = sample.find((x) => x.name === '黑色长款大衣');
  const pLong = parseRequirement('不要长款大衣和外套', sample);
  assert.ok(pLong.bannedCats.has('outer'));
  assert.ok(pLong.excludedIds.has(longCoat.id));

  // 颜色 + 大类（「黑色连衣裙」）与具体单品并列：只排黑色连衣裙，不排其它颜色裙子或整个分类
  const comboItems = [
    { id: 'd-black', code: 1, name: '黑色连衣裙', category: 'dress', color: '黑色', warmth: 4, occasions: ['面试'] },
    { id: 'd-red', code: 2, name: '红色连衣裙', category: 'dress', color: '红色', warmth: 4, occasions: ['面试'] },
    { id: 't-tee', code: 3, name: '白色棉T', category: 'top', color: '白色', warmth: 4, occasions: ['面试'] },
    { id: 's-black', code: 4, name: '黑色短靴', category: 'shoes', color: '黑色', warmth: 4, occasions: ['面试'] },
  ];
  const pCombo = parseRequirement('不要黑色连衣裙和白色棉T', comboItems);
  assert.equal(pCombo.bannedCats.size, 0, '颜色+大类子项不应屏蔽整个分类');
  assert.ok(pCombo.excludedIds.has('d-black'), '应排除黑色连衣裙');
  assert.ok(!pCombo.excludedIds.has('d-red'), '不应误伤其它颜色连衣裙');
  assert.ok(!pCombo.excludedIds.has('s-black'), '不应排除黑色但不同分类的单品');
  assert.ok(pCombo.excludedIds.has('t-tee'), '并列的具体单品应按名字排除');
});
