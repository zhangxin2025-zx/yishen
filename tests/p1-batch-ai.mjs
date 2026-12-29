// v0.5 带 AI 的批量添加：用 CDP Fetch 拦截 AI 请求，确定性验证单张失败重试与“抠图失败先保留原图”的降级。
// 自己起临时 server + 临时 SQLite + 临时 Chrome；AI 配置为假地址/假 Key，请求被本地拦截，不消耗真实额度。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-p1-batch-ai-'));
const OUT = path.join(TMP, 'shots');
const FILES = path.join(TMP, 'files');
fs.mkdirSync(OUT, { recursive: true });
fs.mkdirSync(FILES, { recursive: true });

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
const DB_FILE = path.join(TMP, 'test.sqlite');
const env = {
  ...process.env,
  PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: DB_FILE,
  // 这些都不是真实凭据：所有 AI 调用会在到达网络前被 Fetch 拦截。
  YISHEN_AI_BASE_URL: 'https://mock.invalid/v1', YISHEN_AI_KEY: 'test-key-not-real',
  YISHEN_AI_VISION_MODEL: 'mock-vision', YISHEN_AI_IMAGE_MODEL: 'mock-image', YISHEN_AI_DAILY_LIMIT: '30',
  // 本轮起首个注册账号不再自动是管理员，所以显式调高普通/新号额度，避免 7 次 mock 调用撞到新号 5 次上限。
  YISHEN_AI_USER_DAILY_LIMIT: '30', YISHEN_AI_NEW_USER_DAILY_LIMIT: '30',
};
const CHILD = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let SERVER_OUT = '';
CHILD.stdout.on('data', (d) => { SERVER_OUT += d; });
CHILD.stderr.on('data', (d) => { SERVER_OUT += d; });

let c;
let ready = false;
for (let i = 0; i < 80; i++) {
  try {
    const r = await fetch(BASE + 'api/health');
    if (r.ok) { ready = true; break; }
  } catch {}
  await sleep(150);
}
if (!ready) {
  console.error(SERVER_OUT);
  CHILD.kill('SIGKILL');
  fs.rmSync(TMP, { recursive: true, force: true });
  throw new Error('P1 batch AI test server did not start');
}

// 上传用的商品图来源（内容对 mock 流程不重要）。
fs.copyFileSync(path.join(ROOT, 'assets/models/xiaohe.webp'), path.join(FILES, 'item-0.webp'));
fs.copyFileSync(path.join(ROOT, 'assets/models/alan.webp'), path.join(FILES, 'item-1.webp'));

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};
let ev;
let click;
const getState = () => ev('fetch("/api/state").then(r => r.json())');
const isStoredPhoto = (photo) => /^\/api\/photos\/[a-f0-9]{64}$/.test(photo || '');
const photoInfo = (photo) => ev(`fetch(${JSON.stringify(photo)}).then(async r => ({ status: r.status, ct: r.headers.get('content-type'), len: (await r.arrayBuffer()).byteLength }))`);
async function setFiles(selector, files) {
  const { root } = await c.send('DOM.getDocument', { depth: 1 });
  const { nodeId } = await c.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error('missing file input ' + selector);
  await c.send('DOM.setFileInputFiles', { nodeId, files });
}
const batchIdle = () => ev('(() => { const b = document.querySelector("[data-action=batch-start]"); return !b || b.disabled === false; })()');
const batchStats = () => ev('({ done: document.querySelectorAll(".batch-row.is-done").length, error: document.querySelectorAll(".batch-row.is-error").length, warn: document.querySelectorAll(".batch-warning").length })');
let recognizeCalls = 0;
let cutoutCalls = 0;

try {
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  ev = c.evaluate;
  click = (sel) => ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) throw new Error('missing '+${JSON.stringify(sel)}); el.click(); return true; })()`);
  await c.send('DOM.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  await ev(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='P1 BatchAI'; document.querySelector('#authEmail').value='p1batchai-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 10000 });
  const ai0 = await ev('fetch("/api/ai/status").then(r => r.json())');
  ok('测试用假 AI 配置生效（不连真实服务）', ai0.ready && ai0.remaining === 30, JSON.stringify({ ready: ai0.ready, remaining: ai0.remaining }));
  await click('[data-action="load-sample"]');
  await c.waitFor('document.querySelectorAll(".stat").length === 3', { timeout: 15000 });
  await ev('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 12000 });
  await click('[data-action="batch-add"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=批量添加单品]")');
  await setFiles('#batchPhotos', [`${FILES}/item-0.webp`, `${FILES}/item-1.webp`]);
  await c.waitFor('document.querySelectorAll(".batch-row").length === 2', { timeout: 10000 });

  // 在页面里生成两张 mock 图：不透明 JPEG（模拟“抠图失败”）和带透明通道 PNG（模拟成功）。
  const opaque = await ev(`(() => { const cv=document.createElement('canvas'); cv.width=240; cv.height=240; const x=cv.getContext('2d'); x.fillStyle='#fff'; x.fillRect(0,0,240,240); x.fillStyle='rgb(205,185,160)'; x.fillRect(50,40,140,160); return cv.toDataURL('image/jpeg', 0.9); })()`);
  const transparent = await ev(`(() => { const cv=document.createElement('canvas'); cv.width=240; cv.height=240; const x=cv.getContext('2d'); x.clearRect(0,0,240,240); x.fillStyle='rgba(205,185,160,1)'; x.fillRect(50,40,140,160); return cv.toDataURL('image/png'); })()`);

  // 拦截 AI 接口：第 1 次识别失败；前 2 次抠图返回不透明图（客户端会自动再试一次，仍失败）；
  // 后续识别和抠图都成功，用来验证失败单张重试以及“识别成功但抠图失败先保留原图”。
  await c.send('Fetch.enable', { patterns: [{ urlPattern: '*api/ai/recognize*', requestStage: 'Request' }, { urlPattern: '*api/ai/cutout*', requestStage: 'Request' }] });
  c.on('Fetch.requestPaused', async ({ requestId, request }) => {
    try {
      if (request.url.includes('/api/ai/recognize')) {
        recognizeCalls += 1;
        const headers = [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }];
        if (recognizeCalls === 1) {
          await c.send('Fetch.fulfillRequest', { requestId, responseCode: 429, responseHeaders: headers, body: Buffer.from(JSON.stringify({ message: '模拟识别失败，请重试' })).toString('base64') });
          return;
        }
        const payload = recognizeCalls === 2
          ? { name: '米色短袖T恤', category: 'top', color: '米色', warmth: 1, occasions: ['日常'], remaining: 29 }
          : { name: '深灰色针织连衣裙', category: 'dress', color: '灰色', warmth: 3, occasions: ['约会'], remaining: 27 };
        await c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify(payload)).toString('base64') });
      } else if (request.url.includes('/api/ai/cutout')) {
        cutoutCalls += 1;
        const headers = [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }];
        const image = cutoutCalls <= 2 ? opaque : transparent;
        await c.send('Fetch.fulfillRequest', { requestId, responseCode: 200, responseHeaders: headers, body: Buffer.from(JSON.stringify({ image, remaining: 28 })).toString('base64') });
      } else {
        await c.send('Fetch.continueRequest', { requestId });
      }
    } catch (err) {
      console.error('mock handler error', err.message);
    }
  });

  await click('[data-action="batch-start"]');
  await c.waitFor('document.querySelectorAll(".batch-row.is-error").length === 1 && document.querySelectorAll(".batch-row.is-done").length === 1', { timeout: 20000 });
  await c.waitFor('(() => { const b = document.querySelector("[data-action=batch-start]"); return !b || b.disabled === false; })()', { timeout: 15000 });
  let stats = await batchStats();
  let st = await getState();
  let mine = st.items.filter((it) => !it.isSample);
  const rawState = await ev('fetch("/api/state").then(r => r.text())');
  ok('状态接口不再下发原图 data URI', !rawState.includes('data:image') && mine.every((it) => isStoredPhoto(it.photo)), `bytes=${rawState.length}`);
  ok('识别失败的一张单独报错，另一张仍正常加入', stats.error === 1 && stats.done === 1 && mine.length === 2, JSON.stringify({ stats, items: mine.map((it) => ({ name: it.name, category: it.category, pending: it.aiPending })) }));
  const errorText = await ev('document.querySelector(".batch-row.is-error .batch-error")?.innerText.replace(/\\s+/g, " ") || ""');
  ok('失败原因是用户可读的提示，且有重试按钮', errorText.includes('模拟识别失败') && (await ev('!!document.querySelector(".batch-row.is-error [data-action=batch-retry]")')), errorText);
  const failKeep = mine.find((it) => it.name === '米色短袖T恤');
  const failKeepInfo = failKeep ? await photoInfo(failKeep.photo) : { ct: '', len: 0 };
  ok('抠图失败但已识别的单品保留原图并标注警告，不阻塞这批完成', stats.warn === 1 && !!failKeep && failKeep.category === 'top' && !failKeep.aiPending && isStoredPhoto(failKeep.photo) && failKeepInfo.ct === 'image/jpeg' && (await ev('document.querySelector(".batch-warning")?.innerText.includes("重试抠图")')), JSON.stringify({ failKeep: failKeep && { name: failKeep.name, photo: failKeep.photo.slice(0, 22), ...failKeepInfo }, warn: stats.warn }));
  await c.screenshot(path.join(OUT, 'batch-partial.png'));

  // 单张重试识别失败的那张
  await ev('document.querySelector(".batch-row.is-error [data-action=batch-retry]").click()');
  await c.waitFor('document.querySelectorAll(".batch-row.is-done").length === 2', { timeout: 20000 });
  await c.waitFor('(() => { const b = document.querySelector("[data-action=batch-start]"); return !b || b.disabled === false; })()', { timeout: 15000 });
  st = await getState();
  mine = st.items.filter((it) => !it.isSample);
  ok('识别失败的那张点一次重试就补进衣橱', mine.length === 2 && mine.every((it) => !it.aiPending && it.category && it.name && !['待识别', '识别中…'].includes(it.name)), JSON.stringify(mine.map((it) => ({ name: it.name, category: it.category, pending: it.aiPending, photo: it.photo.slice(0, 22) }))));
  const beforeWarningRetry = mine.find((it) => it.name === '米色短袖T恤');
  const beforeRetryInfo = beforeWarningRetry ? await photoInfo(beforeWarningRetry.photo) : { ct: '' };
  ok('重试识别时不会重抠另一张已经保存的图', beforeWarningRetry && isStoredPhoto(beforeWarningRetry.photo) && beforeRetryInfo.ct === 'image/jpeg' && (await ev('document.querySelectorAll(".batch-warning").length')) === 1, JSON.stringify(beforeRetryInfo));

  // 再单独点警告行的「重试抠图」
  await ev('document.querySelector(".batch-warning [data-action=batch-retry]").click()');
  await c.waitFor('document.querySelectorAll(".batch-warning").length === 0', { timeout: 20000 });
  await c.waitFor('(() => { const b = document.querySelector("[data-action=batch-start]"); return !b || b.disabled === false; })()', { timeout: 15000 });
  st = await getState();
  mine = st.items.filter((it) => !it.isSample);
  const afterCutoutInfo = await Promise.all(mine.map(async (it) => ({ name: it.name, photo: it.photo.slice(0, 22), ...(await photoInfo(it.photo)) })));
  ok('警告行「重试抠图」成功后换成透明底 WebP', mine.length === 2 && mine.every((it) => !it.aiPending && isStoredPhoto(it.photo)) && afterCutoutInfo.every((it) => it.ct === 'image/webp'), JSON.stringify(afterCutoutInfo));
  ok('没有多出重复单品', st.items.length === 28);
  ok('重试完成后所有行都是已加入，没有残留错误', (await ev('document.querySelectorAll(".batch-row.is-done").length')) === 2 && (await ev('document.querySelectorAll(".batch-row.is-error").length')) === 0);
  ok('模拟调用次数符合预期（识别 3 次 / 抠图 4 次）', recognizeCalls === 3 && cutoutCalls === 4, `recognize=${recognizeCalls}, cutout=${cutoutCalls}`);
  await c.screenshot(path.join(OUT, 'batch-all-done.png'));

  // 关闭批量页应全部进衣橱
  await click('[data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });
  await c.waitFor('document.querySelectorAll(".item-card").length === 28', { timeout: 10000 });
  ok('回到衣橱后 28 件都在', (await ev('document.querySelectorAll(".item-card").length')) === 28);

  // 服务端 AI 额度没有被 mock 测试消耗
  const ai = await ev('fetch("/api/ai/status").then(r => r.json())');
  ok('本地拦截没有消耗 AI 额度', ai.remaining === 30, JSON.stringify({ remaining: ai.remaining }));

  ok('无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nP1 BATCH AI RESULT ${results.length - failed}/${results.length}`);
  if (failed) process.exitCode = 1;
} catch (err) {
  console.error('P1 BATCH AI FAILED', err.message);
  console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => '') || '').slice(0, 1600));
  console.log('counters:', { recognizeCalls, cutoutCalls });
  console.log('errors:', c?.errors || []);
  if (c) await c.screenshot(path.join(OUT, 'failure.png')).catch(() => {});
  console.log('shots:', OUT);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  CHILD.kill('SIGTERM');
  await sleep(200);
  try { CHILD.kill('SIGKILL'); } catch {}
  if (!process.exitCode) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
  else console.log('kept tmp dir:', TMP);
}
