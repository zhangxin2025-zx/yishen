// S5/U4：已登录生成一次性恢复码；退出后用邮箱 + 恢复码重置密码。
// 自己起临时 server + Chrome，不调用 AI、不碰真实数据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-recovery-ui-'));
const OUT = path.join(TMP, 'shots');
fs.mkdirSync(OUT, { recursive: true });
async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return port;
}
const PORT = await freePort();
let CHROME_PORT = await freePort();
while (CHROME_PORT === PORT) CHROME_PORT = await freePort();
const BASE = `http://127.0.0.1:${PORT}/`;
const env = {
  ...process.env,
  PORT: String(PORT), HOST: '127.0.0.1', YISHEN_DB: path.join(TMP, 'test.sqlite'),
  YISHEN_AI_BASE_URL: 'https://mock.invalid/v1', YISHEN_AI_KEY: 'test-key-not-real',
  YISHEN_AI_VISION_MODEL: 'mock-vision', YISHEN_AI_IMAGE_MODEL: 'mock-image',
  YISHEN_REG_LIMIT_PER_HOUR: '0',
};
const CHILD = spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] });
let SERVER_OUT = '';
CHILD.stdout.on('data', (d) => { SERVER_OUT += d; });
CHILD.stderr.on('data', (d) => { SERVER_OUT += d; });

const results = [];
const ok = (name, cond, detail = '') => {
  results.push(!!cond);
  console.log((cond ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : ''));
};
const email = `recovery-${Date.now()}@example.test`;
const oldPass = 'OldRecovery-pass-2026';
const newPass = 'NewRecovery-pass-2026';
let c;
async function apiJson(pathname, opts = {}) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const r = await fetch(BASE.replace(/\/$/, '') + pathname, { ...opts, signal: AbortSignal.timeout(20000) });
      let body = null;
      try { body = await r.json(); } catch {}
      return { status: r.status, body, headers: r.headers };
    } catch (e) { last = e; await sleep(500); }
  }
  throw last;
}
try {
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(BASE + 'api/health')).ok) { ready = true; break; } } catch {}
    await sleep(150);
  }
  if (!ready) throw new Error('server did not start: ' + SERVER_OUT.slice(-500));
  c = await launchChrome({ port: CHROME_PORT, profile: path.join(TMP, 'chrome'), webgl: false, width: 390, height: 844 });
  await c.send('DOM.enable');
  await c.goto(BASE);
  await c.waitFor('!!document.querySelector("#authForm")', { timeout: 20000 });
  await c.evaluate(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='恢复码测试'; document.querySelector('#authEmail').value=${JSON.stringify(email)}; document.querySelector('#authPassword').value=${JSON.stringify(oldPass)}; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 20000 });
  await c.evaluate('location.hash = "#/settings"');
  await c.waitFor('!!document.querySelector("#recoveryCard")', { timeout: 15000 });
  await c.waitFor('document.querySelector("#recoveryCard .role-pill")?.innerText.trim() === "未生成"', { timeout: 15000 });
  const initial = await c.evaluate(`(() => ({ needsLoad: !!document.querySelector("#recoveryCard"), hasCode: !!document.querySelector(".recovery-code"), forgotOnLogin: false }))()`);
  ok('设置页有「账号恢复码」卡片，初始为未生成、不显示明文', initial.needsLoad && !initial.hasCode, JSON.stringify(initial));

  // 先生成一个旧会话，稍后验证重置密码会让所有设备上的会话立即失效。
  const loginOld = await apiJson('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE.replace(/\/$/, '') }, body: JSON.stringify({ email, password: oldPass }) });
  const oldCookie = (loginOld.headers.getSetCookie?.() || []).find((x) => x.startsWith('ys_session='))?.split(';')[0] || '';
  const oldSessionBefore = oldCookie ? await apiJson('/api/auth/me', { headers: { Cookie: oldCookie } }) : { status: 0 };
  ok('重置前旧设备会话有效', loginOld.status === 200 && oldSessionBefore.status === 200, JSON.stringify({ login: loginOld.status, me: oldSessionBefore.status }));

  // 当前密码错误：401，不生成。
  await c.evaluate(`(() => { document.getElementById('recoveryPassword').value = 'Wrong-pass-9999'; document.querySelector('[data-action="generate-recovery"]').click(); return true; })()`);
  await c.waitFor('document.querySelector(".toast")?.innerText.includes("当前密码不对")', { timeout: 12000 });
  const wrongGen = await c.evaluate(`(() => ({ code: !!document.querySelector(".recovery-code"), status: document.querySelector("#recoveryCard .role-pill")?.innerText.trim() || '' }))()`);
  ok('生成恢复码需要当前密码，密码错误不生成', !wrongGen.code && wrongGen.status === '未生成', JSON.stringify(wrongGen));

  // 正确密码生成。
  await c.evaluate(`(() => { document.getElementById('recoveryPassword').value = ${JSON.stringify(oldPass)}; document.querySelector('[data-action="generate-recovery"]').click(); return true; })()`);
  await c.waitFor('!!document.querySelector(".recovery-code")', { timeout: 15000 });
  const generated = await c.evaluate(`(() => ({ code: document.querySelector(".recovery-code")?.innerText.trim() || '', status: document.querySelector("#recoveryCard .role-pill")?.innerText.trim() || '', copy: !!document.querySelector('[data-action="copy-recovery-code"]'), download: !!document.querySelector('[data-action="download-recovery-code"]') }))()`);
  ok('生成后只显示一次恢复码，并支持复制/下载', /^[A-Z0-9]{4,5}(-[A-Z0-9]{4,5}){3,4}$/.test(generated.code) && generated.status === '已生成' && generated.copy && generated.download, JSON.stringify({ code: generated.code, status: generated.status, copy: generated.copy, download: generated.download }));
  const info = await c.evaluate('fetch("/api/auth/recovery").then(async r => ({ status: r.status, body: await r.json() }))');
  ok('恢复码元数据接口只返回已生成状态，不回显明文/哈希', info.status === 200 && info.body.exists === true && !JSON.stringify(info.body).includes(generated.code) && !('code' in info.body) && !('codeHash' in info.body) && !('code_hash' in info.body), JSON.stringify(info));
  await c.screenshot(path.join(OUT, '01-recovery-code.png'));

  // 退出登录，从登录页进入「忘记密码」。
  await c.evaluate(`document.querySelector('[data-action="logout"]').click()`);
  await c.waitFor('!!document.querySelector("#authForm")', { timeout: 15000 });
  await c.waitFor('!!document.querySelector(\'[data-action="auth-mode"][data-mode="reset"]\')', { timeout: 10000 });
  await c.evaluate(`document.querySelector('[data-action="auth-mode"][data-mode="reset"]').click()`);
  await c.waitFor('!!document.querySelector("#authRecoveryCode")', { timeout: 10000 });
  const resetUi = await c.evaluate(`(() => ({ hasEmail: !!document.querySelector("#authEmail"), hasCode: !!document.querySelector("#authRecoveryCode"), hasPw2: !!document.querySelector("#authPassword2"), forgotHidden: !document.querySelector('[data-action="auth-mode"][data-mode="reset"]'), note: document.querySelector(".auth-note")?.innerText || '' }))()`);
  ok('登录页「忘记密码」进入恢复码重置表单，并提示登录后重新生成恢复码', resetUi.hasEmail && resetUi.hasCode && resetUi.hasPw2 && resetUi.forgotHidden && resetUi.note.includes('只能使用一次') && resetUi.note.includes('重新生成'), JSON.stringify(resetUi));

  // 错误恢复码：统一文案，不泄露邮箱是否存在。
  await c.evaluate(`(() => { document.querySelector('#authEmail').value=${JSON.stringify(email)}; document.querySelector('#authRecoveryCode').value='AAAAA-AAAAA-AAAAA-AAAAA'; document.querySelector('#authPassword').value=${JSON.stringify(newPass)}; document.querySelector('#authPassword2').value=${JSON.stringify(newPass)}; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".form-error")', { timeout: 15000 });
  const wrongReset = await c.evaluate(`document.querySelector(".form-error")?.innerText.trim() || ""`);
  const resetStillOpen = await c.evaluate('!!document.querySelector("#authRecoveryCode")');
  ok('错误恢复码被拒绝且显示统一文案', wrongReset === '邮箱或恢复码不对' && resetStillOpen, wrongReset);
  const unknownReset = await apiJson('/api/auth/reset-password', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE.replace(/\/$/, '') }, body: JSON.stringify({ email: 'nobody-recovery@example.test', code: generated.code, newPassword: newPass }) });
  ok('未知邮箱与错误恢复码返回相同状态与文案', unknownReset.status === 400 && unknownReset.body?.message === '邮箱或恢复码不对', JSON.stringify({ status: unknownReset.status, message: unknownReset.body?.message }));
  // 失败后旧密码仍可用。
  const oldStill = await apiJson('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE.replace(/\/$/, '') }, body: JSON.stringify({ email, password: oldPass }) });
  ok('错误恢复码不会改动原密码', oldStill.status === 200, `status=${oldStill.status}`);

  // 正确恢复码重置密码。
  await c.evaluate(`(() => { document.querySelector('#authRecoveryCode').value=${JSON.stringify(generated.code)}; document.querySelector('#authPassword').value=${JSON.stringify(newPass)}; document.querySelector('#authPassword2').value=${JSON.stringify(newPass)}; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".form-notice")', { timeout: 15000 });
  const afterReset = await c.evaluate(`(() => ({ notice: document.querySelector(".form-notice")?.innerText.trim() || '', toast: document.querySelector(".toast")?.innerText.trim() || '', loginTab: !!document.querySelector('[data-action="auth-mode"][data-mode="login"]'), email: document.querySelector("#authEmail")?.value || '', resetFieldGone: !document.querySelector("#authRecoveryCode") }))()`);
  ok('恢复码正确时重置成功并回到登录表单，提醒原恢复码已用且登录后重新生成', afterReset.notice.includes('密码已重置') && afterReset.notice.includes('重新生成') && afterReset.notice.includes('设置 → 账号恢复码') && afterReset.toast.includes('重新生成') && afterReset.loginTab && afterReset.email === email && afterReset.resetFieldGone, JSON.stringify(afterReset));

  // 服务端：旧会话/旧密码立即失效，恢复码只能用一次。
  const oldSessionAfter = oldCookie ? await apiJson('/api/auth/me', { headers: { Cookie: oldCookie } }) : { status: 0 };
  const oldPasswordAfter = await apiJson('/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE.replace(/\/$/, '') }, body: JSON.stringify({ email, password: oldPass }) });
  const reuse = await apiJson('/api/auth/reset-password', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: BASE.replace(/\/$/, '') }, body: JSON.stringify({ email, code: generated.code, newPassword: 'Another-pass-2026' }) });
  ok('重置后旧会话和旧密码立即失效', oldSessionAfter.status === 401 && oldPasswordAfter.status === 401, JSON.stringify({ oldSession: oldSessionAfter.status, oldPassword: oldPasswordAfter.status }));
  ok('恢复码使用一次后立即失效', reuse.status === 400 && reuse.body?.message === '邮箱或恢复码不对', JSON.stringify({ status: reuse.status, message: reuse.body?.message }));

  // 用新密码登录；设置页恢复码回到「未生成」，安全日志记下重置。
  await c.evaluate(`(() => { document.querySelector('#authPassword').value=${JSON.stringify(newPass)}; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 20000 });
  await c.evaluate('location.hash = "#/settings"');
  await c.waitFor('!!document.querySelector("#recoveryCard")', { timeout: 15000 });
  await c.waitFor('document.querySelector("#recoveryCard .role-pill")?.innerText.trim() === "未生成"', { timeout: 15000 });
  await c.waitFor('document.body.innerText.includes("用恢复码重置密码")', { timeout: 20000 });
  const finalUi = await c.evaluate(`(() => ({ status: document.querySelector("#recoveryCard .role-pill")?.innerText.trim() || '', audits: document.body.innerText.includes("用恢复码重置密码"), hasCode: !!document.querySelector(".recovery-code") }))()`);
  ok('新密码可登录，恢复码已消耗且安全日志有记录', finalUi.status === '未生成' && finalUi.audits && !finalUi.hasCode, JSON.stringify(finalUi));
  await c.screenshot(path.join(OUT, '02-after-reset.png'));
  ok('恢复码流程没有 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
} catch (err) {
  console.error('RECOVERY UI FAILED', err.message);
  try { console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => ''))?.slice(0, 1200)); } catch {}
  console.log('errors:', c?.errors || []);
  process.exitCode = 1;
} finally {
  if (c) await c.close().catch(() => {});
  CHILD.kill('SIGTERM');
  await sleep(200);
  try { CHILD.kill('SIGKILL'); } catch {}
  if (!process.exitCode) {
    try { fs.rmSync(TMP, { recursive: true, force: true }); } catch {}
  } else {
    console.log('kept tmp dir:', TMP);
  }
}
console.log(`RECOVERY UI RESULT ${results.filter(Boolean).length}/${results.length}`);
