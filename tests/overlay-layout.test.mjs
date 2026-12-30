import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STAGE_ASPECT,
  LAYER_ORDER,
  LAYER_Z,
  fitSpec,
  fitLayer,
  baseVisibility,
  normalizeTransform,
  applyTransform,
  snapTransform,
  isAdjusted,
} from '../js/overlay-layout.js';

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} ≉ ${b}`);

// 舞台像素尺寸：宽 W=1，高 H=1/STAGE_ASPECT；用来验证“图片没有被压扁/拉长”。
const W = 1;
const H = 1 / STAGE_ASPECT;
function pixelAspect(geo, iw, ih) {
  return (geo.width * W) / (geo.height * H) - iw / ih;
}

test('图层 z-index 顺序：下装 < 鞋 < 外套 < 配饰', () => {
  assert.deepEqual(LAYER_ORDER, ['bottom', 'dress', 'top', 'shoes', 'outer', 'accessory']);
  assert.ok(LAYER_Z.bottom < LAYER_Z.shoes);
  assert.ok(LAYER_Z.shoes < LAYER_Z.outer);
  assert.ok(LAYER_Z.outer < LAYER_Z.accessory);
  for (const cat of LAYER_ORDER) assert.ok(LAYER_Z[cat] > 0);
});

test('3:4 舞台上的图片按 squash 水平微收，高度不被压扁', () => {
  const ratios = [
    ['top', { name: '灰色连帽卫衣' }, { width: 360, height: 400 }],
    ['bottom', { name: '浅灰束脚卫裤' }, { width: 184, height: 401 }],
    ['outer', { name: '藏青色西装外套' }, { width: 400, height: 300 }],
    ['dress', { name: '黑色针织连衣裙' }, { width: 232, height: 420 }],
    ['shoes', { name: '白色小白鞋' }, { width: 398, height: 190 }],
    ['accessory', { name: '棕色斜挎包' }, { width: 150, height: 210 }],
  ];
  for (const [cat, item, info] of ratios) {
    const geo = fitLayer(cat, item, info);
    const spec = fitSpec(cat, item);
    // 像素层面对应“原图按 squash 水平收窄后”的宽高比：不拉伸、不压扁高度。
    close(pixelAspect(geo, info.width * spec.squash, info.height), 0, 1e-9);
  }
});

test('所有分类都落在自己的展示框内，且贴合锚点', () => {
  for (const cat of LAYER_ORDER) {
    for (const name of ['', '长款大衣', '白色 T 恤', '半裙', '短靴']) {
      const info = { width: 300, height: 500 };
      const spec = fitSpec(cat, { name });
      const geo = fitLayer(cat, { name }, info);
      assert.ok(geo.width > 0 && geo.height > 0, `${cat} 尺寸应为正`);
      assert.ok(geo.width <= spec.box[0] + 1e-9, `${cat} 超宽`);
      assert.ok(geo.height <= spec.box[1] + 1e-9, `${cat} 超高`);
      close(geo.left + geo.width / 2, spec.anchor[0], 1e-9);
      if (spec.align === 'top') close(geo.top, spec.anchor[1], 1e-9);
      if (spec.align === 'bottom') close(geo.top + geo.height, spec.anchor[1], 1e-9);
      if (spec.align === 'center') close(geo.top + geo.height / 2, spec.anchor[1], 1e-9);
    }
  }
});

test('长外套比西装外套更长；短靴比小白鞋更高', () => {
  const info = { width: 300, height: 500 };
  const coat = fitLayer('outer', { name: '黑色长款大衣' }, info);
  const blazer = fitLayer('outer', { name: '藏青色西装外套' }, info);
  assert.ok(coat.height > blazer.height);
  const boots = fitLayer('shoes', { name: '黑色短靴' }, info);
  const sneakers = fitLayer('shoes', { name: '白色小白鞋' }, info);
  assert.ok(boots.height > sneakers.height);
  // 鞋底都落在地面线上。
  close(boots.top + boots.height, 0.956, 1e-9);
  close(sneakers.top + sneakers.height, 0.956, 1e-9);
});

test('非法/缺失尺寸不会产生 NaN 或负尺寸', () => {
  for (const bad of [undefined, {}, { width: 0, height: 0 }, { width: -10, height: 20 }, { width: 'x', height: null }]) {
    const geo = fitLayer('top', { name: '毛衣' }, bad);
    for (const v of Object.values(geo)) assert.ok(Number.isFinite(v), `非法尺寸: ${JSON.stringify(bad)} -> ${JSON.stringify(geo)}`);
    assert.ok(geo.width > 0 && geo.height > 0);
  }
});

test('基础装可见性：上装不再露出白 T 恤，下装隐藏长裤，连衣裙两者都隐藏', () => {
  const valid = () => true;
  assert.deepEqual(baseVisibility({}, valid), { tee: true, trousers: true });
  assert.deepEqual(baseVisibility({ top: 'a' }, valid), { tee: false, trousers: true });
  assert.deepEqual(baseVisibility({ bottom: 'b' }, valid), { tee: true, trousers: false });
  assert.deepEqual(baseVisibility({ top: 'a', bottom: 'b' }, valid), { tee: false, trousers: false });
  assert.deepEqual(baseVisibility({ dress: 'c' }, valid), { tee: false, trousers: false });
  assert.deepEqual(baseVisibility({ dress: 'c', top: 'a', bottom: 'b' }, valid), { tee: false, trousers: false });
  // 已删除 / 无效选品不应隐藏基础装。
  assert.deepEqual(baseVisibility({ top: 'gone' }, () => false), { tee: true, trousers: true });
  // 只有外套、没选上装时，仍需要白 T 恤打底。
  assert.deepEqual(baseVisibility({ outer: 'o' }, valid), { tee: true, trousers: true });
  assert.deepEqual(baseVisibility({ outer: 'o', bottom: 'b' }, valid), { tee: true, trousers: false });
});

test('位移/缩放归一化：越界值被限制，缺省值回到原位', () => {
  assert.deepEqual(normalizeTransform(), { dx: 0, dy: 0, scale: 1 });
  assert.deepEqual(normalizeTransform({ dx: 99, dy: -99, scale: 0.01 }), { dx: 0.45, dy: -0.7, scale: 0.55 });
  assert.deepEqual(normalizeTransform({ dx: -99, dy: 99, scale: 99 }), { dx: -0.45, dy: 0.7, scale: 2 });
  assert.deepEqual(normalizeTransform({ dx: 'abc', dy: null, scale: undefined }), { dx: 0, dy: 0, scale: 1 });
});

test('applyTransform 以中心为轴缩放，并应用位移', () => {
  const base = { left: 0.2, top: 0.1, width: 0.4, height: 0.5 };
  const out = applyTransform(base, { dx: 0.05, dy: -0.02, scale: 1.5 });
  close(out.width, 0.6);
  close(out.height, 0.75);
  close(out.left + out.width / 2, 0.2 + 0.2 + 0.05);
  close(out.top + out.height / 2, 0.1 + 0.25 - 0.02);
  // 不传 transform 时保持原样。
  const same = applyTransform(base);
  close(same.left, base.left);
  close(same.top, base.top);
  close(same.width, base.width);
  close(same.height, base.height);
});

test('松手吸附：小位移/小缩放归位，大位移保留', () => {
  assert.deepEqual(snapTransform({ dx: 0.02, dy: -0.01, scale: 1.03 }), { dx: 0, dy: 0, scale: 1 });
  assert.deepEqual(snapTransform({ dx: 0.05, dy: 0.1, scale: 1.3 }), { dx: 0.05, dy: 0.1, scale: 1.3 });
  assert.deepEqual(snapTransform({}), { dx: 0, dy: 0, scale: 1 });
  // 自定义阈值。
  assert.deepEqual(snapTransform({ dx: 0.04, dy: 0, scale: 1.04 }, { position: 0.05, scale: 0.02 }), { dx: 0, dy: 0, scale: 1.04 });
});

test('isAdjusted 只对真正偏离默认状态的图层为真', () => {
  assert.equal(isAdjusted(), false);
  assert.equal(isAdjusted({ dx: 0, dy: 0, scale: 1 }), false);
  assert.equal(isAdjusted({ dx: 0.001, dy: 0, scale: 1 }), true);
  assert.equal(isAdjusted({ dx: 0, dy: -0.01, scale: 1 }), true);
  assert.equal(isAdjusted({ dx: 0, dy: 0, scale: 1.02 }), true);
});
