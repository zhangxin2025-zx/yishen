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
