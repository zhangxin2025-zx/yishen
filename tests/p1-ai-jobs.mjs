// U1：AI 试穿后台任务、最近生成、未读徽标、自动挂图鉴封面，以及刷新后找回。
// 自己起临时 server + Chrome；AI 请求和任务列表用 CDP 本地拦截，不调用真实模型、不耗额度。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-ai-jobs-ui-'));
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
const KEY1 = '11'.repeat(16);
const KEY2 = '22'.repeat(16);
let c;
let ev;

// 拦截器里的可变状态：模拟任务从 running 到 done，以及 hold 住一个 POST 验证“提交后立刻返回”。
let currentMode = 'hold';
let held = null;
let held2 = null;
let held3 = null;
let jobsList = [];
const jobMeta = new Map();
const jobGetCounts = new Map();
const seenBodies = [];
const resultPngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

function makeOutfit(body, key, now) {
  if (!body.autoSave || !body.outfitDraft) return null;
  return {
    id: body.outfitDraft.id,
    itemIds: [...body.itemIds],
    temp: body.outfitDraft.temp,
    scene: body.outfitDraft.scene || '',
    createdAt: body.outfitDraft.createdAt || now,
    wornDates: [],
    signature: body.outfitDraft.signature || '',
    renderKey: key,
    renderModel: body.modelId || '',
    renderAt: now,
  };
}

function buildJob(body, status, now, key = '') {
  return {
    id: body.jobId,
    kind: 'tryon',
    status,
    itemIds: [...body.itemIds],
    modelId: body.modelId || '',
    outfitId: body.outfitId || '',
    attachedOutfitId: '',
    cached: false,
    error: '',
    statusCode: 0,
    createdAt: now,
    updatedAt: now,
    renderKey: status === 'done' ? key : '',
  };
}

try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {}
    await sleep(150);
  }
  if (!ready) throw new Error('server did not start: ' + SERVER_OUT.slice(-500));
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  ev = c.evaluate;
  await c.send('DOM.enable');
  await c.send('Fetch.enable', { patterns: [
    { urlPattern: '*api/ai/tryon*', requestStage: 'Request' },
    { urlPattern: '*api/ai/renders/*', requestStage: 'Request' },
    { urlPattern: '*api/ai/jobs*', requestStage: 'Request' },
  ] });
  const fulfill = (requestId, code, obj) => c.send('Fetch.fulfillRequest', {
    requestId, responseCode: code,
    responseHeaders: [{ name: 'Content-Type', value: 'application/json; charset=utf-8' }],
    body: Buffer.from(JSON.stringify(obj)).toString('base64'),
  });
  c.on('Fetch.requestPaused', async ({ requestId, request }) => {
    try {
      const u = new URL(request.url);
      if (u.pathname.startsWith('/api/ai/renders/')) {
        await c.send('Fetch.fulfillRequest', {
          requestId, responseCode: 200,
          responseHeaders: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Cache-Control', value: 'no-store' }],
          body: resultPngBytes.toString('base64'),
        });
        return;
      }
      if (u.pathname === '/api/ai/jobs') {
        await fulfill(requestId, 200, { jobs: jobsList });
        return;
      }
      if (u.pathname.startsWith('/api/ai/jobs/')) {
        const id = decodeURIComponent(u.pathname.split('/').pop());
        const meta = jobMeta.get(id);
        if (!meta) { await fulfill(requestId, 404, { error: '这个 AI 结果已经过期或不存在，请重新试一次' }); return; }
        const count = (jobGetCounts.get(id) || 0) + 1;
        jobGetCounts.set(id, count);
        if (count < 2) {
          await fulfill(requestId, 200, { ...meta.job, status: 'running' });
          return;
        }
        const now = Date.now();
        meta.job = {
          ...meta.job, status: 'done', renderKey: meta.key, updatedAt: now,
          attachedOutfitId: meta.outfit?.id || '',
        };
        const idx = jobsList.findIndex((j) => j.id === id);
        if (idx >= 0) jobsList[idx] = meta.job;
        await fulfill(requestId, 200, {
          ...meta.job, status: 'done', image: '', remaining: 28,
          ...(meta.outfit ? { outfit: meta.outfit } : {}),
        });
        return;
      }
      if (u.pathname === '/api/ai/tryon' && request.method === 'POST') {
        let body = {};
        try { body = JSON.parse(request.postData || '{}'); } catch {}
        seenBodies.push(body);
        if (currentMode === 'hold') {
          held = { requestId, body };
          return;
        }
        if (currentMode === 'hold2') {
          const now = Date.now();
          const outfit = makeOutfit(body, KEY2, now);
          const job = { ...buildJob(body, 'running', now), outfitId: body.outfitId || '' };
          jobsList.unshift(job);
          jobMeta.set(body.jobId, { body, job, outfit, key: KEY2 });
          held2 = { requestId, body };
          return;
        }
        if (currentMode === 'hold-own') {
          held3 = { requestId, body };
          return;
        }
        await fulfill(requestId, 200, { image: '', remaining: 28, renderKey: KEY1, modelId: body.modelId || '', cached: false });
        return;
      }
      await c.send('Fetch.continueRequest', { requestId });
    } catch (err) {
      console.error('mock handler error', err.message);
    }
  });

  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  await c.evaluate(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='AI Jobs UI'; document.querySelector('#authEmail').value='ai-jobs-ui-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="load-sample"]').click()`);
  await c.waitFor('document.querySelectorAll(".stat").length === 3', { timeout: 20000 });
  await c.evaluate(`document.querySelector('[data-action="recommend"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="open-tryon"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 真人上身图\\"]")', { timeout: 12000 });

  // 1) 点生成后请求还挂着，界面立刻回到可离开状态。
  currentMode = 'hold';
  await c.evaluate(`document.querySelector('[data-action="tryon-run"]').click()`);
  await c.waitFor('!!document.querySelector(".tryon-bg-hint")', { timeout: 20000 });
  const busyUi = await ev(`(() => ({ text: document.querySelector('[data-action="tryon-run"]')?.innerText.trim(), hint: document.querySelector('.tryon-bg-hint')?.innerText.trim() || '', hasScreen: !!document.querySelector('.screen[aria-label="AI 真人上身图"]') }))()`);
  ok('生成中立即显示后台提示并可离开', busyUi.hasScreen && busyUi.text.includes('后台') && busyUi.hint.includes('可以离开'), JSON.stringify(busyUi));
  // 故意在图片转换还没提交完时就关掉试衣页，验证搭配上下文在离开后仍被保留。
  await c.evaluate(`document.querySelector('.screen [data-action="close-screen"]').click()`);
  await c.waitFor('!document.querySelector(".screen")', { timeout: 10000 });
  await c.evaluate('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 10000 });
  for (let i = 0; i < 80 && !held; i++) await sleep(100);
  const firstBody = held?.body || {};
  const pendingAfterStart = await ev(`JSON.parse(localStorage.getItem('yishen.ai.pending.v1') || '[]')`);
  ok('离开后任务仍带稳定搭配草稿提交，写好待办并按后台跑', !!held && pendingAfterStart.some((p) => p.jobId === firstBody.jobId && p.itemIds?.length) && firstBody.autoSave === true && !!firstBody.outfitDraft?.id && firstBody.outfitDraft.itemIds?.length > 0 && firstBody.omitImage === true, JSON.stringify({ pending: pendingAfterStart.map((p) => p.jobId), autoSave: firstBody.autoSave, draft: firstBody.outfitDraft?.id }));

  // 2) 离开到衣橱后再完成任务：底部出现未读徽标。
  const now1 = Date.now();
  const outfit1 = makeOutfit(firstBody, KEY1, now1);
  const job1 = { ...buildJob(firstBody, 'done', now1, KEY1), attachedOutfitId: outfit1?.id || '' };
  jobsList.unshift(job1);
  await fulfill(held.requestId, 200, { status: 'done', image: '', remaining: 29, renderKey: KEY1, modelId: firstBody.modelId, cached: false, attachedOutfitId: outfit1?.id || '', ...(outfit1 ? { outfit: outfit1 } : {}) });
  held = null;
  await c.waitFor('!!document.querySelector(".tab-badge")', { timeout: 12000 });
  const badge = await ev(`document.querySelector('.tab-badge')?.textContent || ''`);
  ok('离开试衣页后任务完成，底部「试衣」出现未读徽标', badge === '1', JSON.stringify({ badge }));
  await c.waitFor(`!JSON.parse(localStorage.getItem('yishen.ai.pending.v1') || '[]').some(p => p.jobId === ${JSON.stringify(firstBody.jobId)})`, { timeout: 8000 });

  // 3) 自动挂图鉴封面：去图鉴应看到这套刚生成的搭配和 AI 封面。
  await c.evaluate('location.hash = "#/looks"');
  await c.waitFor('document.querySelectorAll(".look-card").length === 1', { timeout: 10000 });
  const looksUi = await ev(`(() => { const card = document.querySelector('.look-card'); const img = card?.querySelector('.look-cover img'); return { n: document.querySelectorAll('.look-card').length, ai: card?.querySelector('.look-ai-badge')?.innerText.trim() || '', src: img?.getAttribute('src') || '', name: card?.querySelector('.look-card-names')?.innerText || '' }; })()`);
  ok('未保存的推荐结果生成后自动进图鉴并挂上 AI 封面', looksUi.n === 1 && looksUi.ai.includes('AI 上身') && looksUi.src.startsWith('/api/ai/renders/' + KEY1) && looksUi.name.length > 0, JSON.stringify(looksUi));
  await c.screenshot(path.join(OUT, '01-looks-cover.png'));

  // 4) 进入试衣间看到「最近生成」，未读清除，点开能重新看到成图。
  await c.evaluate('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".recent-ai")', { timeout: 12000 });
  await c.waitFor(`!!document.querySelector('.recent-ai-card[data-id="${firstBody.jobId}"]')`, { timeout: 12000 });
  await c.waitFor('!document.querySelector(".tab-badge")', { timeout: 8000 });
  const recentUi = await ev(`(() => { const card = document.querySelector('.recent-ai-card[data-id="${firstBody.jobId}"]'); return { cards: document.querySelectorAll('.recent-ai-card').length, meta: card?.querySelector('.recent-ai-meta')?.innerText || '', src: card?.querySelector('img')?.getAttribute('src') || '', badge: !!document.querySelector('.tab-badge') }; })()`);
  ok('试衣间显示最近生成并清除未读徽标', recentUi.cards >= 1 && recentUi.meta.includes('已挂到图鉴封面') && recentUi.src.startsWith('/api/ai/renders/' + KEY1) && !recentUi.badge, JSON.stringify(recentUi));
  await c.screenshot(path.join(OUT, '02-recent-ai.png'));
  await c.evaluate(`document.querySelector('.recent-ai-card[data-id="${firstBody.jobId}"]').click()`);
  await c.waitFor('!!document.querySelector(".tryon-result img")', { timeout: 10000 });
  await c.waitFor('document.querySelector(".tryon-result img")?.naturalWidth > 0', { timeout: 12000 });
  const reopened = await ev(`(() => { const img = document.querySelector('.tryon-result img'); const btns = [...document.querySelectorAll('.tryon-result-actions button')].map(x => ({ text: x.innerText.trim(), disabled: x.disabled })); return { src: img.getAttribute('src'), hasDataImage: document.body.innerHTML.includes('data:image'), saved: btns.find(x => x.text.includes('已存进图鉴')) || null }; })()`);
  ok('最近生成可以重新打开，成图仍是短地址且已保存按钮禁用', reopened.src.startsWith('/api/ai/renders/' + KEY1) && reopened.saved?.disabled === true && !reopened.hasDataImage, JSON.stringify(reopened));
  await c.evaluate(`document.querySelector('.screen [data-action="close-screen"]').click()`);
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });

  // 5) 折返推荐页再次试穿；POST 挂着时刷新页面，验证从待办任务 + 服务端历史找回。
  await c.evaluate('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("[data-action=recommend]")', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="recommend"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="open-tryon"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 真人上身图\\"]")', { timeout: 12000 });
  currentMode = 'hold2';
  await c.evaluate(`document.querySelector('[data-action="tryon-run"]').click()`);
  await c.waitFor('!!document.querySelector(".tryon-bg-hint")', { timeout: 20000 });
  for (let i = 0; i < 40 && !held2; i++) await sleep(100);
  const secondBody = held2?.body || {};
  await c.waitFor(`JSON.parse(localStorage.getItem('yishen.ai.pending.v1') || '[]').some(p => p.jobId === ${JSON.stringify(secondBody.jobId)})`, { timeout: 8000 });
  await c.evaluate('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".recent-ai")', { timeout: 12000 });
  await c.evaluate('location.reload()');
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 20000 });
  await c.waitFor('!!document.querySelector(".recent-ai")', { timeout: 15000 });
  // GET /api/ai/jobs/:id 前两次返回 running，之后返回 done；刷新后的轮询应把它接上。
  await c.waitFor(`!!document.querySelector('button.recent-ai-card[data-id="${secondBody.jobId}"]')`, { timeout: 20000 });
  const resumedUi = await ev(`(() => { const cards = [...document.querySelectorAll('.recent-ai-card')]; const card = document.querySelector('button.recent-ai-card[data-id="${secondBody.jobId}"]'); return { cards: cards.length, meta: card?.querySelector('.recent-ai-meta')?.innerText || '', src: card?.querySelector('img')?.getAttribute('src') || '', pending: JSON.parse(localStorage.getItem('yishen.ai.pending.v1') || '[]').map(p => p.jobId), getCount: 0 }; })()`);
  ok('刷新页面后虚拟模特任务从服务端历史恢复，挂着的任务也会继续轮询完成', resumedUi.cards >= 2 && resumedUi.meta.includes('已挂到图鉴封面') && resumedUi.src.startsWith('/api/ai/renders/' + KEY2) && !resumedUi.pending.includes(secondBody.jobId), JSON.stringify(resumedUi));
  await c.screenshot(path.join(OUT, '03-resumed-after-reload.png'));

  // 6) 用我的照片：仍可离开当前试衣页，但结果只留在本次页面，不写服务端历史。
  await c.evaluate('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("[data-action=recommend]")', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="recommend"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="open-tryon"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 真人上身图\\"]")', { timeout: 12000 });
  await c.evaluate(`document.querySelector('[data-action="tryon-model"][data-model="own"]').click()`);
  await c.waitFor('!!document.querySelector("#tryonPhoto")', { timeout: 8000 });
  const { root } = await c.send('DOM.getDocument', { depth: 1 });
  const { nodeId } = await c.send('DOM.querySelector', { nodeId: root.nodeId, selector: '#tryonPhoto' });
  if (!nodeId) throw new Error('missing #tryonPhoto');
  await c.send('DOM.setFileInputFiles', { nodeId, files: [PERSON_FILE] });
  await c.waitFor('!!document.querySelector(".tryon-person img")', { timeout: 10000 });
  currentMode = 'hold-own';
  await c.evaluate(`document.querySelector('[data-action="tryon-run"]').click()`);
  await c.waitFor('!!document.querySelector(".tryon-bg-hint")', { timeout: 20000 });
  for (let i = 0; i < 40 && !held3; i++) await sleep(100);
  const ownBody = held3?.body || {};
  const ownImage = await ev(`(() => { const cv=document.createElement('canvas'); cv.width=240; cv.height=360; const x=cv.getContext('2d'); x.fillStyle='#d9c7ad'; x.fillRect(0,0,240,360); x.fillStyle='#4f6b52'; x.fillRect(55,90,130,200); x.fillStyle='#2b2620'; x.fillRect(85,35,70,55); return cv.toDataURL('image/jpeg', 0.9); })()`);
  await c.evaluate(`document.querySelector('.screen [data-action="close-screen"]').click()`);
  await c.waitFor('!document.querySelector(".screen")', { timeout: 10000 });
  await c.evaluate('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 10000 });
  await fulfill(held3.requestId, 200, { status: 'done', image: ownImage, remaining: 27, renderKey: '', modelId: '' });
  held3 = null;
  await c.waitFor('!!document.querySelector(".tab-badge")', { timeout: 12000 });
  await c.evaluate('location.hash = "#/avatar"');
  await c.waitFor(`!!document.querySelector('.recent-ai-card[data-id="${ownBody.jobId}"]')`, { timeout: 15000 });
  const ownRecent = await ev(`(() => { const card = document.querySelector('.recent-ai-card[data-id="${ownBody.jobId}"]'); const img = card?.querySelector('img'); return { meta: card?.querySelector('.recent-ai-meta')?.innerText || '', src: img?.getAttribute('src') || '', hasDataImage: document.body.innerHTML.includes('data:image'), inServerList: false, cards: document.querySelectorAll('.recent-ai-card').length }; })()`);
  ok('用我的照片可在后台生成，结果只保留在本次页面且不把 data URI 塞进 DOM', ownBody.modelId === '' && ownRecent.meta.includes('仅本次') && ownRecent.src.startsWith('blob:') && !ownRecent.hasDataImage && !jobsList.some(j => j.id === ownBody.jobId), JSON.stringify(ownRecent));
  await c.screenshot(path.join(OUT, '04-own-only-this-session.png'));
  const pendingBeforeReload = await ev(`JSON.parse(localStorage.getItem('yishen.ai.pending.v1') || '[]').map(p => p.jobId)`);
  await c.evaluate('location.reload()');
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 20000 });
  await c.waitFor('!!document.querySelector(".recent-ai")', { timeout: 15000 });
  await c.waitFor('document.querySelectorAll(".recent-ai-card").length === 2', { timeout: 15000 });
  const afterOwnReload = await ev(`(() => ({ cards: document.querySelectorAll('.recent-ai-card').length, ownCard: !!document.querySelector('.recent-ai-card[data-id="${ownBody.jobId}"]'), hasOwnLabel: document.body.innerText.includes('仅本次'), pending: JSON.parse(localStorage.getItem('yishen.ai.pending.v1') || '[]').map(p => p.jobId) }))()`);
  ok('刷新后仅保留服务端历史，用我的照片的临时结果不被归档', afterOwnReload.cards === 2 && !afterOwnReload.ownCard && !afterOwnReload.hasOwnLabel && !pendingBeforeReload.includes(ownBody.jobId) && afterOwnReload.pending.length === 0, JSON.stringify({ afterOwnReload, pendingBeforeReload }));
  ok('后台任务流程没有 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
} catch (err) {
  console.error('AI JOBS UI FAILED', err.message);
  try { console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => ''))?.slice(0, 1200)); } catch {}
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
}
console.log(`AI JOBS UI RESULT ${results.filter(Boolean).length}/${results.length}`);
