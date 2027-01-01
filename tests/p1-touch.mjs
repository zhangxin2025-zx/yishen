// v0.13 + v0.14：320px 小屏热区回归——衣橱「批量 / 添加」、分类 chip、FAB 留白、
// 今天页「@ 选单品」、试衣间分类 tabs / 重置整套都必须 >= 44px。
// 自己起临时 server + 临时 DB + 临时 Chrome；不调 AI，不碰真实数据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-touch-'));
const OUT = path.join(TMP, 'shots');
fs.mkdirSync(OUT, { recursive: true });
async function freePort() { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }
const PORT = await freePort();
let CHROME_PORT = await freePort();
while (CHROME_PORT === PORT) CHROME_PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const env = { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite'), YISHEN_REG_LIMIT_PER_HOUR: '0' };
for (const key of Object.keys(env)) if (key.startsWith('YISHEN_AI_')) delete env[key];
const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let out = '';
child.stdout.on('data', (d) => { out += d; });
child.stderr.on('data', (d) => { out += d; });
const results = [];
const ok = (name, cond, detail = '') => { results.push(!!cond); console.log(`${cond ? 'PASS' : 'FAIL'} ${name}${detail ? ' — ' + detail : ''}`); };
let c;
try {
  let ready = false;
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {} await sleep(150); }
  if (!ready) throw new Error('server not ready: ' + out);
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 320, height: 720 });
  const ev = c.evaluate;
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  await ev(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='Touch 320'; document.querySelector('#authEmail').value='touch-${Date.now()}@example.test'; document.querySelector('#authPassword').value='touch-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  // 直接载入示例，避免 320px 空状态入口干扰测量。
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 10000 });
  await ev(`document.querySelector('[data-action="load-sample"]').click()`);
  await c.waitFor('document.querySelectorAll(".item-card").length === 26 || document.querySelectorAll(".stat").length >= 2', { timeout: 15000 });

  await ev('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 12000 });
  const closet = await ev(`(() => {
    const r = (sel) => { const el = document.querySelector(sel); if (!el) return null; const b = el.getBoundingClientRect(); return { h: Math.round(b.height * 10) / 10, w: Math.round(b.width * 10) / 10 }; };
    const rs = (sel) => [...document.querySelectorAll(sel)].map((el) => { const b = el.getBoundingClientRect(); return { h: Math.round(b.height * 10) / 10, w: Math.round(b.width * 10) / 10 }; });
    return { batch: r('.page-head-actions [data-action="batch-add"]'), add: r('.page-head-actions [data-action="add-item"]'), chips: rs('.cat-chips .chip'), overflow: document.documentElement.scrollWidth - window.innerWidth };
  })()`);
  ok('320px「批量」热区 >= 44px', closet.batch && closet.batch.h >= 44, JSON.stringify(closet.batch));
  ok('320px「添加」热区 >= 44px', closet.add && closet.add.h >= 44, JSON.stringify(closet.add));
  ok('320px 衣橱分类 chip 热区 >= 44px', closet.chips.length >= 7 && closet.chips.every((x) => x.h >= 44), JSON.stringify(closet.chips));
  ok('320px 衣橱页无横向溢出', closet.overflow <= 1, 'overflow=' + closet.overflow);
  // FAB 不能压住最后一件的元信息：滚到底后最后一张卡应停在 FAB 上方，且 main 底部有 >=150px 留白。
  await ev('window.scrollTo(0, document.documentElement.scrollHeight)');
  await sleep(280);
  const fab = await ev(`(() => {
    const cards = [...document.querySelectorAll('.item-card')];
    const last = cards[cards.length - 1];
    const meta = last.querySelector('.item-meta');
    const fr = document.querySelector('.fab').getBoundingClientRect();
    const mr = meta.getBoundingClientRect();
    const lr = last.getBoundingClientRect();
    const main = document.querySelector('main.page');
    return { hasFabClass: main.classList.contains('has-fab'), paddingBottom: parseFloat(getComputedStyle(main).paddingBottom), cards: cards.length, lastBottom: Math.round(lr.bottom * 10) / 10, metaBottom: Math.round(mr.bottom * 10) / 10, fabTop: Math.round(fr.top * 10) / 10 };
  })()`);
  ok('320px 衣橱 main 底部 FAB 留白 >= 150px', fab.paddingBottom >= 150, JSON.stringify({ hasFabClass: fab.hasFabClass, paddingBottom: fab.paddingBottom }));
  ok('320px 衣橱滚到底最后一件及元信息不被 FAB 覆盖', fab.cards === 26 && fab.metaBottom <= fab.fabTop - 4 && fab.lastBottom <= fab.fabTop - 4, JSON.stringify(fab));
  await ev('window.scrollTo(0, 0)');
  await c.send('Page.captureScreenshot', { format: 'png' }).then((r) => fs.writeFileSync(path.join(OUT, 'closet-320.png'), Buffer.from(r.data, 'base64'))).catch(() => {});

  await ev('location.hash = "#/today"');
  await c.waitFor('!!document.querySelector("[data-action=req-mention-open]")', { timeout: 10000 });
  const today = await ev(`(() => {
    const el = document.querySelector('[data-action="req-mention-open"]'); const b = el.getBoundingClientRect();
    return { h: Math.round(b.height * 10) / 10, w: Math.round(b.width * 10) / 10, overflow: document.documentElement.scrollWidth - window.innerWidth };
  })()`);
  ok('320px「@ 选单品」热区 >= 44px', today.h >= 44, JSON.stringify(today));
  ok('320px 今天页无横向溢出', today.overflow <= 1, 'overflow=' + today.overflow);
  await c.send('Page.captureScreenshot', { format: 'png' }).then((r) => fs.writeFileSync(path.join(OUT, 'today-320.png'), Buffer.from(r.data, 'base64'))).catch(() => {});

  // v0.14：试衣间的六个分类 tab 与「重置整套」也是主要触控点（320px 下 tab 同时保证 >= 44px 宽）。
  await ev('location.hash = "#/avatar"');
  await c.waitFor('!!document.querySelector(".avatar-tabs")', { timeout: 12000 });
  const avatar = await ev(`(() => {
    const rs = (sel) => [...document.querySelectorAll(sel)].map((el) => { const b = el.getBoundingClientRect(); return { h: Math.round(b.height * 10) / 10, w: Math.round(b.width * 10) / 10, text: (el.innerText || '').trim().slice(0, 8) }; });
    return { tabs: rs('.avatar-tab'), reset: rs('.avatar-reset-all'), overflow: document.documentElement.scrollWidth - window.innerWidth };
  })()`);
  ok('320px 试衣分类 tabs 热区 >= 44x44', avatar.tabs.length === 6 && avatar.tabs.every((x) => x.h >= 44 && x.w >= 44), JSON.stringify(avatar.tabs));
  ok('320px「重置整套」热区 >= 44x44', avatar.reset.length === 1 && avatar.reset[0].h >= 44 && avatar.reset[0].w >= 44, JSON.stringify(avatar.reset));
  ok('320px 试衣页无横向溢出', avatar.overflow <= 1, 'overflow=' + avatar.overflow);
  await c.send('Page.captureScreenshot', { format: 'png' }).then((r) => fs.writeFileSync(path.join(OUT, 'avatar-320.png'), Buffer.from(r.data, 'base64'))).catch(() => {});

  ok('无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors));
  console.log(`TOUCH RESULT ${results.filter(Boolean).length}/${results.length}`);
  console.log('shots:', OUT);
  const bad = results.filter((x) => !x).length;
  if (bad) process.exitCode = 1;
} catch (err) {
  console.error(err?.stack || err);
  process.exitCode = 1;
} finally {
  try { await c?.close(); } catch {}
  try { child.kill('SIGTERM'); } catch {}
  await sleep(150);
  try { child.kill('SIGKILL'); } catch {}
  if (!process.exitCode) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} }
}
