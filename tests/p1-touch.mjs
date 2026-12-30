// v0.13：320px 小屏热区回归——衣橱「批量 / 添加」与今天页「@ 选单品」都必须 >= 44px。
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
    return { batch: r('.page-head-actions [data-action="batch-add"]'), add: r('.page-head-actions [data-action="add-item"]'), overflow: document.documentElement.scrollWidth - window.innerWidth };
  })()`);
  ok('320px「批量」热区 >= 44px', closet.batch && closet.batch.h >= 44, JSON.stringify(closet.batch));
  ok('320px「添加」热区 >= 44px', closet.add && closet.add.h >= 44, JSON.stringify(closet.add));
  ok('320px 衣橱页无横向溢出', closet.overflow <= 1, 'overflow=' + closet.overflow);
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
