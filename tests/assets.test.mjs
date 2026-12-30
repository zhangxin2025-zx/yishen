import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Service Worker：CACHE 由构建号注入，CORE 文件全部存在，且不再缓存旧 HumanForge 资源', () => {
  const sw = read('sw.js');
  const cache = sw.match(/const CACHE = '([^']+)'/)?.[1] || '';
  assert.equal(cache, 'yishen-__YISHEN_BUILD__', 'SW 缓存名应由服务端注入构建号');
  const buildInfo = JSON.parse(read('build.json'));
  assert.match(buildInfo.version, /^v\d+\.\d+\.\d+/, 'build.json version 格式不对');
  assert.ok(buildInfo.build && !buildInfo.build.includes('__'), 'build.json build 不能为空');
  const coreBlock = sw.match(/const CORE = \[([\s\S]*?)\];/)?.[1] || '';
  const core = [...coreBlock.matchAll(/'(\.\/[^']*)'/g)].map((m) => m[1]);
  assert.ok(core.length >= 15, 'CORE 资源清单异常偏短');
  for (const rel of core) {
    if (rel === './') continue; // 目录由 index.html 提供
    assert.ok(fs.existsSync(path.join(ROOT, rel.slice(2))), `CORE 指向不存在的文件：${rel}`);
  }
  for (const must of [
    './js/mannequin-art.js',
    './js/overlay-layout.js',
    './js/avatar3d.js',
    './js/garments.js',
    './assets/mannequin-tee-trousers.webp',
    './assets/mannequin-tee.webp',
    './assets/mannequin-base-trousers.webp',
    './assets/mannequin-base.webp',
    './js/virtual-models.js',
    './assets/models/xiaohe.webp',
    './assets/models/alan.webp',
    './assets/models/nannan.webp',
  ]) {
    assert.ok(core.includes(must), `CORE 缺少 ${must}`);
  }
  assert.ok(!/humanforge|vendor\/human/.test(sw), 'sw.js 不应再引用 HumanForge');
  assert.ok(!/mannequin3d|three\.module/.test(sw), 'sw.js 不应再引用旧的 3D 人台资源');

  // 新版代码和离线素材都已移走，不应有残留。
  assert.equal(fs.existsSync(path.join(ROOT, 'js/humanforge.js')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'vendor/human')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'js/mannequin3d.js')), false);
  assert.equal(fs.existsSync(path.join(ROOT, 'vendor/three.module.min.js')), false);
  assert.ok(!/humanforge|vendor\/human/.test(read('app.js')));
  assert.ok(!/vendor\/human/.test(read('server.mjs')));
  assert.ok(!/humanforge|vendor\/human/.test(read('README.md')));
});

test('离线模块：试衣相关 JS 全部可被静态导入/解析', async () => {
  const overlay = await import('../js/overlay-layout.js');
  assert.ok(overlay.fitLayer);
  assert.ok(overlay.baseVisibility);
  const { makeSampleItems } = await import('../js/sample.js');
  const items = makeSampleItems('test');
  assert.equal(items.length, 26);
  assert.equal(new Set(items.map((x) => x.id)).size, 26);
  for (const it of items) {
    assert.match(it.photo, /^data:image\/svg\+xml;charset=utf-8,/, `${it.name} 不是 SVG data URL`);
    const svg = decodeURIComponent(it.photo.split(',')[1]);
    assert.match(svg, /^<svg[^>]+xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    assert.match(svg, /preserveAspectRatio="none"/, `${it.name} 需要允许试衣台做轻微水平收窄`);
    assert.ok(!/<text\b|<image\b|href=/.test(svg), `${it.name} 含外部资源或文字`);
    assert.ok(svg.length > 500, `${it.name} SVG 过短`);
  }
  // 每个分类的示例件数固定，避免以后改列表时静默丢件。
  const count = (cat) => items.filter((x) => x.category === cat).length;
  assert.deepEqual([count('top'), count('bottom'), count('dress'), count('outer'), count('shoes'), count('accessory')], [7, 6, 1, 6, 3, 3]);
});

test('示例单品按名称区分版型，不再是同一分类同一张图', async () => {
  const { svgPhoto } = await import('../js/garments.js');
  const tops = ['燕麦色圆领毛衣', '白色棉质T恤', '雾霾蓝衬衫', '黑色高领打底', '灰色连帽卫衣', '白色翻领衬衫', '米色针织开衫']
    .map((name) => svgPhoto({ category: 'top', color: '白色', name, code: 0 }));
  assert.equal(new Set(tops).size, tops.length, '上装版型仍有重复');
  const bags = [
    svgPhoto({ category: 'accessory', color: '灰色', name: '灰色托特包', code: 24 }),
    svgPhoto({ category: 'accessory', color: '棕色', name: '棕色斜挎包', code: 25 }),
    svgPhoto({ category: 'accessory', color: '蓝色', name: '蓝色手提包', code: 26 }),
  ];
  assert.equal(new Set(bags).size, bags.length, '配饰版型仍有重复');
  for (const name of ['灰色托特包', '棕色斜挎包', '蓝色手提包']) {
    const svg = decodeURIComponent(svgPhoto({ category: 'accessory', color: '灰色', name, code: 1 }).split(',')[1]);
    // 配饰必须真的是包，不能在缺少 ART 时静默回退成毛衣。
    assert.ok(!/sweater|毛衣/.test(svg), `${name} 回退成了上装`);
  }
});

test('AI 虚拟模特：清单可导入，3 张立绘齐全、是真正的 WebP，且默认模特有效', async () => {
  const { VIRTUAL_MODELS, DEFAULT_VIRTUAL_MODEL, getVirtualModel } = await import('../js/virtual-models.js');
  assert.equal(VIRTUAL_MODELS.length, 3);
  assert.equal(new Set(VIRTUAL_MODELS.map((m) => m.id)).size, 3);
  assert.ok(VIRTUAL_MODELS.some((m) => m.id === DEFAULT_VIRTUAL_MODEL));
  assert.equal(getVirtualModel('missing').id, DEFAULT_VIRTUAL_MODEL);
  for (const m of VIRTUAL_MODELS) {
    assert.ok(m.name && m.note && m.tagline, `${m.id} 缺少展示文案`);
    const file = path.join(ROOT, m.asset.replace(/^\.\//, ''));
    assert.ok(fs.existsSync(file), `${m.name} 的立绘不存在：${m.asset}`);
    const buf = fs.readFileSync(file);
    assert.equal(buf.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(buf.subarray(8, 12).toString('ascii'), 'WEBP');
    assert.ok(buf.length > 10_000, `${m.name} 的立绘太小`);
  }
});

test('身材档案推荐：可选、确定，不含体重或评分', async () => {
  const { BODY_SHAPES, BODY_FITS, recommendedModelForProfile } = await import('../js/virtual-models.js');
  assert.equal(BODY_SHAPES.length, 5);
  assert.equal(BODY_FITS.length, 3);
  assert.equal(recommendedModelForProfile({}), '');
  assert.equal(recommendedModelForProfile({ height: 170 }), 'alan');
  assert.equal(recommendedModelForProfile({ height: 160 }), 'nannan');
  assert.equal(recommendedModelForProfile({ height: 163 }), 'xiaohe');
  assert.equal(recommendedModelForProfile({ shape: 'pear' }), 'nannan');
  assert.equal(recommendedModelForProfile({ shape: 'H' }), 'xiaohe');
  assert.equal(recommendedModelForProfile({ fit: 'tailored' }), 'alan');
  assert.equal(recommendedModelForProfile({ fit: 'relaxed' }), 'xiaohe');
  // 体重等字段不参与推荐，也不应该出现在档案文案/表单里。
  assert.equal(recommendedModelForProfile({ weight: 45 }), '');
  assert.ok(!BODY_SHAPES.some((s) => /体重|胖|瘦/.test(s.label + s.hint)));
});
