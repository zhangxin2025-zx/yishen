// P10：要求输入框支持「@ 选单品」联想，插入现有编号识别；衣橱卡片 No. 更醒目。
// 自己起临时 server + Chrome，不调用 AI、不碰真实数据。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { launchChrome, sleep } from './cdp.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-mention-'));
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
let c;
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
  await c.evaluate(`(() => { document.querySelector('[data-action="auth-mode"][data-mode="register"]').click(); document.querySelector('#authName').value='联想测试'; document.querySelector('#authEmail').value='mention-${Date.now()}@example.test'; document.querySelector('#authPassword').value='Mention-pass-2026'; document.querySelector('#authForm').requestSubmit(); return true; })()`);
  await c.waitFor('!!document.querySelector(".tabbar")', { timeout: 20000 });
  await c.waitFor('!!document.querySelector("[data-action=load-sample]")', { timeout: 15000 });
  await c.evaluate(`document.querySelector('[data-action="load-sample"]').click()`);
  await c.waitFor('document.querySelectorAll(".stat").length === 3', { timeout: 25000 });

  // 1) 在要求框里输入 @，出现可选单品。
  await c.evaluate(`(() => { const ta=document.getElementById('requirement'); ta.focus(); ta.value='@'; ta.setSelectionRange(1,1); ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await c.waitFor('document.querySelectorAll("#reqMentions .req-mention-item").length > 0', { timeout: 10000 });
  const menu = await c.evaluate(`(() => ({ hidden: document.getElementById('reqMentions').hidden, count: document.querySelectorAll('#reqMentions .req-mention-item').length, firstCode: document.querySelector('#reqMentions .req-mention-code')?.innerText.trim() || '', firstId: document.querySelector('#reqMentions .req-mention-item')?.dataset.id || '' }))()`);
  ok('输入 @ 弹出可选单品联想（最多 6 个）', !menu.hidden && menu.count >= 1 && menu.count <= 6 && /^No\.\d+$/.test(menu.firstCode), JSON.stringify(menu));

  // 支持按名称/编号过滤。
  await c.evaluate(`(() => { const ta=document.getElementById('requirement'); ta.value='@毛衣'; ta.setSelectionRange(3,3); ta.dispatchEvent(new Event('input', { bubbles: true })); return true; })()`);
  await c.waitFor('document.querySelectorAll("#reqMentions .req-mention-item").length > 0', { timeout: 10000 });
  const filtered = await c.evaluate(`(() => [...document.querySelectorAll('#reqMentions .req-mention-item')].map(x => x.innerText.replace(/\\s+/g,' ').trim()))()`);
  ok('联想可以按单品名称过滤', filtered.length > 0 && filtered.every((x) => x.includes('毛衣')), JSON.stringify(filtered));

  // 2) 点选单品后插入「编号+号」，可直接被推荐解析。
  await c.evaluate(`document.querySelector('#reqMentions .req-mention-item').click()`);
  await c.waitFor('document.getElementById("requirement").value.length > 0', { timeout: 8000 });
  const picked = await c.evaluate(`(() => ({ value: document.getElementById('requirement').value, hidden: document.getElementById('reqMentions').hidden, code: document.querySelector('#reqMentions .req-mention-item')?.innerText || '' }))()`);
  const pickedText = await c.evaluate('document.getElementById("requirement").value');
  const pickedNum = /^(\d+)号\s/.exec(pickedText)?.[1] || '';
  ok('点选联想后填入「N号」，联想收起', /^\d+号\s/.test(pickedText) && !!pickedNum && picked.hidden, JSON.stringify({ value: picked.value, hidden: picked.hidden }));

  // 3) 「@ 选单品」按钮也能插入 @ 并打开联想。
  await c.evaluate(`(() => { const ta=document.getElementById('requirement'); ta.value=''; ta.setSelectionRange(0,0); ta.dispatchEvent(new Event('input', { bubbles: true })); document.querySelector('[data-action="req-mention-open"]').click(); return true; })()`);
  await c.waitFor('document.getElementById("requirement").value === "@" && !document.getElementById("reqMentions").hidden', { timeout: 8000 });
  const buttonOpened = await c.evaluate(`({ value: document.getElementById('requirement').value, count: document.querySelectorAll('#reqMentions .req-mention-item').length })`);
  ok('「@ 选单品」按钮会插入 @ 并打开联想', buttonOpened.value === '@' && buttonOpened.count > 0, JSON.stringify(buttonOpened));

  // 4) 选回第一件，点推荐；结果页应按要求识别到 No.N。
  await c.evaluate(`document.querySelector('#reqMentions .req-mention-item').click()`);
  const finalRequirement = await c.evaluate(`document.getElementById('requirement').value`);
  const finalNum = /^(\d+)号\s/.exec(finalRequirement)?.[1] || '';
  await c.waitFor(`document.getElementById('requirement').value.startsWith(${JSON.stringify(finalNum + '号')})`, { timeout: 8000 });
  await c.evaluate(`document.querySelector('[data-action="recommend"]').click()`);
  await c.waitFor('!!document.querySelector(".screen[aria-label=搭配结果]")', { timeout: 12000 });
  const result = await c.evaluate(`(() => ({ tags: [...document.querySelectorAll('.result-tags .pill')].map(x => x.innerText.trim()), notes: [...document.querySelectorAll('.req-notes .note-chip')].map(x => x.innerText.trim()) }))()`);
  ok('选中的编号进入要求，推荐结果确实按该单品搭', !!finalNum && result.tags.includes('按你的要求') && result.notes.some((x) => x.includes(`No.${finalNum}`)), JSON.stringify({ finalNum, result }));

  // 5) 衣橱卡片的 No. 加粗更醒目。
  await c.evaluate(`document.querySelector('.screen [data-action="close-screen"]').click()`);
  await c.waitFor('!document.querySelector(".screen")', { timeout: 8000 });
  await c.evaluate('location.hash = "#/closet"');
  await c.waitFor('document.querySelectorAll(".item-card").length === 26', { timeout: 12000 });
  const codeStyle = await c.evaluate(`(() => { const el=document.querySelector('.item-code'); const cs=getComputedStyle(el); return { text: el?.innerText || '', weight: Number(cs.fontWeight) || cs.fontWeight, size: cs.fontSize }; })()`);
  ok('衣橱卡片 No. 加粗显示', /^No\.\d+$/.test(codeStyle.text) && codeStyle.weight >= 700, JSON.stringify(codeStyle));
  ok('@ 选单品流程没有 JS 运行时错误', c.errors.length === 0, JSON.stringify(c.errors.slice(0, 3)));
} catch (err) {
  console.error('MENTION FAILED', err.message);
  try { console.log('page:', (await c?.evaluate('document.body.innerText').catch(() => ''))?.slice(0, 1000)); } catch {}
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
console.log(`MENTION RESULT ${results.filter(Boolean).length}/${results.length}`);
