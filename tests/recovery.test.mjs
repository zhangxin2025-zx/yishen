// S5/U4 一次性账号恢复码与密码重置 测试。
// 自己起临时 server + 临时 DB（随机端口，不碰生产数据、不调真实 AI）。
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

const PASSWORD_RULE =
  '密码至少 8 位，且必须同时包含字母和数字；不能是纯数字、纯字母或 12345678、password、11111111 这类常见弱口令';
const CODE_RE = /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}(-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{5}){3}$/;
// v0.13：恢复码重置的 429 文案带剩余秒数，且 N 必须与 Retry-After 一致。
const RESET_THROTTLE_RE = /^尝试太频繁了，请 (\d+) 秒后再试$/;
const assertResetThrottle = (res, label = '') => {
  assert.equal(res.status, 429, label);
  const m = RESET_THROTTLE_RE.exec(res.data?.message || '');
  assert.ok(m, `${label} 429 文案应带剩余秒数，实际：${res.data?.message}`);
  const retry = Number(res.headers.get('retry-after'));
  assert.ok(Number.isInteger(retry) && retry > 0, `${label} 应带正整数 Retry-After`);
  assert.equal(Number(m[1]), retry, `${label} 文案秒数应与 Retry-After 一致`);
  return retry;
};
const RESET_FAIL_MESSAGE = '邮箱或恢复码不对';
const NEW_PASS = 'alpha-new-pass-456';

// 测试环境一律用假 AI / 假 Key，避免继承真实 YISHEN_AI_* 配置；关闭注册限流，避免用例互相污染。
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

// 起一个独立的临时 server + 临时 DB。传入已有 tmpDir 可复用同一个库验证重启/旧库建表。
async function startServer({ env = {}, tmpDir = null } = {}) {
  const port = await freePort();
  const tmp = tmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'ys-recovery-test-'));
  const dbFile = path.join(tmp, 'test.sqlite');
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: { ...cleanEnv(), PORT: String(port), HOST: '127.0.0.1', YISHEN_DB: dbFile, ...env },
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
  const close = async ({ keepTmp = false } = {}) => {
    try { child.kill('SIGTERM'); } catch {}
    await sleep(200);
    try { child.kill('SIGKILL'); } catch {}
    if (!keepTmp) {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    }
  };
  if (!ready) {
    const msg = out;
    await close();
    throw new Error('test server did not start:\n' + msg);
  }
  return { base, port, child, dbFile, tmp, close, output: () => out };
}

class Client {
  constructor(name, xff, base, extraHeaders = {}) {
    this.name = name;
    this.xff = xff;
    this.base = base;
    this.extraHeaders = extraHeaders;
    this.cookie = '';
    this.csrf = '';
    this.user = null;
  }
  async request(method, pathname, body, { csrf = true } = {}) {
    const headers = { ...this.extraHeaders };
    if (this.xff) headers['x-forwarded-for'] = this.xff;
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (csrf && this.csrf && method !== 'GET' && method !== 'HEAD') headers['x-csrf-token'] = this.csrf;
    const res = await fetch(this.base + pathname, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
    for (const line of set) {
      if (line.startsWith('ys_session=')) {
        const v = line.split(';')[0].slice('ys_session='.length);
        this.cookie = v ? `ys_session=${v}` : '';
      }
    }
    const text = await res.text();
    let data = null;
    try { data = JSON.parse(text); } catch {}
    if (data?.csrfToken) this.csrf = data.csrfToken;
    if (data?.user) this.user = data.user;
    return { status: res.status, data, text, headers: res.headers };
  }
  register(email, password, name) { return this.request('POST', '/api/auth/register', { email, password, name }); }
  login(email, password) { return this.request('POST', '/api/auth/login', { email, password }); }
}

async function makeUser(srv, email, password, ip) {
  const c = new Client(email, ip, srv.base);
  const r = await c.register(email, password, email.split('@')[0]);
  assert.equal(r.status, 201, `注册 ${email} 应成功：${r.text}`);
  return c;
}

async function issueCode(client, password) {
  const r = await client.request('POST', '/api/auth/recovery', { currentPassword: password });
  assert.equal(r.status, 200, `生成恢复码应成功：${r.text}`);
  assert.match(r.data.code, CODE_RE);
  return r.data;
}

function resetPassword(client, email, code, newPassword) {
  return client.request('POST', '/api/auth/reset-password', { email, code, newPassword });
}

async function rawPost(base, pathname, rawBody, ip) {
  const res = await fetch(base + pathname, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
    body: rawBody,
  });
  const text = await res.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { status: res.status, data, text, headers: res.headers };
}

function withDb(dbFile, fn) {
  const db = new DatabaseSync(dbFile);
  try { return fn(db); } finally { db.close(); }
}

test('S5/U4 生成前 exists=false；未登录 401；错误当前密码 401；缺 CSRF 403；生成成功且查询不泄露明文/哈希', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const EMAIL = 'recovery-one@example.test';
  const PASS = 'alpha-pass-123';
  const c = await makeUser(srv, EMAIL, PASS, '198.51.100.10');

  const before = await c.request('GET', '/api/auth/recovery');
  assert.equal(before.status, 200);
  assert.deepEqual(before.data, { exists: false, createdAt: null });

  // 未登录：GET / POST 都应 401，且不创建恢复码。
  const anon = new Client('anon', '198.51.100.11', srv.base);
  const anonGet = await anon.request('GET', '/api/auth/recovery');
  assert.equal(anonGet.status, 401);
  assert.equal(anonGet.data.message, '需要登录');
  const anonPost = await anon.request('POST', '/api/auth/recovery', { currentPassword: PASS });
  assert.equal(anonPost.status, 401);
  assert.equal(anonPost.data.message, '需要登录');

  // 当前密码错误 → 401「当前密码不对」，不生成恢复码。
  const wrong = await c.request('POST', '/api/auth/recovery', { currentPassword: 'wrong-pass-999' });
  assert.equal(wrong.status, 401);
  assert.equal(wrong.data.message, '当前密码不对');
  assert.equal((await c.request('GET', '/api/auth/recovery')).data.exists, false);

  // 缺少 CSRF 头 → 走现有 checkWrite 的 403，不生成恢复码。
  const noCsrf = await c.request('POST', '/api/auth/recovery', { currentPassword: PASS }, { csrf: false });
  assert.equal(noCsrf.status, 403);
  assert.equal(noCsrf.data.message, '安全校验失败，请刷新页面再试');
  assert.equal((await c.request('GET', '/api/auth/recovery')).data.exists, false);

  const made = await c.request('POST', '/api/auth/recovery', { currentPassword: PASS });
  assert.equal(made.status, 200);
  assert.match(made.data.code, CODE_RE);
  assert.equal(made.data.code.replace(/-/g, '').length, 20);
  assert.ok(Number.isInteger(made.data.createdAt) && made.data.createdAt > 0);
  assert.ok(!made.text.includes('scrypt'), '生成响应不应出现哈希算法/哈希');

  // 查询只返回 {exists, createdAt}；任何位置都不出现明文或哈希。
  const after = await c.request('GET', '/api/auth/recovery');
  assert.equal(after.status, 200);
  assert.deepEqual(after.data, { exists: true, createdAt: made.data.createdAt });
  assert.deepEqual(Object.keys(after.data).sort(), ['createdAt', 'exists']);
  const compact = made.data.code.replace(/-/g, '');
  assert.ok(!after.text.includes(made.data.code), 'GET 响应不应包含明文恢复码');
  assert.ok(!after.text.includes(compact), 'GET 响应不应包含去连字符的恢复码');
  assert.ok(!after.text.includes('scrypt'), 'GET 响应不应包含哈希');
  assert.ok(!after.text.includes('code_hash'), 'GET 响应不应包含哈希字段');

  // DB 只存 scrypt 哈希，不存明文。
  const row = withDb(srv.dbFile, (db) => db.prepare('SELECT * FROM recovery_codes WHERE user_id = ?').get(c.user.id));
  assert.ok(row, '应有一条恢复码记录');
  assert.match(row.code_hash, /^scrypt\$/);
  assert.ok(!row.code_hash.includes(compact));
  assert.ok(!row.code_hash.includes(made.data.code));
  assert.ok(Number.isInteger(row.created_at) && row.created_at === made.data.createdAt);
});

test('S5/U4 错误恢复码/未知邮箱/他人恢复码统一 400「邮箱或恢复码不对」，旧密码仍可登录', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const A_EMAIL = 'recovery-a@example.test';
  const B_EMAIL = 'recovery-b@example.test';
  const A_PASS = 'alpha-pass-123';
  const B_PASS = 'beta-pass-123';
  const a = await makeUser(srv, A_EMAIL, A_PASS, '198.51.100.20');
  const b = await makeUser(srv, B_EMAIL, B_PASS, '198.51.100.21');
  const codeA = (await issueCode(a, A_PASS)).code;
  const codeB = (await issueCode(b, B_PASS)).code;

  const attempts = [
    { label: '错误且格式合法的恢复码', email: A_EMAIL, code: 'BBBBB-BBBBB-BBBBB-BBBBB', ip: '203.0.113.1' },
    { label: '未知邮箱', email: 'nobody@example.test', code: codeA, ip: '203.0.113.2' },
    { label: '另一用户的恢复码', email: A_EMAIL, code: codeB, ip: '203.0.113.3' },
    { label: '格式错误的恢复码', email: A_EMAIL, code: 'WRONG-CODE', ip: '203.0.113.4' },
  ];
  const messages = new Set();
  for (const at of attempts) {
    const cl = new Client('probe', at.ip, srv.base);
    const r = await resetPassword(cl, at.email, at.code, NEW_PASS);
    assert.equal(r.status, 400, `${at.label} 应返回 400`);
    assert.equal(r.data.message, RESET_FAIL_MESSAGE, `${at.label} 文案应统一`);
    messages.add(r.data.message);
  }
  assert.equal(messages.size, 1, '所有失败应使用同一文案，不暴露账号是否存在');

  // 失败不消耗恢复码、不改密码：旧密码仍可登录，A 的恢复码仍然存在。
  const aLogin = await new Client('a-login', '198.51.100.22', srv.base).login(A_EMAIL, A_PASS);
  assert.equal(aLogin.status, 200, 'A 的旧密码应仍可登录');
  const bLogin = await new Client('b-login', '198.51.100.23', srv.base).login(B_EMAIL, B_PASS);
  assert.equal(bLogin.status, 200, 'B 的旧密码应仍可登录');
  assert.equal((await a.request('GET', '/api/auth/recovery')).data.exists, true);
  const count = withDb(srv.dbFile, (db) => db.prepare('SELECT COUNT(*) AS c FROM recovery_codes').get().c);
  assert.equal(count, 2, '失败的尝试不应消耗恢复码');
});

test('S5/U4 弱新密码被拒且不消耗恢复码；邮箱/恢复码格式校验', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const EMAIL = 'recovery-weak@example.test';
  const PASS = 'alpha-pass-123';
  const c = await makeUser(srv, EMAIL, PASS, '198.51.100.30');
  const made = await issueCode(c, PASS);

  // 弱密码（纯数字、纯字母、过短）按现有 checkPassword 规则 400，且不消耗恢复码。
  for (const weak of ['12345678', 'abcdefgh', 'abc123']) {
    const r = await resetPassword(new Client('weak', '198.51.100.31', srv.base), EMAIL, made.code, weak);
    assert.equal(r.status, 400, `弱密码 ${weak} 应被拒`);
    assert.equal(r.data.message, PASSWORD_RULE, `弱密码 ${weak} 应返回现有密码规则文案`);
    const still = withDb(srv.dbFile, (db) => db.prepare('SELECT COUNT(*) AS c FROM recovery_codes WHERE user_id = ?').get(c.user.id).c);
    assert.equal(still, 1, '弱密码被拒后恢复码不应被消耗');
  }

  // 邮箱格式不对 → 现有提示，不消耗恢复码。
  const badEmail = await resetPassword(new Client('bad-email', '198.51.100.32', srv.base), 'not-an-email', made.code, NEW_PASS);
  assert.equal(badEmail.status, 400);
  assert.equal(badEmail.data.message, '邮箱格式不对');

  // 恢复码格式不对 → 统一 400「邮箱或恢复码不对」，不消耗恢复码。
  const badCode = await resetPassword(new Client('bad-code', '198.51.100.33', srv.base), EMAIL, 'abc', NEW_PASS);
  assert.equal(badCode.status, 400);
  assert.equal(badCode.data.message, RESET_FAIL_MESSAGE);
  assert.equal((await c.request('GET', '/api/auth/recovery')).data.exists, true);

  // 用同一恢复码 + 强密码可以成功；成功后码被消耗，返回 {ok:true}。
  const ok = await resetPassword(new Client('strong', '198.51.100.34', srv.base), EMAIL, made.code, NEW_PASS);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data, { ok: true });
  const left = withDb(srv.dbFile, (db) => db.prepare('SELECT COUNT(*) AS c FROM recovery_codes WHERE user_id = ?').get(c.user.id).c);
  assert.equal(left, 0, '成功后恢复码应被一次性删除');
  assert.equal((await new Client('new-login', '198.51.100.35', srv.base).login(EMAIL, NEW_PASS)).status, 200);
});

test('S5/U4 正确重置：旧密码 401、旧会话全失效、新密码可登录、旧码复用失败、审计 auth.password_reset', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const EMAIL = 'recovery-reset@example.test';
  const PASS = 'alpha-pass-123';
  const c1 = await makeUser(srv, EMAIL, PASS, '198.51.100.40');
  const made = await issueCode(c1, PASS);
  // 第二台设备的登录会话，重置后必须一起失效。
  const c2 = new Client('second-device', '198.51.100.41', srv.base);
  assert.equal((await c2.login(EMAIL, PASS)).status, 200);
  assert.equal((await c1.request('GET', '/api/auth/me')).status, 200);
  assert.equal((await c2.request('GET', '/api/auth/me')).status, 200);

  const before = withDb(srv.dbFile, (db) => db.prepare('SELECT password_hash, password_changed_at FROM users WHERE id = ?').get(c1.user.id));
  const t0 = Date.now();
  // 校验忽略大小写、空格、连字符：这里故意用小写并用空格代替连字符。
  const sloppyCode = made.code.toLowerCase().replace(/-/g, '   ');
  const resetClient = new Client('resetter', '198.51.100.42', srv.base);
  const reset = await resetPassword(resetClient, EMAIL, sloppyCode, NEW_PASS);
  assert.equal(reset.status, 200, reset.text);
  assert.deepEqual(reset.data, { ok: true });
  assert.equal(reset.headers.get('set-cookie'), null, '重置不应自动登录（不发会话 Cookie）');
  assert.equal(resetClient.cookie, '');
  assert.equal(
    withDb(srv.dbFile, (db) => db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?').get(c1.user.id).c),
    0,
    '重置成功后所有会话应立即删除',
  );

  // 旧会话（所有设备）立即失效，旧密码立即失效。
  assert.equal((await c1.request('GET', '/api/auth/me')).status, 401);
  assert.equal((await c2.request('GET', '/api/auth/me')).status, 401);
  const oldLogin = await new Client('old-login', '198.51.100.43', srv.base).login(EMAIL, PASS);
  assert.equal(oldLogin.status, 401);
  assert.equal(oldLogin.data.message, '邮箱或密码不对');

  // 新密码可登录。
  const c3 = new Client('new-device', '198.51.100.44', srv.base);
  assert.equal((await c3.login(EMAIL, NEW_PASS)).status, 200);
  assert.equal((await c3.request('GET', '/api/auth/me')).status, 200);
  // 重置后恢复码已消耗：查询 exists=false。
  assert.deepEqual((await c3.request('GET', '/api/auth/recovery')).data, { exists: false, createdAt: null });

  // 旧恢复码复用失败，且不会改掉新密码。
  const reuse = await resetPassword(new Client('reuse', '198.51.100.45', srv.base), EMAIL, made.code, 'alpha-third-pass-789');
  assert.equal(reuse.status, 400);
  assert.equal(reuse.data.message, RESET_FAIL_MESSAGE);
  assert.equal((await new Client('still-new', '198.51.100.46', srv.base).login(EMAIL, NEW_PASS)).status, 200);

  // DB：password_hash 已更新、password_changed_at 已更新、sessions / recovery_codes 清空。
  withDb(srv.dbFile, (db) => {
    const u = db.prepare('SELECT password_hash, password_changed_at FROM users WHERE id = ?').get(c1.user.id);
    assert.notEqual(u.password_hash, before.password_hash);
    assert.ok(u.password_changed_at >= t0, 'password_changed_at 应更新为重置时间');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM recovery_codes WHERE user_id = ?').get(c1.user.id).c, 0, '恢复码应被删除');
  });

  // 审计：有 auth.password_reset（固定 detail）与 account.recovery_create；不泄露恢复码/密码。
  const audits = (await c3.request('GET', '/api/security/audit')).data.audits;
  const resetAudit = audits.find((a) => a.action === 'auth.password_reset');
  assert.ok(resetAudit, '审计里应有 auth.password_reset');
  assert.equal(resetAudit.detail, '使用恢复码重置密码，已退出全部会话');
  assert.ok(audits.some((a) => a.action === 'account.recovery_create'), '审计里应有 account.recovery_create');
  const compact = made.code.replace(/-/g, '');
  const auditText = JSON.stringify(audits);
  assert.ok(!auditText.includes(made.code) && !auditText.includes(compact), '审计不应包含恢复码');
  assert.ok(!auditText.includes(PASS) && !auditText.includes(NEW_PASS), '审计不应包含密码');
  withDb(srv.dbFile, (db) => {
    const rows = db.prepare('SELECT action, detail FROM audit_logs WHERE user_id = ?').all(c1.user.id);
    for (const r of rows) {
      assert.ok(!String(r.detail).includes(compact), `审计 detail 不应包含恢复码（${r.action}）`);
      assert.ok(!String(r.detail).includes(made.code), `审计 detail 不应包含恢复码（${r.action}）`);
      assert.ok(!String(r.detail).includes(PASS) && !String(r.detail).includes(NEW_PASS), `审计 detail 不应包含密码（${r.action}）`);
    }
  });
});

test('S5/U4 重新生成后旧码失效、新码可用；恢复码只能使用一次', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const EMAIL = 'recovery-regen@example.test';
  const PASS = 'alpha-pass-123';
  const c = await makeUser(srv, EMAIL, PASS, '198.51.100.50');
  const first = await issueCode(c, PASS);
  const second = await issueCode(c, PASS);
  assert.notEqual(second.code, first.code, '重新生成应得到不同的恢复码');
  assert.equal((await c.request('GET', '/api/auth/recovery')).data.createdAt, second.createdAt);
  assert.equal(withDb(srv.dbFile, (db) => db.prepare('SELECT COUNT(*) AS c FROM recovery_codes WHERE user_id = ?').get(c.user.id).c), 1, '每用户只保留一条恢复码');

  // 旧码立即失效。
  const oldAttempt = await resetPassword(new Client('old-code', '198.51.100.51', srv.base), EMAIL, first.code, NEW_PASS);
  assert.equal(oldAttempt.status, 400);
  assert.equal(oldAttempt.data.message, RESET_FAIL_MESSAGE);
  assert.equal((await c.request('GET', '/api/auth/recovery')).data.exists, true, '旧码失败不应影响新码');

  // 新码可用，且成功后立即消耗。
  const ok = await resetPassword(new Client('new-code', '198.51.100.52', srv.base), EMAIL, second.code, NEW_PASS);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.data, { ok: true });
  const reuse = await resetPassword(new Client('reuse-code', '198.51.100.53', srv.base), EMAIL, second.code, 'alpha-third-pass-789');
  assert.equal(reuse.status, 400);
  assert.equal(reuse.data.message, RESET_FAIL_MESSAGE);

  // 旧密码失效，新密码可登录（第二次复用失败没有改新密码）。
  assert.equal((await new Client('old-pass', '198.51.100.54', srv.base).login(EMAIL, PASS)).status, 401);
  assert.equal((await new Client('new-pass', '198.51.100.55', srv.base).login(EMAIL, NEW_PASS)).status, 200);
});

test('S5/U4 限流：同邮箱+IP 10 次失败后 429，其他 IP 仍可成功；auth 令牌桶 30 次/10 分钟且带 Retry-After', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const A_EMAIL = 'recovery-limit-a@example.test';
  const B_EMAIL = 'recovery-limit-b@example.test';
  const A_PASS = 'alpha-pass-123';
  const B_PASS = 'beta-pass-123';
  const B_NEW_PASS = 'beta-new-pass-456';
  const a = await makeUser(srv, A_EMAIL, A_PASS, '198.51.100.60');
  const b = await makeUser(srv, B_EMAIL, B_PASS, '198.51.100.61');
  const codeA = (await issueCode(a, A_PASS)).code;
  const codeB = (await issueCode(b, B_PASS)).code;

  const ATK_IP = '203.0.113.70';
  const attacker = new Client('reset-attacker', ATK_IP, srv.base);
  const WRONG = 'BBBBB-BBBBB-BBBBB-BBBBB';
  for (let i = 0; i < 10; i++) {
    const r = await resetPassword(attacker, A_EMAIL, WRONG, NEW_PASS);
    assert.equal(r.status, 400, `第 ${i + 1} 次错误恢复码应 400`);
    assert.equal(r.data.message, RESET_FAIL_MESSAGE);
  }

  // 失败只影响计数，不消耗恢复码。
  assert.equal((await a.request('GET', '/api/auth/recovery')).data.exists, true);

  // 第 11 次：即使恢复码正确，同邮箱+IP 也被 429，并带 Retry-After。
  const locked = await resetPassword(attacker, A_EMAIL, codeA, NEW_PASS);
  const retry = assertResetThrottle(locked, '失败锁定');
  assert.ok(retry <= 600, '失败限流响应应带 Retry-After 秒数');
  // 已锁定的邮箱+IP 即使这次输入弱密码/错误格式，也一律 429，不再进入校验。
  const lockedWeak = await resetPassword(attacker, A_EMAIL, 'bad', '12345678');
  const retryWeak = assertResetThrottle(lockedWeak, '失败锁定（弱密码）');
  assert.ok(retryWeak <= 600);

  // 不按邮箱全局锁定：其他 IP 用正确恢复码仍可重置成功。
  const otherIp = new Client('other-ip', '203.0.113.71', srv.base);
  const ok = await resetPassword(otherIp, A_EMAIL, codeA, NEW_PASS);
  assert.equal(ok.status, 200, '其他 IP 不应被同邮箱+IP 的失败锁死');
  assert.deepEqual(ok.data, { ok: true });

  // auth 令牌桶：同一 IP 30 次/10 分钟，超限 429 + Retry-After（用非法 JSON 占满额度，不触发密码校验）。
  const BUCKET_IP = '203.0.113.72';
  for (let i = 0; i < 30; i++) {
    const r = await rawPost(srv.base, '/api/auth/reset-password', '{', BUCKET_IP);
    assert.equal(r.status, 400, `第 ${i + 1} 次非法重置请求应 400`);
    assert.equal(r.data.message, '请求格式不对');
  }
  const bucketBlocked = await rawPost(srv.base, '/api/auth/reset-password', '{', BUCKET_IP);
  const bucketRetry = assertResetThrottle(bucketBlocked, 'auth 令牌桶');
  assert.ok(bucketRetry > 0 && bucketRetry <= 600, 'auth 令牌桶的剩余秒数应在 10 分钟窗口内');

  // 令牌桶按 IP 独立：另一个 IP（B 账号）仍可正常重置。
  const healthy = await resetPassword(new Client('healthy', '203.0.113.73', srv.base), B_EMAIL, codeB, B_NEW_PASS);
  assert.equal(healthy.status, 200);
  assert.equal((await new Client('b-new-login', '203.0.113.74', srv.base).login(B_EMAIL, B_NEW_PASS)).status, 200);
});

test('S5/U4 清空数据保留恢复码；删除账号级联删除恢复码与会话', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const EMAIL = 'recovery-cascade@example.test';
  const PASS = 'alpha-pass-123';
  const c = await makeUser(srv, EMAIL, PASS, '198.51.100.70');
  await issueCode(c, PASS);
  const userId = c.user.id;

  // 清空衣橱数据不应动账号安全数据（恢复码）。
  const cleared = await c.request('POST', '/api/data/clear', {});
  assert.equal(cleared.status, 200);
  const infoAfterClear = await c.request('GET', '/api/auth/recovery');
  assert.equal(infoAfterClear.status, 200);
  assert.equal(infoAfterClear.data.exists, true, '清空数据后恢复码仍应存在');
  assert.ok(Number.isInteger(infoAfterClear.data.createdAt));
  assert.equal(withDb(srv.dbFile, (db) => db.prepare('SELECT COUNT(*) AS c FROM recovery_codes WHERE user_id = ?').get(userId).c), 1, '清空数据不应删除恢复码');

  // 删除账号：recovery_codes / sessions 靠 FK ON DELETE CASCADE 清理。
  const deleted = await c.request('POST', '/api/auth/delete-account', { password: PASS });
  assert.equal(deleted.status, 200);
  assert.deepEqual(deleted.data, { ok: true });
  withDb(srv.dbFile, (db) => {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM users WHERE id = ?').get(userId).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM recovery_codes WHERE user_id = ?').get(userId).c, 0, '删账号应级联删除恢复码');
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?').get(userId).c, 0, '删账号应级联删除会话');
  });
  assert.equal((await c.request('GET', '/api/auth/me')).status, 401);
});

test('S5/U4 停用账号可重置但不自动恢复可用（登录仍 403）', async (t) => {
  const srv = await startServer();
  t.after(() => srv.close());
  const EMAIL = 'recovery-disabled@example.test';
  const PASS = 'alpha-pass-123';
  const c = await makeUser(srv, EMAIL, PASS, '198.51.100.80');
  const made = await issueCode(c, PASS);
  withDb(srv.dbFile, (db) => db.prepare('UPDATE users SET disabled = 1 WHERE id = ?').run(c.user.id));

  // 被停用后原会话立即不可用。
  assert.equal((await c.request('GET', '/api/auth/me')).status, 401);

  // 允许用恢复码重置（不自动启用），重置本身成功。
  const reset = await resetPassword(new Client('disabled-reset', '198.51.100.81', srv.base), EMAIL, made.code, NEW_PASS);
  assert.equal(reset.status, 200);
  assert.deepEqual(reset.data, { ok: true });
  assert.equal(withDb(srv.dbFile, (db) => db.prepare('SELECT disabled FROM users WHERE id = ?').get(c.user.id).disabled), 1, '重置不应解除停用');

  // 登录仍受 disabled 限制；旧密码也已失效。
  const blocked = await new Client('disabled-login', '198.51.100.82', srv.base).login(EMAIL, NEW_PASS);
  assert.equal(blocked.status, 403);
  assert.equal(blocked.data.message, '这个账号已被停用，请联系管理员');
  assert.equal((await new Client('disabled-old', '198.51.100.83', srv.base).login(EMAIL, PASS)).status, 401);

  // 管理员恢复账号后，新密码可以正常登录（说明重置确实写入了新哈希）。
  withDb(srv.dbFile, (db) => db.prepare('UPDATE users SET disabled = 0 WHERE id = ?').run(c.user.id));
  assert.equal((await new Client('enabled-login', '198.51.100.84', srv.base).login(EMAIL, NEW_PASS)).status, 200);
});

test('S5/U4 旧库启动自动创建 recovery_codes 表', async (t) => {
  const srv1 = await startServer();
  const EMAIL = 'recovery-olddb@example.test';
  const PASS = 'alpha-pass-123';
  let c;
  try {
    c = await makeUser(srv1, EMAIL, PASS, '198.51.100.90');
    await issueCode(c, PASS);
  } finally {
    await srv1.close({ keepTmp: true });
  }
  // 模拟旧库：删掉 recovery_codes 表（保留 users / sessions 等）。
  withDb(srv1.dbFile, (db) => db.exec('DROP TABLE recovery_codes'));
  assert.equal(withDb(srv1.dbFile, (db) => db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='recovery_codes'").get().c), 0);

  const srv2 = await startServer({ tmpDir: srv1.tmp });
  t.after(() => srv2.close());
  // 启动后表自动重建；旧会话仍有效（同一 DB），GET 返回 exists=false。
  assert.equal(
    withDb(srv2.dbFile, (db) => db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE type='table' AND name='recovery_codes'").get().c),
    1,
    '启动时应 CREATE TABLE IF NOT EXISTS recovery_codes',
  );
  const c2 = new Client('old-session', '198.51.100.91', srv2.base);
  c2.cookie = c.cookie;
  c2.csrf = c.csrf;
  const info = await c2.request('GET', '/api/auth/recovery');
  assert.equal(info.status, 200);
  assert.deepEqual(info.data, { exists: false, createdAt: null });
  const made = await issueCode(c2, PASS);
  const reset = await resetPassword(new Client('olddb-reset', '198.51.100.92', srv2.base), EMAIL, made.code, NEW_PASS);
  assert.equal(reset.status, 200);
  assert.equal((await new Client('olddb-login', '198.51.100.93', srv2.base).login(EMAIL, NEW_PASS)).status, 200);
});
