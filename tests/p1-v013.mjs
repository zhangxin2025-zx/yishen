// v0.13 前端回归：成图缩略图、示例插画更新、额度文案、旧标签页会话核对、重置提醒。
// 自己起临时 server + 临时 SQLite + 随机端口 + 临时 Chrome；AI 只配假地址，不访问外网、不消耗真实额度。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-v013-ui-'));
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
const ORIGIN = BASE.replace(/\/$/, '');
const ADMIN_EMAIL = 'admin-v013@example.test';
const env = {
  ...process.env,
  PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: DB_FILE,
  // 全部是假凭据：本测试不触发任何 AI 调用。
  YISHEN_AI_BASE_URL: 'https://mock.invalid/v1', YISHEN_AI_KEY: 'test-key-not-real',
  YISHEN_AI_VISION_MODEL: 'mock-vision', YISHEN_AI_IMAGE_MODEL: 'mock-image',
  YISHEN_AI_DAILY_LIMIT: '30', YISHEN_AI_USER_DAILY_LIMIT: '12', YISHEN_AI_NEW_USER_DAILY_LIMIT: '4',
  YISHEN_ADMIN_EMAIL: ADMIN_EMAIL, YISHEN_REG_LIMIT_PER_HOUR: '0',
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

async function apiJson(pathname, { method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(ORIGIN + pathname, {
    method,
    headers: {
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, body: data };
}

let c;
let ev;
async function registerUi(email, password, name) {
  await c.waitFor('!!document.querySelector("#authForm")', { timeout: 20000 });
  await ev(`(() => {
    const tab = document.querySelector('[data-action="auth-mode"][data-mode="register"]');
    if (tab) tab.click();
    document.querySelector('#authName').value = ${JSON.stringify(name)};
    document.querySelector('#authEmail').value = ${JSON.stringify(email)};
    document.querySelector('#authPassword').value = ${JSON.stringify(password)};
    document.querySelector('#authForm').requestSubmit();
    return true;
  })()`);
  await c.waitFor('!!document.querySelector(".tabbar") && !document.querySelector("#authForm")', { timeout: 20000 });
  await sleep(350);
}
async function recoveryCodeFor(password) {
  return ev(`(async () => {
    const cached = JSON.parse(localStorage.getItem('yishen.state.v1') || 'null') || {};
    const r = await fetch('/api/auth/recovery', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': cached.csrfToken || '' },
      body: JSON.stringify({ currentPassword: ${JSON.stringify(password)} }),
    });
    return r.json();
  })()`);
}
const cacheItems = () => ev(`(() => {
  try {
    const cached = JSON.parse(localStorage.getItem('yishen.state.v1') || 'null');
    if (!cached || !cached.state) return null;
    return { items: cached.state.items, outfits: cached.state.outfits, meta: cached.state.meta };
  } catch { return null; }
})()`);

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
  // 记录 setInterval 注册，验证 60 秒会话核对定时器确实存在，并可手动触发而不必真等 60 秒。
  await c.send('Page.addScriptToEvaluateOnNewDocument', {
    source: `(() => {
      const orig = window.setInterval.bind(window);
      window.__ysIntervals = [];
      window.setInterval = function (fn, ms, ...args) {
        window.__ysIntervals.push({ fn, ms });
        return orig(fn, ms, ...args);
      };
    })();`,
  });
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")', { timeout: 20000 });
  const timerInfo = await ev('({ count: window.__ysIntervals.filter((x) => x.ms === 60000).length, all: window.__ysIntervals.map((x) => x.ms) })');
  ok('注册了每 60 秒一次的会话核对定时器', timerInfo.count === 1, JSON.stringify(timerInfo));

  /* ---------- 普通用户 A：额度文案 + 示例衣橱更新（空衣橱加入 26 件） ---------- */
  const emailA = `v013-user-${Date.now()}@example.test`;
  const passA = 'V013-pass-12345';
  const newPassA = 'V013-newpass-67890';
  await registerUi(emailA, passA, 'V013 用户A');

  const aiA = await ev('fetch("/api/ai/status").then((r) => r.json())');
  await ev('location.hash = "#/settings"');
  await c.waitFor('!!document.querySelector(".ai-name")', { timeout: 15000 });
  await sleep(250);
  const settingsUi = await ev(`(() => {
    const cards = [...document.querySelectorAll('.me-card')];
    const card = cards.find((x) => x.innerText.includes('AI 模型'));
    return { text: card?.innerText || '', body: document.body.innerText };
  })()`);
  ok('设置页显示个人剩余与每账号每日上限（来自 /api/ai/status.limit）',
    aiA.ready && aiA.limit > 0
      && settingsUi.text.includes(`今天还能用 ${aiA.remaining} 次`)
      && settingsUi.text.includes(`每账号每天最多 ${aiA.limit} 次`),
    JSON.stringify({ remaining: aiA.remaining, limit: aiA.limit, text: settingsUi.text.slice(0, 260) }));
  ok('设置页不出现「全站 / 全局」额度字样', !/全站|全局/.test(settingsUi.body), '');

  await ev('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 15000 });
  await ev('document.querySelector("[data-action=load-sample]").click()');
  await c.waitFor('fetch("/api/state").then((r) => r.json()).then((s) => s.items.length === 26 && s.items.every((i) => i.isSample))', { timeout: 15000 });
  await c.waitFor('!!document.querySelector("[data-action=recommend]")', { timeout: 15000 });
  await ev('document.querySelector("[data-action=recommend]").click()');
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 15000 });
  await ev('document.querySelector("[data-action=open-tryon]").click()');
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"AI 上身\\"]")', { timeout: 15000 });
  const tryonUi = await ev(`(() => {
    const screen = document.querySelector('.screen[aria-label="AI 上身"]');
    return { text: screen?.innerText || '' };
  })()`);
  ok('试穿页 quotaText 显示个人剩余与每账号每日上限',
    tryonUi.text.includes(`今天还能用 ${aiA.remaining} 次（每账号每天最多 ${aiA.limit} 次）`),
    tryonUi.text.split('\n').filter((x) => x.includes('今天还能用')).join(' | '));
  ok('试穿页不出现「全站 / 全局」额度字样', !/全站|全局/.test(tryonUi.text), '');

  await ev('location.hash = "#/me"');
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 15000 });
  const meMenu = await ev(`(() => ({
    menu: document.querySelector('[data-action="load-sample"]')?.innerText || '',
    body: document.body.innerText,
  }))()`);
  ok('已有 26 件示例时「我的」菜单显示「更新示例插画」',
    meMenu.menu.includes('更新示例插画') && !meMenu.body.includes('加入示例衣橱'),
    meMenu.menu.replace(/\n+/g, ' | '));
  await ev('document.querySelector("[data-action=load-sample]").click()');
  await c.waitFor('document.querySelector(".toast")?.innerText.includes("示例插画")', { timeout: 15000 });
  const updatedA = await ev(`(async () => {
    const st = await fetch('/api/state').then((r) => r.json());
    return {
      total: st.items.length,
      samples: st.items.filter((i) => i.isSample).length,
      modal: !!document.querySelector('.modal'),
      toast: document.querySelector('.toast')?.innerText || '',
      codes: st.items.filter((i) => i.isSample).map((i) => Number(i.code)).sort((a, b) => a - b),
    };
  })()`);
  ok('「更新示例插画」不弹加入确认，直接请求并提示更新/补齐数量',
    !updatedA.modal && /更新 \d+ 件/.test(updatedA.toast) && /补齐 \d+ 件/.test(updatedA.toast),
    updatedA.toast);
  ok('已有 26 件示例再次更新后仍是 26 件、编号不变（不会变成 52 件）',
    updatedA.total === 26 && updatedA.samples === 26 && updatedA.codes.length === 26 && updatedA.codes[0] === 1 && updatedA.codes[25] === 26,
    JSON.stringify({ total: updatedA.total, samples: updatedA.samples }));

  /* ---------- 旧标签页：密码重置撤销会话后，visibilitychange 回到前台应清屏 ---------- */
  const csrfA = await ev(`JSON.parse(localStorage.getItem('yishen.state.v1') || '{}').csrfToken || ''`);
  const recA = await recoveryCodeFor(passA);
  ok('旧标签页账号已生成恢复码', /^[A-Z0-9]{4,5}(-[A-Z0-9]{4,5}){3,4}$/.test(recA.code || ''), '');
  const beforeResetA = await ev('({ cache: !!localStorage.getItem("yishen.state.v1"), tabbar: !!document.querySelector(".tabbar") })');
  ok('重置前旧标签页仍有本地缓存与登录态', beforeResetA.cache && beforeResetA.tabbar, JSON.stringify(beforeResetA));
  const resetA = await apiJson('/api/auth/reset-password', {
    method: 'POST', headers: { Origin: ORIGIN },
    body: { email: emailA, code: recA.code, newPassword: newPassA },
  });
  ok('另一个客户端用恢复码重置密码成功（撤销全部会话）', resetA.status === 200 && resetA.body?.ok === true, JSON.stringify(resetA));
  await sleep(200);
  await ev('document.dispatchEvent(new Event("visibilitychange"))');
  await c.waitFor('!!document.querySelector("#authForm") && !document.querySelector(".tabbar")', { timeout: 15000 });
  await sleep(700);
  const afterResetA = await ev(`({
    authForm: !!document.querySelector('#authForm'),
    tabbar: !!document.querySelector('.tabbar'),
    cache: localStorage.getItem('yishen.state.v1'),
    pending: localStorage.getItem('yishen.ai.pending.v1'),
    toast: document.querySelector('.toast')?.innerText || '',
    expired: document.body.innerText.includes('登录'),
  })`);
  ok('旧标签页回到前台后回到登录页', afterResetA.authForm && !afterResetA.tabbar, JSON.stringify({ authForm: afterResetA.authForm, tabbar: afterResetA.tabbar }));
  ok('旧标签页会话失效后清掉 localStorage 缓存', afterResetA.cache === null && afterResetA.pending === null, JSON.stringify({ cache: afterResetA.cache, pending: afterResetA.pending }));
  ok('旧标签页提示登录已过期', afterResetA.toast.includes('登录已过期'), afterResetA.toast);
  const jobWarns = c.logs.filter((x) => String(x).includes('load ai jobs'));
  ok('会话失效窗口内 401 的 AI 任务列表请求不产生 console.warn', jobWarns.length === 0, JSON.stringify(jobWarns.slice(0, 3)));

  /* ---------- 普通用户 B：先有 2 件自有单品，再载入/更新被顺延编号的 26 件示例 ---------- */
  const emailB = `v013-userb-${Date.now()}@example.test`;
  const passB = 'V013-pass-12345';
  const newPassB = 'V013-newpass-67890';
  await registerUi(emailB, passB, 'V013 用户B');
  const csrfB = await ev(`JSON.parse(localStorage.getItem('yishen.state.v1') || '{}').csrfToken || ''`);
  const realB = await ev(`(async () => {
    const csrf = ${JSON.stringify(csrfB)};
    const out = [];
    for (const n of [1, 2]) {
      const r = await fetch('/api/items', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
        body: JSON.stringify({ item: {
          id: 'v013-real-b' + n, name: 'B 的自有T恤' + n, category: 'top', color: '白色',
          warmth: 2, occasions: ['日常'], photo: '', isSample: false,
        } }),
      });
      out.push(await r.json());
    }
    return out.map((x) => x.item && ({ id: x.item.id, code: x.item.code, isSample: x.item.isSample }));
  })()`);
  ok('用户 B 先加入 2 件自有单品（编号 1、2）',
    realB.length === 2 && realB.every((x) => x && !x.isSample) && realB[0].code === 1 && realB[1].code === 2,
    JSON.stringify(realB));
  await ev('document.dispatchEvent(new Event("visibilitychange"))');
  await c.waitFor(`(() => { try { const x = JSON.parse(localStorage.getItem('yishen.state.v1') || 'null'); return x && x.state.items.length === 2; } catch { return false; } })()`, { timeout: 15000 });
  await ev('location.hash = "#/me"');
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 15000 });
  const menuB0 = await ev(`document.querySelector('[data-action="load-sample"]')?.innerText || ''`);
  ok('没有示例时「我的」菜单仍是「加入示例衣橱」', menuB0.includes('加入示例衣橱'), menuB0.replace(/\n+/g, ' | '));
  await ev('document.querySelector("[data-action=load-sample]").click()');
  await c.waitFor('!!document.querySelector(".modal")', { timeout: 10000 });
  const modalB = await ev(`({ title: document.querySelector('.modal h3')?.innerText || '', body: document.querySelector('.modal-body')?.innerText || '' })`);
  ok('没有示例且已有单品时仍弹加入确认弹窗', modalB.title.includes('把 26 件示例加进衣橱') && modalB.body.includes('现在衣橱里有 2 件单品'), JSON.stringify(modalB));
  await ev('document.querySelector(".modal [data-action=modal-confirm]").click()');
  await c.waitFor('fetch("/api/state").then((r) => r.json()).then((s) => s.items.length === 28 && s.items.filter((i) => i.isSample).length === 26)', { timeout: 15000 });
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")?.innerText.includes("更新示例插画")', { timeout: 10000 });
  const beforeIdsB = await ev(`(() => {
    try {
      const x = JSON.parse(localStorage.getItem('yishen.state.v1') || 'null');
      return x ? x.state.items.filter((i) => i.isSample).map((i) => i.id + ':' + i.code).sort() : [];
    } catch { return []; }
  })()`);
  const codeBeforeB = await ev(`(() => {
    try {
      const x = JSON.parse(localStorage.getItem('yishen.state.v1') || 'null');
      return x ? x.state.items.filter((i) => i.isSample).map((i) => Number(i.code)).sort((a, b) => a - b) : [];
    } catch { return []; }
  })()`);
  await ev('document.querySelector("[data-action=load-sample]").click()');
  await c.waitFor('document.querySelector(".toast")?.innerText.includes("示例插画")', { timeout: 15000 });
  const updatedB = await ev(`(async () => {
    const st = await fetch('/api/state').then((r) => r.json());
    let cache = null;
    try {
      const x = JSON.parse(localStorage.getItem('yishen.state.v1') || 'null');
      cache = x ? { total: x.state.items.length, samples: x.state.items.filter((i) => i.isSample).length } : null;
    } catch {}
    return {
      total: st.items.length,
      samples: st.items.filter((i) => i.isSample).length,
      codes: st.items.filter((i) => i.isSample).map((i) => Number(i.code)).sort((a, b) => a - b),
      ids: st.items.filter((i) => i.isSample).map((i) => i.id + ':' + i.code).sort(),
      modal: !!document.querySelector('.modal'),
      toast: document.querySelector('.toast')?.innerText || '',
      cache,
    };
  })()`);
  ok('旧版示例编号被顺延到 3–28 后，「更新示例插画」仍不重复追加（仍是 28 件 / 26 件示例）',
    updatedB.total === 28 && updatedB.samples === 26 && !updatedB.modal && updatedB.cache?.total === 28,
    JSON.stringify({ total: updatedB.total, samples: updatedB.samples, codes: updatedB.codes[0] + '..' + updatedB.codes[updatedB.codes.length - 1], toast: updatedB.toast }));
  ok('更新后示例保留原来的编号与 id（图鉴/排期/穿着引用不会被换掉）',
    JSON.stringify(updatedB.codes) === JSON.stringify(codeBeforeB) && JSON.stringify(updatedB.ids) === JSON.stringify(beforeIdsB),
    JSON.stringify({ beforeFirst: beforeIdsB[0], afterFirst: updatedB.ids[0] }));

  /* ---------- 每 60 秒定时器：会话被撤销后即使没切前台，也会清屏 ---------- */
  const recB = await recoveryCodeFor(passB);
  ok('用户 B 已生成恢复码', /^[A-Z0-9]{4,5}(-[A-Z0-9]{4,5}){3,4}$/.test(recB.code || ''), '');
  const resetB = await apiJson('/api/auth/reset-password', {
    method: 'POST', headers: { Origin: ORIGIN },
    body: { email: emailB, code: recB.code, newPassword: newPassB },
  });
  ok('另一个客户端重置用户 B 的密码成功', resetB.status === 200 && resetB.body?.ok === true, JSON.stringify(resetB));
  await sleep(200);
  const timerTriggered = await ev(`(() => {
    const item = window.__ysIntervals.find((x) => x.ms === 60000);
    if (!item) return false;
    item.fn();
    return true;
  })()`);
  await c.waitFor('!!document.querySelector("#authForm") && !document.querySelector(".tabbar")', { timeout: 15000 });
  await sleep(600);
  const afterResetB = await ev(`({
    authForm: !!document.querySelector('#authForm'),
    cache: localStorage.getItem('yishen.state.v1'),
    toast: document.querySelector('.toast')?.innerText || '',
  })`);
  ok('60 秒会话核对定时器发现旧会话被撤销后回到登录页并清缓存',
    timerTriggered && afterResetB.authForm && afterResetB.cache === null && afterResetB.toast.includes('登录已过期'),
    JSON.stringify({ timerTriggered, ...afterResetB }));

  /* ---------- 管理员：全站额度文案 + 今日已用 ---------- */
  const passAdmin = 'V013-admin-pass-12345';
  await registerUi(ADMIN_EMAIL, passAdmin, 'V013 管理员');
  const meAdmin = await ev('fetch("/api/auth/me").then((r) => r.json())');
  ok('按 YISHEN_ADMIN_EMAIL 注册的账号是管理员', meAdmin.user?.role === 'admin', JSON.stringify({ role: meAdmin.user?.role }));
  await ev('location.hash = "#/admin"');
  await c.waitFor('!!document.querySelector(".admin-stats")', { timeout: 15000 });
  await sleep(300);
  const adminUi = await ev(`(() => {
    const details = document.querySelector('.ai-config');
    if (details) details.open = true;
    return {
      text: document.body.innerText,
      inputLabel: document.querySelector('#adminAiLimit')?.closest('label')?.innerText || '',
    };
  })()`);
  const adminChecks = {
    label: adminUi.text.includes('全站每日总次数') && adminUi.inputLabel.includes('全站每日总次数'),
    usage: /全站今日已用\s*0\s*\/\s*30\s*次/.test(adminUi.text),
    normal: adminUi.text.includes('普通账号每日最多 12 次'),
    fresh: adminUi.text.includes('新注册 24 小时内最多 4 次'),
    admin: adminUi.text.includes('管理员不单独收紧') && adminUi.text.includes('计入全站总量'),
    oldLabelGone: !adminUi.text.includes('每人每日次数'),
  };
  ok('管理后台显示「全站每日总次数」、全站今日已用与普通/新号上限及管理员口径',
    Object.values(adminChecks).every(Boolean), JSON.stringify(adminChecks));
  await c.screenshot(path.join(OUT, '01-admin-quota.png'));

  /* ---------- 成图缩略图：最近生成/图鉴列表/日历封面用 w=360，详情与图鉴大图保持原图 ---------- */
  await ev('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 15000 });
  await ev('document.querySelector("[data-action=load-sample]").click()');
  await c.waitFor('fetch("/api/state").then((r) => r.json()).then((s) => s.items.length === 26)', { timeout: 15000 });
  await c.waitFor(`(() => { try { const x = JSON.parse(localStorage.getItem('yishen.state.v1') || 'null'); return x && x.state.items.length === 26; } catch { return false; } })()`, { timeout: 10000 });
  const adminInfo = await ev(`(async () => {
    const cached = JSON.parse(localStorage.getItem('yishen.state.v1') || 'null') || {};
    const me = await fetch('/api/auth/me').then((r) => r.json());
    return { uid: me.user.id, csrf: cached.csrfToken || '', itemIds: (cached.state?.items || []).slice(0, 2).map((i) => i.id) };
  })()`);
  const RENDER_KEY = 'c0'.repeat(16);
  const JOB_ID = 'v013-thumb-job-0001';
  const PNG_URI = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
  const now = Date.now();
  {
    const db = new DatabaseSync(DB_FILE);
    const cols = db.prepare('PRAGMA table_info(ai_renders)').all().map((x) => x.name);
    if (cols.includes('thumb')) {
      db.prepare('INSERT OR REPLACE INTO ai_renders (user_id, cache_key, image, thumb, model_id, item_ids, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(adminInfo.uid, RENDER_KEY, PNG_URI, '', 'xiaohe', JSON.stringify(adminInfo.itemIds), now);
    } else {
      db.prepare('INSERT OR REPLACE INTO ai_renders (user_id, cache_key, image, model_id, item_ids, created_at) VALUES (?,?,?,?,?,?)')
        .run(adminInfo.uid, RENDER_KEY, PNG_URI, 'xiaohe', JSON.stringify(adminInfo.itemIds), now);
    }
    db.prepare(`INSERT OR REPLACE INTO ai_jobs
      (user_id,id,kind,status,item_ids,model_id,outfit_id,attached_outfit_id,auto_save,outfit_draft,cached,render_key,error,status_code,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(adminInfo.uid, JOB_ID, 'tryon', 'done', JSON.stringify(adminInfo.itemIds), 'xiaohe', '', '', 0, '', 0, RENDER_KEY, '', 0, now, now);
    db.close();
  }
  const outfitSave = await ev(`(async () => {
    const csrf = ${JSON.stringify(adminInfo.csrf)};
    const r = await fetch('/api/outfits', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ outfit: {
        id: 'v013-thumb-outfit', itemIds: ${JSON.stringify(adminInfo.itemIds)}, temp: 20, scene: '日常',
        createdAt: Date.now(), wornDates: [], signature: '',
        renderKey: ${JSON.stringify(RENDER_KEY)}, renderModel: 'xiaohe', renderAt: Date.now(),
      } }),
    });
    return { status: r.status, body: await r.json() };
  })()`);
  ok('测试用图鉴套装保存成功（挂上成图 renderKey）',
    (outfitSave.status === 200 || outfitSave.status === 201) && outfitSave.body?.outfit?.renderKey === RENDER_KEY,
    JSON.stringify({ status: outfitSave.status }));
  await ev('document.dispatchEvent(new Event("visibilitychange"))');
  await c.waitFor(`(() => { try { const x = JSON.parse(localStorage.getItem('yishen.state.v1') || 'null'); return x && x.state.outfits.length === 1; } catch { return false; } })()`, { timeout: 15000 });

  await ev('location.hash = "#/looks"');
  await c.waitFor('!!document.querySelector(".look-card img")', { timeout: 15000 });
  const looksUi = await ev(`({
    src: document.querySelector('.look-card img')?.getAttribute('src') || '',
    badge: !!document.querySelector('.look-ai-badge'),
  })`);
  ok('图鉴列表卡片封面使用缩略图（URL 含 w=360）',
    looksUi.src.includes(`/api/ai/renders/${RENDER_KEY}`) && looksUi.src.includes('w=360') && looksUi.badge,
    looksUi.src);
  await ev('document.querySelector(".look-card").click()');
  await c.waitFor('!!document.querySelector(".saved-render img")', { timeout: 15000 });
  const lookDetail = await ev(`document.querySelector('.saved-render img')?.getAttribute('src') || ''`);
  ok('图鉴详情大图保持原图（URL 不含 w=360）',
    lookDetail.includes(`/api/ai/renders/${RENDER_KEY}`) && !lookDetail.includes('w=360'), lookDetail);

  await ev('location.hash = "#/calendar"');
  await c.waitFor('!!document.querySelector(".cal-shelf-card img")', { timeout: 15000 });
  const shelfSrc = await ev(`document.querySelector('.cal-shelf-card img')?.getAttribute('src') || ''`);
  ok('日历选搭卡片封面使用缩略图（URL 含 w=360）', shelfSrc.includes('w=360'), shelfSrc);
  const todayKey = await ev(`document.querySelector('.cal-day.is-today')?.dataset.calDate || ''`);
  const planSave = await ev(`(async () => {
    const csrf = ${JSON.stringify(adminInfo.csrf)};
    const r = await fetch('/api/calendar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf },
      body: JSON.stringify({ date: ${JSON.stringify(todayKey)}, outfitId: 'v013-thumb-outfit' }),
    });
    return { status: r.status, body: await r.json() };
  })()`);
  ok('测试用日历排期保存成功', planSave.status === 200, JSON.stringify({ status: planSave.status, todayKey }));
  await ev('document.dispatchEvent(new Event("visibilitychange"))');
  await c.waitFor('fetch("/api/state").then((r) => r.json()).then((s) => (s.meta.calendarPlan || []).length === 1)', { timeout: 15000 });
  await c.waitFor('!!document.querySelector(".cal-day.is-today .cal-cover.is-render img")', { timeout: 15000 });
  const calDaySrc = await ev(`document.querySelector('.cal-day.is-today .cal-cover.is-render img')?.getAttribute('src') || ''`);
  ok('日历当天封面使用缩略图（URL 含 w=360）', calDaySrc.includes('w=360'), calDaySrc);
  const hasEmptyPick = await ev('!!document.querySelector(".cal-empty-btn")');
  if (hasEmptyPick) {
    await ev('document.querySelector(".cal-empty-btn").click()');
    await c.waitFor('!!document.querySelector(".cal-pick-row img")', { timeout: 15000 });
    const pickSrc = await ev(`document.querySelector('.cal-pick-row img')?.getAttribute('src') || ''`);
    ok('日历选搭列表卡片使用缩略图（URL 含 w=360）', pickSrc.includes('w=360'), pickSrc);
  } else {
    ok('日历选搭列表卡片使用缩略图（URL 含 w=360）', false, 'no empty day to open picker');
  }

  await ev('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".avatar-head")', { timeout: 15000 });
  await ev('document.dispatchEvent(new Event("visibilitychange"))');
  await c.waitFor(`!!document.querySelector('.recent-ai-card[data-id="${JOB_ID}"] img')`, { timeout: 15000 });
  await c.waitFor(`(() => { const im = document.querySelector('.recent-ai-card[data-id="${JOB_ID}"] img'); return im && im.complete && im.naturalWidth > 0; })()`, { timeout: 10000 }).catch(() => {});
  const recentUi = await ev(`(() => {
    const im = document.querySelector('.recent-ai-card[data-id="${JOB_ID}"] img');
    return { src: im?.getAttribute('src') || '', loaded: !!(im && im.complete && im.naturalWidth > 0) };
  })()`);
  ok('最近生成卡片使用缩略图（URL 含 w=360）且图片可加载',
    recentUi.src.includes(`/api/ai/renders/${RENDER_KEY}`) && recentUi.src.includes('w=360') && recentUi.loaded,
    JSON.stringify(recentUi));
  await c.screenshot(path.join(OUT, '02-recent-thumb.png'));
  await ev(`document.querySelector('.recent-ai-card[data-id="${JOB_ID}"]').click()`);
  await c.waitFor('!!document.querySelector(".tryon-result img")', { timeout: 15000 });
  const jobDetailUi = await ev(`({
    src: document.querySelector('.tryon-result img')?.getAttribute('src') || '',
    screen: document.querySelector('.screen')?.getAttribute('aria-label') || '',
  })`);
  ok('AI 任务详情大图保持原图（URL 不含 w=360）',
    jobDetailUi.screen === 'AI 上身' && jobDetailUi.src.includes(`/api/ai/renders/${RENDER_KEY}`) && !jobDetailUi.src.includes('w=360'),
    JSON.stringify(jobDetailUi));

  ok('全流程无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
} catch (err) {
  console.error('P1 V013 FAILED', err.message);
  try { console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => ''))?.slice(0, 1600)); } catch {}
  console.log('errors:', c?.errors || []);
  console.log('logs:', (c?.logs || []).slice(-20));
  if (c) await c.screenshot(path.join(OUT, 'failure.png')).catch(() => {});
  console.log('shots:', OUT);
  process.exitCode = 1;
} finally {
  const failed = results.filter((x) => !x).length;
  console.log(`\nP1 V013 RESULT ${results.length - failed}/${results.length}`);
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
