// 启动缓存与条件请求：断网/慢网时先用上次数据打开，恢复后重试同步。
// 自己起临时 server + 临时 Chrome；不碰真实数据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-boot-'));
async function freePort() { const s = net.createServer(); await new Promise((r) => s.listen(0, '127.0.0.1', r)); const p = s.address().port; await new Promise((r) => s.close(r)); return p; }
const PORT = await freePort();
let CHROME_PORT = await freePort();
while (CHROME_PORT === PORT) CHROME_PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const child = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite') }, stdio: ['ignore', 'pipe', 'pipe'] });
const results = [];
const ok = (name, cond, detail = '') => { results.push(!!cond); console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '')); };
let c;
try {
  for (let i = 0; i < 80; i++) { try { if ((await fetch(BASE + 'api/health')).ok) break; } catch {} await sleep(150); }
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  await c.send('DOM.enable');
  await c.send('Network.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")');
  await c.evaluate(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='Cache Test'; document.querySelector('#authEmail').value='cache-${Date.now()}@example.test'; document.querySelector('#authPassword').value='lead-pass-12345'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 15000 });
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="load-sample"]').click()`);
  await c.waitFor('document.querySelectorAll(".stat").length === 3', { timeout: 15000 });
  await c.evaluate('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 12000 });

  // 等服务工器接管并确认启动缓存已写入
  for (let i = 0; i < 40; i++) {
    const ready = await c.evaluate(`(async () => { const reg = await navigator.serviceWorker.getRegistration(); return { active: reg?.active?.state || '', controller: !!navigator.serviceWorker.controller }; })()`);
    if (ready.active === 'activated' && ready.controller) break;
    await sleep(250);
  }
  const cached = await c.evaluate(`(() => { try { const c = JSON.parse(localStorage.getItem('yishen.state.v1')); return c ? { items: c.state?.items?.length || 0, hasUser: !!c.user, version: c.version } : null; } catch { return null; } })()`);
  ok('启动缓存已写入本地（26 件示例 + 账号）', cached && cached.items === 26 && cached.hasUser, JSON.stringify(cached));

  // 服务端状态版本化：同一版本条件请求返回 304，不重复下载 700KB
  const cond = await c.evaluate(`(async () => {
    const first = await fetch('/api/state');
    const data = await first.json();
    const etag = first.headers.get('etag') || '';
    const second = await fetch('/api/state', { headers: { 'If-None-Match': etag } });
    return { first: first.status, etag, version: data.version, second: second.status, length: second.headers.get('content-length') || '' };
  })()`);
  ok('/api/state 返回 ETag 与版本号', cond.first === 200 && !!cond.etag && Number(cond.version) > 0, JSON.stringify(cond));
  ok('If-None-Match 命中时返回 304（无响应体）', cond.second === 304 && (cond.length === '' || cond.length === '0'), JSON.stringify(cond));

  // 断网后重新打开：应用外壳和数据都应立即来自本地缓存
  await c.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  const t0 = Date.now();
  await c.send('Page.reload', { ignoreCache: false });
  await c.waitFor('!!document.querySelector(".tabbar") && document.querySelectorAll(".item-card").length === 26', { timeout: 10000 });
  const openMs = Date.now() - t0;
  await c.waitFor('!!document.querySelector(".net-banner")', { timeout: 15000 });
  const offline = await c.evaluate(`({ cards: document.querySelectorAll('.item-card').length, banner: document.querySelector('.net-banner')?.innerText || '', body: document.body.innerText.slice(0, 40) })`);
  ok('断网重新打开仍在 10 秒内显示上次的衣橱', openMs < 10000, `open=${openMs}ms cards=${offline.cards}`);
  ok('断网启动显示 26 件缓存单品', offline.cards === 26);
  ok('同步失败时明确提示并给出重试按钮', /上次同步/.test(offline.banner) && !!offline.banner && (await c.evaluate('!!document.querySelector(".net-retry")')), offline.banner);

  // 网络恢复后点重试：同步成功、提示消失
  await c.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
  await c.evaluate(`document.querySelector('.net-retry').click()`);
  await c.waitFor('!document.querySelector(".net-banner")', { timeout: 20000 });
  const online = await c.evaluate(`({ cards: document.querySelectorAll('.item-card').length, cached: (() => { try { const c = JSON.parse(localStorage.getItem('yishen.state.v1')); return c ? { items: c.state?.items?.length || 0, version: c.version } : null; } catch { return null; } })() })`);
  ok('恢复网络后重试成功，数据仍为 26 件', online.cards === 26, JSON.stringify(online));
  ok('同步成功后缓存版本更新', online.cached && online.cached.items === 26 && String(online.cached.version) !== '', JSON.stringify(online.cached));
  ok('无 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));

  const failed = results.filter((x) => !x).length;
  console.log(`\nBOOT CACHE RESULT ${results.length - failed}/${results.length}`);
  if (failed) process.exitCode = 1;
} catch (err) {
  console.error('BOOT CACHE FAILED', err.message);
  console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => '') || '').slice(0, 500));
  console.log('errors:', c?.errors || []);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  child.kill('SIGTERM'); await sleep(200);
  try { child.kill('SIGKILL'); } catch {}
  if (!process.exitCode) { try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {} } else console.log('kept tmp dir:', TMP);
}
