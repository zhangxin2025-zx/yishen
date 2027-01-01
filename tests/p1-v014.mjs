// v0.14 前端回归：AI 恢复通道透传、失败状态机、登录草稿保留、最近生成顺序、
// @ 建议滚动、失败卡片重试、自配 Key 批量额度文案、全屏 .screen 焦点管理。
// 自己起临时 server + 临时 SQLite + 随机端口 + 临时 Chrome；AI 请求用 CDP 本地拦截，不调用真实模型。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-v014-ui-'));
const OUT = path.join(TMP, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const DB_FILE = path.join(TMP, 'test.sqlite');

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
  PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: DB_FILE,
  // 全部是假凭据；本测试不触发任何真实 AI 调用。
  YISHEN_AI_BASE_URL: 'https://mock.invalid/v1', YISHEN_AI_KEY: 'test-key-not-real',
  YISHEN_AI_VISION_MODEL: 'mock-vision', YISHEN_AI_IMAGE_MODEL: 'mock-image',
  YISHEN_AI_DAILY_LIMIT: '30', YISHEN_AI_USER_DAILY_LIMIT: '30', YISHEN_AI_NEW_USER_DAILY_LIMIT: '30',
  YISHEN_REG_LIMIT_PER_HOUR: '0',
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

const KEY_RECOVER = 'a1'.repeat(16);
const KEY_RETRY = 'b2'.repeat(16);
const KEY_MERGE = 'c3'.repeat(16);
const resultPngBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

// CDP 拦截器里的可变状态。
let mode = 'recover';
let lastBody = null;
let lastJobId = '';
let heldRecover = null;
const seenBodies = [];
const jobsList = [];
const jobMeta = new Map();

function buildJob(body, { status = 'done', now = Date.now(), renderKey = '', attachedOutfitId = '', error = '', statusCode = 0 } = {}) {
  return {
    id: body.jobId,
    kind: 'tryon',
    status,
    itemIds: [...(body.itemIds || [])],
    modelId: body.modelId || '',
    outfitId: body.outfitId || '',
    attachedOutfitId,
    cached: false,
    error,
    statusCode,
    createdAt: now,
    updatedAt: now,
    renderKey,
  };
}

function makeOutfit(body, key, now) {
  if (!body.autoSave || !body.outfitDraft) return null;
  return {
    id: body.outfitDraft.id,
    itemIds: [...(body.itemIds || [])],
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

let c;
let ev;
let click;
const setInput = (id, value) => ev(`(() => { const el = document.getElementById(${JSON.stringify(id)}); if (!el) throw new Error('missing ' + ${JSON.stringify(id)}); el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
const submitAuthForm = () => ev(`(() => { document.querySelector('#authForm').requestSubmit(); return true; })()`);
const storageText = () => ev('JSON.stringify(localStorage)');

try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {}
    await sleep(150);
  }
  if (!ready) throw new Error('server did not start: ' + SERVER_OUT.slice(-500));

  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  ev = c.evaluate;
  click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('missing ' + ${JSON.stringify(sel)}); el.click(); return true; })()`);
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
        if (!meta) { await fulfill(requestId, 404, { message: '这个 AI 结果已经过期或不存在，请重新试一次' }); return; }
        if (meta.type === 'recover') {
          const now = Date.now();
          const done = {
            ...meta.doneJob,
            status: 'done',
            image: '',
            remaining: 28,
            updatedAt: now,
            renderKey: meta.key,
            attachedOutfitId: meta.outfit?.id || '',
            outfitId: meta.doneJob.outfitId || '',
            ...(meta.outfit ? { outfit: meta.outfit } : {}),
          };
          meta.doneJob = done;
          const idx = jobsList.findIndex((j) => j.id === id);
          if (idx >= 0) jobsList[idx] = done;
          await fulfill(requestId, 200, done);
          return;
        }
        if (meta.type === 'merge' && !meta.converted) {
          // 先返回一次终态错误（前端据此记录本地 error），随后服务端列表已经变成 done。
          meta.converted = true;
          const now = Date.now();
          const done = {
            ...meta.job,
            status: 'done',
            error: '',
            statusCode: 0,
            renderKey: meta.key,
            attachedOutfitId: meta.attachedOutfitId,
            updatedAt: now,
          };
          const idx = jobsList.findIndex((j) => j.id === id);
          if (idx >= 0) jobsList[idx] = done;
          else jobsList.unshift(done);
        }
        await fulfill(requestId, 200, {
          ...meta.job,
          status: 'error',
          error: meta.message,
          message: meta.message,
          statusCode: meta.statusCode,
        });
        return;
      }
      if (u.pathname === '/api/ai/tryon' && request.method === 'POST') {
        let body = {};
        try { body = JSON.parse(request.postData || '{}'); } catch {}
        lastBody = body;
        lastJobId = body.jobId || '';
        seenBodies.push(body);
        const now = Date.now();
        if (mode === 'recover') {
          const outfit = makeOutfit(body, KEY_RECOVER, now);
          const doneJob = buildJob(body, { status: 'done', now, renderKey: KEY_RECOVER, attachedOutfitId: outfit?.id || '' });
          jobMeta.set(body.jobId, { type: 'recover', job: doneJob, doneJob, outfit, key: KEY_RECOVER });
          jobsList.unshift(doneJob);
          // 故意不响应 POST：前端 15 秒超时后必须走 GET /api/ai/jobs/:id 恢复。
          heldRecover = { requestId, body };
          return;
        }
        if (mode === 'error500' || mode === 'error503' || mode === 'done-after-error') {
          const cfg = {
            error500: { status: 500, message: '服务器出了点问题，稍后再试' },
            error503: { status: 503, message: 'AI 服务暂时不可用，请稍后再试' },
            'done-after-error': { status: 503, message: 'Token Plan 套餐调用被拒绝：额度或权限受限' },
          }[mode];
          const errorJob = buildJob(body, { status: 'error', now, error: cfg.message, statusCode: cfg.status });
          jobsList.unshift(errorJob);
          if (mode === 'done-after-error') {
            jobMeta.set(body.jobId, {
              type: 'merge', job: errorJob, message: cfg.message, statusCode: cfg.status,
              key: KEY_MERGE, attachedOutfitId: 'v014-merge-outfit', converted: false,
            });
          } else {
            jobMeta.set(body.jobId, { type: 'error', job: errorJob, message: cfg.message, statusCode: cfg.status });
          }
          await fulfill(requestId, cfg.status, { message: cfg.message });
          return;
        }
        if (mode === 'success') {
          await fulfill(requestId, 200, {
            status: 'done', image: '', remaining: 28, renderKey: KEY_RETRY,
            modelId: body.modelId || '', cached: false, attachedOutfitId: '', outfitId: body.outfitId || '', updatedAt: now,
          });
          return;
        }
      }
      await c.send('Fetch.continueRequest', { requestId });
    } catch (err) {
      console.error('mock handler error', err.message);
    }
  });

  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")', { timeout: 20000 });

  /* ---------- 1) 登录/注册/重置：报错后保留草稿、不落 localStorage、切换/成功清空 ---------- */
  const EMAIL = `v014-${Date.now()}@example.test`;
  const NAME = 'v014草稿昵称';
  const WEAK = 'weakpass';
  const PASS = 'V014-pass-12345';
  const NEW_PASS = 'V014-newpass-67890';
  const WRONG_PASS = 'Wrong-pass-12345';

  await click('[data-action="auth-mode"][data-mode="register"]');
  await c.waitFor('!!document.querySelector("#authName")', { timeout: 8000 });
  await setInput('authName', NAME);
  await setInput('authEmail', EMAIL);
  await setInput('authPassword', WEAK);
  await submitAuthForm();
  await c.waitFor('!!document.querySelector(".form-error")', { timeout: 15000 });
  const regErr = await ev(`(() => ({
    error: document.querySelector('.form-error')?.innerText.trim() || '',
    name: document.querySelector('#authName')?.value || '',
    email: document.querySelector('#authEmail')?.value || '',
    pass: document.querySelector('#authPassword')?.value || '',
    storage: JSON.stringify(localStorage),
  }))()`);
  ok('弱密码注册报错后保留昵称、邮箱和密码',
    regErr.error.includes('密码至少 8 位') && regErr.name === NAME && regErr.email === EMAIL && regErr.pass === WEAK,
    JSON.stringify({ error: regErr.error.slice(0, 30), name: regErr.name, passLen: regErr.pass.length }));
  ok('注册报错时的昵称与密码不写入 localStorage',
    !regErr.storage.includes(WEAK) && !regErr.storage.includes(NAME),
    regErr.storage.slice(0, 160));

  // 切换模式清空昵称/密码，只留邮箱。
  await click('[data-action="auth-mode"][data-mode="login"]');
  await c.waitFor('!!document.querySelector("#authPassword")', { timeout: 8000 });
  const switched = await ev(`(() => ({
    nameGone: !document.querySelector('#authName'),
    email: document.querySelector('#authEmail')?.value || '',
    pass: document.querySelector('#authPassword')?.value || '',
    storage: JSON.stringify(localStorage),
  }))()`);
  ok('切换到登录模式后清空昵称/密码草稿且只保留邮箱',
    switched.nameGone && switched.email === EMAIL && switched.pass === ''
      && !switched.storage.includes(WEAK) && !switched.storage.includes(NAME),
    JSON.stringify(switched));
  await click('[data-action="auth-mode"][data-mode="register"]');
  await c.waitFor('!!document.querySelector("#authName")', { timeout: 8000 });
  const backToRegister = await ev(`({ name: document.querySelector('#authName')?.value || '', email: document.querySelector('#authEmail')?.value || '', pass: document.querySelector('#authPassword')?.value || '' })`);
  ok('切回注册模式时昵称/密码为空、邮箱保留',
    backToRegister.name === '' && backToRegister.pass === '' && backToRegister.email === EMAIL,
    JSON.stringify(backToRegister));

  // 用强密码完成注册。
  await setInput('authName', NAME);
  await setInput('authPassword', PASS);
  await submitAuthForm();
  await c.waitFor('!!document.querySelector(".tabbar") && !document.querySelector("#authForm")', { timeout: 20000 });
  await sleep(350);

  // 生成恢复码，用于重置表单测试。
  const rec = await ev(`(async () => {
    const cached = JSON.parse(localStorage.getItem('yishen.state.v1') || '{}');
    const r = await fetch('/api/auth/recovery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': cached.csrfToken || '' },
      body: JSON.stringify({ currentPassword: ${JSON.stringify(PASS)} }),
    });
    return r.json();
  })()`);
  ok('已生成一次性恢复码用于重置表单测试', /^[A-Z0-9]{4,5}(-[A-Z0-9]{4,5}){3,4}$/.test(rec.code || ''), '');

  await ev('location.hash = "#/settings"');
  await c.waitFor('!!document.querySelector("[data-action=logout]")', { timeout: 12000 });
  await click('[data-action="logout"]');
  await c.waitFor('!!document.querySelector("#authForm") && !document.querySelector(".tabbar")', { timeout: 15000 });

  // 登录报错也保留密码草稿。
  await setInput('authEmail', EMAIL);
  await setInput('authPassword', WRONG_PASS);
  await submitAuthForm();
  await c.waitFor('!!document.querySelector(".form-error")', { timeout: 15000 });
  const loginErr = await ev(`(() => ({
    error: document.querySelector('.form-error')?.innerText.trim() || '',
    email: document.querySelector('#authEmail')?.value || '',
    pass: document.querySelector('#authPassword')?.value || '',
    storage: JSON.stringify(localStorage),
  }))()`);
  ok('登录失败后保留邮箱和密码草稿，不写入 localStorage',
    loginErr.error.includes('邮箱或密码不对') && loginErr.email === EMAIL && loginErr.pass === WRONG_PASS && !loginErr.storage.includes(WRONG_PASS),
    JSON.stringify({ error: loginErr.error, passLen: loginErr.pass.length }));

  await click('[data-action="auth-mode"][data-mode="reset"]');
  await c.waitFor('!!document.querySelector("#authRecoveryCode")', { timeout: 10000 });
  await setInput('authEmail', EMAIL);
  await setInput('authRecoveryCode', rec.code);
  await setInput('authPassword', NEW_PASS);
  await setInput('authPassword2', 'Mismatch-pass-99999');
  await submitAuthForm();
  await c.waitFor(`!!document.querySelector('.form-error') && document.querySelector('.form-error').innerText.includes('两次输入的新密码不一样')`, { timeout: 8000 });
  const mismatch = await ev(`(() => ({
    email: document.querySelector('#authEmail')?.value || '',
    code: document.querySelector('#authRecoveryCode')?.value || '',
    pw: document.querySelector('#authPassword')?.value || '',
    pw2: document.querySelector('#authPassword2')?.value || '',
    storage: JSON.stringify(localStorage),
  }))()`);
  ok('两次新密码不一致时报错并保留邮箱、恢复码、密码和确认密码',
    mismatch.email === EMAIL && mismatch.code === rec.code && mismatch.pw === NEW_PASS && mismatch.pw2 === 'Mismatch-pass-99999',
    JSON.stringify({ codeLen: mismatch.code.length, pwLen: mismatch.pw.length, pw2Len: mismatch.pw2.length }));
  ok('重置表单草稿不写入 localStorage',
    !mismatch.storage.includes(NEW_PASS) && !mismatch.storage.includes(rec.code) && !mismatch.storage.includes('Mismatch-pass-99999'),
    mismatch.storage.slice(0, 160));

  // 弱新密码：服务端 400；恢复码不消耗，字段继续保留。
  await setInput('authPassword', WEAK);
  await setInput('authPassword2', WEAK);
  await submitAuthForm();
  await c.waitFor(`!!document.querySelector('.form-error') && document.querySelector('.form-error').innerText.includes('密码至少 8 位')`, { timeout: 15000 });
  const weakReset = await ev(`(() => ({
    error: document.querySelector('.form-error')?.innerText.trim() || '',
    email: document.querySelector('#authEmail')?.value || '',
    code: document.querySelector('#authRecoveryCode')?.value || '',
    pw: document.querySelector('#authPassword')?.value || '',
    pw2: document.querySelector('#authPassword2')?.value || '',
    storage: JSON.stringify(localStorage),
  }))()`);
  ok('弱新密码重置失败后保留恢复码、密码和确认密码',
    weakReset.error.includes('密码至少 8 位') && weakReset.email === EMAIL && weakReset.code === rec.code
      && weakReset.pw === WEAK && weakReset.pw2 === WEAK,
    JSON.stringify({ email: weakReset.email, codeLen: weakReset.code.length, pw: weakReset.pw, pw2: weakReset.pw2 }));
  ok('弱密码重置草稿不写入 localStorage',
    !weakReset.storage.includes(WEAK) && !weakReset.storage.includes(rec.code),
    weakReset.storage.slice(0, 160));

  // 正确的强密码重置成功：回到登录表单，敏感草稿清空。
  await setInput('authPassword', NEW_PASS);
  await setInput('authPassword2', NEW_PASS);
  await submitAuthForm();
  await c.waitFor('!!document.querySelector(".form-notice")', { timeout: 15000 });
  const resetOk = await ev(`(() => ({
    notice: document.querySelector('.form-notice')?.innerText.trim() || '',
    loginTab: !!document.querySelector('[data-action="auth-mode"][data-mode="login"]'),
    codeGone: !document.querySelector('#authRecoveryCode'),
    password2Gone: !document.querySelector('#authPassword2'),
    email: document.querySelector('#authEmail')?.value || '',
    pass: document.querySelector('#authPassword')?.value || '',
    storage: JSON.stringify(localStorage),
  }))()`);
  ok('重置成功后回到登录表单且密码/恢复码/确认密码草稿已清空',
    resetOk.notice.includes('密码已重置') && resetOk.loginTab && resetOk.codeGone && resetOk.password2Gone
      && resetOk.email === EMAIL && resetOk.pass === ''
      && !resetOk.storage.includes(NEW_PASS) && !resetOk.storage.includes(rec.code),
    JSON.stringify({ notice: resetOk.notice.slice(0, 20), email: resetOk.email, passLen: resetOk.pass.length }));

  // 用新密码登录，进入主流程。
  await setInput('authPassword', NEW_PASS);
  await submitAuthForm();
  await c.waitFor('!!document.querySelector(".tabbar") && !document.querySelector("#authForm")', { timeout: 20000 });
  await sleep(350);

  /* ---------- 准备示例衣橱 ---------- */
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 15000 });
  await click('[data-action="load-sample"]');
  await c.waitFor('document.querySelectorAll(".stat").length === 3', { timeout: 25000 });

  /* ---------- 2) @ 建议出现后滚进视口（320 / 390） ---------- */
  async function measureMentions(width, height) {
    await c.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
    await ev(`(() => { const ta = document.getElementById('requirement'); if (!ta) throw new Error('missing #requirement'); ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); window.scrollTo(0, 0); return true; })()`);
    await sleep(120);
    await ev(`(() => { const ta = document.getElementById('requirement'); ta.value = '@'; ta.setSelectionRange(1, 1); ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
    await c.waitFor('document.querySelectorAll("#reqMentions .req-mention-item").length > 0', { timeout: 10000 });
    await sleep(150);
    return ev(`(() => {
      const box = document.getElementById('reqMentions');
      const first = box.querySelector('.req-mention-item');
      const r = first.getBoundingClientRect();
      return {
        scrollY: window.scrollY, innerHeight: window.innerHeight,
        top: Math.round(r.top), bottom: Math.round(r.bottom),
        boxTop: Math.round(box.getBoundingClientRect().top),
        count: box.querySelectorAll('.req-mention-item').length,
      };
    })()`);
  }
  const m320 = await measureMentions(320, 720);
  ok('320px 输入 @ 后建议候选在首屏内可见',
    m320.count > 0 && m320.top >= 0 && m320.bottom <= m320.innerHeight,
    JSON.stringify(m320));
  const m390 = await measureMentions(390, 844);
  ok('390px 输入 @ 后建议候选在首屏内可见',
    m390.count > 0 && m390.top >= 0 && m390.bottom <= m390.innerHeight,
    JSON.stringify(m390));
  await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
  await ev(`(() => { const ta = document.getElementById('requirement'); ta.value = ''; ta.dispatchEvent(new Event('input', { bubbles: true })); window.scrollTo(0, 0); return true; })()`);
  await sleep(100);

  /* ---------- 3) 试衣间「最近生成」在选品区/人台之后 ---------- */
  await ev('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".avatar-head")', { timeout: 15000 });
  await c.waitFor('!!document.querySelector("#avatarPicker")', { timeout: 12000 });
  const aiOrder = await ev(`(() => {
    const recent = document.querySelector('.recent-ai');
    const hero = document.querySelector('.avatar-ai-hero');
    const picker = document.querySelector('#avatarPicker');
    const before = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
    return { hasRecent: !!recent, hasHero: !!hero, hasPicker: !!picker, heroBeforeRecent: before(hero, recent), pickerBeforeRecent: before(picker, recent), recentBeforeHero: before(recent, hero) };
  })()`);
  ok('AI 模式下「最近生成」排在主操作/选品区之后',
    aiOrder.hasRecent && aiOrder.hasHero && aiOrder.hasPicker && aiOrder.heroBeforeRecent && aiOrder.pickerBeforeRecent && !aiOrder.recentBeforeHero,
    JSON.stringify(aiOrder));
  await click('[data-action="avatar-mode"][data-mode="quick"]');
  await c.waitFor('!!document.querySelector(".avatar-card")', { timeout: 10000 });
  await c.waitFor('!!document.querySelector("#avatarPicker")', { timeout: 8000 });
  const quickOrder = await ev(`(() => {
    const recent = document.querySelector('.recent-ai');
    const mannequin = document.querySelector('.avatar-card');
    const picker = document.querySelector('#avatarPicker');
    const before = (a, b) => !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING));
    return { hasRecent: !!recent, hasMannequin: !!mannequin, hasPicker: !!picker, mannequinBeforeRecent: before(mannequin, recent), pickerBeforeRecent: before(picker, recent), recentBeforeMannequin: before(recent, mannequin) };
  })()`);
  ok('快速叠穿模式下「最近生成」排在选品区/人台之后',
    quickOrder.hasRecent && quickOrder.hasMannequin && quickOrder.hasPicker && quickOrder.mannequinBeforeRecent && quickOrder.pickerBeforeRecent && !quickOrder.recentBeforeMannequin,
    JSON.stringify(quickOrder));

  /* ---------- 4) 衣橱页 main.has-fab ---------- */
  await ev('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 15000 });
  const closetMain = await ev(`(() => { const m = document.querySelector('main.page'); return { hasFab: !!m?.classList.contains('has-fab'), fab: !!document.querySelector('.fab') }; })()`);
  ok('衣橱页 main 带 has-fab 类且存在悬浮添加按钮', closetMain.hasFab && closetMain.fab, JSON.stringify(closetMain));
  await ev('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("[data-action=recommend]")', { timeout: 12000 });
  const todayMain = await ev(`document.querySelector('main.page')?.classList.contains('has-fab')`);
  ok('其它页面 main 不带 has-fab', todayMain === false, String(todayMain));

  /* ---------- 5) POST 挂起 >15s，经 GET 恢复 done 且带 outfit ---------- */
  await click('[data-action="recommend"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 12000 });
  await click('[data-action="open-tryon"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 上身\\"]")', { timeout: 12000 });
  mode = 'recover';
  heldRecover = null;
  const recoverBodiesBefore = seenBodies.length;
  await click('[data-action="tryon-run"]');
  await c.waitFor('!!document.querySelector(".tryon-bg-hint")', { timeout: 20000 });
  for (let i = 0; i < 120 && !heldRecover; i++) await sleep(100);
  const recoverBody = heldRecover?.body || {};
  ok('POST 已提交并挂起等待超时恢复', !!heldRecover && !!recoverBody.jobId && heldRecover.body.autoSave === true && !!heldRecover.body.outfitDraft?.id, JSON.stringify({ jobId: recoverBody.jobId, autoSave: recoverBody.autoSave, draft: recoverBody.outfitDraft?.id }));
  // 前端 15 秒超时后自动 GET；随后应拿到带 outfit 的 done 并自动挂图鉴。
  await c.waitFor('!!document.querySelector(".tryon-result img")', { timeout: 40000 });
  const recoverUi = await ev(`(() => {
    const img = document.querySelector('.tryon-result img');
    const save = document.querySelector('[data-action="tryon-save"]');
    return {
      src: img?.getAttribute('src') || '',
      saveText: save?.innerText.trim() || '',
      saveDisabled: !!save?.disabled,
      error: document.querySelector('.tryon-error')?.innerText.trim() || '',
    };
  })()`);
  ok('POST >15s 走恢复通道后成图出现且图鉴保存按钮变为「已存进图鉴」',
    recoverUi.src.includes(`/api/ai/renders/${KEY_RECOVER}`) && recoverUi.saveText.includes('已存进图鉴') && recoverUi.saveDisabled && !recoverUi.error,
    JSON.stringify(recoverUi));
  ok('恢复通道只发起了一次 AI 任务（没有重复提交）', seenBodies.length === recoverBodiesBefore + 1, `bodies=${seenBodies.length - recoverBodiesBefore}`);
  await c.screenshot(path.join(OUT, '01-recover.png'));
  await click('.screen [data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 10000 });
  await ev('location.hash = "#/looks"');
  await c.waitFor('document.querySelectorAll(".look-card").length === 1', { timeout: 12000 });
  const recoverLook = await ev(`(() => { const card = document.querySelector('.look-card'); const img = card?.querySelector('.look-cover img'); return { ai: card?.querySelector('.look-ai-badge')?.innerText.trim() || '', src: img?.getAttribute('src') || '' }; })()`);
  ok('恢复通道返回的 outfit 已自动写入图鉴并挂上成图封面',
    recoverLook.ai.includes('AI 上身') && recoverLook.src.includes(`/api/ai/renders/${KEY_RECOVER}`),
    JSON.stringify(recoverLook));

  await ev('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".recent-ai")', { timeout: 12000 });
  await c.waitFor(`!!document.querySelector('button.recent-ai-card[data-id="${recoverBody.jobId}"]')`, { timeout: 12000 });
  const recoverCard = await ev(`(() => {
    const card = document.querySelector('button.recent-ai-card[data-id="${recoverBody.jobId}"]');
    return { aria: card?.getAttribute('aria-label'), meta: card?.querySelector('.recent-ai-meta')?.innerText || '', text: card?.innerText || '', src: card?.querySelector('img')?.getAttribute('src') || '' };
  })()`);
  ok('恢复完成后最近生成卡片显示「已挂到图鉴封面」且未用 aria-label 吞掉状态',
    recoverCard.meta.includes('已挂到图鉴封面') && recoverCard.aria === null && recoverCard.src.includes(`/api/ai/renders/${KEY_RECOVER}`),
    JSON.stringify({ meta: recoverCard.meta, aria: recoverCard.aria, src: recoverCard.src }));

  /* ---------- 6) 服务端 500 终态原样显示；失败卡片可重试 ---------- */
  const synthId = 'v014-empty-retry-job';
  jobsList.unshift({
    id: synthId, kind: 'tryon', status: 'error', itemIds: [], modelId: '', outfitId: '', attachedOutfitId: '',
    cached: false, error: '上次没有记录单品', statusCode: 500, createdAt: Date.now() - 60000, updatedAt: Date.now() - 60000, renderKey: '',
  });
  await ev('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("[data-action=recommend]")', { timeout: 12000 });
  await click('[data-action="recommend"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 12000 });
  await click('[data-action="open-tryon"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 上身\\"]")', { timeout: 12000 });
  mode = 'error500';
  await click('[data-action="tryon-run"]');
  await c.waitFor('!!document.querySelector(".tryon-error")', { timeout: 15000 });
  const err500Ui = await ev(`(() => ({ error: document.querySelector('.tryon-error')?.innerText.trim() || '', role: document.querySelector('.tryon-error')?.getAttribute('role') || '' }))()`);
  const job500 = lastJobId;
  const body500 = { ...(lastBody || {}) };
  ok('服务端 500 错误原样显示，不提示“可能还在后台生成”',
    err500Ui.error === '服务器出了点问题，稍后再试' && err500Ui.role === 'alert'
      && !err500Ui.error.includes('可能还在后台生成') && !err500Ui.error.includes('网络不太稳定'),
    JSON.stringify(err500Ui));
  await click('.screen [data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 10000 });
  await ev('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".recent-ai")', { timeout: 12000 });
  await c.waitFor(`!!document.querySelector('.recent-ai-card[data-id="${job500}"]')`, { timeout: 12000 });
  const card500 = await ev(`(() => {
    const card = document.querySelector('.recent-ai-card[data-id="${job500}"]');
    return {
      tag: card?.tagName || '', action: card?.dataset?.action || '',
      meta: card?.querySelector('.recent-ai-meta')?.innerText || '',
      aria: card?.getAttribute('aria-label'), isError: !!card?.classList.contains('is-error'),
      isStatic: !!card?.classList.contains('is-static'),
    };
  })()`);
  ok('最近生成 500 失败卡片保留服务端原因、可点击重试，且用可见文本命名',
    card500.tag === 'BUTTON' && card500.action === 'retry-ai-job' && card500.isError && !card500.isStatic
      && card500.meta.includes('生成失败：服务器出了点问题，稍后再试') && card500.meta.includes('点一下重试')
      && !card500.meta.includes('可能还在后台生成') && card500.aria === null,
    JSON.stringify(card500));

  // 不能预填（没有 itemIds）时给出提示。
  await c.waitFor(`!!document.querySelector('.recent-ai-card[data-id="${synthId}"]')`, { timeout: 10000 });
  await click(`.recent-ai-card[data-id="${synthId}"]`);
  await c.waitFor('!!document.querySelector(".toast") && document.querySelector(".toast").innerText.includes("没有留下可用的单品")', { timeout: 6000 });
  const noPrefill = await ev(`({ toast: document.querySelector('.toast')?.innerText.trim() || '', screen: !!document.querySelector('.screen') })`);
  ok('无法预填的失败卡片点击后提示且不打开试衣页',
    !noPrefill.screen && noPrefill.toast.includes('没有留下可用的单品'),
    JSON.stringify(noPrefill));

  // 点击真正的失败卡片：预填 itemIds/modelId 回试衣页，不自动消耗额度。
  const bodiesBeforeRetry = seenBodies.length;
  await click(`.recent-ai-card[data-id="${job500}"]`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 上身\\"]")', { timeout: 10000 });
  const retryUi = await ev(`(() => {
    const screen = document.querySelector('.screen[aria-label="AI 上身"]');
    const activeModel = screen?.querySelector('.tryon-model.is-active');
    return {
      items: [...screen.querySelectorAll('.tryon-item b')].map((x) => x.innerText.trim()),
      model: activeModel?.dataset.model || '',
      own: !!activeModel?.classList.contains('tryon-model-own'),
      error: screen?.querySelector('.tryon-error')?.innerText || '',
      toast: document.querySelector('.toast')?.innerText.trim() || '',
    };
  })()`);
  ok('点击失败卡片会预填上次的单品和模特回到试衣页',
    retryUi.items.length === (body500.itemIds || []).length && retryUi.model === (body500.modelId || '') && !retryUi.own && !retryUi.error,
    JSON.stringify({ items: retryUi.items.length, model: retryUi.model, toast: retryUi.toast }));
  ok('重试点击只做预填，不自动发起新的 AI 请求',
    seenBodies.length === bodiesBeforeRetry,
    `bodies=${seenBodies.length - bodiesBeforeRetry}`);
  await c.screenshot(path.join(OUT, '02-retry-prefill.png'));
  mode = 'success';
  await click('[data-action="tryon-run"]');
  await c.waitFor('!!document.querySelector(".tryon-result img")', { timeout: 20000 });
  const retryBody = seenBodies[seenBodies.length - 1] || {};
  const retryResult = await ev(`document.querySelector('.tryon-result img')?.getAttribute('src') || ''`);
  ok('重试后使用预填的 itemIds/modelId 重新生成成功',
    retryResult.includes(`/api/ai/renders/${KEY_RETRY}`) && retryBody.jobId !== job500
      && JSON.stringify(retryBody.itemIds) === JSON.stringify(body500.itemIds || [])
      && retryBody.modelId === (body500.modelId || ''),
    JSON.stringify({ src: retryResult, model: retryBody.modelId, items: retryBody.itemIds?.length }));
  await click('.screen [data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 10000 });

  /* ---------- 7) 服务端 503 终态与「本地 error + 服务端 done」合并 ---------- */
  await ev('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("[data-action=recommend]")', { timeout: 12000 });
  await click('[data-action="recommend"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 12000 });
  await click('[data-action="open-tryon"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 上身\\"]")', { timeout: 12000 });
  mode = 'error503';
  await click('[data-action="tryon-run"]');
  await c.waitFor('!!document.querySelector(".tryon-error")', { timeout: 15000 });
  const err503Ui = await ev(`document.querySelector('.tryon-error')?.innerText.trim() || ''`);
  const job503 = lastJobId;
  ok('服务端 503 错误原样显示为终态，不伪装成网络不稳定',
    err503Ui === 'AI 服务暂时不可用，请稍后再试' && !err503Ui.includes('可能还在后台生成') && !err503Ui.includes('网络不太稳定'),
    err503Ui);
  await click('.screen [data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 10000 });
  await ev('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".recent-ai")', { timeout: 12000 });
  await c.waitFor(`!!document.querySelector('.recent-ai-card.is-error[data-id="${job503}"]')`, { timeout: 12000 });
  const card503 = await ev(`document.querySelector('.recent-ai-card[data-id="${job503}"] .recent-ai-meta')?.innerText || ''`);
  ok('503 失败卡片保留服务端原因且不出现网络不稳定文案',
    card503.includes('生成失败：AI 服务暂时不可用，请稍后再试') && !card503.includes('可能还在后台生成'),
    card503);

  // 本地先记 error，服务端随后 done：合并时 done 优先，不能被本地 error 永久压住。
  await ev('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("[data-action=recommend]")', { timeout: 12000 });
  await click('[data-action="recommend"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 12000 });
  await click('[data-action="open-tryon"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 上身\\"]")', { timeout: 12000 });
  mode = 'done-after-error';
  await click('[data-action="tryon-run"]');
  await c.waitFor('!!document.querySelector(".tryon-error")', { timeout: 15000 });
  const mergeErrUi = await ev(`document.querySelector('.tryon-error')?.innerText.trim() || ''`);
  const jobMerge = lastJobId;
  ok('合并场景中 503 终态仍先原样显示', mergeErrUi === 'Token Plan 套餐调用被拒绝：额度或权限受限', mergeErrUi);
  await click('.screen [data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 10000 });
  await ev('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".recent-ai")', { timeout: 12000 });
  await c.waitFor(`!!document.querySelector('button.recent-ai-card[data-id="${jobMerge}"]')`, { timeout: 12000 });
  const mergeCard = await ev(`(() => {
    const card = document.querySelector('button.recent-ai-card[data-id="${jobMerge}"]');
    return {
      exists: !!card, isError: !!card?.classList.contains('is-error'), action: card?.dataset?.action || '',
      meta: card?.querySelector('.recent-ai-meta')?.innerText || '',
      src: card?.querySelector('img')?.getAttribute('src') || '',
    };
  })()`);
  ok('本地 error + 服务端 done 合并时 done 优先，失败卡片被完成卡片取代',
    mergeCard.exists && !mergeCard.isError && mergeCard.action === 'open-ai-job'
      && mergeCard.meta.includes('已挂到图鉴封面') && mergeCard.src.includes(`/api/ai/renders/${KEY_MERGE}`),
    JSON.stringify(mergeCard));
  await c.screenshot(path.join(OUT, '03-recent-done-wins.png'));

  /* ---------- 8) 自配 Key 批量额度文案 ---------- */
  const cfgRes = await ev(`(async () => {
    const cached = JSON.parse(localStorage.getItem('yishen.state.v1') || '{}');
    const r = await fetch('/api/ai/config', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': cached.csrfToken || '' },
      body: JSON.stringify({ baseUrl: 'https://mock.invalid/v1', apiKey: 'sk-test-own-1234', visionModel: 'mock-vision', imageModel: 'mock-image' }),
    });
    return { status: r.status, body: await r.json() };
  })()`);
  ok('已配置自配 Key（仅假地址，不调用真实模型）', cfgRes.status === 200 && cfgRes.body?.configured === true, JSON.stringify({ status: cfgRes.status }));
  await ev('location.reload()');
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 20000 });
  await ev('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 15000 });
  await click('[data-action="batch-add"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=批量添加单品]")', { timeout: 12000 });
  const batchQuota = await ev(`document.querySelector('.batch-quota')?.innerText.trim() || ''`);
  ok('自配 Key 时批量额度文案写「使用自己的模型，不占官方额度」，不出现 0 次/0 上限',
    batchQuota.includes('使用自己的模型，不占官方额度') && !batchQuota.includes('还剩 0 次') && !batchQuota.includes('上限 0 次') && !batchQuota.includes('还剩'),
    batchQuota);

  /* ---------- 9) 全屏 .screen 焦点管理：移入、Tab 循环、Esc 退出、背景 inert ---------- */
  await sleep(200);
  const focusUi = await ev(`(() => {
    const scr = document.querySelector('.screen');
    const active = document.activeElement;
    const main = document.querySelector('main.page');
    return {
      hasScreen: !!scr, inScreen: !!scr && scr.contains(active),
      activeAction: active?.dataset?.action || '', activeTag: active?.tagName || '',
      mainInert: !!main?.inert, mainHidden: main?.getAttribute('aria-hidden'),
      tabbar: !!document.querySelector('.tabbar'),
    };
  })()`);
  ok('全屏 .screen 打开后焦点移入屏内，背景 main 为 inert + aria-hidden',
    focusUi.hasScreen && focusUi.inScreen && focusUi.mainInert && focusUi.mainHidden === 'true',
    JSON.stringify(focusUi));
  await ev('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });
  const afterEsc = await ev(`(() => { const main = document.querySelector('main.page'); return { screen: !!document.querySelector('.screen'), mainInert: !!main?.inert, mainHidden: main?.getAttribute('aria-hidden') }; })()`);
  ok('Esc 关闭全屏 .screen 并恢复背景可交互',
    !afterEsc.screen && !afterEsc.mainInert && afterEsc.mainHidden === null,
    JSON.stringify(afterEsc));

  // 用身材档案屏（多个可聚焦控件）验证 Tab / Shift+Tab 在屏内循环。
  await ev('location.hash = "#/me"');
  await c.waitFor('!!document.querySelector("[data-action=open-body-profile]")', { timeout: 12000 });
  await click('[data-action="open-body-profile"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=身材档案]")', { timeout: 12000 });
  await sleep(200);
  const cycle = await ev(`(() => {
    const scr = document.querySelector('.screen');
    const sel = 'button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])';
    const focusables = [...scr.querySelectorAll(sel)].filter((el) => !el.hidden && el.getAttribute('aria-hidden') !== 'true' && el.getClientRects().length > 0);
    if (focusables.length < 2) return { count: focusables.length, ok: false };
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    first.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true }));
    const wrappedBack = document.activeElement === last;
    last.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    const wrappedFwd = document.activeElement === first;
    const initialInside = scr.contains(document.activeElement);
    return { count: focusables.length, wrappedBack, wrappedFwd, initialInside, first: first.dataset?.action || first.id || first.tagName, last: last.dataset?.action || last.id || last.tagName };
  })()`);
  ok('Tab / Shift+Tab 在 .screen 内循环，不会跳到背景',
    cycle.ok !== false && cycle.count >= 2 && cycle.wrappedBack && cycle.wrappedFwd && cycle.initialInside,
    JSON.stringify(cycle));
  await c.screenshot(path.join(OUT, '04-screen-focus.png'));
  await ev('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });
  ok('全流程无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
} catch (err) {
  console.error('P1 V014 FAILED', err.message);
  try { console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => ''))?.slice(0, 1800)); } catch {}
  console.log('errors:', c?.errors || []);
  console.log('logs:', (c?.logs || []).slice(-20));
  if (c) await c.screenshot(path.join(OUT, 'failure.png')).catch(() => {});
  console.log('shots:', OUT);
  process.exitCode = 1;
} finally {
  const failed = results.filter((x) => !x).length;
  console.log(`\nP1 V014 RESULT ${results.length - failed}/${results.length}`);
  if (failed) process.exitCode = 1;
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
