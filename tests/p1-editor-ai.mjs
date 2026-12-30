// 审计 P4：选图后默认由 AI 自动填好单品，确认后一次保存；保存后只补抠图，不重复识别。
// 自己起临时 server + Chrome；AI 请求用 CDP 本地拦截，不消耗真实额度。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-editor-ai-'));
const FILE = path.join(TMP, 'coat.webp');
fs.copyFileSync(path.join(ROOT, 'assets/models/xiaohe.webp'), FILE);
async function freePort() { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }
const PORT = await freePort();
let CHROME_PORT = await freePort();
while (CHROME_PORT === PORT) CHROME_PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: {
    ...process.env, PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite'),
    // 假配置；AI 请求会在到达网络前被 Fetch 拦截。
    YISHEN_AI_BASE_URL: 'https://mock.invalid/v1', YISHEN_AI_KEY: 'test-key-not-real',
    YISHEN_AI_VISION_MODEL: 'mock-vision', YISHEN_AI_IMAGE_MODEL: 'mock-image', YISHEN_AI_DAILY_LIMIT: '30',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOut = '';
child.stdout.on('data', (d) => { serverOut += d; });
child.stderr.on('data', (d) => { serverOut += d; });
const results = [];
const ok = (name, cond, detail = '') => { results.push(!!cond); console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); };
let c;
try {
  let ready = false;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {} await sleep(150); }
  if (!ready) throw new Error('server did not start: ' + serverOut.slice(-300));
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  await c.send('DOM.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  await c.evaluate(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='Editor AI'; document.querySelector('#authEmail').value='editor-ai-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  await c.evaluate('location.hash = "#/closet"');
  await c.waitFor('!!document.querySelector("[data-action=add-item]")', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="add-item"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=添加单品]") && !!document.querySelector("#photoLibrary")', { timeout: 10000 });

  const transparent = await c.evaluate(`(() => { const cv = document.createElement('canvas'); cv.width = 240; cv.height = 240; const x = cv.getContext('2d'); x.clearRect(0, 0, 240, 240); x.fillStyle = 'rgba(205,185,160,1)'; x.fillRect(50, 40, 140, 160); return cv.toDataURL('image/png'); })()`);
  let recognizeCalls = 0;
  let cutoutCalls = 0;
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*api/ai/recognize*', requestStage: 'Request' }, { urlPattern: '*api/ai/cutout*', requestStage: 'Request' }] });
  c.on('Fetch.requestPaused', async ({ requestId, request }) => {
    try {
      const headers = [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }];
      if (request.url.includes('/api/ai/recognize')) {
        recognizeCalls += 1;
        const payload = { name: '米色单排三扣羊毛大衣', category: 'outer', color: '米色', warmth: 4, occasions: ['日常', '通勤', '面试'], remaining: 29 };
        await c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify(payload)).toString('base64') });
      } else if (request.url.includes('/api/ai/cutout')) {
        cutoutCalls += 1;
        await c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify({ image: transparent, remaining: 28 })).toString('base64') });
      } else {
        await c.send('Fetch.continueRequest', { requestId });
      }
    } catch (err) { console.error('mock handler error', err.message); }
  });

  const { root } = await c.send('DOM.getDocument', { depth: 1 });
  const { nodeId } = await c.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#photoLibrary' });
  if (!nodeId) throw new Error('missing #photoLibrary');
  await c.send('DOM.setFileInputFiles', { nodeId, files: [FILE] });

  // 选图后不需要点任何 AI 按钮，字段应自动填好。
  await c.waitFor('document.querySelector("#itemName")?.value === "米色单排三扣羊毛大衣"', { timeout: 15000 });
  await c.waitFor('document.querySelector("[data-action=save-edit]")?.disabled === false', { timeout: 10000 });
  const filled = await c.evaluate(`({
    name: document.querySelector('#itemName')?.value,
    category: document.querySelector('.screen [data-action=pick-category].is-active')?.dataset.value,
    color: document.querySelector('.screen [data-action=pick-color].is-active')?.dataset.value,
    warmth: document.querySelector('.screen [data-action=pick-warmth].is-active')?.dataset.value,
    occasions: [...document.querySelectorAll('.screen [data-action=toggle-occ].is-active')].map(x => x.dataset.value),
    hint: document.querySelector('.ai-hint')?.innerText || '',
    summary: document.querySelector('.ai-manual summary')?.innerText || '',
    saveText: document.querySelector('[data-action=save-edit]')?.innerText.trim(),
  })`);
  ok('选图后 AI 自动填好名称/类别/颜色/厚薄/场合', filled.name === '米色单排三扣羊毛大衣' && filled.category === 'outer' && filled.color === '米色' && Number(filled.warmth) === 4 && filled.occasions.includes('面试'), JSON.stringify(filled));
  ok('提示明确告诉用户 AI 已填好，确认后保存', filled.hint.includes('AI 已帮你填好') && filled.summary.includes('识别不准') && recognizeCalls === 1 && cutoutCalls === 0, JSON.stringify({ hint: filled.hint, summary: filled.summary, recognizeCalls, cutoutCalls }));

  await c.evaluate(`document.querySelector('[data-action="save-edit"]').click()`);
  await c.waitFor('!document.querySelector(".screen")', { timeout: 15000 });
  let st = null;
  let mine = null;
  for (let i = 0; i < 60; i++) {
    st = await c.evaluate('fetch("/api/state").then(r => r.json())');
    mine = st.items.find((it) => it.name === '米色单排三扣羊毛大衣');
    if (mine && !mine.aiPending && /^\/api\/photos\/[a-f0-9]{64}$/.test(mine.photo || '')) break;
    await sleep(250);
  }
  const savedPhoto = mine && mine.photo
    ? await c.evaluate(`fetch(${JSON.stringify(mine.photo)}).then(async r => ({ ct: r.headers.get('content-type'), len: (await r.arrayBuffer()).byteLength }))`)
    : { ct: '', len: 0 };
  const savedThumb = mine && mine.thumb
    ? await c.evaluate(`fetch(${JSON.stringify(mine.thumb)}).then(async r => { const blob = await r.blob(); const bmp = await createImageBitmap(blob); return { ct: r.headers.get('content-type'), len: blob.size, w: bmp.width, h: bmp.height }; })`)
    : { ct: '', len: 0, w: 0, h: 0 };
  const rawState = await c.evaluate('fetch("/api/state").then(r => r.text())');
  ok('一次保存成功，后台只补抠图并换成透明底 WebP', !!mine && !mine.aiPending && mine.category === 'outer' && mine.color === '米色' && Number(mine.warmth) === 4 && mine.occasions.includes('面试') && /^\/api\/photos\/[a-f0-9]{64}$/.test(mine.photo || '') && savedPhoto.ct === 'image/webp' && !rawState.includes('data:image'), JSON.stringify(mine && { name: mine.name, category: mine.category, photo: mine.photo.slice(0, 24), pending: mine.aiPending, ...savedPhoto, stateHasDataUri: rawState.includes('data:image') }));
  ok('保存和后台抠图后都生成约 240px 的独立缩略图', !!mine && /^\/api\/photos\/[a-f0-9]{64}$/.test(mine.thumb || '') && mine.thumb !== mine.photo && savedThumb.ct === 'image/webp' && Math.max(savedThumb.w, savedThumb.h) <= 240 && savedThumb.len < savedPhoto.len, JSON.stringify({ thumb: mine?.thumb?.slice(0, 24), ...savedThumb, photoLen: savedPhoto.len }));
  ok('保存后没有重复识别，只调用 1 次识别 + 1 次抠图', recognizeCalls === 1 && cutoutCalls === 1, `recognize=${recognizeCalls}, cutout=${cutoutCalls}`);
  ok('自建单品创建后拿到稳定编号，不再是 No.0', !!mine && Number(mine.code) > 0, JSON.stringify({ code: mine && mine.code }));

  // 审计 P6：名称已带颜色时，淘宝搜同款不重复拼接颜色。
  await c.evaluate(`document.querySelector('.item-card').click()`);
  await c.waitFor('!!document.querySelector("#itemName")', { timeout: 10000 });
  const href = await c.evaluate(`document.querySelector('.ai-search a')?.href || ''`);
  const decoded = decodeURIComponent(href);
  ok('淘宝搜同款关键词不重复颜色', decoded.includes('米色单排三扣羊毛大衣') && !decoded.includes('米色米色'), decoded);
  // E1：编辑已保存的单品时，原图是 /api/photos/... 地址；手动重新识别仍要能按需取图，不能把 data URI 写回 state。
  await c.evaluate(`document.querySelector('.ai-manual').open = true`);
  await c.evaluate(`document.querySelector('[data-action="ai-recognize"]').click()`);
  await c.waitFor(`document.querySelector('[data-action="ai-recognize"]')?.textContent.includes('重新识别') && !document.querySelector('[data-action="ai-recognize"]')?.disabled`, { timeout: 15000 });
  const edited = await c.evaluate(`(async () => ({ preview: document.querySelector('.photo-preview img')?.getAttribute('src') || '', stateText: await fetch('/api/state').then(r => r.text()) }))()`);
  ok('编辑旧单品可重新识别，原图仍是独立地址且 state 没有 data URI', recognizeCalls === 2 && /^\/api\/photos\/[a-f0-9]{64}$/.test(edited.preview) && !edited.stateText.includes('data:image'), JSON.stringify({ recognizeCalls, preview: edited.preview.slice(0, 24) }));
  await c.evaluate(`document.querySelector('[data-action="close-screen"]').click()`);
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });
  ok('无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));

  const failed = results.filter((x) => !x).length;
  console.log(`\nEDITOR AI RESULT ${results.length - failed}/${results.length}`);
  if (failed) process.exitCode = 1;
} catch (err) {
  console.error('EDITOR AI FAILED', err.message);
  console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => '') || '').slice(0, 800));
  console.log('errors:', c?.errors || []);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  child.kill('SIGTERM'); await sleep(200);
  try { child.kill('SIGKILL'); } catch {}
  if (!process.exitCode) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} } else console.log('kept tmp dir:', TMP);
}
