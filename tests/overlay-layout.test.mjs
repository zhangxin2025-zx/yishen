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
  topClipForOuter,
  baseClipForOuter,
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

// 取“保留区域”多边形在舞台 y 行上的水平覆盖范围（用于断言裁剪后袖子落在哪）。
function xSpanAt(points, y) {
  const xs = [];
  for (let i = 0; i < points.length; i++) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (Math.abs(a.y - b.y) < 1e-12) {
      if (Math.abs(a.y - y) < 1e-9) xs.push(a.x, b.x);
      continue;
    }
    if (y < Math.min(a.y, b.y) - 1e-12 || y > Math.max(a.y, b.y) + 1e-12) continue;
    const t = (y - a.y) / (b.y - a.y);
    xs.push(a.x + (b.x - a.x) * t);
  }
  if (!xs.length) return null;
  return [Math.min(...xs), Math.max(...xs)];
}

test('topClipForOuter：每行只保留外套轮廓内的上装，领口窗只露出窄条，外套下摆以下保留', () => {
  const topGeo = { left: 0.25, top: 0.1, width: 0.5, height: 0.7 };
  const outerGeo = { left: 0.35, top: 0.2, width: 0.3, height: 0.4 };
  // 16 条横带：上半 0.1..0.9（舞台 0.38..0.62），下半 0.2..0.8（舞台 0.41..0.59）。
  const profile = Array.from({ length: 16 }, (_, i) => (
    i < 8
      ? { y0: i / 16, y1: (i + 1) / 16, min: 0.1, max: 0.9 }
      : { y0: i / 16, y1: (i + 1) / 16, min: 0.2, max: 0.8 }
  ));
  const poly = topClipForOuter(topGeo, outerGeo, profile, { inset: 0.005, neckFrac: 0.2 });
  assert.ok(Array.isArray(poly) && poly.length >= 8);

  // 默认领口窗与外套领口同宽（舞台 0.38..0.62），上装肩部 0.25..0.75 依然被裁掉。
  let span = xSpanAt(poly, 0.25);
  close(span[0], 0.35 + 0.1 * 0.3);
  close(span[1], 0.35 + 0.9 * 0.3);
  // 外套领口以上也只保留领口窗宽度，而不是保留整件上装。
  span = xSpanAt(poly, 0.15);
  close(span[0], 0.38);
  close(span[1], 0.62);
  // neckPad 可以把领口窗左右各放宽一点（例如让领口多露一点）。
  const wideNeck = topClipForOuter(topGeo, outerGeo, profile, { inset: 0.005, neckPad: 0.02, neckFrac: 0.2 });
  span = xSpanAt(wideNeck, 0.15);
  close(span[0], 0.36);
  close(span[1], 0.64);

  // 领口窗以下：只保留外套轮廓（左右各内缩 inset）。
  span = xSpanAt(poly, 0.30);
  close(span[0], 0.35 + 0.1 * 0.3 + 0.005);
  close(span[1], 0.35 + 0.9 * 0.3 - 0.005);
  span = xSpanAt(poly, 0.45);
  close(span[0], 0.35 + 0.2 * 0.3 + 0.005);
  close(span[1], 0.35 + 0.8 * 0.3 - 0.005);

  // 上装下摆比外套长：外套底边以下完整保留。
  span = xSpanAt(poly, 0.65);
  close(span[0], 0.25);
  close(span[1], 0.75);

});

test('topClipForOuter：燕麦色圆领毛衣 + 黑色长款大衣，肩部盖住人台裸肩、袖部仍按外套轮廓裁', () => {
  const topGeo = fitLayer('top', { name: '燕麦色圆领毛衣' }, { width: 339, height: 332 });
  const outerGeo = fitLayer('outer', { name: '黑色长款大衣' }, { width: 277, height: 475 });
  // 实测轮廓的简化版（舞台宽度）：顶部领口约 0.10，向肩袖区线性加宽，到 y≈0.31 宽过 0.26。
  const rawWidthAt = (y) => Math.min(0.339, 0.097 + Math.max(0, y - 0.195) * 1.45);
  const profile = Array.from({ length: 48 }, (_, i) => {
    const t = i / 48;
    const y0 = outerGeo.top + (i / 48) * outerGeo.height;
    const y1 = outerGeo.top + ((i + 1) / 48) * outerGeo.height;
    const w = rawWidthAt((y0 + y1) / 2) / outerGeo.width;
    return { y0: t, y1: (i + 1) / 48, min: 0.5 - w / 2, max: 0.5 + w / 2 };
  });
  // 外套中轴在舞台 0.5。
  const spanOfOuter = (y) => [0.5 - rawWidthAt(y) / 2, 0.5 + rawWidthAt(y) / 2];
  // 底模人台肩宽实测：1152 宽图里最宽约 286px（0.248），肩/上臂在舞台 0.382..0.628。
  const MANNEQUIN_SHOULDER = [0.382, 0.628];
  const poly = topClipForOuter(topGeo, outerGeo, profile, { neckMinWidth: 0.26 });
  assert.ok(poly, '有轮廓时应产生裁剪多边形');

  // 肩部那一段（外套还窄于人台肩宽）：保留宽度 >= 0.23，完整盖住 0.382..0.628 的裸肩。
  for (const y of [0.205, 0.22, 0.24, 0.26, 0.28, 0.30]) {
    const row = xSpanAt(poly, y);
    assert.ok(row, `y=${y} 应有裁剪范围`);
    assert.ok(row[1] - row[0] >= 0.23, `肩部 y=${y} 保留宽度应 >= 0.23，实际 ${row[1] - row[0]}`);
    assert.ok(row[0] <= MANNEQUIN_SHOULDER[0] + 1e-9 && row[1] >= MANNEQUIN_SHOULDER[1] - 1e-9, `y=${y} 应盖住人台肩 ${MANNEQUIN_SHOULDER}: ${row}`);
  }
  // 领口/肩部窗口：毛衣圆领自然露出（不再只是一条窄线），也不超过人台肩宽太多。
  const neck = xSpanAt(poly, 0.19);
  assert.ok(neck[1] - neck[0] >= 0.23 && neck[1] - neck[0] <= 0.27, `领口/肩部保留宽度应在 0.23..0.27，实际 ${neck[1] - neck[0]}`);

  // 进入外套袖子以后（y>=0.34）：严格按外套该行轮廓（左右内缩 inset），不会重新变成整条袖子外露。
  for (let y = 0.34; y <= 0.50; y += 0.02) {
    const row = xSpanAt(poly, y);
    const out = spanOfOuter(y);
    assert.ok(row, `y=${y} 应有裁剪范围`);
    // 轮廓按 1% 高的横带测量，与连续公式之间有不到半个横带的误差，留 0.004 余量。
    assert.ok(row[0] >= out[0] + 0.0025 - 0.004 && row[1] <= out[1] - 0.0025 + 0.004, `y=${y} 超出外套轮廓: ${row} vs ${out}`);
    assert.ok(row[1] - row[0] < topGeo.width - 0.02, `y=${y} 不应保留整条袖子`);
  }
  // 不传 neckMinWidth 时保持旧的严格裁剪：肩部只留外套领口宽度（说明参数确实控制肩部覆盖）。
  const strict = topClipForOuter(topGeo, outerGeo, profile);
  const strictShoulder = xSpanAt(strict, 0.22);
  assert.ok(strictShoulder[1] - strictShoulder[0] < 0.2, `不传 neckMinWidth 时肩部应更窄，实际 ${strictShoulder[1] - strictShoulder[0]}`);
});

test('topClipForOuter：短外套（西装/牛仔）与上装叠穿同样裁掉轮廓外的肩袖', () => {
  for (const [topName, topSize, outerName, outerSize] of [
    ['燕麦色圆领毛衣', { width: 339, height: 332 }, '藏青色西装外套', { width: 287, height: 371 }],
    ['灰色连帽卫衣', { width: 346, height: 388 }, '深蓝色牛仔外套', { width: 297, height: 339 }],
  ]) {
    const topGeo = fitLayer('top', { name: topName }, topSize);
    const outerGeo = fitLayer('outer', { name: outerName }, outerSize);
    const profile = Array.from({ length: 16 }, (_, i) => {
      const t = i / 16;
      const w = t < 0.08 ? 0.26 : Math.min(0.62, 0.26 + (t - 0.08) * 2.4);
      return { y0: t, y1: (i + 1) / 16, min: 0.5 - w / 2, max: 0.5 + w / 2 };
    });
    const poly = topClipForOuter(topGeo, outerGeo, profile);
    assert.ok(poly, `${topName} + ${outerName} 应裁剪`);
    for (const p of poly) {
      assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
      assert.ok(p.x >= outerGeo.left - 1e-9 && p.x <= outerGeo.left + outerGeo.width + 1e-9, '裁剪范围应落在外套内');
    }
    // 外套下摆以下，上装若还露出来则保持完整宽度。
    const below = xSpanAt(poly, 0.70);
    assert.equal(below, null, '上装比短外套短，外套以下不应有保留区域');

    // 传了 neckMinWidth 后，肩部至少保留 0.23 宽的上装；袖子区仍按外套轮廓裁窄。
    const wide = topClipForOuter(topGeo, outerGeo, profile, { neckMinWidth: 0.26 });
    const shoulder = xSpanAt(wide, 0.24);
    assert.ok(shoulder[1] - shoulder[0] >= 0.23, `${topName} + ${outerName} 肩部应至少保留 0.23 宽，实际 ${shoulder[1] - shoulder[0]}`);
    const sleeveRow = xSpanAt(wide, 0.40);
    assert.ok(sleeveRow[1] - sleeveRow[0] < topGeo.width - 0.02, `${topName} + ${outerName} 袖子区仍应裁窄`);
  }
});

test('baseClipForOuter：肩部区间把底模人台裁到外套轮廓内，头颈与外套下方不动', () => {
  const outerGeo = { left: 0.3, top: 0.2, width: 0.4, height: 0.5 };
  // 轮廓舞台宽度从 0.05 线性加宽到 0.26（y≈0.305 宽过肩宽），之后更宽。
  const rawWidthAt = (y) => Math.min(0.5, 0.05 + (y - 0.2) * 2.0);
  const profile = Array.from({ length: 25 }, (_, i) => {
    const y0 = outerGeo.top + (i / 25) * outerGeo.height;
    const y1 = outerGeo.top + ((i + 1) / 25) * outerGeo.height;
    const w = rawWidthAt((y0 + y1) / 2) / outerGeo.width;
    return { y0: i / 25, y1: (i + 1) / 25, min: 0.5 - w / 2, max: 0.5 + w / 2 };
  });
  const poly = baseClipForOuter(outerGeo, profile, { neckMinWidth: 0.26, inset: 0.0025 });
  assert.ok(poly, '应产生底模肩部遮罩多边形');

  // 外套领口以上（y=0.15）：头/脖子完全不动。
  let span = xSpanAt(poly, 0.15);
  close(span[0], 0);
  close(span[1], 1);
  // 肩部区间（y=0.23，取一条横带的中部）：底模只保留外套该行轮廓（左右内缩 inset），轮廓外的裸肩被遮掉。
  const out = [0.5 - rawWidthAt(0.23) / 2, 0.5 + rawWidthAt(0.23) / 2];
  span = xSpanAt(poly, 0.23);
  close(span[0], out[0] + 0.0025);
  close(span[1], out[1] - 0.0025);
  // 外套宽过肩宽之后（y=0.40）：底模全幅恢复，外套自己盖得住肩膀。
  span = xSpanAt(poly, 0.40);
  close(span[0], 0);
  close(span[1], 1);
  // 外套始终窄过肩宽：遮罩最多到 neckFrac 高度为止，领口以上和外套下方都不动。
  const narrow = Array.from({ length: 24 }, (_, i) => ({ y0: i / 24, y1: (i + 1) / 24, min: 0.45, max: 0.55 }));
  const slim = baseClipForOuter({ left: 0.3, top: 0.2, width: 0.3, height: 0.4 }, narrow, { neckMinWidth: 0.26, neckFrac: 0.35 });
  assert.ok(slim);
  close(xSpanAt(slim, 0.30)[0], 0.3 + 0.45 * 0.3 + 0.0025);
  close(xSpanAt(slim, 0.30)[1], 0.3 + 0.55 * 0.3 - 0.0025);
  span = xSpanAt(slim, 0.38); // 0.2 + 0.35 * 0.4 = 0.34 之后恢复全幅
  close(span[0], 0);
  close(span[1], 1);
  // 不传 neckMinWidth / 没有轮廓 / 非法尺寸：不遮。
  assert.equal(baseClipForOuter(outerGeo, profile, { neckMinWidth: 0 }), null);
  assert.equal(baseClipForOuter(outerGeo, null, { neckMinWidth: 0.26 }), null);
  assert.equal(baseClipForOuter({ left: 0, top: 0, width: 0, height: 1 }, profile, { neckMinWidth: 0.26 }), null);
});

test('topClipForOuter：没有轮廓/不重叠/非法尺寸时退回不裁剪', () => {
  const topGeo = { left: 0.3, top: 0.2, width: 0.4, height: 0.3 };
  const outerGeo = { left: 0.3, top: 0.2, width: 0.4, height: 0.6 };
  const full = [{ y0: 0, y1: 1, min: 0.1, max: 0.9 }];
  assert.equal(topClipForOuter(topGeo, outerGeo, null), null);
  assert.equal(topClipForOuter(topGeo, outerGeo, []), null);
  assert.equal(topClipForOuter(topGeo, outerGeo, [{ y0: 0, y1: 1, min: 0, max: 1, empty: true }]), null);
  // 外套在上装下方，纵向不重叠。
  assert.equal(topClipForOuter(topGeo, { left: 0.3, top: 0.7, width: 0.4, height: 0.2 }, full), null);
  assert.equal(topClipForOuter(null, outerGeo, full), null);
  assert.equal(topClipForOuter(topGeo, { left: 0, top: 0, width: 0, height: 1 }, full), null);
  // 没有外套时不应有裁剪。
  assert.equal(topClipForOuter(topGeo, undefined, full), null);
});

test('topClipForOuter：跟随外套位移/缩放，上装被拖到外套下方时下摆仍完整露出', () => {
  const topGeo = { left: 0.25, top: 0.2, width: 0.5, height: 0.3 };
  const outerGeo = { left: 0.35, top: 0.2, width: 0.3, height: 0.4 };
  const profile = [{ y0: 0, y1: 1, min: 0.1, max: 0.9 }];

  // 上装被往下拖：下摆超过外套底边（0.6），下摆部分应完整保留。
  const moved = applyTransform(topGeo, { dy: 0.25, scale: 1 });
  assert.ok(moved.top + moved.height > outerGeo.top + outerGeo.height);
  const poly = topClipForOuter(moved, outerGeo, profile, { inset: 0 });
  const below = xSpanAt(poly, 0.62);
  close(below[0], moved.left);
  close(below[1], moved.left + moved.width);

  // 外套整体往右拖：裁剪范围随之右移，不会还裁在原来的位置。
  const shifted = applyTransform(outerGeo, { dx: 0.1, scale: 1 });
  const poly2 = topClipForOuter(moved, shifted, profile, { inset: 0 });
  const span = xSpanAt(poly2, 0.45);
  close(span[0], shifted.left + 0.1 * shifted.width);
  close(span[1], shifted.left + 0.9 * shifted.width);
});

test('topClipForOuter：极窄轮廓退化成正宽细线，不生成反向/自交多边形', () => {
  const topGeo = { left: 0.2, top: 0.1, width: 0.6, height: 0.6 };
  const outerGeo = { left: 0.3, top: 0.2, width: 0.4, height: 0.4 };
  const poly = topClipForOuter(topGeo, outerGeo, [{ y0: 0, y1: 1, min: 0.499, max: 0.501 }], { inset: 0.05 });
  assert.ok(poly);
  for (const p of poly) {
    assert.ok(Number.isFinite(p.x) && Number.isFinite(p.y));
    assert.ok(p.x >= 0.2 - 1e-9 && p.x <= 0.8 + 1e-9);
  }
  const span = xSpanAt(poly, 0.4);
  close(span[0], span[1]);
});
