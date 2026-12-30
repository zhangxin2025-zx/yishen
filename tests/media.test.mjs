// E1 后端：单品原图/缩略图独立存储（item_photos）+ /api/photos 受鉴权读取 + 启动迁移/补图 + 自动清理。
// 自己起随机端口临时 server 和临时 DB，不碰生产数据、不调用真实 AI。输出简洁 PASS/FAIL。
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { makeSampleItems } from '../js/sample.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');

// 两张不同的 1x1 PNG；内容寻址下 hash 不同、URL 不同。
const PNG_A = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const PNG_B = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
const PNG_A_URI = 'data:image/png;base64,' + PNG_A.toString('base64');
const PNG_B_URI = 'data:image/png;base64,' + PNG_B.toString('base64');
const SVG_TEXT = '<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"><rect width="2" height="2" fill="#c33"/></svg>';
const SVG_URI = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(SVG_TEXT);
// 合法的 1x1 WebP（46 字节，比上面的 1x1 PNG 小），用来验证缩略图存储与读取。
const WEBP_TINY = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v89WAAAAA==', 'base64');
const WEBP_TINY_URI = 'data:image/webp;base64,' + WEBP_TINY.toString('base64');

// 默认测试环境指向一个必定失败的 helper，确保“补图不可用”的降级路径在所有机器上都可复现。
// 需要验证真实补图时，用例会显式传 YISHEN_THUMB_PYTHON 指向成功 stub。
let FAIL_THUMB_PY = '';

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
    YISHEN_ADMIN_EMAIL: '',
    YISHEN_REMBG_PYTHON: '/nonexistent/yishen-test-rembg-python',
    YISHEN_THUMB_PYTHON: FAIL_THUMB_PY || '/nonexistent/yishen-test-thumb-python',
    YISHEN_REG_LIMIT_PER_HOUR: '0',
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

async function startServer({ dbFile, env = {} }) {
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...cleanEnv(), PORT: String(port), HOST: '127.0.0.1', YISHEN_DB: dbFile, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  let stopped = false;
  // 被信号结束时 child.exitCode 仍是 null，只有 signalCode 有值；两者都要看，否则会等一个已触发的 exit。
  const exitedChild = () => child.exitCode !== null || child.signalCode !== null;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (exitedChild()) return;
    const exited = new Promise((resolve) => child.once('exit', resolve));
    try { child.kill('SIGTERM'); } catch {}
    await Promise.race([exited, sleep(1500)]);
    if (!exitedChild()) {
      try { child.kill('SIGKILL'); } catch {}
      await Promise.race([exited, sleep(1500)]);
    }
  };
  const srv = { base, port, child, stop, output: () => out };
  servers.push(srv);
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) { ready = true; break; }
    } catch {}
    await sleep(100);
  }
  if (!ready) {
    await stop();
    throw new Error('test server did not start:\n' + out);
  }
  return srv;
}

class Client {
  constructor(base) {
    this.base = base;
    this.cookie = '';
    this.csrf = '';
    this.user = null;
  }
  async request(method, pathname, body, { csrf = true } = {}) {
    const headers = {};
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (csrf && this.csrf && method !== 'GET' && method !== 'HEAD') headers['x-csrf-token'] = this.csrf;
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
  register(email, password, name) {
    return this.request('POST', '/api/auth/register', { email, password, name });
  }
  raw(pathname, { method = 'GET', headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    return fetch(this.base + pathname, { method, headers: h });
  }
}

let userSeq = 0;
async function newUser(srv, tag) {
  const c = new Client(srv.base);
  const email = `media-${tag}-${Date.now()}-${++userSeq}@example.test`;
  const r = await c.register(email, 'Alpha-pass-123', tag);
  assert.equal(r.status, 201, `register ${tag} failed: ${JSON.stringify(r.data)}`);
  return c;
}

let itemSeq = 0;
function makeItem(id, extra = {}) {
  return {
    id, code: 0, name: `单品-${id}`, category: 'top', color: '白色', warmth: 2,
    occasions: ['日常'], note: '', photo: '', createdAt: Date.now() + (itemSeq++), ...extra,
  };
}

function photoRows(dbFile, userId) {
  const db = new DatabaseSync(dbFile);
  try {
    return db.prepare('SELECT hash, mime, size, data FROM item_photos WHERE user_id = ? ORDER BY hash').all(userId);
  } finally {
    db.close();
  }
}

async function readStateText(client) {
  const res = await client.raw('/api/state');
  assert.equal(res.status, 200, '/api/state should be readable');
  return res.text();
}

const PHOTO_URL = /^\/api\/photos\/([a-f0-9]{64})$/;

let passed = 0;
let failed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`PASS  ${name}`);
  } catch (err) {
    failed += 1;
    console.log(`FAIL  ${name}`);
    const detail = err && err.stack ? err.stack.split('\n').slice(0, 5).join('\n      ') : String(err);
    console.log('      ' + detail);
  }
}

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-media-test-'));
FAIL_THUMB_PY = path.join(TMP, 'fail-thumb-python.sh');
fs.writeFileSync(FAIL_THUMB_PY, '#!/bin/sh\nexit 3\n', { mode: 0o755 });
const DB_FILE = path.join(TMP, 'media.sqlite');
let migratedVersion = 0;
let migratedPhotos = [];

try {
  const srv = await startServer({ dbFile: DB_FILE });
  const A = await newUser(srv, 'a');

  let itemUrl = '';
  const itemHash = sha256(PNG_A);

  await step('契约：item_photos 字段、主键与 users 级联外键', async () => {
    const db = new DatabaseSync(DB_FILE);
    try {
      const cols = db.prepare('PRAGMA table_info(item_photos)').all();
      assert.deepEqual(cols.map((c) => c.name), ['user_id', 'hash', 'mime', 'data', 'size', 'created_at']);
      const pk = cols.filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name);
      assert.deepEqual(pk, ['user_id', 'hash']);
      const fks = db.prepare('PRAGMA foreign_key_list(item_photos)').all();
      assert.equal(fks.length, 1);
      assert.equal(fks[0].table, 'users');
      assert.equal(fks[0].from, 'user_id');
      assert.equal(fks[0].to, 'id');
      assert.equal(fks[0].on_delete, 'CASCADE');
    } finally {
      db.close();
    }
  });

  await step('上传 data URI：state/返回是 /api/photos/<sha256>，JSON 无 data:image，BLOB 原样入库', async () => {
    const r = await A.request('POST', '/api/items', { item: makeItem('a1', { name: '白T', photo: PNG_A_URI }) });
    assert.equal(r.status, 201, JSON.stringify(r.data));
    itemUrl = r.data.item.photo;
    assert.equal(itemUrl, `/api/photos/${itemHash}`);
    assert.equal(PHOTO_URL.test(itemUrl), true);

    const text = await readStateText(A);
    assert.ok(!text.includes('data:image'), 'GET /api/state 不应再含 data:image');
    const st = JSON.parse(text);
    assert.equal(st.items.length, 1);
    assert.equal(st.items[0].photo, itemUrl);

    const rows = photoRows(DB_FILE, A.user.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].hash, itemHash);
    assert.equal(rows[0].mime, 'image/png');
    assert.equal(rows[0].size, PNG_A.length);
    assert.ok(Buffer.from(rows[0].data).equals(PNG_A), 'DB 中 BLOB 必须与原始字节完全一致');
  });

  await step('重复检测仍生效：同图同名单品在时间窗内去重为同一条', async () => {
    const dup = await A.request('POST', '/api/items', {
      item: makeItem('a1-again', { name: '白T', photo: PNG_A_URI }),
    });
    assert.equal(dup.status, 200, JSON.stringify(dup.data));
    assert.equal(dup.data.deduplicated, true);
    assert.equal(dup.data.item.id, 'a1');
    assert.equal(dup.data.item.photo, itemUrl);
    const st = JSON.parse(await readStateText(A));
    assert.equal(st.items.length, 1, '去重后 state 仍只有一件单品');
    assert.equal(photoRows(DB_FILE, A.user.id).length, 1);
  });

  await step('本人 GET/HEAD：原始字节、真实 MIME、immutable 缓存、ETag/304、安全头', async () => {
    const res = await A.raw(itemUrl);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/png');
    assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('x-frame-options'), 'DENY');
    assert.equal(res.headers.get('x-robots-tag'), 'noindex, nofollow');
    assert.match(res.headers.get('content-security-policy') || '', /default-src 'self'/);
    assert.equal(Number(res.headers.get('content-length')), PNG_A.length);
    const bytes = Buffer.from(await res.arrayBuffer());
    assert.ok(bytes.equals(PNG_A), 'GET 返回的字节必须和上传原图一致');
    const etag = res.headers.get('etag');
    assert.ok(etag, '应带 ETag');

    const head = await A.raw(itemUrl, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-type'), 'image/png');
    assert.equal(Number(head.headers.get('content-length')), PNG_A.length);
    assert.equal(head.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal((await head.arrayBuffer()).byteLength, 0, 'HEAD 不应返回 body');

    const cached = await A.raw(itemUrl, { headers: { 'if-none-match': etag } });
    assert.equal(cached.status, 304);
    assert.equal(cached.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal(cached.headers.get('etag'), etag);
    assert.equal((await cached.arrayBuffer()).byteLength, 0);

    assert.equal((await A.raw('/api/photos/')).status, 404, '空 hash 应 404');
    assert.equal((await A.raw('/api/photos/zzzz')).status, 404, '非法 hash 应 404');
    assert.equal((await A.raw('/api/photos/' + 'a'.repeat(64))).status, 404, '不存在的合法 hash 应 404');
  });

  const B = await newUser(srv, 'b');

  await step('越权与未登录：另一账号/无登录读不到，引用别人的 URL 被 400 拒绝', async () => {
    const other = await B.raw(itemUrl);
    assert.equal(other.status, 404, '别人的照片必须统一 404');
    const anon = await fetch(srv.base + itemUrl);
    assert.equal(anon.status, 401, '未登录读照片必须 401');
    const anonHead = await fetch(srv.base + itemUrl, { method: 'HEAD' });
    assert.equal(anonHead.status, 401, '未登录 HEAD 也必须 401');

    const steal = await B.request('POST', '/api/items', {
      item: makeItem('b-steal', { name: '偷图', photo: itemUrl }),
    });
    assert.equal(steal.status, 400, '写入别人的 /api/photos URL 必须 400');
    assert.equal((await B.request('GET', '/api/state')).data.items.length, 0);

    const stealImport = await B.request('POST', '/api/import', {
      items: [makeItem('b-import-steal', { name: '导入偷图', photo: itemUrl })], outfits: [], meta: {},
    });
    assert.equal(stealImport.status, 400, '导入里引用别人的 URL 必须 400');
    assert.equal((await B.request('GET', '/api/state')).data.items.length, 0);

    assert.equal((await B.request('POST', '/api/items', {
      item: makeItem('b-http', { photo: 'https://example.test/photo.png' }),
    })).status, 400, '其它照片格式必须拒绝');
    assert.equal((await B.request('POST', '/api/items', {
      item: makeItem('b-baddata', { photo: 'data:image/png;base64,@@@@' }),
    })).status, 400, '无法解码的 data URI 必须拒绝');
    assert.equal(photoRows(DB_FILE, B.user.id).length, 0, '被拒绝的写入不能留下 BLOB');
  });

  await step('删除单品：释放照片（共享原图不误删，最后一条删除后 404 且 DB 行清理）', async () => {
    const C = await newUser(srv, 'c');
    const uri = PNG_B_URI;
    const hash = sha256(PNG_B);
    const url = `/api/photos/${hash}`;
    const r1 = await C.request('POST', '/api/items', { item: makeItem('c1', { name: '共享图一', photo: uri }) });
    const r2 = await C.request('POST', '/api/items', { item: makeItem('c2', { name: '共享图二', photo: uri }) });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    assert.equal(r1.data.item.photo, url);
    assert.equal(r2.data.item.photo, url);
    assert.equal(photoRows(DB_FILE, C.user.id).length, 1, '同一原图只存一行');

    const d1 = await C.request('DELETE', '/api/items/c1');
    assert.equal(d1.status, 200);
    assert.ok(!JSON.stringify(d1.data.state).includes('data:image'));
    assert.equal((await C.raw(url)).status, 200, '还有单品引用时不能删图');
    assert.equal(photoRows(DB_FILE, C.user.id).length, 1);

    const d2 = await C.request('DELETE', '/api/items/c2');
    assert.equal(d2.status, 200);
    assert.equal((await C.raw(url)).status, 404, '最后一个引用删除后旧 URL 应 404');
    assert.equal(photoRows(DB_FILE, C.user.id).length, 0, '未被引用的 BLOB 行应清理');
  });

  await step('更新单品照片：新图入库，旧图释放；替换成空照片也会释放', async () => {
    const C = await newUser(srv, 'c-update');
    const r1 = await C.request('POST', '/api/items', { item: makeItem('u1', { photo: PNG_A_URI }) });
    assert.equal(r1.status, 201);
    const oldUrl = r1.data.item.photo;
    assert.equal(oldUrl, `/api/photos/${sha256(PNG_A)}`);

    const r2 = await C.request('POST', '/api/items', { item: makeItem('u1', { photo: SVG_URI }) });
    assert.equal(r2.status, 200);
    const newUrl = r2.data.item.photo;
    assert.equal(newUrl, `/api/photos/${sha256(Buffer.from(SVG_TEXT, 'utf8'))}`);
    assert.notEqual(newUrl, oldUrl);
    assert.equal((await C.raw(oldUrl)).status, 404, '更新后旧图应 404');
    assert.equal((await C.raw(newUrl)).status, 200);
    const rows = photoRows(DB_FILE, C.user.id);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].hash, sha256(Buffer.from(SVG_TEXT, 'utf8')));
    assert.equal(rows[0].mime, 'image/svg+xml');

    const r3 = await C.request('POST', '/api/items', { item: makeItem('u1', { photo: '' }) });
    assert.equal(r3.status, 200);
    assert.equal((await C.raw(newUrl)).status, 404, '移除照片后旧图应 404');
    assert.equal(photoRows(DB_FILE, C.user.id).length, 0);
  });

  await step('清空数据：释放该账号全部照片', async () => {
    const H = await newUser(srv, 'clear');
    const r1 = await H.request('POST', '/api/items', { item: makeItem('h1', { name: '清空图一', photo: PNG_A_URI }) });
    const r2 = await H.request('POST', '/api/items', { item: makeItem('h2', { name: '清空图二', photo: SVG_URI }) });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 201);
    assert.equal(photoRows(DB_FILE, H.user.id).length, 2);
    const url = r1.data.item.photo;
    assert.equal((await H.raw(url)).status, 200);

    const clear = await H.request('POST', '/api/data/clear', {});
    assert.equal(clear.status, 200);
    assert.equal(clear.data.state.items.length, 0);
    assert.ok(!JSON.stringify(clear.data.state).includes('data:image'));
    assert.equal(photoRows(DB_FILE, H.user.id).length, 0, '清空衣橱后该账号 item_photos 应清空');
    assert.equal((await H.raw(url)).status, 404, '清空后旧 URL 应 404');
  });

  await step('加入示例：26 张 SVG 原图全部转 URL，可回读真实 SVG 字节；移除示例后全部释放', async () => {
    const D = await newUser(srv, 'd');
    const samples = makeSampleItems('media');
    const r = await D.request('POST', '/api/items/sample', { items: samples });
    assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300));
    assert.equal(r.data.added, samples.length);
    assert.ok(!JSON.stringify(r.data.state).includes('data:image'));

    const text = await readStateText(D);
    assert.ok(!text.includes('data:image'), '示例加入后 state 不应含 data:image');
    const st = JSON.parse(text);
    assert.equal(st.items.length, samples.length);
    for (const it of st.items) {
      assert.match(it.photo, PHOTO_URL, `示例单品 ${it.id} 的照片应为 URL`);
    }
    const urls = new Set(st.items.map((x) => x.photo));
    const rows = photoRows(DB_FILE, D.user.id);
    assert.equal(rows.length, urls.size, '每张示例原图一行');

    const firstSample = samples[0];
    const firstUrl = st.items.find((x) => x.id === firstSample.id).photo;
    const expectedSvg = Buffer.from(decodeURIComponent(firstSample.photo.split(',')[1]), 'utf8');
    assert.equal(firstUrl, `/api/photos/${sha256(expectedSvg)}`);
    const img = await D.raw(firstUrl);
    assert.equal(img.status, 200);
    assert.equal(img.headers.get('content-type'), 'image/svg+xml');
    assert.ok(Buffer.from(await img.arrayBuffer()).equals(expectedSvg), 'SVG 原图字节应原样返回');

    // 重复 id 的示例被跳过，不应给它的新 data URI 留下孤儿 BLOB。
    const beforeRows = photoRows(DB_FILE, D.user.id).length;
    const dupe = await D.request('POST', '/api/items/sample', {
      items: [makeItem(firstSample.id, { name: '重复示例', photo: PNG_A_URI, isSample: true })],
    });
    assert.equal(dupe.status, 200);
    assert.equal(dupe.data.added, 0);
    assert.equal(photoRows(DB_FILE, D.user.id).length, beforeRows, '被跳过示例的新图不应入库');

    const rem = await D.request('POST', '/api/items/remove-samples', {});
    assert.equal(rem.status, 200);
    assert.equal(rem.data.removed, samples.length);
    assert.equal((await D.raw(firstUrl)).status, 404, '移除示例后原图应 404');
    assert.equal(photoRows(DB_FILE, D.user.id).length, 0, '移除示例后该账号照片行应清空');
  });

  await step('导入备份：data URI 转 URL；再次导入 URL 备份保持可用；覆盖导入释放旧图', async () => {
    const E = await newUser(srv, 'e');
    const backup = {
      items: [
        makeItem('imp1', { name: '导入一', photo: PNG_A_URI }),
        makeItem('imp2', { name: '导入二', photo: PNG_B_URI }),
        makeItem('imp3', { name: '导入无图', photo: '' }),
      ],
      outfits: [{ id: 'imp-outfit', itemIds: ['imp1', 'imp2'], temp: 20, scene: '日常' }],
      meta: {},
    };
    const r = await E.request('POST', '/api/import', backup);
    assert.equal(r.status, 200, JSON.stringify(r.data).slice(0, 300));
    assert.ok(!JSON.stringify(r.data.state).includes('data:image'));
    const text = await readStateText(E);
    assert.ok(!text.includes('data:image'));
    const st = JSON.parse(text);
    assert.equal(st.items.length, 3);
    const url1 = `/api/photos/${sha256(PNG_A)}`;
    const url2 = `/api/photos/${sha256(PNG_B)}`;
    assert.equal(st.items.find((x) => x.id === 'imp1').photo, url1);
    assert.equal(st.items.find((x) => x.id === 'imp2').photo, url2);
    assert.equal(st.items.find((x) => x.id === 'imp3').photo, '');
    const img = await E.raw(url1);
    assert.equal(img.status, 200);
    assert.ok(Buffer.from(await img.arrayBuffer()).equals(PNG_A));
    assert.equal(photoRows(DB_FILE, E.user.id).length, 2);

    // 用导出的 state（现在照片已是 URL）再次导入：URL 属于自己，应保留且不丢图。
    const again = await E.request('POST', '/api/import', st);
    assert.equal(again.status, 200);
    const afterAgain = JSON.parse(await readStateText(E));
    assert.equal(afterAgain.items.find((x) => x.id === 'imp1').photo, url1);
    assert.equal(afterAgain.items.find((x) => x.id === 'imp2').photo, url2);
    assert.equal((await E.raw(url2)).status, 200);
    assert.equal(photoRows(DB_FILE, E.user.id).length, 2);

    // 覆盖导入只含 imp1 的备份：imp2 不再被引用，应释放旧图。
    const smaller = { items: [st.items.find((x) => x.id === 'imp1')], outfits: [], meta: {} };
    const overwrite = await E.request('POST', '/api/import', smaller);
    assert.equal(overwrite.status, 200);
    assert.equal((await E.raw(url1)).status, 200);
    assert.equal((await E.raw(url2)).status, 404, '被覆盖掉的旧图应 404');
    assert.equal(photoRows(DB_FILE, E.user.id).length, 1);
  });

  await step('thumb 契约：允许空串/URL，非法格式 400、超长 413、引用别人/不存在的图 400，旧客户端不传时为空', async () => {
    const V = await newUser(srv, 'thumb-contract');
    const noThumb = await V.request('POST', '/api/items', {
      item: makeItem('v1', { name: '旧客户端无 thumb', photo: PNG_A_URI }),
    });
    assert.equal(noThumb.status, 201, JSON.stringify(noThumb.data));
    assert.equal(noThumb.data.item.thumb, '', '旧客户端不传 thumb 时返回空串');
    const before = JSON.parse(await readStateText(V));
    assert.equal(before.items.find((x) => x.id === 'v1').thumb, '', 'state 中旧客户端单品 thumb 为空');
    const rowsBefore = photoRows(DB_FILE, V.user.id).length;

    const badUrl = await V.request('POST', '/api/items', {
      item: makeItem('v2', { photo: '', thumb: 'https://example.test/thumb.webp' }),
    });
    assert.equal(badUrl.status, 400, 'https 缩略图必须拒绝');
    const badData = await V.request('POST', '/api/items', {
      item: makeItem('v3', { photo: PNG_B_URI, thumb: 'data:image/webp;base64,@@@' }),
    });
    assert.equal(badData.status, 400, '无法解码的缩略图 data URI 必须拒绝');
    assert.equal(photoRows(DB_FILE, V.user.id).length, rowsBefore, '校验失败时连原图也不能先入库');
    const huge = 'data:image/webp;base64,' + 'A'.repeat(600_000);
    const hugeRes = await V.request('POST', '/api/items', {
      item: makeItem('v4', { photo: '', thumb: huge }),
    });
    assert.equal(hugeRes.status, 413, '超过 MAX_THUMB 的缩略图必须 413');

    const other = await newUser(srv, 'thumb-contract-other');
    const otherItem = await other.request('POST', '/api/items', {
      item: makeItem('o1', { photo: PNG_B_URI }),
    });
    assert.equal(otherItem.status, 201);
    const stealThumb = await V.request('POST', '/api/items', {
      item: makeItem('v5', { photo: '', thumb: otherItem.data.item.photo }),
    });
    assert.equal(stealThumb.status, 400, '引用别人的缩略图 URL 必须 400');
    const missingThumb = await V.request('POST', '/api/items', {
      item: makeItem('v6', { photo: '', thumb: '/api/photos/' + 'b'.repeat(64) }),
    });
    assert.equal(missingThumb.status, 400, '引用不存在的缩略图 URL 必须 400');

    assert.equal(photoRows(DB_FILE, V.user.id).length, rowsBefore, '被拒绝的缩略图写入不能留下 BLOB');
    const after = JSON.parse(await readStateText(V));
    assert.deepEqual(after.items.map((x) => x.id), ['v1'], '被拒绝的写入不能改动 state');
  });

  await step('上传带 thumb：photo/thumb 都转独立 URL，thumb 为更小的 image/webp，删除后一起 404 且 DB 行释放', async () => {
    const T = await newUser(srv, 'thumb-upload');
    const r = await T.request('POST', '/api/items', {
      item: makeItem('t1', { name: '带缩略图的白T', photo: PNG_A_URI, thumb: WEBP_TINY_URI }),
    });
    assert.equal(r.status, 201, JSON.stringify(r.data).slice(0, 300));
    const photoUrl = r.data.item.photo;
    const thumbUrl = r.data.item.thumb;
    const photoHash = sha256(PNG_A);
    const thumbHash = sha256(WEBP_TINY);
    assert.equal(photoUrl, `/api/photos/${photoHash}`);
    assert.equal(thumbUrl, `/api/photos/${thumbHash}`);
    assert.equal(PHOTO_URL.test(thumbUrl), true);

    const text = await readStateText(T);
    assert.ok(!text.includes('data:image'), 'state 不应含 data:image');
    const st = JSON.parse(text);
    assert.equal(st.items[0].photo, photoUrl);
    assert.equal(st.items[0].thumb, thumbUrl);

    const rows = photoRows(DB_FILE, T.user.id);
    assert.equal(rows.length, 2, '原图和缩略图各存一行');
    assert.deepEqual(rows.map((x) => x.mime).sort(), ['image/png', 'image/webp']);
    assert.ok(Buffer.from(rows.find((x) => x.hash === thumbHash).data).equals(WEBP_TINY), '缩略图 BLOB 应原样入库');

    const photoRes = await T.raw(photoUrl);
    assert.equal(photoRes.status, 200);
    assert.equal(photoRes.headers.get('content-type'), 'image/png');
    const photoBytes = Buffer.from(await photoRes.arrayBuffer());
    assert.ok(photoBytes.equals(PNG_A));

    const thumbRes = await T.raw(thumbUrl);
    assert.equal(thumbRes.status, 200);
    assert.equal(thumbRes.headers.get('content-type'), 'image/webp');
    assert.equal(thumbRes.headers.get('cache-control'), 'private, max-age=31536000, immutable');
    assert.equal(thumbRes.headers.get('x-content-type-options'), 'nosniff');
    assert.ok(thumbRes.headers.get('etag'), '缩略图应带 ETag');
    const thumbBytes = Buffer.from(await thumbRes.arrayBuffer());
    assert.ok(thumbBytes.equals(WEBP_TINY));
    assert.ok(thumbBytes.length < photoBytes.length, '缩略图字节数应小于原图');
    const thumbHead = await T.raw(thumbUrl, { method: 'HEAD' });
    assert.equal(thumbHead.status, 200);
    assert.equal(Number(thumbHead.headers.get('content-length')), WEBP_TINY.length);

    const del = await T.request('DELETE', '/api/items/t1');
    assert.equal(del.status, 200);
    assert.ok(!JSON.stringify(del.data.state).includes('data:image'));
    assert.equal((await T.raw(photoUrl)).status, 404, '删除单品后原图应 404');
    assert.equal((await T.raw(thumbUrl)).status, 404, '删除单品后缩略图应 404');
    assert.equal(photoRows(DB_FILE, T.user.id).length, 0, '删除单品后原图与缩略图 DB 行都应释放');
  });

  await step('共享原图/缩略图：任一单品仍引用时不误删，最后一条删除后一起释放', async () => {
    const S = await newUser(srv, 'thumb-share');
    const r1 = await S.request('POST', '/api/items', {
      item: makeItem('s1', { name: '共享图一', photo: PNG_B_URI, thumb: WEBP_TINY_URI }),
    });
    const r2 = await S.request('POST', '/api/items', {
      item: makeItem('s2', { name: '共享图二', photo: PNG_B_URI, thumb: WEBP_TINY_URI }),
    });
    assert.equal(r1.status, 201, JSON.stringify(r1.data).slice(0, 300));
    assert.equal(r2.status, 201, JSON.stringify(r2.data).slice(0, 300));
    const photoUrl = r1.data.item.photo;
    const thumbUrl = r1.data.item.thumb;
    assert.equal(r2.data.item.photo, photoUrl);
    assert.equal(r2.data.item.thumb, thumbUrl);
    assert.equal(photoRows(DB_FILE, S.user.id).length, 2, '共享原图和缩略图各只存一行');

    assert.equal((await S.request('DELETE', '/api/items/s1')).status, 200);
    assert.equal((await S.raw(photoUrl)).status, 200, '仍有单品引用时原图不能删');
    assert.equal((await S.raw(thumbUrl)).status, 200, '仍有单品引用时缩略图不能删');
    assert.equal(photoRows(DB_FILE, S.user.id).length, 2);

    assert.equal((await S.request('DELETE', '/api/items/s2')).status, 200);
    assert.equal((await S.raw(photoUrl)).status, 404);
    assert.equal((await S.raw(thumbUrl)).status, 404);
    assert.equal(photoRows(DB_FILE, S.user.id).length, 0);
  });

  await step('SVG 无 thumb：导入与示例都自动复用 photo URL，不额外生成/入库缩略图', async () => {
    const I = await newUser(srv, 'thumb-svg');
    const imp = await I.request('POST', '/api/import', {
      items: [makeItem('svg-imp', { name: '导入SVG', photo: SVG_URI })], outfits: [], meta: {},
    });
    assert.equal(imp.status, 200, JSON.stringify(imp.data).slice(0, 300));
    const impItem = imp.data.state.items.find((x) => x.id === 'svg-imp');
    const svgUrl = `/api/photos/${sha256(Buffer.from(SVG_TEXT, 'utf8'))}`;
    assert.equal(impItem.photo, svgUrl);
    assert.equal(impItem.thumb, svgUrl, '导入的 SVG 无 thumb 时 thumb 应等于 photo URL');
    assert.equal(photoRows(DB_FILE, I.user.id).length, 1, 'SVG 复用 URL，不应多存一张缩略图');

    const samples = makeSampleItems('thumb-svg');
    const smp = await I.request('POST', '/api/items/sample', { items: samples });
    assert.equal(smp.status, 200, JSON.stringify(smp.data).slice(0, 300));
    assert.equal(smp.data.added, samples.length);
    const text = await readStateText(I);
    assert.ok(!text.includes('data:image'));
    const st = JSON.parse(text);
    for (const sample of samples) {
      const it = st.items.find((x) => x.id === sample.id);
      assert.ok(it, `示例 ${sample.id} 应已加入`);
      assert.match(it.photo, PHOTO_URL);
      assert.equal(it.thumb, it.photo, `示例 ${sample.id} 的 thumb 应复用 SVG 原图 URL`);
    }
    const expectedRows = new Set(st.items.map((x) => x.photo)).size;
    assert.equal(photoRows(DB_FILE, I.user.id).length, expectedRows, '只存原图行，SVG 不额外生成缩略图');
  });

  await step('删除账号：item_photos 随 users 外键级联清理', async () => {
    const G = await newUser(srv, 'g');
    const r = await G.request('POST', '/api/items', { item: makeItem('g1', { name: '删号图', photo: PNG_A_URI }) });
    assert.equal(r.status, 201);
    const url = r.data.item.photo;
    assert.equal(photoRows(DB_FILE, G.user.id).length, 1);
    assert.equal((await G.raw(url)).status, 200);

    const del = await G.request('POST', '/api/auth/delete-account', { password: 'Alpha-pass-123' });
    assert.equal(del.status, 200, JSON.stringify(del.data));
    assert.equal(photoRows(DB_FILE, G.user.id).length, 0, '删账号后 item_photos 应由外键级联删除');
    assert.equal((await fetch(srv.base + url)).status, 401, '账号删除后旧会话失效，旧 URL 不可再访问');
  });

  // ---- 启动迁移：独立临时 DB，模拟旧版 state 里直接存 data URI ----
  const MIG_DB = path.join(TMP, 'migration.sqlite');
  let srvM = await startServer({ dbFile: MIG_DB });
  const F = await newUser(srvM, 'f');
  const legacyId = 'legacy-1';

  try {
    await srvM.stop();

    // 直接往临时 DB 的 states.data 写入旧格式（data URI）数据，再重启 server 验证迁移。
    const db = new DatabaseSync(MIG_DB);
    try {
      const row = db.prepare('SELECT data FROM states WHERE user_id = ?').get(F.user.id);
      const legacy = JSON.parse(row.data);
      legacy.items = [
        makeItem(legacyId, { name: '旧图一', photo: PNG_A_URI }),
        makeItem('legacy-2', { name: '旧图二', photo: SVG_URI }),
        makeItem('legacy-3', { name: '坏图', photo: 'data:image/png;base64,@@@' }),
        makeItem('legacy-4', { name: '无图', photo: '' }),
      ];
      db.prepare('UPDATE states SET data = ?, version = version + 1, updated_at = ? WHERE user_id = ?')
        .run(JSON.stringify(legacy), Date.now(), F.user.id);
    } finally {
      db.close();
    }

    srvM = await startServer({ dbFile: MIG_DB });
    F.base = srvM.base;

    await step('启动迁移：data URI 入库并回写 URL，日志只报数量不打印图片，迁移后仍可读原图', async () => {
      const text = await readStateText(F);
      assert.ok(!text.includes('data:image'), '迁移后 state 不应再含 data:image');
      const st = JSON.parse(text);
      const p1 = st.items.find((x) => x.id === legacyId).photo;
      const p2 = st.items.find((x) => x.id === 'legacy-2').photo;
      const p3 = st.items.find((x) => x.id === 'legacy-3').photo;
      const p4 = st.items.find((x) => x.id === 'legacy-4').photo;
      assert.equal(p1, `/api/photos/${sha256(PNG_A)}`);
      assert.equal(p2, `/api/photos/${sha256(Buffer.from(SVG_TEXT, 'utf8'))}`);
      assert.equal(p3, '', '无法解码的旧 data URI 应清空，不能继续留在 state');
      assert.equal(p4, '');
      assert.equal(st.items.find((x) => x.id === 'legacy-2').thumb, p2, '旧 SVG 原图的 thumb 应复用 URL');
      assert.ok(!st.items.find((x) => x.id === legacyId).thumb, 'helper 不可用时位图 thumb 留空，不影响启动');

      const log = srvM.output();
      assert.match(log, /启动迁移：2 张单品原图已入库并替换为 URL（1 个账号），清理 1 张无法解码的旧照片/);
      assert.ok(!log.includes('data:image') && !log.includes(PNG_A.toString('base64').slice(0, 16)), '迁移日志不能打印图片内容');

      const img1 = await F.raw(p1);
      assert.equal(img1.status, 200);
      assert.equal(img1.headers.get('content-type'), 'image/png');
      assert.ok(Buffer.from(await img1.arrayBuffer()).equals(PNG_A));
      const img2 = await F.raw(p2);
      assert.equal(img2.status, 200);
      assert.equal(img2.headers.get('content-type'), 'image/svg+xml');
      assert.ok(Buffer.from(await img2.arrayBuffer()).equals(Buffer.from(SVG_TEXT, 'utf8')));
      assert.equal(photoRows(MIG_DB, F.user.id).length, 2, '迁移只入库有效原图');

      // 迁移写回的 state 版本只增加一次（旧 state 注入时 +1，迁移再 +1）。
      migratedVersion = st.version;
      migratedPhotos = st.items.map((x) => x.photo);
    });

    await step('启动迁移幂等：再次重启不改 state/version，不重复入库', async () => {
      await srvM.stop();
      srvM = await startServer({ dbFile: MIG_DB });
      F.base = srvM.base;
      const st = JSON.parse(await readStateText(F));
      assert.deepEqual(st.items.map((x) => x.photo), migratedPhotos);
      assert.equal(st.version, migratedVersion, '第二次启动不应再改 state version');
      assert.equal(photoRows(MIG_DB, F.user.id).length, 2);
      assert.ok(!srvM.output().includes('启动迁移'), '第二次启动不应再报迁移');
    });

    await step('启动迁移补 SVG thumb：无 thumb 的 SVG 原图 -> thumb=photo URL，state 无 data:image；再启动幂等不改 version', async () => {
      const SVG_DB = path.join(TMP, 'migration-svg.sqlite');
      let srvS = await startServer({ dbFile: SVG_DB });
      let U;
      try {
        U = await newUser(srvS, 'mig-svg');
        await srvS.stop();
        const db = new DatabaseSync(SVG_DB);
        try {
          const row = db.prepare('SELECT data FROM states WHERE user_id = ?').get(U.user.id);
          const legacy = JSON.parse(row.data);
          legacy.items = [makeItem('legacy-svg', { name: '旧SVG', photo: SVG_URI })];
          db.prepare('UPDATE states SET data = ?, version = version + 1, updated_at = ? WHERE user_id = ?')
            .run(JSON.stringify(legacy), Date.now(), U.user.id);
        } finally { db.close(); }

        srvS = await startServer({ dbFile: SVG_DB });
        U.base = srvS.base;
        const text = await readStateText(U);
        assert.ok(!text.includes('data:image'), '迁移后 state 不应含 data:image');
        const st = JSON.parse(text);
        const it = st.items.find((x) => x.id === 'legacy-svg');
        const expected = `/api/photos/${sha256(Buffer.from(SVG_TEXT, 'utf8'))}`;
        assert.equal(it.photo, expected);
        assert.equal(it.thumb, expected, 'SVG 的 thumb 应复用原图 URL');
        assert.equal(photoRows(SVG_DB, U.user.id).length, 1, 'SVG 不应额外生成位图缩略图');
        const log1 = srvS.output();
        assert.match(log1, /启动迁移：1 张单品原图已入库并替换为 URL（1 个账号）/, log1);
        assert.ok(!log1.includes('data:image'), '迁移日志不能打印图片内容');
        const version = st.version;

        await srvS.stop();
        srvS = await startServer({ dbFile: SVG_DB });
        U.base = srvS.base;
        const st2 = JSON.parse(await readStateText(U));
        assert.equal(st2.version, version, '第二次启动不应再改 state version');
        assert.equal(st2.items.find((x) => x.id === 'legacy-svg').thumb, expected);
        assert.equal(photoRows(SVG_DB, U.user.id).length, 1);
        assert.ok(!srvS.output().includes('启动迁移'), '第二次启动不应再报迁移');
      } finally {
        await srvS.stop();
      }
    });

    await step('启动迁移补位图 thumb：YISHEN_THUMB_PYTHON 指向成功 stub 时生成 WebP 入库，重启幂等', async () => {
      const stub = path.join(TMP, 'thumb-ok-stub.sh');
      fs.writeFileSync(stub, ['#!/bin/sh', 'cat >/dev/null', `printf '%s\\n' '${WEBP_TINY_URI}'`, ''].join('\n'), { mode: 0o755 });
      const BITMAP_DB = path.join(TMP, 'migration-bitmap.sqlite');
      let srvB = await startServer({ dbFile: BITMAP_DB, env: { YISHEN_THUMB_PYTHON: stub } });
      let U;
      try {
        U = await newUser(srvB, 'mig-bmp');
        await srvB.stop();
        const db = new DatabaseSync(BITMAP_DB);
        try {
          const row = db.prepare('SELECT data FROM states WHERE user_id = ?').get(U.user.id);
          const legacy = JSON.parse(row.data);
          legacy.items = [makeItem('legacy-bmp', { name: '旧位图', photo: PNG_B_URI })];
          db.prepare('UPDATE states SET data = ?, version = version + 1, updated_at = ? WHERE user_id = ?')
            .run(JSON.stringify(legacy), Date.now(), U.user.id);
        } finally { db.close(); }

        srvB = await startServer({ dbFile: BITMAP_DB, env: { YISHEN_THUMB_PYTHON: stub } });
        U.base = srvB.base;
        const text = await readStateText(U);
        assert.ok(!text.includes('data:image'), '迁移后 state 不应含 data:image');
        const st = JSON.parse(text);
        const it = st.items.find((x) => x.id === 'legacy-bmp');
        const photoUrl = `/api/photos/${sha256(PNG_B)}`;
        const thumbUrl = `/api/photos/${sha256(WEBP_TINY)}`;
        assert.equal(it.photo, photoUrl);
        assert.equal(it.thumb, thumbUrl, '位图无 thumb 时应生成并写入 WebP 缩略图 URL');

        const rows = photoRows(BITMAP_DB, U.user.id);
        assert.equal(rows.length, 2, '原图与生成的缩略图各入库一行');
        const thumbRow = rows.find((x) => x.hash === sha256(WEBP_TINY));
        assert.ok(thumbRow, '缩略图应入库');
        assert.equal(thumbRow.mime, 'image/webp');
        assert.ok(Buffer.from(thumbRow.data).equals(WEBP_TINY));

        const tr = await U.raw(thumbUrl);
        assert.equal(tr.status, 200);
        assert.equal(tr.headers.get('content-type'), 'image/webp');
        assert.ok(Buffer.from(await tr.arrayBuffer()).equals(WEBP_TINY));
        assert.match(srvB.output(), /新生成 1 张/, srvB.output());
        assert.ok(!srvB.output().includes('data:image') && !srvB.output().includes(WEBP_TINY.toString('base64').slice(0, 12)), '补图日志不能打印图片内容');
        const version = st.version;

        await srvB.stop();
        srvB = await startServer({ dbFile: BITMAP_DB, env: { YISHEN_THUMB_PYTHON: stub } });
        U.base = srvB.base;
        const st2 = JSON.parse(await readStateText(U));
        assert.equal(st2.version, version, '补图后再次启动不应再改 version');
        assert.equal(st2.items.find((x) => x.id === 'legacy-bmp').thumb, thumbUrl);
        assert.equal(photoRows(BITMAP_DB, U.user.id).length, 2);
        assert.ok(!srvB.output().includes('启动迁移'), '第二次启动不应再报迁移');
      } finally {
        await srvB.stop();
      }
    });

    await step('补图 helper 失败可降级：清理坏/失效 thumb，位图 thumb 留空，迁移照常完成且不中断启动', async () => {
      const FAIL_DB = path.join(TMP, 'migration-fail.sqlite');
      let srvF = await startServer({ dbFile: FAIL_DB, env: { YISHEN_THUMB_PYTHON: FAIL_THUMB_PY } });
      let U;
      try {
        U = await newUser(srvF, 'mig-fail');
        await srvF.stop();
        const db = new DatabaseSync(FAIL_DB);
        try {
          const row = db.prepare('SELECT data FROM states WHERE user_id = ?').get(U.user.id);
          const legacy = JSON.parse(row.data);
          legacy.items = [
            makeItem('fail-bmp', { name: '位图补图失败', photo: PNG_A_URI }),
            makeItem('fail-thumb', { name: '坏缩略图', photo: '', thumb: 'data:image/webp;base64,@@@' }),
            makeItem('stale-thumb', { name: '失效缩略图', photo: '', thumb: '/api/photos/' + 'c'.repeat(64) }),
          ];
          db.prepare('UPDATE states SET data = ?, version = version + 1, updated_at = ? WHERE user_id = ?')
            .run(JSON.stringify(legacy), Date.now(), U.user.id);
        } finally { db.close(); }

        srvF = await startServer({ dbFile: FAIL_DB, env: { YISHEN_THUMB_PYTHON: FAIL_THUMB_PY } });
        U.base = srvF.base;
        const text = await readStateText(U);
        assert.ok(!text.includes('data:image'), '迁移后 state 不应含 data:image');
        const st = JSON.parse(text);
        const bmp = st.items.find((x) => x.id === 'fail-bmp');
        assert.equal(bmp.photo, `/api/photos/${sha256(PNG_A)}`, '原图迁移不能因补图失败而中断');
        assert.ok(!bmp.thumb, 'helper 失败时位图 thumb 应留空');
        assert.equal(st.items.find((x) => x.id === 'fail-thumb').thumb, '', '无法解码的 thumb data URI 应清空');
        assert.equal(st.items.find((x) => x.id === 'stale-thumb').thumb, '', 'DB 无记录的 thumb URL 应清空');
        assert.equal(photoRows(FAIL_DB, U.user.id).length, 1, '只入库有效原图，不生成缩略图');
        const log = srvF.output();
        assert.match(log, /启动迁移：/, '迁移应完成并记录数量');
        assert.match(log, /跳过 1 张/, '日志应报告跳过的补图数量');
        assert.ok(!log.includes('data:image'), '迁移日志不能打印图片内容');
        const version = st.version;

        // 同一 helper 再次启动：仍跳过补图，但不再改 state/version。
        await srvF.stop();
        srvF = await startServer({ dbFile: FAIL_DB, env: { YISHEN_THUMB_PYTHON: FAIL_THUMB_PY } });
        U.base = srvF.base;
        const st2 = JSON.parse(await readStateText(U));
        assert.equal(st2.version, version, '补图失败不应让后续启动反复改 version');
        assert.equal(photoRows(FAIL_DB, U.user.id).length, 1);
        assert.ok(!srvF.output().includes('启动迁移'), '第二次启动不应再报迁移');
      } finally {
        await srvF.stop();
      }
    });
  } finally {
    await srvM.stop();
  }

  await step('tools/make-thumb.py：语法通过、--check 结果明确、非法输入非 0 退出（本地无 Pillow 不算失败）', async () => {
    const script = path.join(ROOT, 'tools', 'make-thumb.py');
    const src = fs.readFileSync(script, 'utf8');
    assert.match(src, /method\s*=\s*4/, 'helper 应使用 WebP method 4');
    assert.match(src, /payload\.get\('maxDim',\s*240\)/, 'helper 默认 maxDim 应为 240');
    assert.match(src, /payload\.get\('quality',\s*72\)/, 'helper 默认 quality 应为 72');

    const parse = spawnSync('python3', ['-c', 'import ast,sys; ast.parse(open(sys.argv[1], encoding="utf-8").read())', script], { encoding: 'utf8' });
    assert.equal(parse.status, 0, parse.stderr || 'python 语法检查失败');

    const chk = spawnSync('python3', [script, '--check'], { encoding: 'utf8' });
    if (chk.status === 0) {
      assert.match(chk.stdout, /ok Pillow/, 'Pillow 可用时 --check 应报告 ok');
    } else {
      assert.match(String(chk.stderr || ''), /Pillow|WebP/i, '无 Pillow 时 --check 应说明原因');
    }

    const bad = spawnSync('python3', [script], { input: 'not json', encoding: 'utf8' });
    assert.notEqual(bad.status, 0, '非法输入必须非 0 退出');
  });
} catch (err) {
  failed += 1;
  console.log('FAIL  setup');
  console.log('      ' + (err && err.stack ? err.stack.split('\n').slice(0, 6).join('\n      ') : String(err)));
} finally {
  for (const s of servers) {
    try { await s.stop(); } catch {}
  }
  try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
}

console.log(`\n${passed} passed, ${failed} failed`);
process.exitCode = failed ? 1 : 0;
