// v0.5 无 AI 浏览器流程：批量添加 1–9 张、可选身材档案、周穿搭日历。
// 自己起一个无 AI 的临时 server + 临时 SQLite + 临时 Chrome；不消耗 AI 额度，也不碰 data/。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-p1-ui-'));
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
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: DB_FILE };
// 明确保证这个测试走「没有配置 AI」的分支，不继承外部百炼凭据。
for (const key of Object.keys(env)) if (key.startsWith('YISHEN_AI_')) delete env[key];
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
  throw new Error('P1 test server did not start');
}

// 测试图片用仓库里已有的 WebP 复制成 10 份商品图；无 AI 路径只校验流程，不评价图片内容。
const imgs = [
  'assets/models/xiaohe.webp', 'assets/models/alan.webp', 'assets/models/nannan.webp',
  'assets/mannequin-tee-trousers.webp', 'assets/mannequin-tee.webp', 'assets/mannequin-base.webp',
];
for (let i = 0; i < 10; i++) fs.copyFileSync(path.join(ROOT, imgs[i % imgs.length]), path.join(FILES, `item-${i}.webp`));

const results = [];
const ok = (name, cond, detail = '') => {
  results.push({ name, pass: !!cond });
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};
let ev;
let click;
const getState = () => ev('fetch("/api/state").then(r => r.json())');
async function setFiles(selector, files) {
  const { root } = await c.send('DOM.getDocument', { depth: 1 });
  const { nodeId } = await c.send('DOM.querySelector', { nodeId: root.nodeId, selector });
  if (!nodeId) throw new Error('missing file input ' + selector);
  await c.send('DOM.setFileInputFiles', { nodeId, files });
}

try {
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  ev = c.evaluate;
  click = (sel) => ev(`(() => { const el=document.querySelector(${JSON.stringify(sel)}); if(!el) throw new Error('missing '+${JSON.stringify(sel)}); el.click(); return true; })()`);
  await c.send('DOM.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  await ev(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='P1 NoAI'; document.querySelector('#authEmail').value='p1noai-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 10000 });
  await click('[data-action="load-sample"]');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26 || document.querySelectorAll(".stat").length === 3', { timeout: 15000 });
  ok('无 AI 环境、26 件示例就绪', (await getState()).items.length === 26);

  // ---------- 批量添加：无 AI 手动填类别和厚薄 ----------
  await ev('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 12000 });
  await click('[data-action="batch-add"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=批量添加单品]")');
  await setFiles('#batchPhotos', [`${FILES}/item-0.webp`, `${FILES}/item-1.webp`]);
  await c.waitFor('document.querySelectorAll(".batch-row").length === 2', { timeout: 10000 });
  ok('一次选 2 张，队列显示 2 张照片', (await ev('document.querySelectorAll(".batch-row").length')) === 2, await ev('document.querySelector(".screen-code").innerText'));
  ok('无 AI 时每张都有类别/厚薄选择', (await ev('document.querySelectorAll("[data-batch-field=category]").length')) === 2 && (await ev('document.querySelectorAll("[data-batch-field=warmth]").length')) === 2);
  const keys = await ev('[...document.querySelectorAll("[data-batch-field=category]")].map(e => e.dataset.key)');
  const cats = ['top', 'dress'];
  for (let i = 0; i < keys.length; i++) {
    await ev(`(() => { const el=document.querySelector('[data-batch-field="category"][data-key="${keys[i]}"]'); el.value=${JSON.stringify(cats[i])}; el.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`);
    await sleep(100);
    await ev(`(() => { const el=document.querySelector('[data-batch-field="warmth"][data-key="${keys[i]}"]'); el.value=${i === 0 ? '2' : '3'}; el.dispatchEvent(new Event('change', {bubbles:true})); return true; })()`);
    await sleep(100);
  }
  ok('两张都填好后可以加入', (await ev('document.querySelector("[data-action=batch-start]").disabled')) === false);
  await click('[data-action="batch-start"]');
  await c.waitFor('document.querySelectorAll(".batch-row.is-done").length === 2', { timeout: 15000 });
  let st = await getState();
  ok('无 AI 批量加入 2 件，且没有待识别废单品', st.items.length === 28 && st.items.slice(-2).every((it) => !it.aiPending && it.photo && it.category), JSON.stringify(st.items.slice(-2).map((it) => ({ name: it.name, category: it.category, warmth: it.warmth }))));
  ok('无 AI 批量仍自动起名', st.items.slice(-2).every((it) => it.name && it.name !== '识别中…'));
  const batchOwn = st.items.slice(-2).map((it) => ({ id: it.id, photo: it.photo, thumb: it.thumb || '' }));
  const thumbInfo = await ev(`(async () => {
    const out = [];
    for (const it of ${JSON.stringify(batchOwn)}) {
      const p = await fetch(it.photo).then(async r => ({ bytes: (await r.arrayBuffer()).byteLength }));
      const tb = it.thumb ? await fetch(it.thumb).then(r => r.blob()) : null;
      const bmp = tb ? await createImageBitmap(tb) : null;
      out.push({ id: it.id, photo: it.photo, thumb: it.thumb, photoBytes: p.bytes, thumbBytes: tb?.size || 0, thumbCt: tb?.type || '', tw: bmp?.width || 0, th: bmp?.height || 0 });
    }
    return out;
  })()`);
  ok('批量加入的实物会自动生成约 240px 的 WebP 缩略图', thumbInfo.length === 2 && thumbInfo.every((t) => /^\/api\/photos\/[a-f0-9]{64}$/.test(t.thumb) && t.thumb !== t.photo && t.thumbCt === 'image/webp' && Math.max(t.tw, t.th) <= 240 && t.thumbBytes > 0 && t.thumbBytes < t.photoBytes), JSON.stringify(thumbInfo.map((t) => ({ ...t, photo: t.photo.slice(0, 20), thumb: t.thumb.slice(0, 20) }))));

  await click('[data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });
  await c.waitFor('document.querySelectorAll(".item-card").length === 28', { timeout: 10000 });
  const closetSrcs = await ev('[...document.querySelectorAll(".item-card img")].map(i => i.getAttribute("src"))');
  ok('衣橱列表里的实物图片改用缩略图地址', thumbInfo.every((t) => closetSrcs.includes(t.thumb)) && thumbInfo.every((t) => !closetSrcs.includes(t.photo)), JSON.stringify({ total: closetSrcs.length, thumbs: thumbInfo.map((t) => t.thumb.slice(0, 20)) }));

  // 一次最多 9 张：10 张只读前 9 张，且还没点开始时不写入。
  await click('[data-action="batch-add"]');
  await c.waitFor('!!document.querySelector("#batchPhotos")');
  await setFiles('#batchPhotos', Array.from({ length: 10 }, (_, i) => `${FILES}/item-${i}.webp`));
  await c.waitFor('document.querySelectorAll(".batch-row").length === 9', { timeout: 12000 });
  const overToast = await ev('document.querySelector(".toast")?.innerText || ""');
  ok('一次选 10 张只保留前 9 张', (await ev('document.querySelectorAll(".batch-row").length')) === 9 && (await ev('document.querySelectorAll("#batchPhotos").length')) === 0, overToast);
  ok('未开始前没有写入额外单品', (await getState()).items.length === 28);
  await click('[data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")');

  // ---------- 身材档案 ----------
  await ev('location.hash = "#/me"');
  await c.waitFor('!!document.querySelector("[data-action=open-body-profile]")', { timeout: 10000 });
  await click('[data-action="open-body-profile"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=身材档案]")');
  await ev(`(() => { const el=document.querySelector('#bodyHeight'); el.value='170'; el.dispatchEvent(new Event('input', {bubbles:true})); return true; })()`);
  await click('[data-action="body-shape"][data-value="pear"]');
  await click('[data-action="body-fit"][data-value="tailored"]');
  await sleep(200);
  const preview = await ev('document.querySelector("#bodyModelHint").innerText');
  ok('身高 170 时预览推荐阿岚（档案匹配）', preview.includes('阿岚'), preview.replace(/\n/g, ' / '));
  await click('[data-action="save-body-profile"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 10000 });
  await sleep(300);
  st = await getState();
  const bp = st.meta.bodyProfile || {};
  ok('身材档案已保存到账号，且不收体重', bp.height === 170 && bp.shape === 'pear' && bp.fit === 'tailored' && !('weight' in bp), JSON.stringify(bp));
  const meCard = await ev('document.querySelector(".body-card").innerText');
  ok('「我的」显示档案摘要与更接近的参考', meCard.includes('170cm · 梨形 · 利落修身') && meCard.includes('阿岚'), meCard.replace(/\n/g, ' / '));

  // 刷新后档案还在
  await ev('location.reload()');
  await c.waitFor('!!document.querySelector(".body-card")', { timeout: 12000 });
  ok('刷新后身材档案仍在', (await ev('document.querySelector(".body-card").innerText')).includes('170cm · 梨形'));
  // 清除档案
  await click('[data-action="open-body-profile"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=身材档案]")');
  await click('[data-action="clear-body-profile"]');
  await c.waitFor('!!document.querySelector(".modal")', { timeout: 8000 });
  await click('[data-action="modal-confirm"]');
  await c.waitFor('!document.querySelector(".screen") && !document.querySelector(".modal")', { timeout: 10000 });
  await sleep(400);
  st = await getState();
  ok('清除档案后服务端不再保留身高/体型', !st.meta.bodyProfile || !st.meta.bodyProfile.height);
  ok('清除后「我的」回到可选说明', !(await ev('document.querySelector(".body-card").innerText')).includes('170cm'));

  // ---------- 穿搭日历 ----------
  await ev('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("[data-action=recommend]")', { timeout: 10000 });
  await click('[data-action="recommend"]');
  await c.waitFor('!!document.querySelector(".result-actions")', { timeout: 12000 });
  await click('[data-action="save-result"]');
  await c.waitFor('document.body.innerText.includes("已在图鉴")', { timeout: 10000 });
  await click('[data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });
  await ev('location.hash = "#/calendar"');
  await c.waitFor('document.querySelectorAll(".cal-day").length === 7', { timeout: 12000 });
  const days = await ev('[...document.querySelectorAll(".cal-day")].map(d => ({ date: d.dataset.calDate, today: d.classList.contains("is-today") }))');
  const today = days.find((d) => d.today)?.date;
  const future = days.find((d) => d.date > today);
  ok('日历显示周一到周日 7 天，今天高亮', days.length === 7 && !!today && today === await ev('(() => { const d=new Date(); const p=n=>String(n).padStart(2,"0"); return `${d.getFullYear()}-${p(d.getMonth()+1)}-${p(d.getDate())}`; })()'), `${days[0].date} .. ${days[6].date}, today=${today}`);
  ok('无 AI 时日历用单品封面，不显示 AI 封面按钮', (await ev('document.querySelectorAll(".cal-cover.is-render").length')) === 0 && (await ev('document.querySelectorAll("[data-action=cal-generate]").length')) === 0 && (await ev('document.querySelectorAll(".cal-shelf-card").length')) === 1);

  // 把一套图鉴排到未来的某一天
  await ev(`document.querySelector('.cal-day[data-cal-date="${future.date}"] [data-action="cal-open-pick"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=给这一天排一套]")', { timeout: 8000 });
  await c.waitFor('document.querySelectorAll(".cal-pick-row").length === 1', { timeout: 8000 });
  await click('.cal-pick-row');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });
  await c.waitFor(`!!document.querySelector('.cal-day[data-cal-date="${future.date}"] .cal-kind.is-plan')`, { timeout: 8000 });
  st = await getState();
  ok('图鉴套装排到未来日期，写进 calendarPlan 而不是穿着记录', (st.meta.calendarPlan || []).some((p) => p.date === future.date) && (st.meta.wearLog || []).length === 0 && !(st.outfits[0].wornDates || []).includes(future.date), JSON.stringify({ plan: st.meta.calendarPlan, worn: st.meta.wearLog?.length }));

  // 取消排期
  await ev(`document.querySelector('.cal-day[data-cal-date="${future.date}"] [data-action="cal-clear-day"]').click()`);
  await c.waitFor(`!document.querySelector('.cal-day[data-cal-date="${future.date}"] .cal-kind.is-plan')`, { timeout: 8000 });
  st = await getState();
  ok('取消后 calendarPlan 清掉这一天', !(st.meta.calendarPlan || []).some((p) => p.date === future.date));

  // 排今天，点「今天就穿」→ 才落成已穿
  await ev(`document.querySelector('.cal-day[data-cal-date="${today}"] [data-action="cal-open-pick"]').click()`);
  await c.waitFor('!!document.querySelector(".cal-pick-row")', { timeout: 8000 });
  await click('.cal-pick-row');
  await c.waitFor(`!!document.querySelector('.cal-day[data-cal-date="${today}"] .cal-kind.is-plan')`, { timeout: 8000 });
  ok('今天排期会出现「今天就穿」按钮', (await ev(`!!document.querySelector('.cal-day[data-cal-date="${today}"] [data-action="wear-outfit"]')`)));
  await ev(`document.querySelector('.cal-day[data-cal-date="${today}"] [data-action="wear-outfit"]').click()`);
  await c.waitFor('location.hash === "#/today" && !!document.querySelector(".worn-banner")', { timeout: 15000 });
  await sleep(400);
  st = await getState();
  ok('点「今天就穿」后写入 wearLog，并清掉当天排期', (st.meta.wearLog || []).some((w) => w.date === today) && !(st.meta.calendarPlan || []).some((p) => p.date === today), JSON.stringify({ wearLog: st.meta.wearLog, plan: st.meta.calendarPlan }));
  await ev('location.hash = "#/calendar"');
  await c.waitFor('!!document.querySelector(".calendar-card")', { timeout: 10000 });
  await c.waitFor(`!!document.querySelector('.cal-day[data-cal-date="${today}"] .cal-kind.is-worn')`, { timeout: 8000 });
  ok('回到日历，今天自动显示为已穿', true);

  // 桌面端拖拽：把图鉴横条拖到下一周的某一天
  const weekBefore = await ev('document.querySelector(".cal-week-title b").innerText');
  await click('[data-action="cal-next-week"]');
  await c.waitFor('document.querySelector(".cal-week-title b").innerText !== ' + JSON.stringify(weekBefore), { timeout: 8000 });
  const weekDays = await ev('[...document.querySelectorAll(".cal-day")].map(d => d.dataset.calDate)');
  const target = weekDays[2];
  const dragInfo = await ev(`(() => {
    const card = document.querySelector('.cal-shelf-card');
    const day = document.querySelector('.cal-day[data-cal-date="${target}"]');
    if (!card || !day) return { ok: false, why: 'missing' };
    const dt = new DataTransfer();
    const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: dt }));
    fire(card, 'dragstart'); fire(day, 'dragover'); fire(day, 'drop');
    return { ok: true, dt: dt.getData('application/x-yishen-outfit') };
  })()`);
  await sleep(600);
  let dragWorked = false;
  for (let i = 0; i < 20; i++) {
    if (await ev(`!!document.querySelector('.cal-day[data-cal-date="${target}"] .cal-kind.is-plan')`)) { dragWorked = true; break; }
    await sleep(250);
  }
  st = await getState();
  ok('图鉴套装可以拖到下一周日期', dragInfo.ok && dragWorked && (st.meta.calendarPlan || []).some((p) => p.date === target), JSON.stringify({ target, plan: st.meta.calendarPlan }));

  // 图鉴详情入口仍然正常
  await ev('location.hash = "#/looks"');
  await c.waitFor('!!document.querySelector(".look-card")', { timeout: 10000 });
  await click('.look-card');
  await c.waitFor('!!document.querySelector(".saved-outfit") || !!document.querySelector(".saved-render") || !!document.querySelector(".outfit-grid")', { timeout: 10000 });
  ok('图鉴详情入口仍可用', true);
  await click('[data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")');

  // 审计 P1：「换一套」不能丢掉文字要求，也不能重新出现被排除的裙子。
  await ev('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("#requirement")', { timeout: 10000 });
  await ev(`(() => { const t = document.querySelector('#requirement'); t.value = '12号；不要裙子'; t.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await click('[data-action="recommend"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 10000 });
  const now = await getState();
  const mustName = now.items.find((it) => Number(it.code) === 12)?.name || '';
  const dressNames = now.items.filter((it) => it.category === 'dress').map((it) => it.name);
  let rerollOk = true;
  let rerollDetail = '';
  for (let i = 0; i < 3; i++) {
    const r = await ev(`({ names: [...document.querySelectorAll('.look-name')].map(x => x.innerText.trim()), notes: [...document.querySelectorAll('.req-notes .note-chip')].map(x => x.innerText.trim()), pills: [...document.querySelectorAll('.result-tags .pill')].map(x => x.innerText.trim()) })`);
    const keeps = r.names.includes(mustName) && !r.names.some((n) => dressNames.includes(n)) && r.notes.some((n) => n.includes('No.12')) && r.notes.some((n) => n.includes('不要裙子'));
    if (!keeps) { rerollOk = false; rerollDetail = JSON.stringify({ i, ...r }); break; }
    if (i < 2) { await click('[data-action="reroll"]'); await sleep(250); }
  }
  ok('输入「12号；不要裙子」后换一套 3 次，要求与 No.12 都保留且不出现裙子', rerollOk, rerollDetail || `must=${mustName}`);

  // 审计 P3：「换一件」列表对不满足当前温标的单品标灰，并注明温度偏薄。
  await click('.look-item .swap-dot');
  await c.waitFor('!!document.querySelector(".swap-row")', { timeout: 8000 });
  const swapRows = await ev('[...document.querySelectorAll(".swap-row")].map(x => ({ thin: x.classList.contains("is-thin"), text: x.innerText.trim() }))');
  const thinRows = swapRows.filter((x) => x.thin);
  ok('换一件列表会标灰偏薄单品并注明温度', thinRows.length >= 1 && thinRows.every((x) => x.text.includes('℃ 偏薄')), JSON.stringify(thinRows));
  await click('[data-action="swap-back"]');
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 8000 });
  await click('[data-action="close-screen"]');
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });

  ok('无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
  const failed = results.filter((r) => !r.pass).length;
  console.log(`\nP1 UI RESULT ${results.length - failed}/${results.length}`);
  if (failed) process.exitCode = 1;
} catch (err) {
  console.error('P1 UI FAILED', err.message);
  console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => '') || '').slice(0, 1600));
  console.log('errors:', c?.errors || []);
  if (c) await c.screenshot(path.join(OUT, 'failure.png')).catch(() => {});
  console.log('shots:', OUT);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  CHILD.kill('SIGTERM');
  await sleep(200);
  try { CHILD.kill('SIGKILL'); } catch {}
  // 失败时保留临时目录便于排查，成功时清掉。
  if (!process.exitCode) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
  else console.log('kept tmp dir:', TMP);
}
