// E4：页面 meta、SW 缓存名、/api/health 共用构建号；静态文件由服务端注入，不留占位符。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const BUILD_INFO = JSON.parse(fs.readFileSync(path.join(ROOT, 'build.json'), 'utf8'));
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return port;
}
function cleanEnv(extra = {}) {
  return {
    ...process.env,
    YISHEN_AI_BASE_URL: '', YISHEN_AI_KEY: '', YISHEN_AI_VISION_MODEL: '', YISHEN_AI_IMAGE_MODEL: '',
    YISHEN_AI_DAILY_LIMIT: '', YISHEN_AI_USER_DAILY_LIMIT: '', YISHEN_AI_NEW_USER_DAILY_LIMIT: '',
    YISHEN_REG_LIMIT_PER_HOUR: '0', YISHEN_ADMIN_EMAIL: '',
    YISHEN_REMBG_PYTHON: '/nonexistent/yishen-test-rembg-python',
    YISHEN_THUMB_PYTHON: '/nonexistent/yishen-test-thumb-python',
    ...extra,
  };
}
async function start(env = {}) {
  const port = await freePort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-build-test-'));
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: cleanEnv({ PORT: String(port), HOST: '127.0.0.1', YISHEN_DB: path.join(tmp, 'test.sqlite'), ...env }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(base + '/api/health')).ok) { ready = true; break; } } catch {}
    await sleep(150);
  }
  const close = async () => {
    try { child.kill('SIGTERM'); } catch {}
    await sleep(150);
    try { child.kill('SIGKILL'); } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  };
  if (!ready) { await close(); throw new Error('server not ready: ' + out.slice(-600)); }
  return { base, close };
}

test('构建号来自 build.json，且 package.json 版本与之一致', () => {
  assert.equal(BUILD_INFO.version, `v${PKG.version}`, 'build.json 的 version 应与 package.json 一致');
  assert.match(BUILD_INFO.build, /^[A-Za-z0-9._-]+$/, 'build 应是安全构建号');
  assert.ok(!BUILD_INFO.build.includes('__'), 'build 不能含未替换的占位符');
});

test('页面 meta、SW CACHE 与 /api/health 共用同一个构建号', async () => {
  const s = await start();
  try {
    const health = await (await fetch(s.base + '/api/health')).json();
    assert.equal(health.build, BUILD_INFO.build);
    assert.equal('version' in health, false, 'health 不暴露页面版本号');

    const html = await (await fetch(s.base + '/')).text();
    assert.match(html, new RegExp(`<meta name="app-version" content="${BUILD_INFO.version.replaceAll('.', '\\.')}">`));
    assert.match(html, new RegExp(`<meta name="build" content="${BUILD_INFO.build.replaceAll('.', '\\.')}">`));
    assert.ok(!html.includes('__YISHEN_'), 'index.html 不应残留构建占位符');

    const sw = await (await fetch(s.base + '/sw.js')).text();
    assert.ok(sw.includes(`const CACHE = 'yishen-${BUILD_INFO.build}';`), 'SW CACHE 应带上构建号');
    assert.ok(!sw.includes('__YISHEN_BUILD__'), 'sw.js 不应残留构建占位符');
    assert.ok(sw.includes("./assets/mannequin-base-trousers.webp"), 'SW 应缓存新增的 D2 底图');
  } finally {
    await s.close();
  }
});

test('可用 YISHEN_BUILD 覆盖构建号，模拟发版后页面与服务端构建不同', async () => {
  const override = 'v0.12.0-release-test-20261230';
  const s = await start({ YISHEN_BUILD: override });
  try {
    const health = await (await fetch(s.base + '/api/health')).json();
    assert.equal(health.build, override);
    const html = await (await fetch(s.base + '/')).text();
    assert.ok(html.includes(`<meta name="build" content="${override}">`));
    const sw = await (await fetch(s.base + '/sw.js')).text();
    assert.ok(sw.includes(`const CACHE = 'yishen-${override}';`));
  } finally {
    await s.close();
  }
});
