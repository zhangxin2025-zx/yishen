// E3：AI 真人上身图不再把 data URI 塞进 DOM。
// 虚拟模特用 /api/ai/renders/<key> 短地址；用我的照片时用临时 blob 地址，离开试衣页即释放。
// 自己起临时 server + Chrome；AI 请求用 CDP 本地拦截，不消耗真实额度。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-tryon-url-'));
const OUT = path.join(TMP, 'shots');
const PERSON_FILE = path.join(TMP, 'person.webp');
fs.mkdirSync(OUT, { recursive: true });
fs.copyFileSync(path.join(ROOT, 'assets/models/xiaohe.webp'), PERSON_FILE);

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
const env = {
  ...process.env,
  PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite'),
  YISHEN_AI_BASE_URL: 'https://mock.invalid/v1', YISHEN_AI_KEY: 'test-key-not-real',
  YISHEN_AI_VISION_MODEL: 'mock-vision', YISHEN_AI_IMAGE_MODEL: 'mock-image', YISHEN_AI_DAILY_LIMIT: '30',
  YISHEN_AI_USER_DAILY_LIMIT: '30', YISHEN_AI_NEW_USER_DAILY_LIMIT: '30',
};
const CHILD = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let SERVER_OUT = '';
CHILD.stdout.on('data', (d) => { SERVER_OUT += d; });
CHILD.stderr.on('data', (d) => { SERVER_OUT += d; });

const results = [];
const ok = (name, cond, detail = '') => {
  results.push(!!cond);
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};
const RENDER_KEY = 'ab'.repeat(16);
let c;

try {
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {}
    await sleep(150);
  }
  if (!ready) throw new Error('server did not start: ' + SERVER_OUT.slice(-400));
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  await c.send('DOM.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  await c.evaluate(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='Tryon URL'; document.querySelector('#authEmail').value='tryon-url-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="load-sample"]').click()`);
  await c.waitFor('document.querySelectorAll(".stat").length === 3', { timeout: 20000 });

  // 点“直接给我搭一套”，再进 AI 真人试衣页。
  await c.evaluate(`document.querySelector('[data-action="recommend"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="open-tryon"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 真人上身图\\"]")', { timeout: 12000 });

  const resultPng = await c.evaluate(`(() => { const cv=document.createElement('canvas'); cv.width=320; cv.height=480; const x=cv.getContext('2d'); x.fillStyle='#e8d8c3'; x.fillRect(0,0,320,480); x.fillStyle='#b24f2d'; x.fillRect(70,130,180,240); x.fillStyle='#2b2620'; x.fillRect(120,50,80,70); return cv.toDataURL('image/png'); })()`);
  const resultJpeg = await c.evaluate(`(() => { const cv=document.createElement('canvas'); cv.width=240; cv.height=360; const x=cv.getContext('2d'); x.fillStyle='#d9c7ad'; x.fillRect(0,0,240,360); x.fillStyle='#4f6b52'; x.fillRect(55,90,130,200); x.fillStyle='#2b2620'; x.fillRect(85,35,70,55); return cv.toDataURL('image/jpeg', 0.9); })()`);
  const renderedPngBytes = Buffer.from(resultPng.split(',')[1], 'base64');
  let tryonRequests = 0;
  let renderGets = 0;
  let modes = [];
  await c.send('Fetch.enable', { patterns: [
    { urlPattern: '*api/ai/tryon*', requestStage: 'Request' },
    { urlPattern: '*api/ai/renders/*', requestStage: 'Request' },
  ] });
  c.on('Fetch.requestPaused', async ({ requestId, request }) => {
    try {
      if (request.url.includes('/api/ai/renders/')) {
        renderGets += 1;
        await c.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Cache-Control', value: 'no-store' }],
          body: renderedPngBytes.toString('base64'),
        });
        return;
      }
      if (request.url.includes('/api/ai/tryon')) {
        tryonRequests += 1;
        let body = {};
        try { body = JSON.parse(request.postData || '{}'); } catch {}
        const own = !body.modelId;
        modes.push(own ? 'own' : 'virtual');
        const payload = own
          ? { image: resultJpeg, remaining: 28, renderKey: '', modelId: '' }
          : { image: resultPng, remaining: 29, renderKey: RENDER_KEY, modelId: body.modelId || '' };
        await c.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
          body: Buffer.from(JSON.stringify(payload)).toString('base64'),
        });
        return;
      }
      await c.send('Fetch.continueRequest', { requestId });
    } catch (err) { console.error('mock handler error', err.message); }
  });

  // 1) 虚拟模特：DOM 里是 /api/ai/renders/<renderKey>，不是 data:image。
  await c.waitFor('!!document.querySelector("[data-action=tryon-run]") && !document.querySelector("[data-action=tryon-run]").disabled', { timeout: 20000 });
  await c.evaluate(`document.querySelector('[data-action="tryon-run"]').click()`);
  await c.waitFor('!!document.querySelector(".tryon-result img")', { timeout: 20000 });
  await c.waitFor('document.querySelector(".tryon-result img")?.naturalWidth > 0', { timeout: 15000 });
  const virtualUi = await c.evaluate(`(async () => {
    const img = document.querySelector('.tryon-result img');
    const r = await fetch(img.src);
    return { src: img.getAttribute('src'), absolute: img.src, naturalWidth: img.naturalWidth, ct: r.headers.get('content-type'), bytes: (await r.arrayBuffer()).byteLength, hasDataImage: document.body.innerHTML.includes('data:image'), saveButtons: [...document.querySelectorAll('.tryon-result-actions button')].map(x => x.innerText.trim()) };
  })()`);
  ok('虚拟模特试穿结果用短地址，不再把 data URI 塞进 DOM', virtualUi.src.startsWith('/api/ai/renders/' + RENDER_KEY) && !virtualUi.src.startsWith('data:') && virtualUi.naturalWidth > 0 && virtualUi.ct === 'image/png' && virtualUi.bytes === renderedPngBytes.length && !virtualUi.hasDataImage, JSON.stringify(virtualUi));
  ok('虚拟模特结果仍提供存进图鉴和保存图片', virtualUi.saveButtons.includes('存进图鉴') && virtualUi.saveButtons.includes('保存图片'), JSON.stringify(virtualUi.saveButtons));
  await c.screenshot(path.join(OUT, '01-virtual-result.png'));

  // 2) 用我的照片：DOM 里是 blob: 临时地址，图片能读、页面里没有 data:image。
  await c.evaluate(`document.querySelector('[data-action="tryon-model"][data-model="own"]').click()`);
  await c.waitFor('!!document.querySelector("#tryonPhoto")', { timeout: 8000 });
  const { root } = await c.send('DOM.getDocument', { depth: 1 });
  const { nodeId } = await c.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#tryonPhoto' });
  if (!nodeId) throw new Error('missing #tryonPhoto');
  await c.send('DOM.setFileInputFiles', { nodeId, files: [PERSON_FILE] });
  await c.waitFor('!!document.querySelector(".tryon-person img")', { timeout: 10000 });
  await c.waitFor('!!document.querySelector("[data-action=tryon-run]") && !document.querySelector("[data-action=tryon-run]").disabled', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="tryon-run"]').click()`);
  await c.waitFor('document.querySelector(".tryon-result img")?.getAttribute("src")?.startsWith("blob:")', { timeout: 20000 });
  await c.waitFor('document.querySelector(".tryon-result img")?.naturalWidth > 0', { timeout: 10000 });
  const ownUi = await c.evaluate(`(() => {
    const img = document.querySelector('.tryon-result img');
    const blobUrl = img.getAttribute('src');
    return { src: blobUrl, naturalWidth: img.naturalWidth, hasDataImage: document.querySelector('.tryon-result')?.innerHTML.includes('data:image') || false, saveButtons: [...document.querySelectorAll('.tryon-result-actions button')].map(x => x.innerText.trim()) };
  })()`);
  ok('用我的照片的试穿结果使用 blob 地址，结果区域里没有 data:image', ownUi.src.startsWith('blob:') && ownUi.naturalWidth > 0 && !ownUi.hasDataImage, JSON.stringify(ownUi));
  ok('用我的照片仍能保存图片，但不会出现“存进图鉴”', ownUi.saveButtons.includes('保存图片') && !ownUi.saveButtons.includes('存进图鉴'), JSON.stringify(ownUi.saveButtons));
  await c.screenshot(path.join(OUT, '02-own-result.png'));

  // 离开试衣页应释放 blob 地址。
  await c.evaluate(`document.querySelector('.screen [data-action="close-screen"]').click()`);
  await c.waitFor('!document.querySelector(".screen")', { timeout: 10000 });
  // 用 img 再加载一次验证地址已释放：释放后应触发 onerror。（fetch(blob:) 会被当前 connect-src 策略拦住，不能用它判断。）
  const revoked = await c.evaluate(`new Promise((resolve) => { const img = new Image(); img.onload = () => resolve('still-available'); img.onerror = () => resolve('revoked'); img.src = ${JSON.stringify(ownUi.src)}; })`);
  ok('关闭试衣页后释放临时 blob 地址', revoked === 'revoked', revoked);
  ok('两次试穿请求分别走虚拟模特和我的照片', tryonRequests === 2 && modes.join(',') === 'virtual,own', JSON.stringify({ tryonRequests, modes, renderGets }));
  ok('渲染短地址确实被请求过，且没有 JS 运行时错误', renderGets >= 1 && c.errors.length === 0, JSON.stringify({ renderGets, errors: c.errors.slice(0, 3) }));
} catch (err) {
  console.error('TRYON URL FAILED', err.message);
  try { console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => ''))?.slice(0, 900)); } catch {}
  console.log('errors:', c?.errors || []);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  CHILD.kill('SIGTERM');
  await sleep(200);
  try { CHILD.kill('SIGKILL'); } catch {}
  if (!process.exitCode) {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  } else {
    console.log('kept tmp dir:', TMP);
  }
  const passed = results.filter(Boolean).length;
  console.log(`\nTRYON URL RESULT ${passed}/${results.length}`);
}
