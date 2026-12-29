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
