// 第二轮审计修复的浏览器回归：站内确认弹层、删除账号密码框、示例一键移除、
// 图鉴独立链接（刷新保持）、管理员不再由首个注册用户自动获得、体感温度默认值。
// 自己起临时 server + 临时 SQLite + Chrome，不碰生产数据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-audit-next-'));
const OUT = path.join(TMP, 'shots');
fs.mkdirSync(OUT, { recursive: true });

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
const EMAIL = `audit-next-${Date.now()}@example.test`;
const PASS = 'Audit-next-pass-2026';
const TODAY = (() => { const d = new Date(); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })();
const FUTURE = (() => { const d = new Date(); d.setDate(d.getDate() + 3); const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`; })();

const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: {
    ...process.env,
    PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite'),
    YISHEN_AI_BASE_URL: '', YISHEN_AI_KEY: '', YISHEN_AI_VISION_MODEL: '', YISHEN_AI_IMAGE_MODEL: '',
    YISHEN_AI_DAILY_LIMIT: '', YISHEN_AI_USER_DAILY_LIMIT: '', YISHEN_AI_NEW_USER_DAILY_LIMIT: '',
    YISHEN_REG_LIMIT_PER_HOUR: '0', YISHEN_ADMIN_EMAIL: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverOut = '';
child.stdout.on('data', (d) => { serverOut += d; });
child.stderr.on('data', (d) => { serverOut += d; });

const results = [];
const ok = (name, cond, detail = '') => { results.push(!!cond); console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); };
let c;
let ev;
let click;
try {
  let ready = false;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {} await sleep(150); }
  if (!ready) throw new Error('server did not start: ' + serverOut.slice(-300));
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  ev = c.evaluate;
  click = (sel) => ev(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) throw new Error('missing ' + ${JSON.stringify(sel)}); el.click(); return true; })()`);
  await c.send('DOM.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")', { timeout: 30000 });

  await click('[data-action="auth-mode"][data-mode="register"]');
  await c.waitFor('!!document.querySelector("#authName")', { timeout: 8000 });
  ok('注册页不再承诺「第一个注册的账号会成为管理员」', !(await ev('document.body.innerText')).includes('第一个注册'), '');
  await ev(`(() => { document.querySelector('#authName').value='审计二轮'; document.querySelector('#authEmail').value=${JSON.stringify(EMAIL)}; document.querySelector('#authPassword').value=${JSON.stringify(PASS)}; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 20000 });
  const me = await ev('fetch("/api/auth/me").then(r => r.json())');
  ok('没有 YISHEN_ADMIN_EMAIL 时，首个注册账号是普通用户', me.user?.role === 'user', JSON.stringify({ role: me.user?.role }));
  const csrf = me.csrfToken;
  const api = (p, method = 'GET', body) => ev(`fetch(${JSON.stringify(p)}, { method: ${JSON.stringify(method)}, headers: { 'Content-Type': 'application/json', 'X-CSRF-Token': ${JSON.stringify(csrf)} }, body: ${body === undefined ? 'undefined' : JSON.stringify(JSON.stringify(body))} }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }))`);
  const getState = () => ev('fetch("/api/state").then(r => r.json())');

  await click('[data-action="load-sample"]');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26 || document.querySelectorAll(".stat").length === 3', { timeout: 20000 });
  ok('示例衣橱载入完成', (await getState()).items.length === 26, '');

  // P9：有单品后首页才有温度滑杆；体感比实际低时默认使用体感（上海实际 9℃、体感 6℃）。
  const metaSave = await api('/api/meta', 'PATCH', { key: 'weather', value: { city: '上海', temp: 9, apparent: 6, code: 3, fetchedAt: Date.now() } });
  if (metaSave.status !== 200) throw new Error('weather meta failed ' + JSON.stringify(metaSave));
  await c.send('Page.reload', { ignoreCache: false });
  await c.waitFor('!!document.querySelector("#tempNum")', { timeout: 20000 });
  const weatherUi = await ev('({ temp: document.querySelector("#tempNum")?.innerText.trim(), chip: document.querySelector(".weather-chip")?.innerText.trim() || "" })');
  ok('有体感温度时默认按体感（6℃）载入，并同时说明实际气温', weatherUi.temp === '6' && weatherUi.chip.includes('体感 6℃') && weatherUi.chip.includes('实际 9℃'), JSON.stringify(weatherUi));

  // 添加一件自己的实物，后面验证移除示例时它会被保留。
  await ev('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 12000 });
  await click('[data-action="add-item"]');
  await c.waitFor('!!document.querySelector("#itemName")', { timeout: 10000 });
  await ev(`(() => { const inp = document.querySelector('#itemName'); inp.value = '审计用黑色毛衣'; inp.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-action="pick-category"][data-value="top"]').click(); document.querySelector('[data-action="pick-color"][data-value="黑色"]').click(); document.querySelector('[data-action="pick-warmth"][data-value="4"]').click(); return true; })()`);
  await click('[data-action="save-edit"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 15000 });
  await c.waitFor('(async () => { const s = await fetch("/api/state").then(r => r.json()); return s.items.length === 27 && s.items.some(i => i.name === "审计用黑色毛衣" && !i.isSample); })()', { timeout: 15000 });
  const st27 = await getState();
  const real = st27.items.find((it) => it.name === '审计用黑色毛衣');
  const sampleTop = st27.items.find((it) => it.isSample && it.category === 'top');
  const sampleBottom = st27.items.find((it) => it.isSample && it.category === 'bottom');
  ok('自建实物带稳定编号，示例带 isSample 标记', !!real && Number(real.code) > 0 && !!sampleTop?.isSample && !!sampleBottom?.isSample, JSON.stringify({ code: real?.code, samples: st27.items.filter((i) => i.isSample).length }));

  // 用示例+实物造一套图鉴，并写入今天穿着与未来排期，验证删除示例的级联清理和独立链接。
  const outfit = { id: 'audit-next-outfit-1', itemIds: [sampleTop.id, sampleBottom.id, real.id], temp: 20, scene: '日常', createdAt: Date.now() };
  const saved = await api('/api/outfits', 'POST', { outfit });
  if (saved.status !== 201) throw new Error('outfit save failed ' + JSON.stringify(saved));
  const wore = await api(`/api/outfits/${outfit.id}/wear`, 'POST', { date: TODAY });
  if (wore.status !== 200) throw new Error('wear failed ' + JSON.stringify(wore));
  const planned = await api('/api/calendar', 'POST', { date: FUTURE, outfitId: outfit.id });
  if (planned.status !== 200) throw new Error('calendar failed ' + JSON.stringify(planned));
  await c.send('Page.reload', { ignoreCache: false });
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 20000 });

  await ev(`location.hash = '#/looks/${outfit.id}'`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"图鉴里的这套搭配\\"]")', { timeout: 12000 });
  const deep1 = await ev('({ hash: location.hash, title: document.querySelector(".screen-title")?.innerText.trim() })');
  ok('图鉴详情使用 #/looks/<id> 独立地址', deep1.hash === `#/looks/${outfit.id}` && deep1.title === '图鉴里的一套', JSON.stringify(deep1));
  await c.send('Page.reload', { ignoreCache: false });
  await c.waitFor('!!document.querySelector(".screen[aria-label=\\"图鉴里的这套搭配\\"]")', { timeout: 20000 });
  const deep2 = await ev('({ hash: location.hash, title: document.querySelector(".screen-title")?.innerText.trim() })');
  ok('刷新后仍停留在同一套图鉴详情', deep2.hash === `#/looks/${outfit.id}` && deep2.title === '图鉴里的一套', JSON.stringify(deep2));
  await click('[data-action="close-screen"]');
  await c.waitFor('location.hash === "#/looks" && !document.querySelector(".screen")', { timeout: 10000 });
  ok('关闭详情后地址收回 #/looks，刷新不会弹回详情', true);

  // 示例一键移除：先取消一次，再确认；引用示例的图鉴/穿着/排期应一起清理。
  await ev('location.hash = "#/closet"');
  await c.waitFor('!!document.querySelector(".sample-banner")', { timeout: 12000 });
  const banner = await ev('document.querySelector(".sample-banner").innerText.trim()');
  ok('衣橱有示例时显示提示条与移除入口', banner.includes('26') && banner.includes('移除全部示例'), banner.replace(/\n+/g, ' | '));
  await click('[data-action="remove-samples"]');
  await c.waitFor('!!document.querySelector(".modal")', { timeout: 8000 });
  const modal1 = await ev('({ title: document.querySelector(".modal h3")?.innerText.trim(), body: document.querySelector(".modal-body")?.innerText.trim(), confirm: document.querySelector("[data-action=modal-confirm]")?.innerText.trim(), danger: document.querySelector("[data-action=modal-confirm]")?.classList.contains("btn-danger") })');
  ok('移除示例先弹站内确认，说明只删示例', modal1.title.includes('移除 26 件示例') && modal1.body.includes('你自己添加的实物会保留') && modal1.confirm === '移除全部示例' && modal1.danger, JSON.stringify(modal1));
  await ev('document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }))');
  await c.waitFor('!document.querySelector(".modal")', { timeout: 8000 });
  ok('按 Esc 可以关闭确认弹层，示例仍在', (await getState()).items.filter((i) => i.isSample).length === 26, '');
  await click('[data-action="remove-samples"]');
  await c.waitFor('!!document.querySelector(".modal")', { timeout: 8000 });
  await click('[data-action="modal-cancel"]');
  await c.waitFor('!document.querySelector(".modal")', { timeout: 8000 });
  ok('取消后示例仍在', (await getState()).items.filter((i) => i.isSample).length === 26, '');

  await click('[data-action="remove-samples"]');
  await c.waitFor('!!document.querySelector(".modal")', { timeout: 8000 });
  await click('[data-action="modal-confirm"]');
  await c.waitFor('!document.querySelector(".modal")', { timeout: 15000 });
  await c.waitFor('(async () => { const s = await fetch("/api/state").then(r => r.json()); return s.items.length === 1; })()', { timeout: 15000 });
  const after = await getState();
  ok('一键移除全部示例，只保留自己的实物', after.items.length === 1 && after.items[0].id === real.id && !after.items[0].isSample, JSON.stringify(after.items.map((i) => ({ name: i.name, sample: !!i.isSample }))));
  ok('引用示例的图鉴、今天穿着和未来排期一并清理', after.outfits.length === 0 && (after.meta.wearLog || []).length === 0 && (after.meta.calendarPlan || []).length === 0, JSON.stringify({ outfits: after.outfits.length, wearLog: after.meta.wearLog?.length, plan: after.meta.calendarPlan?.length }));
  ok('移除后提示条消失，衣橱只剩 1 件', (await ev('!document.querySelector(".sample-banner") && document.querySelectorAll(".item-card").length === 1')));

  // S4/D4：删除账号用站内弹层 + 密码框，不再用原生 prompt；错误可重试。
  await ev('location.hash = "#/settings"');
  await c.waitFor('!!document.querySelector("[data-action=delete-account]")', { timeout: 12000 });
  await click('[data-action="delete-account"]');
  await c.waitFor('!!document.querySelector(".modal")', { timeout: 8000 });
  await sleep(200);
  const delUi = await ev('({ inputType: document.querySelector("#modalPassword")?.type, confirm: document.querySelector("[data-action=modal-confirm]")?.innerText.trim(), danger: document.querySelector("[data-action=modal-confirm]")?.classList.contains("btn-danger"), body: document.querySelector(".modal-body")?.innerText.trim(), focused: document.activeElement?.id })');
  ok('删除账号使用站内弹层和 password 输入框，写明不可恢复且自动聚焦密码框', delUi.inputType === 'password' && delUi.confirm === '删除账号' && delUi.danger && delUi.body.includes('不可恢复') && delUi.focused === 'modalPassword', JSON.stringify(delUi));
  await click('[data-action="modal-confirm"]');
  await c.waitFor('!!document.querySelector(".modal .form-error")', { timeout: 8000 });
  ok('空密码不能提交删除', (await ev('document.querySelector(".modal .form-error")?.innerText || ""')).includes('请输入当前密码'), '');
  await ev(`(() => { const i = document.querySelector('#modalPassword'); i.value = 'wrong-pass-123'; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-action="modal-confirm"]').click(); return true; })()`);
  await c.waitFor('(document.querySelector(".modal .form-error")?.innerText || "").includes("密码不对")', { timeout: 15000 });
  ok('密码错误时留在弹层内提示，不删除账号', (await getState()).items.length === 1, '');
  await ev(`(() => { const i = document.querySelector('#modalPassword'); i.value = ${JSON.stringify(PASS)}; i.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-action="modal-confirm"]').click(); return true; })()`);
  await c.waitFor('!!document.querySelector("#authForm")', { timeout: 20000 });
  const afterDelete = await ev('fetch("/api/auth/me").then(r => r.status)');
  ok('正确密码确认后账号被删除、会话立即失效', afterDelete === 401, `status=${afterDelete}`);
  await c.screenshot(path.join(OUT, 'final-auth.png')).catch(() => {});

  ok('无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
  const failed = results.filter((x) => !x).length;
  console.log(`\nAUDIT NEXT RESULT ${results.length - failed}/${results.length}`);
  if (failed) process.exitCode = 1;
} catch (err) {
  console.error('AUDIT NEXT FAILED', err.message);
  console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => '') || '').slice(0, 1000));
  console.log('errors:', c?.errors || []);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  child.kill('SIGTERM'); await sleep(200);
  try { child.kill('SIGKILL'); } catch {}
  if (!process.exitCode) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} } else console.log('kept tmp dir:', TMP);
}
