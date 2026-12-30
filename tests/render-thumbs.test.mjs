// v0.13 AI 成图缩略图（360px WebP）：ai_renders.thumb 迁移、w 参数、懒生成回写、入库预生成与失败降级。
// 自己起随机端口临时 server + 临时 SQLite + 本地 mock AI / 本地 helper stub，不访问外网、不碰生产数据。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { VIRTUAL_MODELS } from '../js/virtual-models.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 1x1 PNG（约 70 字节）与更小的 1x1 WebP（46 字节）：用来验证缩略图确实比原图小。
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const TINY_PNG_URI = 'data:image/png;base64,' + TINY_PNG.toString('base64');
const WEBP_TINY = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v89WAAAAA==', 'base64');
const WEBP_TINY_URI = 'data:image/webp;base64,' + WEBP_TINY.toString('base64');
const MODEL_ID = VIRTUAL_MODELS[0].id;
const PASS = 'Alpha-pass-123';

function cleanEnv() {
  return {
    ...process.env,
    YISHEN_AI_BASE_URL: '',
    YISHEN_AI_KEY: '',
    YISHEN_AI_VISION_MODEL: '',
    YISHEN_AI_IMAGE_MODEL: '',
    YISHEN_AI_DAILY_LIMIT: '',
    YISHEN_AI_USER_DAILY_LIMIT: '',
    YISHEN_AI_NEW_USER_DAILY_LIMIT: '',
    YISHEN_REG_LIMIT_PER_HOUR: '0',
    YISHEN_ADMIN_EMAIL: '',
    YISHEN_REMBG_PYTHON: '/nonexistent/yishen-test-rembg-python',
    YISHEN_THUMB_PYTHON: '/nonexistent/yishen-test-thumb-python',
  };
}

async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return port;
}

const servers = [];
const tmpDirs = [];

async function startServer({ dbFile = '', tmpDir = '', env = {} } = {}) {
  const tmp = tmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'ys-render-thumb-'));
  tmpDirs.push(tmp);
  const db = dbFile || path.join(tmp, 'test.sqlite');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...cleanEnv(), PORT: String(port), HOST: '127.0.0.1', YISHEN_DB: db, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  let stopped = false;
  const close = async () => {
    if (stopped) return;
    stopped = true;
    try { child.kill('SIGTERM'); } catch {}
    await sleep(250);
    try { child.kill('SIGKILL'); } catch {}
  };
  const srv = { base, port, child, dbFile: db, tmp, close, output: () => out };
  servers.push(srv);
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) { ready = true; break; }
    } catch {}
    await sleep(120);
  }
  if (!ready) {
    await close();
    throw new Error('test server did not start:\n' + out);
  }
  return srv;
}

test.after(async () => {
  for (const srv of servers) await srv.close();
  for (const dir of tmpDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  }
});

class Client {
  constructor(base) {
    this.base = base;
    this.cookie = '';
    this.csrf = '';
    this.user = null;
  }
  async request(method, pathname, body) {
    const headers = {};
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.csrf && method !== 'GET' && method !== 'HEAD') headers['x-csrf-token'] = this.csrf;
    const res = await fetch(this.base + pathname, {
      method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const line of set) {
      if (line.startsWith('ys_session=')) {
        const v = line.split(';')[0].slice('ys_session='.length);
        this.cookie = v ? `ys_session=${v}` : '';
      }
    }
    let data = null;
    try { data = await res.json(); } catch {}
    if (data?.csrfToken) this.csrf = data.csrfToken;
    if (data?.user) this.user = data.user;
    return { status: res.status, data, headers: res.headers };
  }
  register(email, password = PASS, name = 'Tester') {
    return this.request('POST', '/api/auth/register', { email, password, name });
  }
  raw(pathname) {
    const headers = {};
    if (this.cookie) headers.cookie = this.cookie;
    return fetch(this.base + pathname, { headers });
  }
}

async function newUser(srv, email) {
  const c = new Client(srv.base);
  const r = await c.register(email, PASS, 'RenderThumb');
  assert.equal(r.status, 201, `${email} should register: ${JSON.stringify(r.data)}`);
  return c;
}

function withDb(dbFile, fn) {
  const db = new DatabaseSync(dbFile);
  try { return fn(db); } finally { db.close(); }
}

// 本地假 AI：images/generations 回 TINY_PNG，不访问外网。
function startMockAi() {
  const state = { calls: [] };
  const server = http.createServer(async (req, res) => {
    try {
      for await (const _chunk of req) { /* drain */ }
      state.calls.push({ url: req.url });
      res.writeHead(200, { 'content-type': 'application/json' });
      if (/images\/generations/.test(req.url || '')) {
        res.end(JSON.stringify({ data: [{ b64_json: TINY_PNG.toString('base64') }] }));
      } else {
        res.end(JSON.stringify({ choices: [{ message: { content: '{}' } }] }));
      }
    } catch {
      // 服务关闭时连接可能已断开。
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port }));
  });
}

async function stopMock(mock) {
  await new Promise((resolve) => {
    mock.server.close(() => resolve());
    mock.server.closeAllConnections?.();
  });
}

const aiEnv = (mock) => ({
  YISHEN_AI_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
  YISHEN_AI_KEY: 'test-key-not-real',
  YISHEN_AI_VISION_MODEL: 'mock-vision',
  YISHEN_AI_IMAGE_MODEL: 'mock-image',
  YISHEN_AI_DAILY_LIMIT: '50',
  YISHEN_AI_USER_DAILY_LIMIT: '20',
  YISHEN_AI_NEW_USER_DAILY_LIMIT: '20',
});

// helper stub：成功时输出固定 WebP；失败时非 0 退出。每次被调用都往计数文件追加一行。
function makeThumbStub(tmp, tag, mode) {
  const countFile = path.join(tmp, `${tag}.calls`);
  const script = path.join(tmp, `${tag}.sh`);
  const body = mode === 'ok'
    ? [
        '#!/bin/sh',
        'cat >/dev/null',
        'printf "%s\\n" call >> "$YS_THUMB_COUNT"',
        `printf '%s\\n' '${WEBP_TINY_URI}'`,
        '',
      ]
    : [
        '#!/bin/sh',
        'cat >/dev/null',
        'printf "%s\\n" call >> "$YS_THUMB_COUNT"',
        'exit 3',
        '',
      ];
  fs.writeFileSync(script, body.join('\n'), { mode: 0o755 });
  return {
    script,
    countFile,
    calls: () => (fs.existsSync(countFile) ? fs.readFileSync(countFile, 'utf8').trim().split('\n').filter(Boolean).length : 0),
  };
}

test('v0.13 成图缩略图：旧库补 thumb 列 + w=360 懒生成 WebP 回写 + 再次请求命中 + 无 w 返回原图', async (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-render-lazy-'));
  tmpDirs.push(tmp);
  const dbFile = path.join(tmp, 'legacy.sqlite');
  // 模拟旧库：ai_renders 没有 thumb 列。
  const legacy = new DatabaseSync(dbFile);
  legacy.exec(`CREATE TABLE ai_renders (
    user_id TEXT NOT NULL,
    cache_key TEXT NOT NULL,
    image TEXT NOT NULL,
    model_id TEXT NOT NULL DEFAULT '',
    item_ids TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, cache_key)
  )`);
  legacy.close();
  const stub = makeThumbStub(tmp, 'lazy-ok', 'ok');
  const srv = await startServer({
    dbFile, tmpDir: tmp,
    env: { YISHEN_THUMB_PYTHON: stub.script, YS_THUMB_COUNT: stub.countFile },
  });
  t.after(async () => { await srv.close(); });

  // 启动迁移：旧表补上 thumb 列。
  withDb(dbFile, (db) => {
    const cols = db.prepare('PRAGMA table_info(ai_renders)').all().map((c) => c.name);
    assert.ok(cols.includes('thumb'), '旧库启动后 ai_renders 应补上 thumb 列');
  });

  const A = await newUser(srv, 'render-lazy-a@example.test');
  const B = await newUser(srv, 'render-lazy-b@example.test');
  const key = 'a'.repeat(32);
  // 插入一条 v0.12 时代的旧成图：没有 thumb（列默认空）。
  withDb(dbFile, (db) => {
    db.prepare('INSERT INTO ai_renders (user_id, cache_key, image, model_id, item_ids, created_at) VALUES (?,?,?,?,?,?)')
      .run(A.user.id, key, TINY_PNG_URI, 'legacy-model', '[]', Date.now());
  });

  // 鉴权/归属保持：未登录 401，别人的成图 404。
  assert.equal((await fetch(`${srv.base}/api/ai/renders/${key}?w=360`)).status, 401, '未登录取缩略图应 401');
  const other = await B.raw(`/api/ai/renders/${key}?w=360`);
  assert.equal(other.status, 404, '取别人的成图缩略图应 404');
  assert.equal(stub.calls(), 0, '未授权请求不应触发缩略图生成');

  // 第一次 w=360：旧行无 thumb -> 懒生成 WebP 并回写。
  const r1 = await A.raw(`/api/ai/renders/${key}?w=360`);
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get('content-type'), 'image/webp');
  assert.equal(r1.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  const b1 = Buffer.from(await r1.arrayBuffer());
  assert.ok(b1.equals(WEBP_TINY), '应返回 helper 生成的 WebP 字节');
  assert.ok(b1.length < TINY_PNG.length, '缩略图字节数应小于原图');
  assert.equal(stub.calls(), 1, '旧行第一次 w=360 应调用一次 helper');
  withDb(dbFile, (db) => {
    const row = db.prepare('SELECT image, thumb FROM ai_renders WHERE user_id = ? AND cache_key = ?').get(A.user.id, key);
    assert.equal(row.image, TINY_PNG_URI, '懒生成不能改原图');
    assert.match(row.thumb, /^data:image\/webp;base64,/, '懒生成的 WebP 应回写 thumb 列');
  });

  // 第二次 w=360：直接命中 DB 里的 thumb，不再调用 helper。
  const r2 = await A.raw(`/api/ai/renders/${key}?w=360`);
  assert.equal(r2.status, 200);
  assert.equal(r2.headers.get('content-type'), 'image/webp');
  assert.equal(r2.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.ok(Buffer.from(await r2.arrayBuffer()).equals(WEBP_TINY));
  assert.equal(stub.calls(), 1, '已有 thumb 时再次请求不应再调用 helper');

  // w 在 1..512 都视为要缩略图（命中已有 thumb）。
  for (const w of [1, 180, 511, 512]) {
    const r = await A.raw(`/api/ai/renders/${key}?w=${w}`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get('content-type'), 'image/webp', `w=${w} 应返回缩略图`);
    assert.ok(Buffer.from(await r.arrayBuffer()).equals(WEBP_TINY));
  }
  assert.equal(stub.calls(), 1, '命中 thumb 的请求都不应调用 helper');

  // 无 w / w>512 / w=0 / 非数字 / 负数：仍返回原图，行为不变。
  for (const q of ['', '?w=513', '?w=9999', '?w=0', '?w=abc', '?w=-1']) {
    const r = await A.raw(`/api/ai/renders/${key}${q}`);
    assert.equal(r.status, 200, `${q || '无 w'} 应返回原图`);
    assert.equal(r.headers.get('content-type'), 'image/png', `${q || '无 w'} 应为原图 image/png`);
    assert.equal(r.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    const body = Buffer.from(await r.arrayBuffer());
    assert.ok(body.equals(TINY_PNG), `${q || '无 w'} 应返回原图字节`);
  }
  assert.equal(stub.calls(), 1, '无 w / w>512 不应触发缩略图生成');
});

test('v0.13 新成图入库即生成 360 WebP；helper 失败不阻断入库，w=360 回退原图', async (t) => {
  const mock = await startMockAi();
  t.after(() => stopMock(mock));

  const addItem = async (c, id) => {
    const r = await c.request('POST', '/api/items', {
      item: {
        id, name: '单品' + id, category: 'top', color: '白色', warmth: 2, occasions: ['日常'],
        note: '', photo: '', thumb: '', createdAt: Date.now(),
      },
    });
    assert.equal(r.status, 201, JSON.stringify(r.data));
  };
  const tryon = (c) => c.request('POST', '/api/ai/tryon', {
    modelId: MODEL_ID, itemIds: ['it1'], garments: [TINY_PNG_URI], omitImage: true,
  });

  // ---- helper 可用：入库时就预生成 thumb；w=360 直接命中，不再调用 helper ----
  const tmpOk = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-render-ok-'));
  tmpDirs.push(tmpOk);
  const okStub = makeThumbStub(tmpOk, 'ok', 'ok');
  const srvOk = await startServer({
    tmpDir: tmpOk,
    env: { ...aiEnv(mock), YISHEN_THUMB_PYTHON: okStub.script, YS_THUMB_COUNT: okStub.countFile },
  });
  const A = await newUser(srvOk, 'render-ok@example.test');
  await addItem(A, 'it1');
  const okTryon = await tryon(A);
  assert.equal(okTryon.status, 200, JSON.stringify(okTryon.data));
  const key1 = okTryon.data.renderKey;
  assert.ok(key1, '虚拟模特试穿应返回 renderKey');
  withDb(srvOk.dbFile, (db) => {
    const row = db.prepare('SELECT image, thumb FROM ai_renders WHERE user_id = ? AND cache_key = ?').get(A.user.id, key1);
    assert.ok(row, '成图应已入库');
    assert.equal(row.image, TINY_PNG_URI, '原图应入库');
    assert.equal(row.thumb, WEBP_TINY_URI, '新成图入库时应预生成 360px WebP thumb');
  });
  assert.equal(okStub.calls(), 1, '入库预生成应调用一次 helper');
  const thumbRes = await A.raw(`/api/ai/renders/${key1}?w=360`);
  assert.equal(thumbRes.status, 200);
  assert.equal(thumbRes.headers.get('content-type'), 'image/webp');
  assert.equal(thumbRes.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.ok(Buffer.from(await thumbRes.arrayBuffer()).equals(WEBP_TINY));
  assert.equal(okStub.calls(), 1, '入库已有 thumb，w=360 不应再次调用 helper');
  const origRes = await A.raw(`/api/ai/renders/${key1}`);
  assert.equal(origRes.status, 200);
  assert.equal(origRes.headers.get('content-type'), 'image/png');
  assert.ok(Buffer.from(await origRes.arrayBuffer()).equals(TINY_PNG), '无 w 仍返回原图');
  await srvOk.close();

  // ---- helper 失败：成图照常入库（thumb 留空），w=360 生成失败回退原图 ----
  const tmpFail = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-render-fail-'));
  tmpDirs.push(tmpFail);
  const failStub = makeThumbStub(tmpFail, 'fail', 'fail');
  const srvFail = await startServer({
    tmpDir: tmpFail,
    env: { ...aiEnv(mock), YISHEN_THUMB_PYTHON: failStub.script, YS_THUMB_COUNT: failStub.countFile },
  });
  const B = await newUser(srvFail, 'render-fail@example.test');
  await addItem(B, 'it1');
  const failTryon = await tryon(B);
  assert.equal(failTryon.status, 200, `helper 失败不能阻断成图：${JSON.stringify(failTryon.data)}`);
  const key2 = failTryon.data.renderKey;
  assert.ok(key2);
  withDb(srvFail.dbFile, (db) => {
    const row = db.prepare('SELECT image, thumb FROM ai_renders WHERE user_id = ? AND cache_key = ?').get(B.user.id, key2);
    assert.ok(row, 'helper 失败时成图仍应入库');
    assert.equal(row.image, TINY_PNG_URI);
    assert.equal(row.thumb, '', 'helper 失败时 thumb 应存空');
  });
  assert.ok(failStub.calls() >= 1, '入库时应尝试过生成缩略图');
  const failThumb = await B.raw(`/api/ai/renders/${key2}?w=360`);
  assert.equal(failThumb.status, 200, '生成失败应回退原图而不是报错');
  assert.equal(failThumb.headers.get('content-type'), 'image/png', '生成失败回退原图');
  assert.equal(failThumb.headers.get('cache-control'), 'private, max-age=31536000, immutable');
  assert.ok(Buffer.from(await failThumb.arrayBuffer()).equals(TINY_PNG));
  withDb(srvFail.dbFile, (db) => {
    const row = db.prepare('SELECT thumb FROM ai_renders WHERE user_id = ? AND cache_key = ?').get(B.user.id, key2);
    assert.equal(row.thumb, '', '生成失败不应写入坏 thumb');
  });
  const failOrig = await B.raw(`/api/ai/renders/${key2}`);
  assert.equal(failOrig.status, 200);
  assert.equal(failOrig.headers.get('content-type'), 'image/png');
  await srvFail.close();
});
