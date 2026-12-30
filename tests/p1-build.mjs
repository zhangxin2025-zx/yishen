// E4：页面 meta、SW 缓存和 /api/health 的构建号一致；服务端换构建后，页面提示「有新版本」，不自动打断用户。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-build-ui-'));
const BUILD_INFO = JSON.parse(fs.readFileSync(path.join(ROOT, 'build.json'), 'utf8'));
async function freePort() { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }
const PORT = await freePort();
let CHROME_PORT = await freePort();
while (CHROME_PORT === PORT) CHROME_PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const child = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  env: {
    ...process.env, PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite'),
    YISHEN_AI_BASE_URL: '', YISHEN_AI_KEY: '', YISHEN_REG_LIMIT_PER_HOUR: '0',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
const results = [];
const ok = (name, cond, detail = '') => { results.push(!!cond); console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); };
let c;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + 'api/health')).ok) break; } catch {} await sleep(150); }
  const health = await (await fetch(BASE + 'api/health')).json();
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  await c.send('DOM.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")', { timeout: 20000 });

  const meta0 = await c.evaluate(`({ version: document.querySelector('meta[name="app-version"]')?.content || '', build: document.querySelector('meta[name="build"]')?.content || '' })`);
  ok('页面 meta 使用当前构建号', meta0.version === BUILD_INFO.version && meta0.build === health.build && meta0.build === BUILD_INFO.build, JSON.stringify({ meta0, health }));

  await c.evaluate(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='Build Test'; document.querySelector('#authEmail').value='build-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 25000 });

  // 等 SW 接管；缓存名应和页面/health 使用同一个构建号。
  let swInfo = null;
  for (let i = 0; i < 60; i++) {
    swInfo = await c.evaluate(`(async () => { const reg = await navigator.serviceWorker.getRegistration(); return { active: reg?.active?.state || '', controller: !!navigator.serviceWorker.controller, keys: await caches.keys() }; })()`);
    if (swInfo.active === 'activated' && swInfo.controller) break;
    await sleep(250);
  }
  ok('SW 缓存名带上同一构建号', swInfo.controller && swInfo.keys.includes(`yishen-${health.build}`), JSON.stringify(swInfo));

  await c.evaluate('location.hash = "#/me"');
  await c.waitFor('!!document.querySelector(".about-title")', { timeout: 12000 });
  const about = await c.evaluate(`document.querySelector(".about-title")?.innerText.trim() || ""`);
  ok('关于页版本来自 build.json', about.includes(BUILD_INFO.version), about);

  // 模拟服务端已经换成新构建：不改页面，只让 /api/health 返回新 build，再触发前台可见事件。
  await c.evaluate(`(() => { const orig = window.fetch.bind(window); window.fetch = (input, init) => { const url = typeof input === 'string' ? input : input?.url || ''; if (String(url).includes('/api/health')) return Promise.resolve(new Response(JSON.stringify({ ok: true, time: Date.now(), build: 'next-20261230' }), { status: 200, headers: { 'Content-Type': 'application/json' } })); return orig(input, init); }; return true; })()`);
  await c.evaluate(`document.dispatchEvent(new Event('visibilitychange'))`);
  await c.waitFor('!!document.querySelector(".update-banner")', { timeout: 12000 });
  const banner = await c.evaluate(`({ text: document.querySelector(".update-banner")?.innerText.replace(/\\s+/g, ' ').trim() || '', button: document.querySelector('.update-banner [data-action="reload-app"]')?.innerText.trim() || '', stillHere: !!document.querySelector(".tabbar"), oldPage: location.hash })`);
  ok('服务端构建变化时页面提示有新版本，且不自动 reload', banner.text.includes('有新版本可用') && banner.button === '点击刷新' && banner.stillHere && banner.oldPage === '#/me', JSON.stringify(banner));

  // 仍在当前页面；点击刷新按钮后才真正 reload。
  await c.evaluate(`document.querySelector('.update-banner [data-action="reload-app"]').click()`);
  await c.waitFor('document.readyState === "complete"', { timeout: 12000 });
  await sleep(800);
  ok('点「点击刷新」会重新加载页面', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
} catch (err) {
  console.error('BUILD UI FAILED', err.message);
  try { console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => ''))?.slice(0, 1000)); } catch {}
  console.log('errors:', c?.errors || []);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  child.kill('SIGTERM'); await sleep(200);
  try { child.kill('SIGKILL'); } catch {}
  if (!process.exitCode) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} } else console.log('kept tmp dir:', TMP);
}
console.log(`BUILD UI RESULT ${results.filter(Boolean).length}/${results.length}`);
