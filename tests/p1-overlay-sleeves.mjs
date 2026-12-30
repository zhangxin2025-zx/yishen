// v0.13 快速叠穿：选了外套时，内层上装的肩袖不能从外套两侧整条露出来。
// 自己起无 AI 的临时 server + 临时 SQLite + 临时 Chrome，不消耗 AI 额度，也不碰 data/。
// 覆盖：燕麦色圆领毛衣 + 黑色长款大衣（裁剪生效、底模 base-trousers、仍可拖动/回正）、
// 大衣单穿/配裤、毛衣/卫衣单穿/配裤、短外套（西装/牛仔）+ 上装，以及风衣/羽绒服/开衫/高领打底；
// 最后用截图人工确认。截图默认写在临时目录并随测试清理，可用 YS_OVERLAY_SHOTS 指定保留目录。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-overlay-sleeves-'));
// 可用 YS_OVERLAY_SHOTS 指定保留截图的目录（例如 /private/tmp/ys-overlay-v013/shots）；默认放临时目录并随测试清理。
const SHOT_DIR = process.env.YS_OVERLAY_SHOTS ? path.resolve(process.env.YS_OVERLAY_SHOTS) : path.join(TMP, 'shots');
fs.mkdirSync(SHOT_DIR, { recursive: true });

async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return port;
}

const PORT = await freePort();
let CHROME_PORT = await freePort();
while (CHROME_PORT === PORT) CHROME_PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite'), YISHEN_REG_LIMIT_PER_HOUR: '0' };
// 明确保证走「没有配置 AI」的快速叠穿分支，不继承外部百炼凭据。
for (const key of Object.keys(env)) if (key.startsWith('YISHEN_AI_')) delete env[key];
const CHILD = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let SERVER_OUT = '';
CHILD.stdout.on('data', (d) => { SERVER_OUT += d; });
CHILD.stderr.on('data', (d) => { SERVER_OUT += d; });

let c;
let ev;
let ready = false;
for (let i = 0; i < 80; i++) {
  try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {}
  await sleep(150);
}
if (!ready) {
  console.error(SERVER_OUT);
  CHILD.kill('SIGKILL');
  fs.rmSync(TMP, { recursive: true, force: true });
  throw new Error('overlay sleeves test server did not start');
}

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};
const click = (sel) => ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) throw new Error('missing '+${JSON.stringify(sel)}); el.click(); return true; })()`);

// 等 stage 里的目标图层加载好（图片解码完 + is-ready）。
async function waitLayer(cat) {
  await c.waitFor(`(() => { const el = document.querySelector('.avatar-layer[data-cat="${cat}"]'); const img = el?.querySelector('img'); return !!el && el.classList.contains('is-ready') && !!img && img.naturalWidth > 0; })()`, { timeout: 12000 });
  await sleep(220);
}

async function pick(cat, name) {
  await click(`[data-action="avatar-slot"][data-cat="${cat}"]`);
  await c.waitFor(`[...document.querySelectorAll('.avatar-option .avatar-option-name')].some((x) => x.textContent.trim() === ${JSON.stringify(name)})`, { timeout: 8000 });
  await ev(`(() => { const el = [...document.querySelectorAll('.avatar-option')].find((x) => x.querySelector('.avatar-option-name')?.textContent.trim() === ${JSON.stringify(name)}); if (!el) throw new Error('missing option ' + ${JSON.stringify(name)}); el.click(); return true; })()`);
  await waitLayer(cat);
}

async function resetAll() {
  await click('[data-action="avatar-reset-all"]');
  await c.waitFor('document.querySelectorAll(".avatar-layer").length === 0', { timeout: 8000 });
  await sleep(200);
}

const STAGE_INFO = `(() => {
  const stage = document.querySelector('.avatar-stage');
  if (!stage) return null;
  const sr = stage.getBoundingClientRect();
  const layers = [...document.querySelectorAll('.avatar-layer')].map((el) => {
    const r = el.getBoundingClientRect();
    const img = el.querySelector('img');
    const clip = el.querySelector('.avatar-layer-clip');
    return {
      cat: el.dataset.cat,
      ready: el.classList.contains('is-ready'),
      active: el.classList.contains('is-active'),
      adjusted: el.classList.contains('is-adjusted'),
      sleeveClip: el.dataset.sleeveClip || '',
      clipOuter: el.dataset.clipOuter || '',
      clipPath: clip ? (clip.style.clipPath || '') : '',
      layerClipPath: getComputedStyle(el).clipPath || '',
      layerPointer: getComputedStyle(el).pointerEvents,
      rect: { x: (r.left - sr.left) / sr.width, y: (r.top - sr.top) / sr.height, w: r.width / sr.width, h: r.height / sr.height },
      natural: img ? { w: img.naturalWidth, h: img.naturalHeight } : null,
      z: getComputedStyle(el).zIndex,
    };
  });
  return {
    base: document.querySelector('#avatarCanvas')?.dataset.base || '',
    baseTee: stage.dataset.baseTee || '',
    baseTrousers: stage.dataset.baseTrousers || '',
    shoulderMask: stage.dataset.shoulderMask || '',
    canvasClipPath: document.querySelector('#avatarCanvas')?.style.clipPath || '',
    layers,
    stage: { w: sr.width, h: sr.height },
  };
})()`;

const info = () => ev(STAGE_INFO);
const layerOf = (s, cat) => s.layers.find((l) => l.cat === cat) || null;

// 把 clip-path: polygon(...) 的百分比换算回舞台坐标（x,y ∈ 0..1）。
function parseClipPolygon(clipPath, topRect) {
  const m = /polygon\(([^)]*)\)/.exec(clipPath || '');
  if (!m) return null;
  return m[1].split(',').map((part) => {
    const m2 = /([-\d.]+)%\s+([-\d.]+)%/.exec(part.trim());
    if (!m2) throw new Error('bad clip point: ' + part);
    return {
      x: topRect.x + (Number(m2[1]) / 100) * topRect.w,
      y: topRect.y + (Number(m2[2]) / 100) * topRect.h,
    };
  });
}

// 底模肩部遮罩直接按舞台百分比写在 #avatarCanvas 上，换算成舞台坐标（0..1）。
function parseStageClipPolygon(clipPath) {
  const m = /polygon\(([^)]*)\)/.exec(clipPath || '');
  if (!m) return null;
  return m[1].split(',').map((part) => {
    const m2 = /([-\d.]+)%\s+([-\d.]+)%/.exec(part.trim());
    if (!m2) throw new Error('bad stage clip point: ' + part);
    return { x: Number(m2[1]) / 100, y: Number(m2[2]) / 100 };
  });
}

// 多边形在舞台 y 行上的水平覆盖范围。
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

async function shot(name) {
  await ev('document.querySelector(".avatar-stage")?.scrollIntoView({ block: "center" })');
  await sleep(320);
  const file = path.join(SHOT_DIR, name);
  await c.screenshot(file);
  return file;
}

// 舞台局部放大截图（默认取肩部/领口区域），用于人工复核裸肩是否被盖住。
async function shotShoulder(name, { stageX = 0.28, stageY = 0.14, stageW = 0.44, stageH = 0.22 } = {}) {
  await ev('document.querySelector(".avatar-stage")?.scrollIntoView({ block: "center" })');
  await sleep(320);
  // clip 用的是页面坐标：视口内的 rect 要加上当前滚动偏移。
  const r = await ev('(() => { const s = document.querySelector(".avatar-stage").getBoundingClientRect(); return { left: s.left + window.scrollX, top: s.top + window.scrollY, width: s.width, height: s.height }; })()');
  const res = await c.send('Page.captureScreenshot', {
    format: 'png',
    fromSurface: true,
    clip: { x: r.left + stageX * r.width, y: r.top + stageY * r.height, width: stageW * r.width, height: stageH * r.height, scale: 3 },
  });
  fs.writeFileSync(path.join(SHOT_DIR, name), Buffer.from(res.data, 'base64'));
}

async function dragTop() {
  // 切到上装分类，让 top 图层可拖；在外套遮挡之外（原本袖子所在、现在已被裁掉的区域）按下也能拖。
  await click('[data-action="avatar-slot"][data-cat="top"]');
  await c.waitFor('document.querySelector(\'.avatar-layer[data-cat="top"]\').classList.contains("is-active")', { timeout: 5000 });
  await ev('document.querySelector(".avatar-stage").scrollIntoView({ block: "center" })');
  await sleep(350);
  const before = await info();
  const top = layerOf(before, 'top');
  const r = await ev('(() => { const s = document.querySelector(".avatar-stage").getBoundingClientRect(); return { left: s.left, top: s.top, width: s.width, height: s.height }; })()');
  // 舞台坐标 (top.rect.x + 0.03, 0.40)：落在 top 图层完整盒子里，但已经在外套轮廓之外（被裁掉不可见）。
  const x = r.left + (top.rect.x + 0.03) * r.width;
  const y = r.top + 0.40 * r.height;
  await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await c.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  for (let i = 1; i <= 3; i++) {
    await c.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: x + i * 8, y: y + i * 2, button: 'left', buttons: 1 });
    await sleep(40);
  }
  await c.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: x + 24, y: y + 6, button: 'left', buttons: 0, clickCount: 1 });
  await sleep(350);
  return { before, after: await info() };
}

try {
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  ev = c.evaluate;
  await c.send('DOM.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")', { timeout: 15000 });
  await ev(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='Overlay Sleeves'; document.querySelector('#authEmail').value='overlay-sleeves-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  await click('[data-action="load-sample"]');
  await c.waitFor('document.querySelectorAll(".stat").length === 3', { timeout: 15000 });
  // 等“已加入示例单品”的 toast 消失，截图更干净。
  await c.waitFor('!document.querySelector(".toast.show")', { timeout: 8000 });

  await ev('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector("#avatarCanvas") && !!document.querySelector(".avatar-stage")', { timeout: 12000 });
  await c.waitFor('document.querySelector("#avatarCanvas")?.classList.contains("is-ready")', { timeout: 15000 });
  await sleep(300);

  const empty = await info();
  ok('快速叠穿初始：无 AI 配置下直接进人台，底模为 T 恤 + 长裤', empty.base === 'full' && empty.layers.length === 0 && !(await ev('!!document.querySelector(".avatar-mode-switch")')), JSON.stringify({ base: empty.base, layers: empty.layers.length }));

  // ---------- 1. 燕麦色圆领毛衣单穿 ----------
  await pick('top', '燕麦色圆领毛衣');
  const sweaterAlone = await info();
  const topAlone = layerOf(sweaterAlone, 'top');
  ok('毛衣单穿：底模 base-trousers，上装不裁剪，无肩部遮罩', sweaterAlone.base === 'base-trousers' && sweaterAlone.baseTee === '0' && sweaterAlone.baseTrousers === '1' && !!topAlone && topAlone.sleeveClip === '0' && !/polygon/.test(topAlone.clipPath) && sweaterAlone.shoulderMask === '0' && sweaterAlone.canvasClipPath === '', JSON.stringify({ base: sweaterAlone.base, clip: topAlone?.sleeveClip, clipPath: topAlone?.clipPath, shoulderMask: sweaterAlone.shoulderMask }));
  await shot('01-sweater-alone.png');

  // ---------- 2. 燕麦色圆领毛衣 + 黑色长款大衣 ----------
  await pick('outer', '黑色长款大衣');
  const withCoat = await info();
  const topCoat = layerOf(withCoat, 'top');
  const outerCoat = layerOf(withCoat, 'outer');
  ok('毛衣 + 长大衣：选中外套后 top 图层被裁剪（sleeveClip=1，clip-path polygon）', !!topCoat && topCoat.sleeveClip === '1' && /^polygon\(/.test(topCoat.clipPath) && topCoat.clipOuter === '黑色长款大衣', JSON.stringify({ clip: topCoat?.sleeveClip, clipOuter: topCoat?.clipOuter, clipPath: (topCoat?.clipPath || '').slice(0, 60) }));
  ok('毛衣 + 长大衣：底模为 base-trousers，没有露出白 T 恤', withCoat.base === 'base-trousers' && withCoat.baseTee === '0' && withCoat.baseTrousers === '1', JSON.stringify({ base: withCoat.base, tee: withCoat.baseTee, trousers: withCoat.baseTrousers }));
  ok('毛衣 + 长大衣：top 图层盒子和未裁剪时一致（拖拽热区/缩放基准不变），裁剪只加在可视容器上', !!topAlone && Math.abs(topCoat.rect.x - topAlone.rect.x) < 1e-6 && Math.abs(topCoat.rect.y - topAlone.rect.y) < 1e-6 && Math.abs(topCoat.rect.w - topAlone.rect.w) < 1e-6 && Math.abs(topCoat.rect.h - topAlone.rect.h) < 1e-6 && topCoat.layerClipPath === 'none' && topCoat.z === '20' && outerCoat?.z === '30', JSON.stringify({ topBefore: topAlone?.rect, topAfter: topCoat?.rect, layerClip: topCoat?.layerClipPath, z: [topCoat?.z, outerCoat?.z] }));

  const poly = parseClipPolygon(topCoat.clipPath, topCoat.rect);
  const outerX0 = outerCoat.rect.x;
  const outerX1 = outerCoat.rect.x + outerCoat.rect.w;
  let withinOuter = true;
  for (let y = 0.22; y <= 0.50; y += 0.01) {
    const span = xSpanAt(poly, y);
    if (!span) { withinOuter = false; break; }
    if (span[0] < outerX0 - 0.002 || span[1] > outerX1 + 0.002) { withinOuter = false; break; }
  }
  ok('毛衣 + 长大衣：领口以下每一行的保留范围都落在外套轮廓内，米色袖子不再伸出大衣两侧', withinOuter && poly.length >= 8, JSON.stringify({ points: poly.length, outerX: [outerX0.toFixed(3), outerX1.toFixed(3)] }));
  const topX0 = topCoat.rect.x;
  const topX1 = topCoat.rect.x + topCoat.rect.w;
  // 人台肩宽实测约 0.245（最宽 0.249），舞台横向约 0.382..0.628；肩部保留宽度必须 >= 0.23 且把这段盖住，
  // 否则底模 base-trousers 的裸肩会从外套肩部两侧露出来。
  const SHOULDER = [0.382, 0.628];
  const shoulderRows = [0.21, 0.22, 0.24, 0.26, 0.28, 0.30];
  const shoulderSpans = shoulderRows.map((y) => xSpanAt(poly, y));
  const shoulderCovers = shoulderSpans.every((s) => s && s[1] - s[0] >= 0.23 && s[0] <= SHOULDER[0] + 0.002 && s[1] >= SHOULDER[1] - 0.002);
  ok('毛衣 + 长大衣：肩部保留宽度 >= 0.23 且覆盖人台肩宽 0.382..0.628，不再露裸肩', shoulderCovers, JSON.stringify({ rows: shoulderRows.map((y, i) => [y, +shoulderSpans[i][0].toFixed(3), +shoulderSpans[i][1].toFixed(3), +(shoulderSpans[i][1] - shoulderSpans[i][0]).toFixed(3)]) }));
  // 进入外套袖子后（长款大衣约 y>=0.32 宽过肩宽）：重新严格按外套轮廓裁剪，不能变回整条袖子外露。
  const sleeveRows = [0.36, 0.40, 0.44, 0.48];
  const sleeveSpans = sleeveRows.map((y) => xSpanAt(poly, y));
  const sleevesClipped = sleeveSpans.every((s) => s && s[0] >= outerX0 - 0.002 && s[1] <= outerX1 + 0.002 && s[1] - s[0] < topCoat.rect.w - 0.02);
  ok('毛衣 + 长大衣：袖子区仍严格裁到外套轮廓内，不重新露出整条毛衣袖子', sleevesClipped, JSON.stringify({ rows: sleeveRows.map((y, i) => [y, +sleeveSpans[i][0].toFixed(3), +sleeveSpans[i][1].toFixed(3), +(sleeveSpans[i][1] - sleeveSpans[i][0]).toFixed(3)]) }));
  // 领口自然：肩部窗口是一条可辨认的毛衣领口/肩线（约人台肩宽），不是窄线，也没有超过肩宽太多。
  const row21 = xSpanAt(poly, 0.21);
  ok('毛衣 + 长大衣：领口/肩部窗口约人台肩宽，既不是窄线也不超过人台肩宽太多', row21 && row21[1] - row21[0] >= 0.23 && row21[1] - row21[0] <= 0.28 && row21[0] > topX0 + 0.02 && row21[1] < topX1 - 0.02, JSON.stringify({ row021: row21.map((v) => v.toFixed(3)), w: (row21[1] - row21[0]).toFixed(3), topX: [topX0.toFixed(3), topX1.toFixed(3)] }));
  // 底模肩部遮罩：外套+上装时，底模只在外套肩线轮廓内保留（其余裸肩隐藏），头颈与外套下方保持全幅。
  const basePoly = parseStageClipPolygon(withCoat.canvasClipPath);
  const baseRows = {};
  let baseMaskOk = withCoat.shoulderMask === '1' && !!basePoly && basePoly.length >= 8;
  if (baseMaskOk) {
    for (const y of [0.15, 0.24, 0.40, 0.60]) baseRows[y] = xSpanAt(basePoly, y);
    baseMaskOk = !!baseRows[0.15] && !!baseRows[0.24] && !!baseRows[0.40] && !!baseRows[0.60]
      && baseRows[0.15][0] < 0.002 && baseRows[0.15][1] > 0.998
      && baseRows[0.24][0] >= outerX0 + 0.03 && baseRows[0.24][1] <= outerX1 - 0.03
      && baseRows[0.40][0] < 0.002 && baseRows[0.40][1] > 0.998
      && baseRows[0.60][0] < 0.002 && baseRows[0.60][1] > 0.998;
  }
  ok('毛衣 + 长大衣：底模肩部遮罩生效，裸肩被藏进外套轮廓，头颈/外套下方保持全幅', baseMaskOk, JSON.stringify({ shoulderMask: withCoat.shoulderMask, rows: baseRows }));
  await shot('02-sweater-longcoat.png');
  await shotShoulder('02-sweater-longcoat-shoulders.png');

  // 2b. 被裁掉（不可见）的区域仍然能拖：验证没有改变手调位移/缩放体验。
  const dragged = await dragTop();
  const topAfterDrag = layerOf(dragged.after, 'top');
  const moved = topAfterDrag && Math.abs(topAfterDrag.rect.x - topCoat.rect.x) > 0.005;
  const realignShown = await ev('(() => { const b = document.querySelector("[data-avatar-realign]"); return !!b && !b.hidden; })()');
  ok('毛衣 + 长大衣：在已裁掉的袖子区域按下仍能拖动 top 图层（位移生效、回正按钮出现）', !!topAfterDrag && topAfterDrag.adjusted && moved && realignShown && topAfterDrag.sleeveClip === '1' && /^polygon\(/.test(topAfterDrag.clipPath), JSON.stringify({ adjusted: topAfterDrag?.adjusted, before: topCoat.rect.x.toFixed(4), after: topAfterDrag?.rect.x.toFixed(4), realignShown, clip: topAfterDrag?.sleeveClip }));
  // 回正：位置回到原位，裁剪仍然跟着外套。
  await click('[data-avatar-realign]');
  await sleep(350);
  const realigned = await info();
  const topRealigned = layerOf(realigned, 'top');
  ok('毛衣 + 长大衣：回正后回到原位，裁剪仍生效', !!topRealigned && !topRealigned.adjusted && Math.abs(topRealigned.rect.x - topCoat.rect.x) < 1e-3 && topRealigned.sleeveClip === '1' && /^polygon\(/.test(topRealigned.clipPath), JSON.stringify({ adjusted: topRealigned?.adjusted, x: topRealigned?.rect.x.toFixed(4), clip: topRealigned?.sleeveClip }));

  // 2c. 取消外套：裁剪立即撤销；重新选回外套：裁剪恢复。
  await click('[data-action="avatar-slot"][data-cat="outer"]');
  await c.waitFor('!!document.querySelector(".avatar-none")', { timeout: 5000 });
  await click('.avatar-none');
  await c.waitFor('!document.querySelector(\'.avatar-layer[data-cat="outer"]\')', { timeout: 8000 });
  await sleep(250);
  const cleared = await info();
  const topCleared = layerOf(cleared, 'top');
  ok('取消外套后 top 图层恢复完整、裁剪撤销，底模肩部遮罩也清除', !!topCleared && topCleared.sleeveClip === '0' && !/polygon/.test(topCleared.clipPath) && Math.abs(topCleared.rect.w - topAlone.rect.w) < 1e-3 && cleared.shoulderMask === '0' && cleared.canvasClipPath === '', JSON.stringify({ clip: topCleared?.sleeveClip, clipPath: topCleared?.clipPath, shoulderMask: cleared.shoulderMask, canvasClip: cleared.canvasClipPath }));
  await pick('outer', '黑色长款大衣');
  const recoated = await info();
  ok('重新选回外套后 top 图层再次被裁剪，底模肩部遮罩恢复', layerOf(recoated, 'top')?.sleeveClip === '1' && /^polygon\(/.test(layerOf(recoated, 'top')?.clipPath || '') && recoated.shoulderMask === '1' && /^polygon\(/.test(recoated.canvasClipPath), JSON.stringify({ clip: layerOf(recoated, 'top')?.sleeveClip, shoulderMask: recoated.shoulderMask }));

  // ---------- 3. 黑色长款大衣单穿 / 配裤 ----------
  await resetAll();
  await pick('outer', '黑色长款大衣');
  const coatAlone = await info();
  ok('黑色长款大衣单穿：无 top 图层、底模 full（白 T 恤打底）、无肩部遮罩，外套正常显示', coatAlone.base === 'full' && !!layerOf(coatAlone, 'outer') && !layerOf(coatAlone, 'top') && coatAlone.layers.length === 1 && coatAlone.shoulderMask === '0' && coatAlone.canvasClipPath === '', JSON.stringify({ base: coatAlone.base, cats: coatAlone.layers.map((l) => l.cat), shoulderMask: coatAlone.shoulderMask }));
  await shot('03-longcoat-alone.png');

  await pick('bottom', '深灰直筒裤');
  const coatTrousers = await info();
  ok('黑色长款大衣 + 长裤：底模 tee（不露长裤底模），外套与长裤正常叠放', coatTrousers.base === 'tee' && !!layerOf(coatTrousers, 'outer') && !!layerOf(coatTrousers, 'bottom') && !layerOf(coatTrousers, 'top'), JSON.stringify({ base: coatTrousers.base, cats: coatTrousers.layers.map((l) => l.cat) }));
  await shot('04-longcoat-trousers.png');

  // ---------- 4. 毛衣单穿 / 配裤（无外套时不裁剪） ----------
  await resetAll();
  await pick('top', '燕麦色圆领毛衣');
  const s1 = await info();
  ok('毛衣单穿（重置后）：底模 base-trousers，不裁剪', s1.base === 'base-trousers' && layerOf(s1, 'top')?.sleeveClip === '0', JSON.stringify({ base: s1.base, clip: layerOf(s1, 'top')?.sleeveClip }));
  await pick('bottom', '深灰直筒裤');
  const s2 = await info();
  ok('毛衣 + 长裤：底模 base（素体被上装/下装盖住），上装不裁剪、叠放正常', s2.base === 'base' && layerOf(s2, 'top')?.sleeveClip === '0' && !!layerOf(s2, 'bottom') && s2.layers.length === 2, JSON.stringify({ base: s2.base, clip: layerOf(s2, 'top')?.sleeveClip, cats: s2.layers.map((l) => l.cat) }));
  await shot('05-sweater-trousers.png');

  // ---------- 5. 卫衣单穿 / 配裤（无外套时不裁剪） ----------
  await resetAll();
  await pick('top', '灰色连帽卫衣');
  const h1 = await info();
  ok('连帽卫衣单穿：底模 base-trousers，不裁剪', h1.base === 'base-trousers' && layerOf(h1, 'top')?.sleeveClip === '0', JSON.stringify({ base: h1.base, clip: layerOf(h1, 'top')?.sleeveClip }));
  await shot('06-hoodie-alone.png');
  await pick('bottom', '浅灰束脚卫裤');
  const h2 = await info();
  ok('连帽卫衣 + 卫裤：底模 base，不裁剪', h2.base === 'base' && layerOf(h2, 'top')?.sleeveClip === '0' && !!layerOf(h2, 'bottom'), JSON.stringify({ base: h2.base, clip: layerOf(h2, 'top')?.sleeveClip }));
  await shot('07-hoodie-trousers.png');

  // ---------- 6. 短外套 + 上装 ----------
  await resetAll();
  await pick('top', '燕麦色圆领毛衣');
  await pick('outer', '藏青色西装外套');
  const blazer = await info();
  const topBlazer = layerOf(blazer, 'top');
  const outerBlazer = layerOf(blazer, 'outer');
  ok('毛衣 + 藏青西装外套：top 被裁剪，底模 base-trousers', blazer.base === 'base-trousers' && topBlazer?.sleeveClip === '1' && topBlazer.clipOuter === '藏青色西装外套' && /^polygon\(/.test(topBlazer.clipPath || ''), JSON.stringify({ base: blazer.base, clip: topBlazer?.sleeveClip, clipOuter: topBlazer?.clipOuter }));
  const polyB = parseClipPolygon(topBlazer.clipPath, topBlazer.rect);
  const topBx0 = topBlazer.rect.x;
  const topBx1 = topBlazer.rect.x + topBlazer.rect.w;
  let blazerWithin = true;
  for (let y = 0.21; y <= 0.50; y += 0.02) {
    const span = xSpanAt(polyB, y);
    if (!span || span[0] < outerBlazer.rect.x - 0.002 || span[1] > outerBlazer.rect.x + outerBlazer.rect.w + 0.002) { blazerWithin = false; break; }
  }
  ok('毛衣 + 藏青西装外套：保留范围落在外套轮廓内，肩袖不会从短外套两侧整条露出、也没有横向切口', blazerWithin, JSON.stringify({ points: polyB.length }));
  const bShoulderRows = [0.21, 0.22, 0.24, 0.26, 0.28, 0.30];
  const bShoulderSpans = bShoulderRows.map((y) => xSpanAt(polyB, y));
  const bShoulderCovers = bShoulderSpans.every((s) => s && s[1] - s[0] >= 0.23 && s[0] <= SHOULDER[0] + 0.002 && s[1] >= SHOULDER[1] - 0.002);
  ok('毛衣 + 藏青西装外套：肩部保留宽度 >= 0.23 且覆盖人台肩宽，不再露裸肩', bShoulderCovers, JSON.stringify({ rows: bShoulderRows.map((y, i) => [y, +bShoulderSpans[i][0].toFixed(3), +bShoulderSpans[i][1].toFixed(3), +(bShoulderSpans[i][1] - bShoulderSpans[i][0]).toFixed(3)]) }));
  const bSleeveRows = [0.36, 0.40, 0.44, 0.48];
  const bSleeveSpans = bSleeveRows.map((y) => xSpanAt(polyB, y));
  const bSleevesClipped = bSleeveSpans.every((s) => s && s[0] >= outerBlazer.rect.x - 0.002 && s[1] <= outerBlazer.rect.x + outerBlazer.rect.w + 0.002 && s[1] - s[0] < topBlazer.rect.w - 0.02);
  ok('毛衣 + 藏青西装外套：袖子区仍按西装轮廓裁掉整条毛衣袖子', bSleevesClipped, JSON.stringify({ rows: bSleeveRows.map((y, i) => [y, +bSleeveSpans[i][0].toFixed(3), +bSleeveSpans[i][1].toFixed(3), +(bSleeveSpans[i][1] - bSleeveSpans[i][0]).toFixed(3)]) }));
  const bBasePoly = parseStageClipPolygon(blazer.canvasClipPath);
  const bBaseRows = {};
  let bBaseMaskOk = blazer.shoulderMask === '1' && !!bBasePoly && bBasePoly.length >= 8;
  if (bBaseMaskOk) {
    for (const y of [0.15, 0.24, 0.40, 0.55]) bBaseRows[y] = xSpanAt(bBasePoly, y);
    bBaseMaskOk = !!bBaseRows[0.15] && !!bBaseRows[0.24] && !!bBaseRows[0.40] && !!bBaseRows[0.55]
      && bBaseRows[0.15][0] < 0.002 && bBaseRows[0.15][1] > 0.998
      && bBaseRows[0.24][0] >= outerBlazer.rect.x + 0.03 && bBaseRows[0.24][1] <= outerBlazer.rect.x + outerBlazer.rect.w - 0.03
      && bBaseRows[0.40][0] < 0.002 && bBaseRows[0.40][1] > 0.998
      && bBaseRows[0.55][0] < 0.002 && bBaseRows[0.55][1] > 0.998;
  }
  ok('毛衣 + 藏青西装外套：底模肩部遮罩生效，裸肩被藏进西装轮廓，头颈/外套下方保持全幅', bBaseMaskOk, JSON.stringify({ shoulderMask: blazer.shoulderMask, rows: bBaseRows }));
  await shot('08-sweater-blazer.png');
  await shotShoulder('08-sweater-blazer-shoulders.png');

  await resetAll();
  await pick('top', '灰色连帽卫衣');
  await pick('outer', '深蓝色牛仔外套');
  const denim = await info();
  const topDenim = layerOf(denim, 'top');
  const outerDenim = layerOf(denim, 'outer');
  ok('卫衣 + 深蓝牛仔外套：top 被裁剪，底模 base-trousers', denim.base === 'base-trousers' && topDenim?.sleeveClip === '1' && topDenim.clipOuter === '深蓝色牛仔外套' && /^polygon\(/.test(topDenim.clipPath || ''), JSON.stringify({ base: denim.base, clip: topDenim?.sleeveClip, clipOuter: topDenim?.clipOuter }));
  const polyD = parseClipPolygon(topDenim.clipPath, topDenim.rect);
  // 卫衣自身比人台肩窄、比牛仔外套略窄：肩部靠 top 的 0.26 窗口 + 底模肩部遮罩共同盖住裸肩。
  const dShoulderRows = [0.21, 0.22, 0.24, 0.26, 0.28];
  const dShoulderSpans = dShoulderRows.map((y) => xSpanAt(polyD, y));
  const dShoulderCovers = dShoulderSpans.every((s) => s && s[1] - s[0] >= 0.23 && s[0] <= SHOULDER[0] + 0.002 && s[1] >= SHOULDER[1] - 0.002);
  ok('卫衣 + 深蓝牛仔外套：肩部保留宽度 >= 0.23 且覆盖人台肩宽，不再露裸肩', dShoulderCovers, JSON.stringify({ rows: dShoulderRows.map((y, i) => [y, +dShoulderSpans[i][0].toFixed(3), +dShoulderSpans[i][1].toFixed(3), +(dShoulderSpans[i][1] - dShoulderSpans[i][0]).toFixed(3)]) }));
  // 袖子区（牛仔外套宽过肩宽之后）仍按外套轮廓裁剪，不超出牛仔外套左右边界。
  let dWithin = true;
  for (let y = 0.30; y <= 0.52; y += 0.02) {
    const span = xSpanAt(polyD, y);
    if (!span || span[0] < outerDenim.rect.x - 0.002 || span[1] > outerDenim.rect.x + outerDenim.rect.w + 0.002) { dWithin = false; break; }
  }
  ok('卫衣 + 深蓝牛仔外套：袖子区仍被裁到牛仔外套轮廓内，不整条露出卫衣袖子', dWithin, JSON.stringify({ points: polyD.length, outerX: [+outerDenim.rect.x.toFixed(3), +(outerDenim.rect.x + outerDenim.rect.w).toFixed(3)] }));
  const dBasePoly = parseStageClipPolygon(denim.canvasClipPath);
  const dBaseRows = {};
  let dBaseMaskOk = denim.shoulderMask === '1' && !!dBasePoly && dBasePoly.length >= 8;
  if (dBaseMaskOk) {
    for (const y of [0.15, 0.22, 0.24, 0.32, 0.50]) dBaseRows[y] = xSpanAt(dBasePoly, y);
    dBaseMaskOk = !!dBaseRows[0.15] && !!dBaseRows[0.22] && !!dBaseRows[0.24] && !!dBaseRows[0.32] && !!dBaseRows[0.50]
      && dBaseRows[0.15][0] < 0.002 && dBaseRows[0.15][1] > 0.998
      && dBaseRows[0.22][0] >= outerDenim.rect.x + 0.02 && dBaseRows[0.22][1] <= outerDenim.rect.x + outerDenim.rect.w - 0.02
      && dBaseRows[0.24][0] >= outerDenim.rect.x + 0.02 && dBaseRows[0.24][1] <= outerDenim.rect.x + outerDenim.rect.w - 0.02
      && dBaseRows[0.32][0] < 0.002 && dBaseRows[0.32][1] > 0.998
      && dBaseRows[0.50][0] < 0.002 && dBaseRows[0.50][1] > 0.998;
  }
  ok('卫衣 + 深蓝牛仔外套：底模肩部遮罩把裸肩藏进牛仔外套轮廓，头颈/外套下方保持全幅', dBaseMaskOk, JSON.stringify({ shoulderMask: denim.shoulderMask, rows: dBaseRows }));
  await shot('09-hoodie-denim.png');
  await shotShoulder('09-hoodie-denim-shoulders.png');

  // ---------- 6b. 其他外套版型（风衣/羽绒服/针织开衫/高领打底）也走同一套轮廓裁剪 ----------
  await resetAll();
  await pick('top', '燕麦色圆领毛衣');
  await pick('outer', '卡其色风衣');
  const trench = await info();
  ok('毛衣 + 卡其色风衣：top 同样按风衣轮廓裁剪', layerOf(trench, 'top')?.sleeveClip === '1' && /^polygon\(/.test(layerOf(trench, 'top')?.clipPath || '') && trench.base === 'base-trousers', JSON.stringify({ clip: layerOf(trench, 'top')?.sleeveClip, base: trench.base }));
  await shot('10-sweater-trench.png');

  await resetAll();
  await pick('top', '燕麦色圆领毛衣');
  await pick('outer', '米白色羽绒服');
  const puffer = await info();
  ok('毛衣 + 米白色羽绒服：top 同样按羽绒服轮廓裁剪', layerOf(puffer, 'top')?.sleeveClip === '1' && /^polygon\(/.test(layerOf(puffer, 'top')?.clipPath || ''), JSON.stringify({ clip: layerOf(puffer, 'top')?.sleeveClip }));
  await shot('11-sweater-puffer.png');

  await resetAll();
  await pick('top', '燕麦色圆领毛衣');
  await pick('outer', '浅灰薄款针织开衫');
  const openCardigan = await info();
  ok('毛衣 + 浅灰薄款针织开衫：top 被裁剪但仍保留在开襟区域内', layerOf(openCardigan, 'top')?.sleeveClip === '1' && /^polygon\(/.test(layerOf(openCardigan, 'top')?.clipPath || ''), JSON.stringify({ clip: layerOf(openCardigan, 'top')?.sleeveClip }));
  await shot('12-sweater-open-cardigan.png');

  await resetAll();
  await pick('top', '黑色高领打底');
  await pick('outer', '黑色长款大衣');
  const turtleneck = await info();
  ok('高领打底 + 黑色长款大衣：top 被裁剪、底模 base-trousers、无 JS 错误', layerOf(turtleneck, 'top')?.sleeveClip === '1' && turtleneck.base === 'base-trousers', JSON.stringify({ clip: layerOf(turtleneck, 'top')?.sleeveClip, base: turtleneck.base }));
  await shot('13-turtleneck-longcoat.png');

  // ---------- 7. 全程无 JS 错误 ----------
  ok('整段快速叠穿流程无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));

  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nOVERLAY SLEEVES RESULT ${results.length - failed}/${results.length}`);
  if (failed) process.exitCode = 1;
  console.log('shots:', SHOT_DIR);
} catch (err) {
  console.error('OVERLAY SLEEVES FAILED', err.message);
  console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => '') || '').slice(0, 1600));
  console.log('errors:', c?.errors || []);
  if (c) await c.screenshot(path.join(SHOT_DIR, 'failure.png')).catch(() => {});
  console.log('shots:', SHOT_DIR);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  CHILD.kill('SIGTERM');
  await sleep(200);
  try { CHILD.kill('SIGKILL'); } catch {}
  if (process.exitCode) console.log('kept tmp dir:', TMP);
  else { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
}
