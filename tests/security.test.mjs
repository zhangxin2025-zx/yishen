// v0.2 服务端账号/隔离/会话/审计 测试。
// 起一个临时 Node 服务 + 临时 SQLite，不需要浏览器。
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  env: { ...process.env, PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: DB_FILE },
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
  constructor(name, xff) {
    this.name = name;
    this.xff = xff;
    this.cookie = '';
    this.csrf = '';
    this.user = null;
    this.lastSetCookie = [];
  }
  async request(method, path, body, { csrf = true } = {}) {
    const headers = { 'x-forwarded-for': this.xff };
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (csrf && this.csrf && method !== 'GET' && method !== 'HEAD') headers['x-csrf-token'] = this.csrf;
    const res = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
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
    assert.match(h.headers.get('content-security-policy') || '', /default-src 'self'/);
    assert.equal(h.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(h.headers.get('cache-control'), 'no-store');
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
    let st = (await A2.request('GET', '/api/state')).data;
    assert.equal(st.outfits.length, 1);

    // 删掉 bottom：那套只剩 1 件 → 自动删搭配 + 清掉穿着记录
    const del = await A2.request('DELETE', '/api/items/' + bottomA.id);
    assert.equal(del.status, 200);
    assert.equal(del.data.state.outfits.length, 0);
    assert.equal((del.data.state.meta.wearLog || []).length, 0);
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
  assert.equal((await R.request('DELETE', '/api/ai/config')).status, 200);
});
