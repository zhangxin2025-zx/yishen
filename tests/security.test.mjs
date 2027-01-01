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
    // 生产默认禁止自配模型访问本机/内网；只有明确开启测试开关才放行本机 mock。
    YISHEN_AI_ALLOW_PRIVATE_TEST: '',
    NODE_ENV: '',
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
const A_EMAIL = 'alpha@example.test';
const B_EMAIL = 'beta@example.test';
const A_PASS = 'alpha-pass-123';
const B_PASS = 'beta-pass-123';
const CHILD = spawn(process.execPath, ['server.mjs'], {
  cwd: ROOT,
  // 共享测试 server 关闭注册限流（限流行为由下面的专用 server 覆盖），避免用例间互相污染。
  // S2：管理员由 YISHEN_ADMIN_EMAIL 显式指定，不再依赖“第一个注册账号”；这里指定 A 的邮箱。
  env: {
    ...cleanEnv(), PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: DB_FILE,
    YISHEN_REG_LIMIT_PER_HOUR: '0', YISHEN_ADMIN_EMAIL: A_EMAIL,
  },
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
  raw(pathname, { method = 'GET', headers = {} } = {}) {
    const h = { ...headers };
    if (this.cookie) h.cookie = this.cookie;
    return fetch(this.base + pathname, { method, headers: h });
  }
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
  return { base, port, child, dbFile, tmp, close, output: () => out };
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

const A = new Client('A', '10.9.0.11');
const B = new Client('B', '10.9.0.12');
let B2;

test('v0.2 API：账号隔离、会话、审计、管理员', async (t) => {
  await t.test('健康检查 / 安全头 / 敏感文件不暴露', async () => {
    const h = await fetch(BASE + '/api/health');
    assert.equal(h.status, 200);
    const hj = await h.json();
    assert.equal(hj.ok, true);
    // S6：健康检查不暴露页面版本；E4 只额外带上构建号（git 短号 + 发布时间）。
    assert.equal('version' in hj, false, 'health must not expose version');
    assert.equal(JSON.stringify(Object.keys(hj).sort()), JSON.stringify(['build', 'ok', 'time']));
    assert.match(hj.build, /^[A-Za-z0-9._-]+$/, 'health build must be a safe build id');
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

  await t.test('注册：仅 YISHEN_ADMIN_EMAIL 指定邮箱是管理员，密码只存 scrypt hash', async () => {
    const a = await A.register(A_EMAIL, A_PASS, 'Alpha');
    assert.equal(a.status, 201);
    // 共享测试 server 显式设置了 YISHEN_ADMIN_EMAIL=A_EMAIL；首个账号不会自动成为管理员。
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
    assert.equal(typeof r.data.ai.globalUsed, 'number', 'admin overview should expose today globalUsed');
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

test('v0.13 注册拒绝临时/一次性邮箱：大小写与子域不敏感；已有账号仍可登录和重置', async (t) => {
  const srv = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0' });
  t.after(() => srv.close());
  const c = new Client('disposable', '198.51.100.155', srv.base);
  const blockedDomains = [
    'mailinator.com', '10minutemail.com', 'guerrillamail.com', 'tempmail.com', 'temp-mail.org',
    'throwawaymail.com', 'yopmail.com', 'trashmail.com', 'sharklasers.com', 'getnada.com',
    'dispostable.com', 'maildrop.cc', 'mintemail.com', 'fakeinbox.com', 'emailondeck.com',
    'spamgourmet.com',
  ];
  for (const domain of blockedDomains) {
    const r = await c.register(`someone@${domain}`, 'Alpha-pass-123', 'Disposable');
    assert.equal(r.status, 400, `${domain} 应被注册拒绝`);
    assert.match(r.data.message, /临时邮箱/, `${domain} 应明确提示不支持临时邮箱`);
    assert.equal(r.data.user, undefined, `${domain} 不应创建账号`);
  }
  // 大小写不敏感；子域名同样拦截。
  for (const email of ['MiXeD@MailInator.COM', 'user@sub.mailinator.com', 'a@deep.sub.yopmail.com']) {
    const r = await c.register(email, 'Alpha-pass-123', 'Disposable');
    assert.equal(r.status, 400, `${email} 应被注册拒绝`);
    assert.match(r.data.message, /临时邮箱/);
  }
  const db0 = new DatabaseSync(srv.dbFile);
  assert.equal(db0.prepare('SELECT COUNT(*) AS c FROM users').get().c, 0, '黑名单邮箱不应留下用户记录');
  db0.close();

  // 普通邮箱仍可正常注册。
  assert.equal((await c.register('normal-user@example.test', 'Alpha-pass-123', 'Normal')).status, 201);

  // 黑名单只影响新注册：直接写入一个使用临时邮箱域的历史账号，登录与恢复码重置密码必须照常可用。
  const db = new DatabaseSync(srv.dbFile);
  const t0 = Date.now();
  db.prepare('INSERT INTO users (id,email,name,password_hash,role,disabled,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('usr_legacy_disposable', 'legacy-temp@mailinator.com', 'LegacyTemp', legacyWeakHash('Alpha-pass-123'), 'user', 0, t0, t0);
  db.prepare('INSERT INTO states (user_id,data,version,updated_at) VALUES (?,?,1,?)')
    .run('usr_legacy_disposable', JSON.stringify({ items: [], outfits: [], meta: {} }), t0);
  db.close();
  const legacyClient = new Client('legacyDisposable', '198.51.100.156', srv.base);
  assert.equal((await legacyClient.login('legacy-temp@mailinator.com', 'Alpha-pass-123')).status, 200, '已有临时邮箱账号仍可登录');
  const rec = await legacyClient.request('POST', '/api/auth/recovery', { currentPassword: 'Alpha-pass-123' });
  assert.equal(rec.status, 200);
  const reset = await new Client('legacyReset', '198.51.100.157', srv.base)
    .request('POST', '/api/auth/reset-password', { email: 'legacy-temp@mailinator.com', code: rec.data.code, newPassword: 'Beta-pass-456' });
  assert.equal(reset.status, 200, `已有临时邮箱账号仍可用恢复码重置：${JSON.stringify(reset.data)}`);
  assert.equal((await new Client('legacyLoginNew', '198.51.100.158', srv.base).login('legacy-temp@mailinator.com', 'Beta-pass-456')).status, 200);
});

test('C AI 额度：全局 9/天 + 普通 2/天 + 新号 1/天 硬上限；并发不超发，失败退回，自配 Key 不占官方额度', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({
    YISHEN_REG_LIMIT_PER_HOUR: '0',
    // S2：管理员由 YISHEN_ADMIN_EMAIL 显式指定；第一个注册账号不再自动成为管理员。
    YISHEN_ADMIN_EMAIL: 'ai-admin@example.test',
    // 全部指向本机 mock：不消耗任何真实 AI 额度，也不访问外网。
    YISHEN_AI_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
    YISHEN_AI_KEY: 'test-key-not-real',
    YISHEN_AI_VISION_MODEL: 'mock-vision',
    YISHEN_AI_IMAGE_MODEL: 'mock-image',
    YISHEN_AI_DAILY_LIMIT: '9',
    YISHEN_AI_USER_DAILY_LIMIT: '2',
    YISHEN_AI_NEW_USER_DAILY_LIMIT: '1',
    // 自配 Key 的本地 mock 走 http://127.0.0.1 验证「不占官方额度」；这是测试进程专用放行，
    // 必须同时满足 NODE_ENV=test；生产即使误设该变量也不会放行，用户自配 Base URL 仍只允许 https + 公网地址。
    NODE_ENV: 'test',
    YISHEN_AI_ALLOW_PRIVATE_TEST: '1',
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

  // YISHEN_ADMIN_EMAIL 指定的管理员：不额外收紧，但仍受全局 9 次约束。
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
  assert.equal(typeof overview.data.ai.globalUsed, 'number', 'admin overview should expose today globalUsed');
  assert.equal(overview.data.ai.globalUsed, 9, 'globalUsed should match total official AI usage today');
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
    YISHEN_ADMIN_EMAIL: 'img-admin@example.test',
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
  // 管理员由 YISHEN_ADMIN_EMAIL 指定；这里用第二个普通账号验证按用户上限。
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
  // 新客户端带 omitImage=true：JSON 只回短地址的 key，不把大图 data URI 再传一遍。
  r = await U.request('POST', '/api/ai/tryon', { ...tryonBody, omitImage: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.image, '', 'omitImage=true must not return the inline image');
  assert.ok(r.data.renderKey, 'virtual model tryon should return a render cache key');
  const renderRes = await U.request('GET', `/api/ai/renders/${r.data.renderKey}`);
  assert.equal(renderRes.status, 200);
  assert.match(renderRes.headers.get('content-type') || '', /^image\/png/);
  assert.ok(Number(renderRes.headers.get('content-length') || 0) > 16, 'render short URL must serve the generated image');
  s = await aiStatus();
  assert.equal(s.used, 2);
  assert.equal(s.remaining, 0);
  assert.equal(mock.state.calls.length, 3);

  // 旧客户端不传 omitImage 时仍回 data URI；同一套 + 同一模特命中缓存，不调用上游、不扣额度。
  r = await U.request('POST', '/api/ai/tryon', tryonBody);
  assert.equal(r.status, 200);
  assert.equal(r.data.cached, true);
  assert.match(r.data.image, /^data:image\/png;base64,/);
  assert.equal(mock.state.calls.length, 3);
  s = await aiStatus();
  assert.equal(s.used, 2);

  // 缓存命中也能走 omitImage：仍不调用上游、不扣额度。
  r = await U.request('POST', '/api/ai/tryon', { ...tryonBody, omitImage: true });
  assert.equal(r.status, 200);
  assert.equal(r.data.cached, true);
  assert.equal(r.data.image, '');
  assert.ok(r.data.renderKey);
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

/* ==================== S2 管理员引导 / S3 登录失败限流 / P8 移除示例 ==================== */

test('S2 管理员引导：首个注册账号不再自动成为管理员，只有 YISHEN_ADMIN_EMAIL 匹配（大小写不敏感）才授予 admin', async (t) => {
  const srv = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0', YISHEN_ADMIN_EMAIL: 'Boss@Example.Test' });
  t.after(() => srv.close());
  const register = async (name, xff, email) => {
    const c = new Client(name, xff, srv.base);
    const r = await c.register(email, 'Alpha-pass-123', name);
    assert.equal(r.status, 201, `${name} should register`);
    return { c, r };
  };

  // 第一个注册的账号（邮箱不匹配）只能是普通用户，不能访问管理后台。
  const first = await register('first', '198.51.100.180', 'first@example.test');
  assert.equal(first.r.data.user.role, 'user', 'first registered account must not become admin');
  assert.equal((await first.c.request('GET', '/api/admin/overview')).status, 403);

  // 环境变量大小写混写、注册邮箱大小写混写都应匹配（统一转小写后比较）。
  const boss = await register('boss', '198.51.100.181', 'BOSS@Example.TEST');
  assert.equal(boss.r.data.user.email, 'boss@example.test');
  assert.equal(boss.r.data.user.role, 'admin');
  assert.equal((await boss.c.request('GET', '/api/admin/overview')).status, 200);

  // 后续普通邮箱仍是 user，已有管理员保持不变、仍是唯一管理员。
  const third = await register('third', '198.51.100.182', 'third@example.test');
  assert.equal(third.r.data.user.role, 'user');
  const ov = await boss.c.request('GET', '/api/admin/overview');
  assert.equal(ov.status, 200);
  assert.equal(ov.data.stats.admins, 1, 'only the configured admin email gets admin');
  assert.ok(ov.data.users.some((u) => u.email === 'boss@example.test' && u.role === 'admin'));
  assert.equal((await third.c.request('GET', '/api/admin/overview')).status, 403);

  // 启动日志与注册审计不再沿用“首个账号 · 管理员”的旧逻辑。
  assert.doesNotMatch(srv.output(), /第一个注册的账号会自动成为管理员/);
  assert.match(srv.output(), /YISHEN_ADMIN_EMAIL/);
  const db = new DatabaseSync(srv.dbFile);
  const rows = db.prepare(
    "SELECT u.email AS email, a.detail AS detail FROM audit_logs a JOIN users u ON u.id = a.user_id WHERE a.action = 'auth.register'",
  ).all();
  db.close();
  const details = (email) => rows.filter((x) => x.email === email).map((x) => x.detail);
  assert.ok(details('boss@example.test').some((d) => /管理员/.test(d)), 'configured admin registration should be audited as admin');
  assert.ok(details('boss@example.test').every((d) => !/首个账号/.test(d)), 'audit must not claim first-account admin');
  assert.ok(details('first@example.test').every((d) => !/管理员/.test(d)), 'non-configured first account must not be audited as admin');

  // 不设置 YISHEN_ADMIN_EMAIL：第一个注册账号同样是普通用户；但库里已有的管理员保持不变。
  const plain = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0' });
  t.after(() => plain.close());
  const legacyDb = new DatabaseSync(plain.dbFile);
  const t0 = Date.now();
  legacyDb.prepare('INSERT INTO users (id,email,name,password_hash,role,disabled,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?,?)')
    .run('usr_legacy_admin', 'legacy-admin@example.test', 'Legacy Admin', legacyWeakHash('legacy-admin-pass-123'), 'admin', 0, t0, t0);
  legacyDb.prepare('INSERT INTO states (user_id,data,version,updated_at) VALUES (?,?,1,?)')
    .run('usr_legacy_admin', JSON.stringify({ items: [], outfits: [], meta: {} }), t0);
  legacyDb.close();
  const lone = new Client('lone', '198.51.100.183', plain.base);
  const reg = await lone.register('lone@example.test', 'Alpha-pass-123', 'Lone');
  assert.equal(reg.status, 201);
  assert.equal(reg.data.user.role, 'user');
  assert.equal((await lone.request('GET', '/api/admin/overview')).status, 403);
  // 旧库里已有的管理员仍能登录并进入管理后台，注册逻辑不会改动已有管理员数据。
  const legacyAdmin = new Client('legacyAdmin', '198.51.100.184', plain.base);
  const legacyLogin = await legacyAdmin.login('legacy-admin@example.test', 'legacy-admin-pass-123');
  assert.equal(legacyLogin.status, 200);
  assert.equal(legacyLogin.data.user.role, 'admin', 'existing admin role must be preserved');
  const legacyOv = await legacyAdmin.request('GET', '/api/admin/overview');
  assert.equal(legacyOv.status, 200);
  assert.equal(legacyOv.data.stats.admins, 1);
  assert.equal(legacyOv.data.users.filter((u) => u.role === 'admin').length, 1);
  assert.match(plain.output(), /YISHEN_ADMIN_EMAIL/);
  assert.doesNotMatch(plain.output(), /第一个注册的账号会自动成为管理员/);
});

test('S3 登录失败限流：同邮箱同 IP 10 次后 429 但不锁其他 IP；同 IP 跨邮箱 20 次后 429；错密码 401 且写审计', async (t) => {
  const srv = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0' });
  t.after(() => srv.close());
  const V_EMAIL = 'victim@example.test';
  const V_PASS = 'victim-pass-123';
  const victim = new Client('victim', '198.51.100.1', srv.base);
  assert.equal((await victim.register(V_EMAIL, V_PASS, 'Victim')).status, 201);
  assert.equal(victim.user.role, 'user');

  // 攻击者 IP：对同一邮箱连续输错 10 次，均应是 401（文案不泄露邮箱是否存在）。
  const attackerIp = '203.0.113.50';
  const attacker = new Client('attacker', attackerIp, srv.base);
  const wrong = 'wrong-password-1';
  for (let i = 0; i < 10; i++) {
    const r = await attacker.login(V_EMAIL, wrong);
    assert.equal(r.status, 401, `第 ${i + 1} 次错密码应返回 401`);
    assert.equal(r.data.message, '邮箱或密码不对');
  }

  // 第 11 次：同邮箱+IP 维度锁定 → 429，带 Retry-After，文案与请求令牌桶统一。
  const locked = await attacker.login(V_EMAIL, wrong);
  assert.equal(locked.status, 429);
  assert.equal(locked.data.message, '登录尝试太频繁了，请稍后再试');
  const retry = Number(locked.headers.get('retry-after'));
  assert.ok(Number.isInteger(retry) && retry > 0 && retry <= 600, 'locked response should carry Retry-After seconds');

  // 锁的是「邮箱+IP」组合：其他 IP 用正确密码仍可登录，受害者不会被攻击者锁死。
  const victimElsewhere = new Client('victimElsewhere', '198.51.100.2', srv.base);
  assert.equal((await victimElsewhere.login(V_EMAIL, V_PASS)).status, 200, 'other IP must not be locked out by failures from another IP');

  // 同 IP 用另一个邮箱的正确密码不受这个邮箱+IP 锁影响（只累计 IP 维度的失败数）。
  const V2_EMAIL = 'victim2@example.test';
  const V2_PASS = 'victim2-pass-123';
  const v2 = new Client('victim2', '198.51.100.3', srv.base);
  assert.equal((await v2.register(V2_EMAIL, V2_PASS, 'Victim Two')).status, 201);
  assert.equal((await attacker.login(V2_EMAIL, V2_PASS)).status, 200, 'email+IP lock must not cover another email');

  // 同 IP 跨邮箱继续失败 10 次（累计 20 次）：不存在的邮箱也统一返回 401 且写审计。
  for (let i = 0; i < 10; i++) {
    const r = await attacker.login(`nobody-${i}@example.test`, wrong);
    assert.equal(r.status, 401, `跨邮箱第 ${i + 1} 次失败应 401`);
    assert.equal(r.data.message, '邮箱或密码不对');
  }

  // 第 21 次：IP 维度已累计 20 次失败，即使邮箱和密码都正确也 429，并带 Retry-After。
  const ipLocked = await attacker.login(V2_EMAIL, V2_PASS);
  assert.equal(ipLocked.status, 429, 'an IP with 20 failures must be throttled even with correct password');
  assert.equal(ipLocked.data.message, '登录尝试太频繁了，请稍后再试');
  assert.ok(Number(ipLocked.headers.get('retry-after')) > 0, 'IP lock should carry Retry-After');

  // 错密码逐次写审计：victim 10 条 + 跨邮箱 10 条；429 的锁定尝试不写入 login_failed。
  const db = new DatabaseSync(srv.dbFile);
  const victimFails = db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'auth.login_failed' AND detail = ?").get(V_EMAIL).c;
  const otherFails = db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'auth.login_failed' AND detail LIKE 'nobody-%@example.test'").get().c;
  const totalFails = db.prepare("SELECT COUNT(*) AS c FROM audit_logs WHERE action = 'auth.login_failed'").get().c;
  db.close();
  assert.equal(victimFails, 10, 'each wrong password attempt for the victim must be audited');
  assert.equal(otherFails, 10, 'cross-email failures must be audited');
  assert.equal(totalFails, 20, '429 lock responses must not be recorded as failed password attempts');

  // 兼容保留原有按 IP 的 auth 请求令牌桶（30 次/10 分钟，注册与登录共用）。
  // 用非法 JSON 快速占满 30 次（不触发密码校验，也不会进入失败桶），第 31 次 429。
  const bucketIp = '203.0.113.60';
  const rawLogin = (ip, body) => fetch(srv.base + '/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body,
  });
  for (let i = 0; i < 30; i++) {
    assert.equal((await rawLogin(bucketIp, '{')).status, 400, `第 ${i + 1} 次非法登录请求应 400`);
  }
  const bucketBlocked = await rawLogin(bucketIp, '{');
  assert.equal(bucketBlocked.status, 429);
  assert.match(bucketBlocked.headers.get('retry-after') || '', /^\d+$/);
  assert.equal((await bucketBlocked.json()).message, '登录尝试太频繁了，请稍后再试');
  // 令牌桶按 IP 独立：另一个 IP 仍可正常登录。
  assert.equal((await new Client('healthy', '203.0.113.61', srv.base).login(V_EMAIL, V_PASS)).status, 200);
});

test('P8 移除示例衣橱：只删 isSample 单品，级联清掉包含示例的搭配/排期/穿着记录，保留非示例实物', async (t) => {
  const srv = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0' });
  t.after(() => srv.close());
  const c = new Client('samples', '198.51.100.190', srv.base);
  assert.equal((await c.register('samples@example.test', 'Alpha-pass-123', 'Samples')).status, 201);

  const mk = (id, extra = {}) => ({
    id, name: '单品' + id, category: 'top', color: '白色', warmth: 2, occasions: ['日常'], note: '', photo: '',
    createdAt: Date.now(), ...extra,
  });
  // 载入 2 件示例单品（isSample:true），并添加 2 件自建实物（isSample:false）。
  const added = await c.request('POST', '/api/items/sample', {
    items: [mk('sample-1', { isSample: true, code: 1 }), mk('sample-2', { isSample: true, code: 2 })],
  });
  assert.equal(added.status, 200);
  assert.equal(added.data.added, 2);
  assert.equal((await c.request('POST', '/api/items', { item: mk('real-1', { isSample: false, code: 101, name: '自建白T' }) })).status, 201);
  assert.equal((await c.request('POST', '/api/items', { item: mk('real-2', { isSample: false, code: 102, name: '自建黑裤', category: 'bottom', color: '黑色' }) })).status, 201);

  // 同时造出「含示例单品的搭配」与「纯自建搭配」。
  const outfit = (id, itemIds, createdAt) => ({ id, itemIds, temp: 18, scene: '日常', createdAt, wornDates: [], signature: itemIds.join('|') });
  assert.equal((await c.request('POST', '/api/outfits', { outfit: outfit('out-sample-real', ['sample-1', 'real-1'], Date.now()) })).status, 201);
  assert.equal((await c.request('POST', '/api/outfits', { outfit: outfit('out-sample-only', ['sample-1', 'sample-2'], Date.now() + 1) })).status, 201);
  assert.equal((await c.request('POST', '/api/outfits', { outfit: outfit('out-real', ['real-1', 'real-2'], Date.now() + 2) })).status, 201);

  // 穿着记录：两套含示例单品的搭配和纯自建搭配都穿过。
  assert.equal((await c.request('POST', '/api/outfits/out-sample-real/wear', { date: '2026-12-20' })).status, 200);
  assert.equal((await c.request('POST', '/api/outfits/out-sample-only/wear', { date: '2026-12-21' })).status, 200);
  assert.equal((await c.request('POST', '/api/outfits/out-real/wear', { date: '2026-12-22' })).status, 200);
  // 排期：一套含示例、一套纯自建。
  assert.equal((await c.request('POST', '/api/calendar', { date: '2026-12-23', outfitId: 'out-sample-real' })).status, 200);
  assert.equal((await c.request('POST', '/api/calendar', { date: '2026-12-24', outfitId: 'out-real' })).status, 200);

  const before = (await c.request('GET', '/api/state')).data;
  assert.equal(before.items.length, 4);
  assert.equal(before.outfits.length, 3);
  assert.equal(before.meta.wearLog.length, 3);
  assert.equal(before.meta.calendarPlan.length, 2);

  // 未登录 401；登录但缺 CSRF 403；都不能改动 state。
  assert.equal((await fetch(srv.base + '/api/items/remove-samples', { method: 'POST' })).status, 401);
  assert.equal((await c.request('POST', '/api/items/remove-samples', {}, { csrf: false })).status, 403);
  assert.equal((await c.request('GET', '/api/state')).data.items.length, 4, 'rejected requests must not change state');

  const r = await c.request('POST', '/api/items/remove-samples', {});
  assert.equal(r.status, 200);
  assert.equal(r.data.removed, 2, 'removed should be the number of sample items');
  assert.equal(r.data.outfitsRemoved, 2, 'outfits containing sample items should be removed');
  const st = r.data.state;
  assert.deepEqual(st.items.map((x) => x.id).sort(), ['real-1', 'real-2'], 'only sample items removed; real items kept');
  assert.ok(st.items.every((x) => !x.isSample), 'no sample items left');
  assert.deepEqual(st.items.map((x) => x.code).sort((a, b) => a - b), [101, 102], 'real item codes must be untouched');
  assert.equal(st.items.find((x) => x.id === 'real-1').name, '自建白T');
  assert.deepEqual(st.outfits.map((x) => x.id), ['out-real'], 'outfits referencing sample items must be removed whole; real outfit kept');
  assert.deepEqual(st.meta.calendarPlan, [{ date: '2026-12-24', outfitId: 'out-real' }], 'plans for removed outfits cleaned; real plan kept');
  assert.equal(st.meta.wearLog.length, 1, 'wear logs for removed outfits cleaned');
  assert.equal(st.meta.wearLog[0].outfitId, 'out-real');
  assert.equal(st.meta.wearLog[0].date, '2026-12-22');
  assert.deepEqual(st.meta.wearLog[0].itemIds, ['real-1', 'real-2']);

  // 响应里的 state 与重新读取的一致；state.version 只 +1，说明只写了一次 state。
  const after = (await c.request('GET', '/api/state')).data;
  assert.deepEqual({ items: after.items, outfits: after.outfits, meta: after.meta }, { items: st.items, outfits: st.outfits, meta: st.meta });
  assert.equal(after.version, before.version + 1, 'remove-samples should write state exactly once');

  // 审计：只写一条 items.sample_remove，detail 记录移除件数与搭配数。
  const audits = (await c.request('GET', '/api/security/audit')).data.audits;
  const removedAudits = audits.filter((a) => a.action === 'items.sample_remove');
  assert.equal(removedAudits.length, 1);
  assert.match(removedAudits[0].detail, /移除 2 件示例单品/);
  assert.match(removedAudits[0].detail, /2 套搭配/);
});

test('v0.13 示例衣橱刷新幂等：按 isSample + code upsert，只换插画并保留搭配/排期/穿着', async (t) => {
  const srv = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0' });
  t.after(() => srv.close());
  const c = new Client('sampleUpsert', '198.51.100.195', srv.base);
  assert.equal((await c.register('sample-upsert@example.test', 'Alpha-pass-123', 'SampleUpsert')).status, 201);

  const PNG_A = Buffer.from(TINY_PNG_B64, 'base64');
  const PNG_B = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');
  const WEBP = Buffer.from('UklGRiQAAABXRUJQVlA4IBgAAAAwAQCdASoBAAEAAUAmJaQAA3AA/v89WAAAAA==', 'base64');
  const uri = (mime, buf) => `data:${mime};base64,${buf.toString('base64')}`;
  const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
  const mkSample = (id, code, extra = {}) => ({
    id, code, name: '示例' + code, category: 'top', color: '白色', warmth: 2, occasions: ['日常'], note: '原始备注',
    photo: '', thumb: '', isSample: true, createdAt: Date.now(), ...extra,
  });
  const photoRows = () => {
    const db = new DatabaseSync(srv.dbFile);
    try {
      return db.prepare('SELECT hash FROM item_photos WHERE user_id = ? ORDER BY hash').all(c.user.id).map((r) => r.hash);
    } finally {
      db.close();
    }
  };

  // 首次加载 2 件示例（带 PNG 原图）。
  const first = await c.request('POST', '/api/items/sample', {
    items: [
      mkSample('old-1', 1, { photo: uri('image/png', PNG_A) }),
      mkSample('old-2', 2, { photo: uri('image/png', PNG_A) }),
    ],
  });
  assert.equal(first.status, 200, JSON.stringify(first.data).slice(0, 300));
  assert.equal(first.data.added, 2);
  assert.equal(first.data.updated, 0);
  const firstItem = first.data.state.items.find((x) => x.code === 1);
  assert.equal(firstItem.photo, `/api/photos/${sha(PNG_A)}`);

  // 用户改了示例的名字/备注，并保存了搭配、排期与穿着记录；刷新示例不能覆盖这些数据。
  const edit = await c.request('POST', '/api/items', { item: { ...firstItem, name: '我改过的名字', note: '我改过的备注' } });
  assert.equal(edit.status, 200, JSON.stringify(edit.data).slice(0, 200));
  assert.equal(edit.data.item.name, '我改过的名字');
  const outfit = { id: 'upsert-outfit', itemIds: ['old-1', 'old-2'], temp: 18, scene: '日常', createdAt: Date.now(), wornDates: [], signature: 'old-1|old-2' };
  assert.equal((await c.request('POST', '/api/outfits', { outfit })).status, 201);
  assert.equal((await c.request('POST', '/api/outfits/upsert-outfit/wear', { date: '2026-12-20' })).status, 200);
  assert.equal((await c.request('POST', '/api/calendar', { date: '2026-12-21', outfitId: 'upsert-outfit' })).status, 200);
  const before = (await c.request('GET', '/api/state')).data;

  // 刷新示例：随机新 id、相同 code，新插画（PNG_B + WebP thumb），incoming 里的名字等默认值不应覆盖用户改动。
  const second = await c.request('POST', '/api/items/sample', {
    items: [
      mkSample('new-1', 1, { photo: uri('image/png', PNG_B), thumb: uri('image/webp', WEBP), name: '示例新名字', note: '刷新备注' }),
      mkSample('new-2', 2, { photo: uri('image/png', PNG_B), thumb: uri('image/webp', WEBP) }),
    ],
  });
  assert.equal(second.status, 200, JSON.stringify(second.data).slice(0, 300));
  assert.equal(second.data.added, 0, '随机 id 的示例不能重复追加');
  assert.equal(second.data.updated, 2, '两张示例的 photo/thumb 都变了');
  const st = second.data.state;
  assert.equal(st.items.length, before.items.length, '总行数不变');
  assert.equal(st.items.filter((x) => x.isSample).length, 2);
  const s1 = st.items.find((x) => x.code === 1);
  assert.equal(s1.id, 'old-1', '保留原 id，搭配仍能引用');
  assert.equal(s1.name, '我改过的名字', '刷新不能覆盖用户改过的名字');
  assert.equal(s1.note, '我改过的备注', '刷新不能覆盖用户改过的备注');
  assert.equal(s1.category, 'top');
  assert.equal(s1.createdAt, firstItem.createdAt);
  assert.equal(s1.photo, `/api/photos/${sha(PNG_B)}`, 'photo 应更新');
  assert.equal(s1.thumb, `/api/photos/${sha(WEBP)}`, 'thumb 应更新');
  const pRes = await c.raw(s1.photo);
  assert.equal(pRes.status, 200);
  assert.ok(Buffer.from(await pRes.arrayBuffer()).equals(PNG_B), '新原图字节应原样返回');
  const tRes = await c.raw(s1.thumb);
  assert.equal(tRes.status, 200);
  assert.equal(tRes.headers.get('content-type'), 'image/webp');
  assert.ok(Buffer.from(await tRes.arrayBuffer()).equals(WEBP), '新缩略图字节应原样返回');
  assert.deepEqual(photoRows().sort(), [sha(PNG_B), sha(WEBP)].sort(), '旧插画 PNG_A 已被释放，只剩新原图与新缩略图');

  // outfit / calendar / worn 数据完全保留。
  assert.deepEqual(st.outfits, before.outfits, 'outfits 不应被示例刷新改动');
  assert.deepEqual(st.meta.wearLog, before.meta.wearLog, 'wearLog 不应被示例刷新改动');
  assert.deepEqual(st.meta.calendarPlan, before.meta.calendarPlan, 'calendarPlan 不应被示例刷新改动');
  assert.equal(st.outfits[0].itemIds[0], 'old-1', '搭配仍引用稳定的示例 id');

  // 审计 detail 写明加入与更新数量。
  const audits = (await c.request('GET', '/api/security/audit')).data.audits;
  const sampleAudits = audits.filter((a) => a.action === 'items.sample_add').reverse();
  assert.equal(sampleAudits.length, 2);
  assert.match(sampleAudits[0].detail, /加入 2 件/);
  assert.match(sampleAudits[0].detail, /更新 0 件/);
  assert.match(sampleAudits[1].detail, /加入 0 件/);
  assert.match(sampleAudits[1].detail, /更新 2 件/);

  // 第三次 POST 内容完全相同：不增行，updated 为 0（表示「已是最新」）。
  const third = await c.request('POST', '/api/items/sample', {
    items: [
      mkSample('again-1', 1, { photo: uri('image/png', PNG_B), thumb: uri('image/webp', WEBP) }),
      mkSample('again-2', 2, { photo: uri('image/png', PNG_B), thumb: uri('image/webp', WEBP) }),
    ],
  });
  assert.equal(third.status, 200);
  assert.equal(third.data.added, 0);
  assert.equal(third.data.updated, 0, 'photo/thumb 未变化时不应计入 updated');
  assert.equal(third.data.state.items.length, before.items.length);
  assert.equal(third.data.state.items.find((x) => x.code === 1).photo, `/api/photos/${sha(PNG_B)}`);
  assert.equal(third.data.state.items.find((x) => x.code === 1).name, '我改过的名字');
});

/* ==================== v0.14 P0：静态路径穿越 / AI SSRF / 当前密码二次验证限流 ==================== */

// 用原始 http.request 发送请求，path 原样透传给服务端（fetch/URL 会先做规范化，测不到编码绕过）。
function rawHttpRequest(base, rawPath, method = 'GET') {
  return new Promise((resolve, reject) => {
    const u = new URL(base);
    const req = http.request(
      { hostname: u.hostname, port: u.port, path: rawPath, method },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }));
      },
    );
    req.on('error', reject);
    req.end();
  });
}

test('v0.14 P0 静态路径穿越：单/双编码、%2e%2e、反斜杠、NUL、.git 与 data DB 均不能绕过白名单；正常资源仍 200', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());

  const attacks = [
    // 白名单前缀 + 编码后的 .. / 斜杠
    '/js/..%2fserver.mjs',
    '/js/%2e%2e/server.mjs',
    '/js/%2e%2e%2fserver.mjs',
    '/js/..%2fpackage.json',
    '/js/..%2f..%2fREADME.md',
    '/js/..%2f..%2fetc%2fpasswd',
    '/js/..%2fdata%2fyishen.sqlite',
    '/js/..%2fdata%2fyishen.sqlite-wal',
    '/js/..%2fdata%2fyishen.sqlite.bak-v0.12-20261230-113040',
    '/js/..%2f.git%2fconfig',
    '/js/%2e%2e%2fdata%2fyishen.sqlite',
    '/js%2f..%2fserver.mjs',
    '/assets/..%2fserver.mjs',
    '/screenshots/..%2fdata%2fyishen.sqlite',
    // 双编码（%252e）也不能绕过
    '/js/%252e%252e%252fserver.mjs',
    '/js/%252e%252e%2fdata%2fyishen.sqlite',
    '/js/..%252fserver.mjs',
    '/js/%25252e%25252e%25252fserver.mjs',
    '/js/%2525252e%2525252e%2525252fserver.mjs',
    '/js/%E0%A4%A',
    // 反斜杠 / NUL / 点段
    '/js/..%5cserver.mjs',
    '/js/%2e%2e%5cserver.mjs',
    '/js/..\\server.mjs',
    '/js/%00',
    '/js/app.js%00.png',
    '/js/./app.js',
    '/js/%2e/app.js',
    '/js//app.js',
    // 直接访问非静态文件
    '/server.mjs',
    '/package.json',
    '/README.md',
    '/build.json',
    '/.git/config',
    '/data/yishen.sqlite',
    '/data/yishen.sqlite-wal',
    '/tests/security.test.mjs',
    '/js/../server.mjs',
  ];
  for (const pathname of attacks) {
    const r = await rawHttpRequest(srv.base, pathname);
    assert.notEqual(r.status, 200, `${pathname} 不应返回 200`);
    assert.ok([400, 403, 404].includes(r.status), `${pathname} 应被 400/403/404 拒绝，实际 ${r.status}`);
    assert.ok(!/import http from|yishen-wardrobe|SQLite format 3|root:x:0:0|刷新指南|password_hash/i.test(r.body), `${pathname} 不应泄露文件内容`);
  }
  // HEAD 也不能绕过。
  const head = await rawHttpRequest(srv.base, '/js/..%2fserver.mjs', 'HEAD');
  assert.notEqual(head.status, 200);
  assert.equal(head.body, '');

  // 正常静态资源与页面仍可用。
  for (const [pathname, type] of [
    ['/', /text\/html/],
    ['/index.html', /text\/html/],
    ['/app.js', /javascript/],
    ['/styles.css', /text\/css/],
    ['/manifest.webmanifest', /manifest\+json/],
    ['/sw.js', /javascript/],
    ['/js/logic.js', /javascript/],
    ['/js/reset-cache.js', /javascript/],
    ['/assets/models/alan.webp', /image\/webp/],
    ['/icons/icon-192.png', /image\/png/],
    ['/screenshots/qr-phone.png', /image\/png/],
  ]) {
    const r = await fetch(srv.base + pathname);
    assert.equal(r.status, 200, `${pathname} 应正常返回 200`);
    assert.match(r.headers.get('content-type') || '', type, `${pathname} content-type`);
  }
});

// 原生图像接口（Token Plan / 百炼原生协议）mock：返回上游临时图片 URL 或 data URL。
function startNativeMock() {
  const state = { calls: [], mode: 'chat', imageUrl: '' };
  const mockPort = { value: 0 };
  const server = http.createServer(async (req, res) => {
    state.calls.push({ method: req.method, url: req.url });
    if (req.url === '/secret') {
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(Buffer.from(TINY_PNG_B64, 'base64'));
      return;
    }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    if (state.mode === 'native-internal' || state.mode === 'native-data') {
      const image = state.mode === 'native-internal'
        ? `https://127.0.0.1:${mockPort.value}/secret`
        : 'data:image/png;base64,' + TINY_PNG_B64;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ output: { choices: [{ message: { content: [{ image }] } }] } }));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    if (/images\/generations/.test(req.url || '')) {
      res.end(JSON.stringify({ data: [{ b64_json: TINY_PNG_B64 }] }));
      return;
    }
    res.end(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({ name: '测试上衣', category: 'top', color: '白色', warmth: 2, occasions: ['日常'] }) } }],
    }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      mockPort.value = server.address().port;
      resolve({
        server,
        state,
        port: mockPort.value,
        close: () => new Promise((r) => { server.closeAllConnections?.(); server.close(r); }),
      });
    });
  });
}

test('v0.14 P0 SSRF：用户自配 Base URL 仅 https+公网；调用时拦截字面内网/mapped/localhost；官方本地 mock 仍可用', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({
    YISHEN_REG_LIMIT_PER_HOUR: '0',
    YISHEN_AI_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
    YISHEN_AI_KEY: 'test-key-not-real',
    YISHEN_AI_VISION_MODEL: 'mock-vision',
    YISHEN_AI_IMAGE_MODEL: 'mock-image',
    YISHEN_AI_DAILY_LIMIT: '30',
    YISHEN_AI_USER_DAILY_LIMIT: '30',
    YISHEN_AI_NEW_USER_DAILY_LIMIT: '30',
  });
  t.after(async () => {
    await srv.close();
    await new Promise((resolve) => mock.server.close(resolve));
  });

  const c = new Client('ssrfUser', '198.51.100.201', srv.base);
  assert.equal((await c.register('ssrf-user@example.test', 'Ssrf-pass-12345', 'ssrf')).status, 201);

  // 保存配置时：用户自配只允许 https 公网地址（字面内网、IPv4-mapped、CGNAT、本地主机名都被拒）。
  const badBases = [
    'http://example.com', 'http://93.184.216.34', 'http://127.0.0.1:5173',
    'https://127.0.0.1', 'https://localhost', 'https://foo.localhost',
    'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://[::ffff:7f00:1]',
    'https://10.0.0.2', 'https://172.16.0.1', 'https://192.168.1.1',
    'https://169.254.169.254', 'https://100.64.0.1', 'https://[fe80::1]', 'https://[fd00::1]',
  ];
  for (const baseUrl of badBases) {
    const r = await c.request('PUT', '/api/ai/config', {
      baseUrl, apiKey: 'sk-own-test-not-real', visionModel: 'mock-vision', imageModel: 'mock-image',
    });
    assert.equal(r.status, 400, `用户自配 ${baseUrl} 应被 400 拒绝`);
    assert.ok(r.data?.message, '应有可读错误文案');
  }
  // https 公网地址可保存（此时不访问网络）。
  const saved = await c.request('PUT', '/api/ai/config', {
    baseUrl: 'https://example.com/v1', apiKey: 'sk-own-test-not-real', visionModel: 'mock-vision', imageModel: 'mock-image',
  });
  assert.equal(saved.status, 200);
  assert.equal((await c.request('DELETE', '/api/ai/config')).status, 200);

  // 绕过保存接口直接写库（历史遗留/被篡改的配置）也不能真正调用：调用时再次校验。
  const db = new DatabaseSync(srv.dbFile);
  const IMG = 'data:image/png;base64,' + TINY_PNG_B64;
  const recognize = () => c.request('POST', '/api/ai/recognize', { image: IMG });
  const setOwnBase = (baseUrl) => db.prepare('UPDATE ai_user_models SET base_url = ? WHERE user_id = ?').run(baseUrl, c.user.id);
  db.prepare('INSERT INTO ai_user_models (user_id,base_url,api_key,vision_model,image_model,updated_at) VALUES (?,?,?,?,?,?)')
    .run(c.user.id, 'https://example.com/v1', 'sk-own-test-not-real', 'mock-vision', 'mock-image', Date.now());
  const before = mock.state.calls.length;
  for (const [baseUrl, pattern] of [
    [`http://127.0.0.1:${mock.port}/v1`, /https:\/\//],
    [`https://127.0.0.1:${mock.port}/v1`, /不允许访问本机或内网地址/],
    [`https://[::ffff:127.0.0.1]:${mock.port}/v1`, /不允许访问本机或内网地址/],
    [`https://localhost:${mock.port}/v1`, /不允许访问本机或内网地址/],
    ['https://[fd00::1]/v1', /不允许访问本机或内网地址/],
  ]) {
    setOwnBase(baseUrl);
    const r = await recognize();
    assert.equal(r.status, 400, `DB 中的 ${baseUrl} 调用应被拒绝`);
    assert.match(r.data.message, pattern, `错误文案应可读：${r.data.message}`);
  }
  assert.equal(mock.state.calls.length, before, '被拦截的自配调用不应触达上游 mock');
  db.close();

  // 删掉自配配置后，官方本地 mock 仍可正常识别（allowPrivate + http 仅对官方配置放行）。
  assert.equal((await c.request('DELETE', '/api/ai/config')).status, 200);
  const official = await recognize();
  assert.equal(official.status, 200, JSON.stringify(official.data));
  assert.equal(official.data.name, '测试上衣');
  assert.equal(mock.state.calls.length, before + 1);
});

test('v0.14 P0 SSRF：原生图像接口返回内网 image URL 被拒且不发起下载；本地官方 mock 的 chat / data URL 仍工作', async (t) => {
  const mock = await startNativeMock();
  // x.token-plan.localhost 解析到 127.0.0.1，且主机名含 .token-plan. 命中 Token Plan 判断，走百炼原生图像协议。
  const srv = await startServer({
    YISHEN_REG_LIMIT_PER_HOUR: '0',
    YISHEN_AI_BASE_URL: `http://x.token-plan.localhost:${mock.port}/v1`,
    YISHEN_AI_KEY: 'test-key-not-real',
    YISHEN_AI_VISION_MODEL: 'mock-vision',
    YISHEN_AI_IMAGE_MODEL: 'wan2.7-image',
    YISHEN_AI_DAILY_LIMIT: '30',
    YISHEN_AI_USER_DAILY_LIMIT: '30',
    YISHEN_AI_NEW_USER_DAILY_LIMIT: '30',
  });
  t.after(async () => {
    await srv.close();
    await mock.close();
  });

  const c = new Client('nativeUser', '198.51.100.202', srv.base);
  assert.equal((await c.register('native-user@example.test', 'Native-pass-12345', 'native')).status, 201);
  const IMG = 'data:image/png;base64,' + TINY_PNG_B64;
  const cutout = () => c.request('POST', '/api/ai/cutout', { image: IMG, name: '测试上衣' });

  // 官方本地 mock：普通 chat 识别仍工作。
  const rec = await c.request('POST', '/api/ai/recognize', { image: IMG });
  assert.equal(rec.status, 200, JSON.stringify(rec.data));
  assert.equal(rec.data.name, '测试上衣');

  // 原生图像接口返回 https://127.0.0.1 内网图片 URL：拒绝下载，且不产生 GET /secret。
  mock.state.mode = 'native-internal';
  const blocked = await cutout();
  assert.equal(blocked.status, 502, JSON.stringify(blocked.data));
  assert.match(blocked.data.message, /图片地址不安全/);
  assert.match(blocked.data.message, /不允许访问本机或内网地址/);
  assert.equal(mock.state.calls.filter((x) => x.method === 'GET' && x.url === '/secret').length, 0, '内网 image URL 不应被请求');

  // 原生接口返回 data URL 的路径仍正常。
  mock.state.mode = 'native-data';
  const ok = await cutout();
  assert.equal(ok.status, 200, JSON.stringify(ok.data));
  assert.match(ok.data.image || '', /^data:image\/(png|webp);base64,/);
});

test('v0.14 P0 SSRF：管理员后台配置官方本地 http mock 仍可用（与用户自配策略区分）', async (t) => {
  const mock = await startNativeMock();
  const srv = await startServer({
    YISHEN_REG_LIMIT_PER_HOUR: '0',
    YISHEN_ADMIN_EMAIL: 'ssrf-admin@example.test',
  });
  t.after(async () => {
    await srv.close();
    await mock.close();
  });
  const admin = new Client('ssrfAdmin', '198.51.100.203', srv.base);
  assert.equal((await admin.register('ssrf-admin@example.test', 'Admin-pass-12345', 'admin')).status, 201);
  const db = new DatabaseSync(srv.dbFile);
  db.prepare('UPDATE users SET is_super = 1 WHERE email = ?').run('ssrf-admin@example.test');
  db.close();
  const saved = await admin.request('POST', '/api/admin/ai', {
    baseUrl: `http://127.0.0.1:${mock.port}/v1`,
    apiKey: 'test-key-not-real', visionModel: 'mock-vision', imageModel: 'mock-image', dailyLimit: 10,
  });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  const IMG = 'data:image/png;base64,' + TINY_PNG_B64;
  const rec = await admin.request('POST', '/api/ai/recognize', { image: IMG });
  assert.equal(rec.status, 200, JSON.stringify(rec.data));
  assert.equal(rec.data.name, '测试上衣');
});

test('v0.14 P0 当前密码二次验证限流：改密/生成恢复码/删除账号 10 次/10 分钟，user+IP 分桶，429 带 Retry-After 与剩余秒数，失败审计不记密码，成功清桶', async (t) => {
  const srv = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0' });
  t.after(() => srv.close());

  const PASS = 'Reauth-pass-12345';
  const WRONG = 'wrong-reauth-secret-999';
  const register = async (name, xff, email) => {
    const c = new Client(name, xff, srv.base);
    assert.equal((await c.register(email, PASS, name)).status, 201);
    return c;
  };

  // ---------- 1) 生成恢复码：同一 user+IP 10 次错误后第 11 次 429 ----------
  const u1 = await register('reauth1', '198.51.100.210', 'reauth1@example.test');
  for (let i = 1; i <= 10; i += 1) {
    const r = await u1.request('POST', '/api/auth/recovery', { currentPassword: WRONG });
    assert.equal(r.status, 401, `恢复码第 ${i} 次错密码应 401`);
    assert.equal(r.data.message, '当前密码不对');
  }
  const locked1 = await u1.request('POST', '/api/auth/recovery', { currentPassword: PASS });
  assert.equal(locked1.status, 429, '第 11 次即使密码正确也应先被限流');
  const retry1 = Number(locked1.headers.get('retry-after'));
  assert.ok(Number.isFinite(retry1) && retry1 > 0 && retry1 <= 600, `Retry-After 应为 1..600 秒，实际 ${locked1.headers.get('retry-after')}`);
  const msg1 = locked1.data.message.match(/(\d+)\s*秒后再试/);
  assert.ok(msg1, `429 文案应包含剩余秒数：${locked1.data.message}`);
  assert.equal(Number(msg1[1]), retry1, '文案剩余秒数应与 Retry-After 一致');
  assert.equal((await u1.request('GET', '/api/auth/recovery')).data.exists, false, '被限流的请求不应生成恢复码');

  // 失败审计：10 条 auth.reauth_failed，detail 只有场景，不含密码。
  const audit1 = (await u1.request('GET', '/api/security/audit')).data.audits;
  const fails1 = audit1.filter((a) => a.action === 'auth.reauth_failed');
  assert.equal(fails1.length, 10, '每次当前密码错误都应写一条审计');
  assert.ok(fails1.every((a) => /recovery_create/.test(a.detail)), '审计 detail 应标明场景');
  const auditJson1 = JSON.stringify(audit1);
  assert.ok(!auditJson1.includes(WRONG), '审计不能包含错误密码');
  assert.ok(!auditJson1.includes(PASS), '审计不能包含正确密码');

  // user+IP 分桶：另一个 IP 的同一账号不受影响（登录后生成成功）；成功后该 IP 桶清理。
  const u1b = new Client('reauth1b', '198.51.100.211', srv.base);
  assert.equal((await u1b.login('reauth1@example.test', PASS)).status, 200);
  const ok1 = await u1b.request('POST', '/api/auth/recovery', { currentPassword: PASS });
  assert.equal(ok1.status, 200, JSON.stringify(ok1.data));
  assert.ok(ok1.data.code);
  // 原 IP 仍处于锁定窗口。
  assert.equal((await u1.request('POST', '/api/auth/recovery', { currentPassword: PASS })).status, 429);

  // 成功清桶：新 IP 上先失败 5 次，再用正确密码成功，之后又能失败 10 次（第 11 次才 429）。
  const u1c = new Client('reauth1c', '198.51.100.212', srv.base);
  assert.equal((await u1c.login('reauth1@example.test', PASS)).status, 200);
  for (let i = 1; i <= 5; i += 1) {
    assert.equal((await u1c.request('POST', '/api/auth/recovery', { currentPassword: WRONG })).status, 401);
  }
  assert.equal((await u1c.request('POST', '/api/auth/recovery', { currentPassword: PASS })).status, 200, '正确密码应成功并清理失败桶');
  for (let i = 1; i <= 10; i += 1) {
    assert.equal((await u1c.request('POST', '/api/auth/recovery', { currentPassword: WRONG })).status, 401, `清桶后第 ${i} 次仍应是 401`);
  }
  assert.equal((await u1c.request('POST', '/api/auth/recovery', { currentPassword: WRONG })).status, 429, '清桶后第 11 次才应 429');

  // ---------- 2) 改密：独立桶，不受恢复码桶影响 ----------
  const u2 = await register('reauth2', '198.51.100.213', 'reauth2@example.test');
  for (let i = 1; i <= 10; i += 1) {
    const r = await u2.request('POST', '/api/auth/password', { currentPassword: WRONG, newPassword: 'Another-pass-12345' });
    assert.equal(r.status, 401, `改密第 ${i} 次错密码应 401`);
    assert.equal(r.data.message, '当前密码不对');
  }
  const locked2 = await u2.request('POST', '/api/auth/password', { currentPassword: PASS, newPassword: 'Another-pass-12345' });
  assert.equal(locked2.status, 429);
  const retry2 = Number(locked2.headers.get('retry-after'));
  assert.ok(retry2 > 0 && retry2 <= 600);
  assert.match(locked2.data.message, new RegExp(`${retry2}\\s*秒后再试`));
  // 密码没被改掉，原密码仍能登录。
  assert.equal((await new Client('reauth2-check', '198.51.100.214', srv.base).login('reauth2@example.test', PASS)).status, 200);
  const audit2 = (await u2.request('GET', '/api/security/audit')).data.audits.filter((a) => a.action === 'auth.reauth_failed');
  assert.equal(audit2.length, 10);
  assert.ok(audit2.every((a) => /password_change/.test(a.detail)));
  assert.ok(!JSON.stringify(audit2).includes(WRONG) && !JSON.stringify(audit2).includes(PASS));

  // 另一 IP 正常改密成功，并清掉该 IP 桶。
  const u2b = new Client('reauth2b', '198.51.100.215', srv.base);
  assert.equal((await u2b.login('reauth2@example.test', PASS)).status, 200);
  const changed = await u2b.request('POST', '/api/auth/password', { currentPassword: PASS, newPassword: 'Another-pass-12345' });
  assert.equal(changed.status, 200);
  assert.equal((await new Client('reauth2-old', '198.51.100.216', srv.base).login('reauth2@example.test', PASS)).status, 401);
  assert.equal((await new Client('reauth2-new', '198.51.100.217', srv.base).login('reauth2@example.test', 'Another-pass-12345')).status, 200);

  // ---------- 3) 删除账号：独立桶，字段是 password ----------
  const u3 = await register('reauth3', '198.51.100.218', 'reauth3@example.test');
  for (let i = 1; i <= 10; i += 1) {
    const r = await u3.request('POST', '/api/auth/delete-account', { password: WRONG });
    assert.equal(r.status, 401, `删号第 ${i} 次错密码应 401`);
    assert.equal(r.data.message, '密码不对');
  }
  const locked3 = await u3.request('POST', '/api/auth/delete-account', { password: PASS });
  assert.equal(locked3.status, 429);
  const retry3 = Number(locked3.headers.get('retry-after'));
  assert.ok(retry3 > 0 && retry3 <= 600);
  assert.match(locked3.data.message, new RegExp(`${retry3}\\s*秒后再试`));
  // 账号没有被删除，原密码仍能登录；审计不记密码。
  assert.equal((await new Client('reauth3-check', '198.51.100.219', srv.base).login('reauth3@example.test', PASS)).status, 200);
  const audit3 = (await u3.request('GET', '/api/security/audit')).data.audits.filter((a) => a.action === 'auth.reauth_failed');
  assert.equal(audit3.length, 10);
  assert.ok(audit3.every((a) => /delete_account/.test(a.detail)));
  assert.ok(!JSON.stringify(audit3).includes(WRONG) && !JSON.stringify(audit3).includes(PASS));
  // 另一 IP 可以正常删除账号。
  const u3b = new Client('reauth3b', '198.51.100.220', srv.base);
  assert.equal((await u3b.login('reauth3@example.test', PASS)).status, 200);
  assert.equal((await u3b.request('POST', '/api/auth/delete-account', { password: PASS })).status, 200);
  assert.equal((await new Client('reauth3-deleted', '198.51.100.221', srv.base).login('reauth3@example.test', PASS)).status, 401);
});

test('v0.14 P0 SSRF：测试放行开关只在 NODE_ENV=test 生效；生产未设/误设 NODE_ENV 时一律不放行自配内网', async (t) => {
  const mock = await startMockAi();
  t.after(() => new Promise((resolve) => mock.server.close(resolve)));
  const IMG = 'data:image/png;base64,' + TINY_PNG_B64;
  for (const [nodeEnv, email, xff] of [['', 'ssrf-noenv@example.test', '198.51.100.231'], ['production', 'ssrf-prod@example.test', '198.51.100.232']]) {
    const srv = await startServer({
      YISHEN_REG_LIMIT_PER_HOUR: '0',
      NODE_ENV: nodeEnv,
      // 即使误设了测试开关，只要 NODE_ENV 不是 test 也不能放行。
      YISHEN_AI_ALLOW_PRIVATE_TEST: '1',
    });
    try {
      const c = new Client('ssrfGate', xff, srv.base);
      assert.equal((await c.register(email, 'Ssrf-gate-12345', 'gate')).status, 201, `NODE_ENV=${JSON.stringify(nodeEnv)} 注册`);
      const db = new DatabaseSync(srv.dbFile);
      db.prepare('INSERT INTO ai_user_models (user_id,base_url,api_key,vision_model,image_model,updated_at) VALUES (?,?,?,?,?,?)')
        .run(c.user.id, `http://127.0.0.1:${mock.port}/v1`, 'sk-own-test-not-real', 'mock-vision', 'mock-image', Date.now());
      db.close();
      const before = mock.state.calls.length;
      const r = await c.request('POST', '/api/ai/recognize', { image: IMG });
      assert.equal(r.status, 400, `NODE_ENV=${JSON.stringify(nodeEnv)} 时自配 http 内网应被拒绝`);
      assert.match(r.data.message, /https:\/\//);
      assert.equal(mock.state.calls.length, before, '放行开关在非 test 环境不应触达上游 mock');
    } finally {
      await srv.close();
    }
  }
});

test('v0.14 P1 管理员停用/恢复权限边界：普通 admin 不能动管理员，超级管理员账号任何 admin 都不能停用', async (t) => {
  const srv = await startServer({ YISHEN_REG_LIMIT_PER_HOUR: '0', YISHEN_ADMIN_EMAIL: 'super-admin@example.test' });
  t.after(() => srv.close());
  const PASS = 'Admin-boundary-12345';
  const reg = async (name, xff, email) => {
    const c = new Client(name, xff, srv.base);
    assert.equal((await c.register(email, PASS, name)).status, 201, `${email} register`);
    return c;
  };

  const superAdmin = await reg('superAdmin', '198.51.100.240', 'super-admin@example.test');
  const superAdmin2 = await reg('superAdmin2', '198.51.100.241', 'super-admin-2@example.test');
  const normalAdmin = await reg('normalAdmin', '198.51.100.242', 'normal-admin@example.test');
  const normalAdmin2 = await reg('normalAdmin2', '198.51.100.243', 'normal-admin-2@example.test');
  const ordinary = await reg('ordinary', '198.51.100.244', 'ordinary-user@example.test');

  // 用 DB 补齐角色：YISHEN_ADMIN_EMAIL 只会让一个注册账号成为 admin，超管标记与其余管理员在测试里直接设置。
  const db = new DatabaseSync(srv.dbFile);
  db.prepare("UPDATE users SET role = 'admin', is_super = 1 WHERE email IN (?, ?)").run('super-admin@example.test', 'super-admin-2@example.test');
  db.prepare("UPDATE users SET role = 'admin' WHERE email IN (?, ?)").run('normal-admin@example.test', 'normal-admin-2@example.test');
  db.close();

  const disable = (c, id, disabled) => c.request('POST', `/api/admin/users/${id}/disable`, { disabled });
  const disabledInDb = (id) => {
    const d = new DatabaseSync(srv.dbFile);
    try { return Boolean(d.prepare('SELECT disabled FROM users WHERE id = ?').get(id)?.disabled); } finally { d.close(); }
  };

  // 1) 普通 admin 停用/恢复超级管理员 -> 403，目标保持启用且会话不被踢。
  let r = await disable(normalAdmin, superAdmin.user.id, true);
  assert.equal(r.status, 403, JSON.stringify(r.data));
  assert.match(r.data.message, /超级管理员/);
  assert.equal(disabledInDb(superAdmin.user.id), false, 'super admin must stay enabled');
  assert.equal((await superAdmin.request('GET', '/api/auth/me')).status, 200, 'failed disable must not revoke super admin session');
  r = await disable(normalAdmin, superAdmin.user.id, false);
  assert.equal(r.status, 403, JSON.stringify(r.data));

  // 2) 普通 admin 停用/恢复另一个普通管理员 -> 403（仅超级管理员可操作管理员账号）。
  r = await disable(normalAdmin, normalAdmin2.user.id, true);
  assert.equal(r.status, 403, JSON.stringify(r.data));
  assert.match(r.data.message, /只有超级管理员/);
  assert.equal(disabledInDb(normalAdmin2.user.id), false);
  r = await disable(normalAdmin, normalAdmin2.user.id, false);
  assert.equal(r.status, 403, JSON.stringify(r.data));

  // 3) 超级管理员也不能停用/恢复超级管理员账号（另一个超管也不行）。
  r = await disable(superAdmin, superAdmin2.user.id, true);
  assert.equal(r.status, 403, JSON.stringify(r.data));
  assert.match(r.data.message, /不能停用或恢复超级管理员账号/);
  assert.equal(disabledInDb(superAdmin2.user.id), false);
  r = await disable(superAdmin, superAdmin2.user.id, false);
  assert.equal(r.status, 403, JSON.stringify(r.data));

  // 4) 已有的 self 限制保留：任何管理员都不能停用自己。
  r = await disable(normalAdmin, normalAdmin.user.id, true);
  assert.equal(r.status, 400, JSON.stringify(r.data));
  assert.match(r.data.message, /不能停用自己/);
  r = await disable(superAdmin, superAdmin.user.id, true);
  assert.equal(r.status, 400, JSON.stringify(r.data));
  assert.match(r.data.message, /不能停用自己/);

  // 5) 超级管理员可以停用/恢复普通管理员。
  r = await disable(superAdmin, normalAdmin.user.id, true);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(disabledInDb(normalAdmin.user.id), true);
  assert.equal((await normalAdmin.request('GET', '/api/auth/me')).status, 401, 'disabled admin session revoked');
  assert.equal((await normalAdmin.login('normal-admin@example.test', PASS)).status, 403, 'disabled admin cannot login');
  r = await disable(superAdmin, normalAdmin.user.id, false);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(disabledInDb(normalAdmin.user.id), false);
  assert.equal((await normalAdmin.login('normal-admin@example.test', PASS)).status, 200, 'enabled admin can login again');

  // 6) 普通 admin 仍可停用/恢复普通用户（不受新边界影响）。
  r = await disable(normalAdmin, ordinary.user.id, true);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(disabledInDb(ordinary.user.id), true);
  assert.equal((await ordinary.request('GET', '/api/auth/me')).status, 401);
  assert.equal((await ordinary.login('ordinary-user@example.test', PASS)).status, 403);
  r = await disable(normalAdmin, ordinary.user.id, false);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(disabledInDb(ordinary.user.id), false);
  assert.equal((await ordinary.login('ordinary-user@example.test', PASS)).status, 200);

  // 7) 普通用户没有管理员权限（既有边界）。
  assert.equal((await ordinary.request('POST', `/api/admin/users/${superAdmin.user.id}/disable`, { disabled: true })).status, 403);
});
