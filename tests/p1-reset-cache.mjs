// /reset：旧版 PWA 的 Service Worker 缓存切到新版时，清缓存但保留登录态。
// 自己起临时 server + 临时 Chrome；不碰真实数据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-reset-'));
async function freePort() { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }
const PORT = await freePort();
let CHROME_PORT = await freePort();
while (CHROME_PORT === PORT) CHROME_PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const BUILD_INFO = JSON.parse(fs.readFileSync(path.join(ROOT, 'build.json'), 'utf8'));
const CACHE_EXPECT = `yishen-${BUILD_INFO.build}`;
const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite') }, stdio: ['ignore', 'pipe', 'pipe'] });
const results = [];
const ok = (name, cond, detail = '') => { results.push(!!cond); console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); };
let c;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + 'api/health')).ok) break; } catch {} await sleep(150); }
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  await c.send('DOM.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  await c.evaluate(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='Reset Test'; document.querySelector('#authEmail').value='reset-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  const sw = await c.evaluate(`(async () => { await navigator.serviceWorker.ready; await new Promise(r => setTimeout(r, 1500)); return { active: !!(await navigator.serviceWorker.getRegistration())?.active, keys: await caches.keys() }; })()`);
  ok('重新打开应用时 Service Worker 已激活，当前缓存为新版', sw.active && sw.keys.includes(CACHE_EXPECT), JSON.stringify(sw));
  await c.evaluate(`(async () => { const cache = await caches.open('yishen-old-cache-test'); await cache.put('/old.js', new Response('old', { headers: { 'Content-Type': 'text/javascript' } })); return true; })()`);
  await c.evaluate(`location.href = '/reset'`);
  await c.waitFor('!!document.querySelector(".tabbar") && !document.querySelector("#authForm")', { timeout: 20000 });
  await sleep(1500);
  const after = await c.evaluate(`(async () => ({ title: document.title, loggedIn: !!document.querySelector('.tabbar') && !document.querySelector('#authForm'), keys: await caches.keys(), body: document.body.innerText.slice(0, 40) }))()`);
  ok('/reset 清掉旧缓存后自动回到应用', after.title === '一身 · 今天穿什么' && after.loggedIn, JSON.stringify(after));
  ok('旧缓存被删除，只留下新版缓存', !after.keys.includes('yishen-old-cache-test') && after.keys.every((k) => k === CACHE_EXPECT), JSON.stringify(after.keys));
  ok('清理缓存不会退出登录', after.loggedIn);
  ok('无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
  const failed = results.filter((x) => !x).length;
  console.log(`\nRESET CACHE RESULT ${results.length - failed}/${results.length}`);
  if (failed) process.exitCode = 1;
} catch (err) {
  console.error('RESET CACHE FAILED', err.message);
  console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => '') || '').slice(0, 500));
  console.log('errors:', c?.errors || []);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  child.kill('SIGTERM'); await sleep(200);
  try { child.kill('SIGKILL'); } catch {}
  if (!process.exitCode) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} } else console.log('kept tmp dir:', TMP);
}
