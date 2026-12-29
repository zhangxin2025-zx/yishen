// v0.2 服务端账号/隔离/会话/审计 测试 + v0.6 注册限流/弱密码/AI 额度/编号/health/robots 测试。
// 起一个临时 Node 服务 + 临时 SQLite，不需要浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { VIRTUAL_MODELS } from '../js/virtual-models.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 测试环境一律用假 AI/假 Key，避免继承开发者 shell 里的真实 YISHEN_AI_* 配置而消耗真实额度。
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
    YISHEN_REG_LIMIT_PER_HOUR: '',
    YISHEN_ADMIN_EMAIL: '',
    YISHEN_REMBG_PYTHON: '/nonexistent/yishen-test-rembg-python',
  };
}

async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return port;
}

const PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}`;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-v02-test-'));
const DB_FILE = path.join(TMP, 'test.sqlite');
const CHILD = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  // 共享测试 server 关闭注册限流（限流行为由下面的专用 server 覆盖），避免用例间互相污染。
  env: { ...cleanEnv(), PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: DB_FILE, YISHEN_REG_LIMIT_PER_HOUR: '0' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let SERVER_OUT = '';
CHILD.stdout.on('data', (d) => { SERVER_OUT += d; });
CHILD.stderr.on('data', (d) => { SERVER_OUT += d; });

let ready = false;
for (let i = 0; i < 80; i++) {
  try {
    const r = await fetch(BASE + '/api/health');
    if (r.ok) { ready = true; break; }
  } catch {}
  await sleep(150);
}
if (!ready) {
  console.error(SERVER_OUT);
  CHILD.kill('SIGKILL');
  throw new Error('test server did not start');
}

test.after(async () => {
  CHILD.kill('SIGTERM');
  await sleep(200);
  try { CHILD.kill('SIGKILL'); } catch {}
  fs.rmSync(TMP, { recursive: true, force: true });
});

class Client {
  constructor(name, xff, base = BASE, extraHeaders = {}) {
    this.name = name;
    this.xff = xff;
    this.base = base;
    this.extraHeaders = extraHeaders;
    this.cookie = '';
    this.csrf = '';
    this.user = null;
    this.lastSetCookie = [];
  }
  async request(method, path, body, { csrf = true } = {}) {
    const headers = { ...this.extraHeaders };
    if (this.xff) headers['x-forwarded-for'] = this.xff;
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (csrf && this.csrf && method !== 'GET' && method !== 'HEAD') headers['x-csrf-token'] = this.csrf;
    const res = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    this.lastSetCookie = set;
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
  register(email, password, name) { return this.request('POST', '/api/auth/register', { email, password, name }); }
  login(email, password) { return this.request('POST', '/api/auth/login', { email, password }); }
}

// 起一个独立的临时 server + 临时 DB（随机端口，不碰生产数据；端口不用 9333）。
async function startServer(extraEnv = {}) {
  const port = await freePort();
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-sec-test-'));
  const dbFile = path.join(tmp, 'test.sqlite');
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...cleanEnv(), PORT: String(port), HOST: '127.0.0.1', YISHEN_DB: dbFile, ...extraEnv },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  let ready = false;
  for (let i = 0; i < 80; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) { ready = true; break; }
    } catch {}
    await sleep(150);
  }
  const close = async () => {
    try { child.kill('SIGTERM'); } catch {}
    await sleep(150);
    try { child.kill('SIGKILL'); } catch {}
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  };
  if (!ready) {
    const msg = out;
    await close();
    throw new Error('test server did not start:\n' + msg);
  }
  return { base, port, child, dbFile, tmp, close };
}

// 读取原始响应头（fetch 会把同名头合并，无法可靠判断是否重复）。
function rawResponse(base, pathname, method = 'GET') {
  return new Promise((resolve, reject) => {
    const u = new URL(base + pathname);
    const req = http.request({ hostname: u.hostname, port: u.port, path: u.pathname, method }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({
        status: res.statusCode,
        rawHeaders: res.rawHeaders,
        body: Buffer.concat(chunks).toString('utf8'),
      }));
    });
    req.on('error', reject);
    req.end();
  });
}

function headerValues(raw, name) {
  const out = [];
  for (let i = 0; i < raw.rawHeaders.length; i += 2) {
    if (raw.rawHeaders[i].toLowerCase() === name.toLowerCase()) out.push(raw.rawHeaders[i + 1]);
  }
  return out;
}

// 旧的「弱密码」账号：用来验证登录逻辑没有跟着注册规则一起收紧。
function legacyWeakHash(password) {
  const salt = crypto.randomBytes(16).toString('base64url');
  const key = crypto.scryptSync(password, salt, 64, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$16384$8$1$${salt}$${key.toString('base64url')}`;
}

function backdateUser(dbFile, email, days = 2) {
  const db = new DatabaseSync(dbFile);
  db.prepare('UPDATE users SET created_at = created_at - ? WHERE email = ?').run(days * 24 * 60 * 60 * 1000, email);
  db.close();
}

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

// 本机假 AI 服务：不访问外网、不需要真实 Key；fail=true 时模拟上游报错。
function startMockAi() {
  const state = { calls: [], fail: false, delayMs: 0 };
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    state.calls.push({ url: req.url });
    if (state.delayMs) await sleep(state.delayMs);
    if (state.fail) {
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'mock ai failure' } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (/images\/generations/.test(req.url || '')) {
      res.end(JSON.stringify({ data: [{ b64_json: TINY_PNG_B64 }] }));
    } else {
      res.end(JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ name: '测试上衣', category: 'top', color: '白色', warmth: 2, occasions: ['日常'] }) } }],
      }));
    }
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, port: server.address().port }));
  });
}

const A_EMAIL = 'alpha@example.test';
const B_EMAIL = 'beta@example.test';
const A_PASS = 'alpha-pass-123';
const B_PASS = 'beta-pass-123';

const A = new Client('A', '10.9.0.11');
const B = new Client('B', '10.9.0.12');
let B2;

test('v0.2 API：账号隔离、会话、审计、管理员', async (t) => {
  await t.test('健康检查 / 安全头 / 敏感文件不暴露', async () => {
    const h = await fetch(BASE + '/api/health');
    assert.equal(h.status, 200);
    const hj = await h.json();
    assert.equal(hj.ok, true);
    // S6：健康检查不暴露版本；只保留 ok / time。
    assert.equal('version' in hj, false, 'health must not expose version');
    assert.equal(JSON.stringify(Object.keys(hj).sort()), JSON.stringify(['ok', 'time']));
    assert.ok(Number.isFinite(hj.time));
    assert.match(h.headers.get('content-security-policy') || '', /default-src 'self'/);
    assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(h.headers.get('cache-control'), 'no-store');
    // x-robots-tag 必须是单一、合法的 noindex, nofollow（用原始头检查，避免重复值被 fetch 合并掩盖）。
    assert.equal(h.headers.get('x-robots-tag'), 'noindex, nofollow');
    for (const [pathname, method] of [['/api/health', 'GET'], ['/api/health', 'HEAD'], ['/', 'GET'], ['/missing-page', 'GET']]) {
      const raw = await rawResponse(BASE, pathname, method);
      assert.deepEqual(headerValues(raw, 'x-robots-tag'), ['noindex, nofollow'], `${method} ${pathname} should send exactly one valid robots header`);
    }
    const head = await rawResponse(BASE, '/api/health', 'HEAD');
    assert.equal(head.status, 200, 'HEAD /api/health should work for curl -sI style checks');
    assert.equal(head.body, '');
    const s = await fetch(BASE + '/');
    assert.equal(s.status, 200);
    assert.equal(s.headers.get('x-frame-options'), 'DENY');
    assert.match(s.headers.get('content-security-policy') || '', /script-src 'self'/);
    for (const p of ['/server.mjs', '/data/yishen.sqlite', '/.git/config', '/tests/security.test.mjs']) {
      const r = await fetch(BASE + p);
      assert.equal(r.status, 404, p + ' should not be served');
    }
  });

  await t.test('未登录不能读数据', async () => {
    for (const p of ['/api/state', '/api/security/audit', '/api/auth/sessions', '/api/admin/overview']) {
      const r = await fetch(BASE + p);
      assert.equal(r.status, 401, p);
    }
  });

  await t.test('注册：首个账号是管理员，密码只存 scrypt hash', async () => {
    const a = await A.register(A_EMAIL, A_PASS, 'Alpha');
    assert.equal(a.status, 201);
    assert.equal(a.data.user.role, 'admin');
    assert.ok(a.data.csrfToken);
    assert.ok(A.cookie.startsWith('ys_session='));
    assert.match(A.lastSetCookie.join('\n'), /HttpOnly/);
    assert.match(A.lastSetCookie.join('\n'), /SameSite=Lax/);
    assert.equal(a.data.user.password_hash, undefined);

    const b = await B.register(B_EMAIL, B_PASS, 'Beta');
    assert.equal(b.status, 201);
    assert.equal(b.data.user.role, 'user');

    const dup = new Client('dup', '10.9.0.13');
    const r = await dup.register(A_EMAIL, 'another-pass-123', 'Dup');
    assert.equal(r.status, 409);
    const weak = new Client('weak', '10.9.0.14');
    assert.equal((await weak.register('weak@example.test', '123', 'Weak')).status, 400);

    const db = new DatabaseSync(DB_FILE);
    const row = db.prepare('SELECT password_hash FROM users WHERE email = ?').get(A_EMAIL);
    db.close();
    assert.match(row.password_hash, /^scrypt\$/);
    assert.ok(!row.password_hash.includes(A_PASS));
  });

  await t.test('AI 真人上身图需要登录：未登录 401，不存在的 key 404', async () => {
    const key = 'a'.repeat(64);
    assert.equal((await fetch(BASE + '/api/ai/renders/' + key)).status, 401);
    assert.equal((await A.request('GET', '/api/ai/renders/' + key)).status, 404);
    assert.equal((await A.request('GET', '/api/ai/renders/not-a-valid-key')).status, 404);
    // 这个端点是图片，成功时不能走 JSON 包装；404 这里仍应返回 JSON 错误。
    const missing = await fetch(BASE + '/api/ai/renders/' + key, { headers: { cookie: A.cookie } });
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type') || '', /application\/json/);
  });

  const top = { id: 'it_alpha_top', code: 1, name: '白T', category: 'top', color: '白色', warmth: 2, occasions: ['日常'], note: '', photo: '', createdAt: Date.now() };
  const bottom = { id: 'it_beta_bottom', code: 2, name: '黑裤子', category: 'bottom', color: '黑色', warmth: 3, occasions: ['日常'], note: '', photo: '', createdAt: Date.now() };

  await t.test('写操作要 CSRF；不能越权读/删别人的数据', async () => {
    const noCsrf = await A.request('POST', '/api/items', { item: top }, { csrf: false });
    assert.equal(noCsrf.status, 403);
    assert.equal((await A.request('POST', '/api/items', { item: top })).status, 201);

    let st = (await A.request('GET', '/api/state')).data;
    assert.equal(st.items.length, 1);
    st = (await B.request('GET', '/api/state')).data;
    assert.equal(st.items.length, 0, 'B sees an empty wardrobe');

    // B 猜到了 A 的 id，也删不掉
    assert.equal((await B.request('DELETE', '/api/items/' + top.id)).status, 404);
    st = (await A.request('GET', '/api/state')).data;
    assert.equal(st.items.length, 1, 'A still has the item');
    assert.equal((await B.request('POST', '/api/items', { item: bottom })).status, 201);
    st = (await A.request('GET', '/api/state')).data;
    assert.equal(st.items.length, 1, 'A never sees B item');
    assert.equal(st.items[0].id, top.id);
  });

  await t.test('管理员总览：普通用户 403，管理员能看到审计', async () => {
    assert.equal((await B.request('GET', '/api/admin/overview')).status, 403);
    const r = await A.request('GET', '/api/admin/overview');
    assert.equal(r.status, 200);
    assert.equal(r.data.stats.users, 2);
    assert.equal(r.data.stats.items, 2);
    assert.ok(r.data.audits.some((a) => a.action === 'item.create' && a.email === A_EMAIL));
    assert.ok(r.data.audits.some((a) => a.action === 'item.create' && a.email === B_EMAIL));
    assert.ok(r.data.audits.some((a) => a.action === 'auth.login_failed') === false);
    const bAudit = await B.request('GET', '/api/security/audit');
    assert.equal(bAudit.status, 200);
    assert.ok(bAudit.data.audits.length > 0);
    assert.ok(bAudit.data.audits.every((a) => a.userId === B.user.id), 'own audit only');
  });

  await t.test('登录失败有记录和限流；错的密码不放过', async () => {
    assert.equal((await new Client('wrong', '10.9.0.15').login(A_EMAIL, 'wrong-password')).status, 401);
    const dum = new Client('locktest', '10.9.0.99');
    let last;
    for (let i = 0; i < 10; i++) last = await dum.login('nobody@example.test', 'wrong-password');
    assert.equal(last.status, 401);
    last = await dum.login('nobody@example.test', 'wrong-password');
    assert.equal(last.status, 429);
    const po = await A.request('GET', '/api/admin/overview');
    assert.ok(po.data.audits.some((a) => a.action === 'auth.login_failed' && a.detail === 'nobody@example.test'));
  });

  await t.test('修改密码 + 会话吊销', async () => {
    assert.equal((await B.request('POST', '/api/auth/password', { currentPassword: 'wrong', newPassword: 'new-pass-1234' })).status, 401);
    const changed = await B.request('POST', '/api/auth/password', { currentPassword: B_PASS, newPassword: 'beta-new-pass-456' });
    assert.equal(changed.status, 200);

    B2 = new Client('B2', '10.9.0.16');
    assert.equal((await B2.login(B_EMAIL, B_PASS)).status, 401, 'old password rejected');
    assert.equal((await B2.login(B_EMAIL, 'beta-new-pass-456')).status, 200);

    const ss = await B2.request('GET', '/api/auth/sessions');
    assert.ok(ss.data.sessions.length >= 2);
    assert.equal(ss.data.sessions.filter((s) => s.current).length, 1);
    const rev = await B2.request('POST', '/api/auth/sessions/revoke-others', {});
    assert.equal(rev.status, 200);
    assert.equal((await B.request('GET', '/api/auth/me')).status, 401, 'old session revoked');
    assert.equal((await B2.request('GET', '/api/auth/me')).status, 200, 'current session kept');

    // 管理员停用 → 该用户会话失效且不能登录；恢复后可登录
    assert.equal((await A.request('POST', `/api/admin/users/${B2.user.id}/disable`, { disabled: true })).status, 200);
    assert.equal((await B2.request('GET', '/api/auth/me')).status, 401);
    assert.equal((await B2.login(B_EMAIL, 'beta-new-pass-456')).status, 403);
    assert.equal((await A.request('POST', `/api/admin/users/${B2.user.id}/disable`, { disabled: false })).status, 200);
    assert.equal((await B2.login(B_EMAIL, 'beta-new-pass-456')).status, 200);

    // 昵称修改
    const prof = await B2.request('PATCH', '/api/me', { name: 'Beta 2' });
    assert.equal(prof.status, 200);
    assert.equal(prof.data.user.name, 'Beta 2');
  });

  await t.test('身材档案可选保存、严格校验、可清除，且不保存体重', async () => {
    const P = new Client('P', '10.9.0.20');
    assert.equal((await P.login(A_EMAIL, A_PASS)).status, 200);
    const badHeight = await P.request('PATCH', '/api/meta', { key: 'bodyProfile', value: { height: 999 } });
    assert.equal(badHeight.status, 400);
    assert.equal((await P.request('PATCH', '/api/meta', { key: 'bodyProfile', value: { shape: 'banana' } })).status, 400);
    assert.equal((await P.request('PATCH', '/api/meta', { key: 'bodyProfile', value: { fit: 'x' } })).status, 400);

    const saved = await P.request('PATCH', '/api/meta', { key: 'bodyProfile', value: { height: 170, shape: 'pear', fit: 'tailored', weight: 45 } });
    assert.equal(saved.status, 200);
    assert.deepEqual({ height: saved.data.bodyProfile.height, shape: saved.data.bodyProfile.shape, fit: saved.data.bodyProfile.fit }, { height: 170, shape: 'pear', fit: 'tailored' });
    assert.equal('weight' in saved.data.bodyProfile, false, '体重不应被保存');
    assert.ok(saved.data.bodyProfile.updatedAt > 0);

    const st = (await P.request('GET', '/api/state')).data;
    assert.equal(st.meta.bodyProfile.height, 170);
    assert.equal((await B2.request('GET', '/api/state')).data.meta.bodyProfile, undefined, '别的账号看不到档案');

    const cleared = await P.request('PATCH', '/api/meta', { key: 'bodyProfile', value: {} });
    assert.equal(cleared.status, 200);
    assert.deepEqual(cleared.data.bodyProfile, {});
    assert.equal((await P.request('GET', '/api/state')).data.meta.bodyProfile?.height, undefined);
  });

  await t.test('outfit / wear 状态操作以及删除单品的级联', async () => {
    const A2 = new Client('A2', '10.9.0.17');
    assert.equal((await A2.login(A_EMAIL, A_PASS)).status, 200);
    const bottomA = { ...bottom, id: 'it_alpha_bottom', code: 2 };
    assert.equal((await A2.request('POST', '/api/items', { item: bottomA })).status, 201);
    const outfit = { id: 'out_alpha_1', itemIds: [top.id, bottomA.id], temp: 18, scene: '日常', createdAt: Date.now(), wornDates: [], signature: 'sig1' };
    assert.equal((await A2.request('POST', '/api/outfits', { outfit })).status, 201);
    const wear = await A2.request('POST', '/api/outfits/out_alpha_1/wear', { date: '2026-12-26' });
    assert.equal(wear.status, 200);
    assert.ok(wear.data.outfit.wornDates.includes('2026-12-26'));
    assert.equal(wear.data.meta.wearLog.length, 1);

    // 日历排期只写 calendarPlan，不等于真正穿过。
    assert.equal((await A2.request('POST', '/api/calendar', { date: '2026-02-30', outfitId: 'out_alpha_1' })).status, 400);
    assert.equal((await A2.request('POST', '/api/calendar', { date: '2026-12-27', outfitId: 'missing' })).status, 404);
    const plan = await A2.request('POST', '/api/calendar', { date: '2026-12-27', outfitId: 'out_alpha_1' });
    assert.equal(plan.status, 200);
    assert.deepEqual(plan.data.meta.calendarPlan, [{ date: '2026-12-27', outfitId: 'out_alpha_1' }]);
    let plannedState = (await A2.request('GET', '/api/state')).data;
    assert.ok(!plannedState.outfits[0].wornDates.includes('2026-12-27'), '排期不应计入穿过');
    assert.equal(plannedState.meta.wearLog.length, 1);

    // 真正穿在排期那天：排期清掉，穿着记录写进去。
    const planWear = await A2.request('POST', '/api/outfits/out_alpha_1/wear', { date: '2026-12-27' });
    assert.equal(planWear.status, 200);
    assert.equal((planWear.data.meta.calendarPlan || []).length, 0);
    assert.ok((planWear.data.meta.wearLog || []).some((x) => x.date === '2026-12-27'));

    // 再排到另一天，验证删单品/删搭配时排期一起清掉。
    assert.equal((await A2.request('POST', '/api/calendar', { date: '2026-12-28', outfitId: 'out_alpha_1' })).status, 200);
    let st = (await A2.request('GET', '/api/state')).data;
    assert.equal(st.outfits.length, 1);

    // 删掉 bottom：那套只剩 1 件 → 自动删搭配 + 清掉穿着记录
    const del = await A2.request('DELETE', '/api/items/' + bottomA.id);
    assert.equal(del.status, 200);
    assert.equal(del.data.state.outfits.length, 0);
    assert.equal((del.data.state.meta.wearLog || []).length, 0);
    assert.equal((del.data.state.meta.calendarPlan || []).length, 0);
    st = (await B2.request('GET', '/api/state')).data;
    assert.equal(st.items.length, 1, 'B state untouched');
  });

  await t.test('删除账号：需要密码；删完就不能登录、数据清空', async () => {
    const C = new Client('C', '10.9.0.18');
    const ce = 'gamma@example.test';
    assert.equal((await C.register(ce, 'gamma-pass-123', 'Gamma')).status, 201);
    assert.equal((await C.request('POST', '/api/items', { item: top })).status, 201);
    assert.equal((await C.request('POST', '/api/auth/delete-account', { password: 'wrong' })).status, 401);
    assert.equal((await C.request('POST', '/api/auth/delete-account', { password: 'gamma-pass-123' })).status, 200);
    assert.equal(C.cookie, '');
    assert.equal((await C.request('GET', '/api/auth/me')).status, 401);
    assert.equal((await new Client('C2', '10.9.0.19').login(ce, 'gamma-pass-123')).status, 401);
    const ov = await A.request('GET', '/api/admin/overview');
    assert.equal(ov.data.stats.users, 2);
    assert.ok(!ov.data.audits.some((a) => a.email === ce));
  });
});


test('回归：同一套搭配 15 秒内重复保存只留 1 套；自己的 Base URL 不能指向内网', async () => {
  const R = new Client('R', '10.9.0.98');
  const email = `reg-${Date.now()}@example.test`;
  assert.equal((await R.register(email, 'reg-pass-12345', 'Reg')).status, 201);
  const mk = (id, code, category) => ({ id, code, name: '回归' + category, category, color: '白色', warmth: 3, occasions: ['日常'], note: '', photo: '', createdAt: Date.now() });
  assert.equal((await R.request('POST', '/api/items', { item: mk('reg-top', 1, 'top') })).status, 201);
  assert.equal((await R.request('POST', '/api/items', { item: mk('reg-bottom', 2, 'bottom') })).status, 201);
  const o1 = { id: 'reg-outfit-1', itemIds: ['reg-top', 'reg-bottom'], temp: 10, scene: '日常', createdAt: Date.now(), wornDates: [], signature: 'reg-top|reg-bottom' };
  const o2 = { ...o1, id: 'reg-outfit-2' };
  assert.equal((await R.request('POST', '/api/outfits', { outfit: o1 })).status, 201);
  const dup = await R.request('POST', '/api/outfits', { outfit: o2 });
  assert.equal(dup.status, 200);
  assert.equal(dup.data.deduplicated, true);
  const st = (await R.request('GET', '/api/state')).data;
  assert.equal(st.outfits.length, 1, 'rapid duplicate outfit save must produce one outfit');

  for (const bad of ['http://127.0.0.1:5173', 'http://localhost:1234', 'http://169.254.169.254', 'http://10.0.0.2']) {
    const r = await R.request('PUT', '/api/ai/config', { baseUrl: bad, apiKey: 'sk-test', visionModel: 'qwen3-vl-plus', imageModel: 'qwen-image-2.1-pro' });
    assert.equal(r.status, 400, 'should block ' + bad);
  }
  const good = await R.request('PUT', '/api/ai/config', { baseUrl: 'https://example.com', apiKey: 'sk-test', visionModel: 'qwen3-vl-plus', imageModel: 'qwen-image-2.1-pro' });
  assert.equal(good.status, 200);
  // 配了自己的模型后，AI 状态必须显示为已就绪，而不是“官方未配置”。
  const ownStatus = await R.request('GET', '/api/ai/status');
  assert.equal(ownStatus.status, 200);
  assert.equal(ownStatus.data.ready, true);
  assert.equal(ownStatus.data.official, false);
  assert.equal(ownStatus.data.label, '我的模型');
  assert.equal(ownStatus.data.ownConfigured, true);
  assert.equal(ownStatus.data.visionModel, 'qwen3-vl-plus');
  assert.equal(ownStatus.data.imageModel, 'qwen-image-2.1-pro');
  assert.equal(ownStatus.data.limit, 0);
  assert.ok(!JSON.stringify(ownStatus.data).includes('sk-test'), '状态接口不能泄露 API Key');
  const cfg = await R.request('GET', '/api/ai/config');
  assert.equal(cfg.status, 200);
  assert.ok(!JSON.stringify(cfg.data).includes('sk-test'), '配置接口不能回传完整 API Key');
  const noOwn = (await R.request('DELETE', '/api/ai/config')).status;
  assert.equal(noOwn, 200);
  const backStatus = await R.request('GET', '/api/ai/status');
  assert.equal(backStatus.data.ownConfigured, false);
  assert.equal(backStatus.data.official, true);
});

/* ==================== 本轮新增：注册限流 / 弱密码 / AI 额度 / 单品编号 ==================== */

test('S1 注册限流：同 IP 每小时最多 5 次，失败请求也计数；真实 IP 只信本机代理头', async (t) => {
  // 默认配置（不设 YISHEN_REG_LIMIT_PER_HOUR）应为 5 次/小时。
  const srv = await startServer();
  t.after(() => srv.close());
  const reg = (client, email, password = 'Strong-pass-9451') => client.register(email, password, 'Reg');

  // CF-Connecting-IP 区分真实客户端；前 5 次成功，第 6 次 429。
  const ipA = '203.0.113.10';
  const cA = new Client('regA', '198.51.100.1', srv.base, { 'cf-connecting-ip': ipA });
  for (let i = 0; i < 5; i++) {
    assert.equal((await reg(cA, `reg-a-${i}@example.test`)).status, 201, `第 ${i + 1} 次注册应成功`);
  }
  const sixth = await reg(cA, 'reg-a-5@example.test');
  assert.equal(sixth.status, 429);
  assert.match(sixth.data.message, /注册/);
  assert.match(sixth.data.message, /5/);
  // 超限后哪怕请求本身非法也仍是 429（先计数/限流，不能靠换 body 绕过）。
  assert.equal((await reg(cA, 'not-an-email', '123')).status, 429);

  // CF-Connecting-IP 优先于 X-Forwarded-For：同 XFF、不同 CF IP 的客户端独立计数。
  const cB = new Client('regB', '198.51.100.1', srv.base, { 'cf-connecting-ip': '203.0.113.11' });
  assert.equal((await reg(cB, 'reg-b-0@example.test')).status, 201);

  // 没有 CF 头时用 X-Forwarded-For 的首个 IP。
  const cC = new Client('regC', '198.51.100.77', srv.base);
  for (let i = 0; i < 5; i++) assert.equal((await reg(cC, `reg-c-${i}@example.test`)).status, 201);
  assert.equal((await reg(cC, 'reg-c-5@example.test')).status, 429);
  const cD = new Client('regD', '198.51.100.78', srv.base);
  assert.equal((await reg(cD, 'reg-d-0@example.test')).status, 201);

  // 失败请求也占额度：5 次弱密码失败后，第 6 次用合规密码也没机会。
  const cE = new Client('regE', '198.51.100.20', srv.base, { 'cf-connecting-ip': '203.0.113.20' });
  for (let i = 0; i < 5; i++) {
    assert.equal((await reg(cE, `reg-e-${i}@example.test`, '12345678')).status, 400);
  }
  assert.equal((await reg(cE, 'reg-e-final@example.test')).status, 429);

  // 审计里记录的是 CF 真实 IP，而不是把所有人算成 127.0.0.1。
  const db = new DatabaseSync(srv.dbFile);
  const rows = db.prepare("SELECT ip FROM audit_logs WHERE action = 'auth.register'").all();
  db.close();
  assert.ok(rows.some((r) => r.ip === ipA), 'audit ip should be the CF-Connecting-IP');
  assert.ok(rows.every((r) => r.ip !== '127.0.0.1'), 'clients must not collapse to loopback');

  // 环境变量覆盖：调低为 2 生效。
  const lowered = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '2' });
  t.after(() => lowered.close());
  const cL = new Client('regLow', '198.51.100.210', lowered.base);
  assert.equal((await reg(cL, 'reg-low-0@example.test')).status, 201);
  assert.equal((await reg(cL, 'reg-low-1@example.test')).status, 201);
  assert.equal((await reg(cL, 'reg-low-2@example.test')).status, 429);

  // 环境变量覆盖：0 = 关闭（供自动化测试/特殊部署使用）。
  const off = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0' });
  t.after(() => off.close());
  const cO = new Client('regOff', '198.51.100.200', off.base);
  for (let i = 0; i < 7; i++) {
    assert.equal((await reg(cO, `reg-off-${i}@example.test`)).status, 201, 'limit disabled should allow >5');
  }

  // 非 loopback 直连时不能信客户端伪造的代理头：用本机局域网地址连接，socket 地址不是 127.0.0.1。
  const lan = Object.values(os.networkInterfaces()).flat().find((a) => a && a.family === 'IPv4' && !a.internal);
  if (lan) {
    const direct = await startServer({ HOST: '0.0.0.0' });
    t.after(() => direct.close());
    const directBase = `http://${lan.address}:${direct.port}`;
    const post = (headers, email) => fetch(directBase + '/api/auth/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ email, password: 'Strong-pass-9451', name: 'Direct' }),
    });
    for (let i = 0; i < 5; i++) {
      // 每次伪造不同的 XFF / CF 头，服务端只应按 socket 地址计数。
      const r = await post({ 'x-forwarded-for': `198.51.100.${i + 1}`, 'cf-connecting-ip': `203.0.113.${i + 1}` }, `direct-${i}@example.test`);
      assert.equal(r.status, 201, 'direct registration should be counted under the socket address');
    }
    const blocked = await post({ 'x-forwarded-for': '198.51.100.99', 'cf-connecting-ip': '203.0.113.99' }, 'direct-6@example.test');
    assert.equal(blocked.status, 429, 'forged proxy headers from a non-loopback client must not bypass the limit');
    const directDb = new DatabaseSync(direct.dbFile);
    const last = directDb.prepare("SELECT ip FROM audit_logs WHERE action = 'auth.register' ORDER BY id DESC LIMIT 1").get();
    directDb.close();
    assert.equal(last.ip, lan.address, 'non-loopback requests must be recorded with the socket address');
  } else {
    t.diagnostic('no non-loopback IPv4 interface; skipped direct-connection spoof test');
  }
});

test('S1 弱密码：注册/改密拒绝纯数字、常见弱口令；老用户仍可登录', async (t) => {
  // 关闭注册限流，方便同一 IP 连续尝试多个弱密码。
  const srv = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0' });
  t.after(() => srv.close());

  const weakPasswords = [
    '12345678', '11111111', '1234567890', 'password', 'Password1', 'P@ssw0rd',
    'qwerty123', 'abc12345', 'a1234567', '1q2w3e4r', 'abcdefgh', 'abcdefg1',
    'password12345', 'abc12345678', '12345678a', '12345678!', 'aaaaaaaa',
  ];
  let n = 0;
  for (const pw of weakPasswords) {
    const c = new Client('weak' + n, `198.51.100.${30 + n}`, srv.base);
    const r = await c.register(`weak-${n}@example.test`, pw, 'Weak');
    assert.equal(r.status, 400, `weak password should be rejected: ${pw}`);
    assert.match(r.data.message, /密码/, 'error should explain the password rule');
    assert.match(r.data.message, /至少 8 位/);
    assert.match(r.data.message, /字母/);
    assert.match(r.data.message, /数字/);
    n++;
  }

  // 合规的强密码可以注册。
  const strong = new Client('strong', '198.51.100.60', srv.base);
  assert.equal((await strong.register('strong@example.test', 'Alpha-pass-123', 'Strong')).status, 201);

  // 改密同样拒绝弱密码，且不改变原密码；强密码可以改成功。
  const weakChange = await strong.request('POST', '/api/auth/password', { currentPassword: 'Alpha-pass-123', newPassword: '12345678' });
  assert.equal(weakChange.status, 400);
  assert.match(weakChange.data.message, /至少 8 位/);
  const stillLogin = await new Client('loginOld', '198.51.100.61', srv.base).login('strong@example.test', 'Alpha-pass-123');
  assert.equal(stillLogin.status, 200, 'failed weak change must not alter the old password');
  const changed = await strong.request('POST', '/api/auth/password', { currentPassword: 'Alpha-pass-123', newPassword: 'Beta-strong-456' });
  assert.equal(changed.status, 200);
  assert.equal((await new Client('loginNew', '198.51.100.63', srv.base).login('strong@example.test', 'Beta-strong-456')).status, 200);

  // 登录逻辑不变：直接写入一个旧版弱密码（12345678）的账号，仍可正常登录。
  const db = new DatabaseSync(srv.dbFile);
  const t0 = Date.now();
  db.prepare('INSERT INTO users (id,email,name,password_hash,role,disabled,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('usr_legacy_weak', 'legacy@example.test', 'Legacy', legacyWeakHash('12345678'), 'user', 0, t0, t0);
  db.prepare('INSERT INTO states (user_id,data,version,updated_at) VALUES (?,?,1,?)')
    .run('usr_legacy_weak', JSON.stringify({ items: [], outfits: [], meta: {} }), t0);
  db.close();
  const legacy = await new Client('legacyLogin', '198.51.100.62', srv.base).login('legacy@example.test', '12345678');
  assert.equal(legacy.status, 200, 'legacy weak password must still be able to log in');
});

test('C AI 额度：全局 9/天 + 普通 2/天 + 新号 1/天 硬上限；并发不超发，失败退回，自配 Key 不占官方额度', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({
    YISHEN_REG_LIMIT_PER_HOUR: '0',
    // 全部指向本机 mock：不消耗任何真实 AI 额度，也不访问外网。
    YISHEN_AI_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
    YISHEN_AI_KEY: 'test-key-not-real',
    YISHEN_AI_VISION_MODEL: 'mock-vision',
    YISHEN_AI_IMAGE_MODEL: 'mock-image',
    YISHEN_AI_DAILY_LIMIT: '9',
    YISHEN_AI_USER_DAILY_LIMIT: '2',
    YISHEN_AI_NEW_USER_DAILY_LIMIT: '1',
  });
  t.after(async () => {
    await srv.close();
    await new Promise((resolve) => mock.server.close(resolve));
  });

  const IMG = 'data:image/png;base64,' + TINY_PNG_B64;
  const register = async (name, xff, email) => {
    const c = new Client(name, xff, srv.base);
    const r = await c.register(email, 'Alpha-pass-123', name);
    assert.equal(r.status, 201, `${name} should register`);
    return c;
  };
  const aiStatus = async (c) => (await c.request('GET', '/api/ai/status')).data;
  const recognize = (c) => c.request('POST', '/api/ai/recognize', { image: IMG });

  // 第一个账号是管理员：不额外收紧，但仍受全局 9 次约束。
  const admin = await register('aiAdmin', '198.51.100.101', 'ai-admin@example.test');
  assert.equal(admin.user.role, 'admin');
  let s = await aiStatus(admin);
  assert.equal(s.ready, true);
  assert.equal(s.limit, 9, 'admin is bounded only by the global limit');
  assert.equal(s.remaining, 9);
  assert.equal(s.used, 0);
  assert.equal(s.globalUsed, 0);
  assert.equal(s.globalLimit, 9);

  // 新注册普通账号：1 次/天；第 2 次直接 429，且不调用上游。
  const N = await register('aiNew', '198.51.100.102', 'ai-new@example.test');
  s = await aiStatus(N);
  assert.equal(s.limit, 1);
  assert.equal(s.remaining, 1);
  assert.equal((await recognize(N)).status, 200);
  s = await aiStatus(N);
  assert.equal(s.used, 1);
  assert.equal(s.remaining, 0);
  const n2 = await recognize(N);
  assert.equal(n2.status, 429);
  assert.match(n2.data.message, /新注册账号首日最多使用 1 次/);
  assert.equal(mock.state.calls.length, 1, 'over-limit request must not reach upstream AI');

  // 注册超过 24 小时的普通账号：2 次/天。
  const O = await register('aiOld', '198.51.100.103', 'ai-old@example.test');
  backdateUser(srv.dbFile, 'ai-old@example.test');
  s = await aiStatus(O);
  assert.equal(s.limit, 2);
  assert.equal((await recognize(O)).status, 200);
  assert.equal((await recognize(O)).status, 200);
  s = await aiStatus(O);
  assert.equal(s.used, 2);
  assert.equal(s.remaining, 0);
  const o3 = await recognize(O);
  assert.equal(o3.status, 429);
  assert.match(o3.data.message, /每个账号每天最多 2 次/);

  // 再来一个新账号用掉 1 次（全局已用 4）。
  const P = await register('aiP', '198.51.100.104', 'ai-p@example.test');
  assert.equal((await recognize(P)).status, 200);
  assert.equal(mock.state.calls.length, 4);

  // 上游失败要退回预占额度：失败后 used 仍为 0、remaining 恢复为 1；之后成功只计 1 次。
  const Q = await register('aiQ', '198.51.100.105', 'ai-q@example.test');
  mock.state.fail = true;
  const qFail = await recognize(Q);
  assert.equal(qFail.status, 502);
  s = await aiStatus(Q);
  assert.equal(s.used, 0, 'failed AI call must not consume quota');
  assert.equal(s.remaining, 1);
  mock.state.fail = false;
  assert.equal((await recognize(Q)).status, 200);
  s = await aiStatus(Q);
  assert.equal(s.used, 1);
  assert.equal(s.remaining, 0);
  assert.equal(mock.state.calls.length, 6);

  // 并发 5 个请求、账号上限 2：只允许 2 个成功，其余 429；不会因为先检查后扣费而超发。
  const S = await register('aiS', '198.51.100.106', 'ai-s@example.test');
  backdateUser(srv.dbFile, 'ai-s@example.test');
  mock.state.delayMs = 80;
  const many = await Promise.all(Array.from({ length: 5 }, () => recognize(S)));
  mock.state.delayMs = 0;
  const okCount = many.filter((r) => r.status === 200).length;
  const blocked = many.filter((r) => r.status === 429);
  assert.equal(okCount, 2, 'per-user hard cap must hold under concurrency');
  assert.equal(blocked.length, 3);
  assert.ok(blocked.every((r) => /每个账号每天最多 2 次/.test(r.data.message)), 'blocked requests should get the per-user cap message');
  s = await aiStatus(S);
  assert.equal(s.used, 2);
  assert.equal(s.remaining, 0);
  assert.equal(mock.state.calls.length, 8);

  // 管理员再用 2 次把全局 9 次用满；之后管理员也被全局上限挡住。
  assert.equal((await recognize(admin)).status, 200);
  assert.equal((await recognize(admin)).status, 200);
  s = await aiStatus(admin);
  assert.equal(s.used, 2);
  assert.equal(s.remaining, 0);
  assert.equal(s.globalUsed, 9);
  assert.equal(mock.state.calls.length, 10);
  const aBlocked = await recognize(admin);
  assert.equal(aBlocked.status, 429);
  assert.match(aBlocked.data.message, /全站共享的官方 AI 额度/);
  assert.equal(mock.state.calls.length, 10, 'global limit must block before calling upstream');
  s = await aiStatus(admin);
  assert.equal(s.globalUsed, 9);
  assert.equal(s.used, 2);

  // 自配 Key 的行为保持：不占官方额度，也不受官方/全站额度限制。
  const R = await register('aiOwn', '198.51.100.107', 'ai-own@example.test');
  const db = new DatabaseSync(srv.dbFile);
  db.prepare('INSERT INTO ai_user_models (user_id,base_url,api_key,vision_model,image_model,updated_at) VALUES (?,?,?,?,?,?)')
    .run(R.user.id, `http://127.0.0.1:${mock.port}/v1`, 'sk-own-test-not-real', 'mock-own-vision', 'mock-own-image', Date.now());
  db.close();
  s = await aiStatus(R);
  assert.equal(s.ready, true);
  assert.equal(s.official, false);
  assert.equal(s.ownConfigured, true);
  assert.equal(s.limit, 0);
  assert.equal(s.remaining, 0);
  assert.equal((await recognize(R)).status, 200, 'own-key call must not be blocked by official quota');
  assert.equal(mock.state.calls.length, 11);
  assert.equal((await aiStatus(admin)).globalUsed, 9, 'own-key call must not consume official quota');

  // 统计准确：ai_usage 总计 9，按账号分别是 admin 2 / N 1 / O 2 / P 1 / Q 1 / S 2 / R 0。
  const db2 = new DatabaseSync(srv.dbFile);
  const total = db2.prepare('SELECT COALESCE(SUM(count),0) AS c FROM ai_usage').get().c;
  const perUser = Object.fromEntries(
    db2.prepare('SELECT u.email AS email, COALESCE(SUM(a.count),0) AS c FROM users u LEFT JOIN ai_usage a ON a.user_id = u.id GROUP BY u.id').all()
      .map((r) => [r.email, r.c]),
  );
  db2.close();
  assert.equal(total, 9);
  assert.deepEqual(
    {
      admin: perUser['ai-admin@example.test'], n: perUser['ai-new@example.test'], o: perUser['ai-old@example.test'],
      p: perUser['ai-p@example.test'], q: perUser['ai-q@example.test'], s: perUser['ai-s@example.test'], r: perUser['ai-own@example.test'],
    },
    { admin: 2, n: 1, o: 2, p: 1, q: 1, s: 2, r: 0 },
  );
  // 审计只记录真正成功的调用：O 成功 2 次，第 3 次 429 不应写 ai.recognize。
  const oAudit = await O.request('GET', '/api/security/audit');
  assert.equal(oAudit.status, 200);
  assert.equal(oAudit.data.audits.filter((a) => a.action === 'ai.recognize').length, 2);

  // 管理员总览能看到当前生效的 limits，但不会暴露 Key。
  const overview = await admin.request('GET', '/api/admin/overview');
  assert.equal(overview.status, 200);
  assert.equal(overview.data.ai.dailyLimit, 9);
  assert.equal(overview.data.ai.userDailyLimit, 2);
  assert.equal(overview.data.ai.newUserDailyLimit, 1);
  assert.ok(!JSON.stringify(overview.data.ai).includes('test-key-not-real'));
});

test('P10 单品编号：创建即分配、唯一、稳定；更新/示例/导入不改乱已有编号', async (t) => {
  const srv = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0' });
  t.after(() => srv.close());
  const c = new Client('codes', '198.51.100.150', srv.base);
  assert.equal((await c.register('codes@example.test', 'Alpha-pass-123', 'Codes')).status, 201);
  const mk = (id, extra = {}) => ({
    id, name: '单品' + id, category: 'top', color: '白色', warmth: 2, occasions: ['日常'], note: '', photo: '',
    createdAt: Date.now(), ...extra,
  });
  const postItem = (id, extra) => c.request('POST', '/api/items', { item: mk(id, extra) });

  let r = await postItem('c1');
  assert.equal(r.status, 201);
  assert.equal(r.data.item.code, 1, 'first item gets code 1 immediately');
  r = await postItem('c2', { code: 0 });
  assert.equal(r.data.item.code, 2, 'code 0/missing gets the next code');
  r = await postItem('c3', { code: 26 });
  assert.equal(r.data.item.code, 26, 'valid client code does not conflict and is kept');
  r = await postItem('c4', { code: 26 });
  assert.equal(r.data.item.code, 27, 'duplicate client code must not be reused');
  r = await postItem('c5', { code: 5 });
  assert.equal(r.data.item.code, 5, 'unused client code is kept');
  r = await postItem('c6');
  assert.equal(r.data.item.code, 28, 'auto code continues after the largest code');
  r = await postItem('c6');
  assert.equal(r.status, 200);
  assert.equal(r.data.item.code, 28, 'repeated create (update) must not change the code');

  // 更新时客户端传别的 code 也不改原编号。
  r = await postItem('c3', { code: 100, name: '改名后的单品' });
  assert.equal(r.status, 200);
  assert.equal(r.data.item.code, 26);
  assert.equal(r.data.item.name, '改名后的单品');
  r = await postItem('c3', { code: 999 });
  assert.equal(r.data.item.code, 26);

  // 更新请求里的 100/999 不能影响后续自动编号。
  r = await postItem('c7');
  assert.equal(r.data.item.code, 29);

  let st = (await c.request('GET', '/api/state')).data;
  let codes = st.items.map((x) => x.code);
  assert.equal(st.items.length, 7);
  assert.ok(codes.every((x) => Number.isInteger(x) && x > 0), 'every item has a positive integer code');
  assert.equal(new Set(codes).size, codes.length, 'codes are unique within a user');

  // 示例数据：客户端传的 1/2/3 首次保留；第二套示例全部冲突时自动顺延，不重复。
  const v = new Client('codesSample', '198.51.100.151', srv.base);
  assert.equal((await v.register('codes-sample@example.test', 'Alpha-pass-123', 'Sample')).status, 201);
  const sample = (prefix, codesIn) => codesIn.map((code, i) => mk(`${prefix}${i + 1}`, { code }));
  r = await v.request('POST', '/api/items/sample', { items: sample('v', [1, 2, 3]) });
  assert.equal(r.status, 200);
  assert.equal(r.data.added, 3);
  let vs = (await v.request('GET', '/api/state')).data;
  assert.deepEqual(vs.items.map((x) => x.code), [1, 2, 3]);
  r = await v.request('POST', '/api/items/sample', { items: sample('w', [1, 2, 3]) });
  assert.equal(r.status, 200);
  vs = (await v.request('GET', '/api/state')).data;
  codes = vs.items.map((x) => x.code);
  assert.equal(vs.items.length, 6);
  assert.deepEqual(codes.slice(3), [4, 5, 6], 'conflicting sample codes are reassigned after the max');
  assert.equal(new Set(codes).size, codes.length);

  // 导入：重复/缺失 code 也会被修复成唯一正整数。
  r = await v.request('POST', '/api/import', { items: [mk('i1', { code: 5 }), mk('i2', { code: 5 }), mk('i3')], outfits: [], meta: {} });
  assert.equal(r.status, 200);
  const imported = r.data.state.items.map((x) => x.code);
  assert.equal(new Set(imported).size, imported.length, 'imported codes must be unique');
  assert.ok(imported.every((x) => Number.isInteger(x) && x > 0));
});

test('C AI 额度覆盖抠图/试穿：失败退回、缓存命中不扣额度、超限不调用上游', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({
    YISHEN_REG_LIMIT_PER_HOUR: '0',
    YISHEN_AI_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
    YISHEN_AI_KEY: 'test-key-not-real',
    YISHEN_AI_VISION_MODEL: 'mock-vision',
    YISHEN_AI_IMAGE_MODEL: 'mock-image',
    YISHEN_AI_DAILY_LIMIT: '5',
    YISHEN_AI_USER_DAILY_LIMIT: '2',
    YISHEN_AI_NEW_USER_DAILY_LIMIT: '2',
  });
  t.after(async () => {
    await srv.close();
    await new Promise((resolve) => mock.server.close(resolve));
  });
  const IMG = 'data:image/png;base64,' + TINY_PNG_B64;
  // 第一个账号是管理员；这里用第二个普通账号验证按用户上限。
  const admin = new Client('imgAdmin', '198.51.100.170', srv.base);
  assert.equal((await admin.register('img-admin@example.test', 'Alpha-pass-123', 'Admin')).status, 201);
  assert.equal(admin.user.role, 'admin');
  const U = new Client('imgUser', '198.51.100.171', srv.base);
  assert.equal((await U.register('img-user@example.test', 'Alpha-pass-123', 'User')).status, 201);
  const aiStatus = async () => (await U.request('GET', '/api/ai/status')).data;

  let s = await aiStatus();
  assert.equal(s.limit, 2);
  assert.equal(s.remaining, 2);

  // 抠图成功：扣 1 次。
  let r = await U.request('POST', '/api/ai/cutout', { image: IMG, name: '测试上衣' });
  assert.equal(r.status, 200);
  assert.match(r.data.image, /^data:image\/png;base64,/);
  s = await aiStatus();
  assert.equal(s.used, 1);
  assert.equal(s.remaining, 1);
  assert.equal(mock.state.calls.length, 1);

  // 抠图上游失败：预占的额度退回。
  mock.state.fail = true;
  r = await U.request('POST', '/api/ai/cutout', { image: IMG, name: '测试上衣' });
  assert.equal(r.status, 502);
  s = await aiStatus();
  assert.equal(s.used, 1, 'failed cutout must refund its reservation');
  assert.equal(s.remaining, 1);
  mock.state.fail = false;

  // 试穿成功：第 2 次额度用满并写入缓存。
  const tryonBody = { modelId: VIRTUAL_MODELS[0].id, itemIds: ['probe-item'], garments: [IMG] };
  r = await U.request('POST', '/api/ai/tryon', tryonBody);
  assert.equal(r.status, 200);
  assert.match(r.data.image, /^data:image\/png;base64,/);
  assert.ok(r.data.renderKey, 'virtual model tryon should return a render cache key');
  s = await aiStatus();
  assert.equal(s.used, 2);
  assert.equal(s.remaining, 0);
  assert.equal(mock.state.calls.length, 3);

  // 同一套 + 同一模特命中缓存：不调用上游、不扣额度（即使额度已满也能取缓存）。
  r = await U.request('POST', '/api/ai/tryon', tryonBody);
  assert.equal(r.status, 200);
  assert.equal(r.data.cached, true);
  assert.equal(mock.state.calls.length, 3);
  s = await aiStatus();
  assert.equal(s.used, 2);

  // force 重生成需要额度：已超限 → 429，且不调用上游。
  r = await U.request('POST', '/api/ai/tryon', { ...tryonBody, force: true });
  assert.equal(r.status, 429);
  assert.match(r.data.message, /最多(?:使用)? 2 次/);
  assert.equal(mock.state.calls.length, 3);
  s = await aiStatus();
  assert.equal(s.used, 2);
  assert.equal(s.remaining, 0);

  // 统计：2 次成功（cutout 1 + tryon 1），失败的那次不在 ai_usage 也不在审计里。
  const db = new DatabaseSync(srv.dbFile);
  const kinds = db.prepare('SELECT kind, count FROM ai_usage WHERE user_id = ? ORDER BY kind').all(U.user.id);
  db.close();
  assert.deepEqual(kinds.map((x) => [x.kind, x.count]), [['cutout', 1], ['tryon', 1]]);
  const audit = (await U.request('GET', '/api/security/audit')).data.audits;
  assert.equal(audit.filter((a) => a.action === 'ai.cutout').length, 1);
  assert.equal(audit.filter((a) => a.action === 'ai.tryon').length, 1);
});
