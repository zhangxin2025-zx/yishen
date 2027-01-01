// U1：AI 试穿任务持久化（ai_jobs）+ 历史列表 + 自动挂图鉴封面 的服务端测试。
// 每个用例自己起随机端口临时 server + 临时 SQLite + 本地 mock AI upstream；不访问外网、不消耗真实额度。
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

const TINY_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const IMG = 'data:image/png;base64,' + TINY_PNG_B64;
const MODEL_ID = VIRTUAL_MODELS[0].id;
const PASS = 'Alpha-pass-123';

const mkJobId = (prefix = 'job') => `${prefix}-${crypto.randomUUID()}`;
const mkItem = (id) => ({
  id,
  name: '单品' + id,
  category: 'top',
  color: '白色',
  warmth: 2,
  occasions: ['日常'],
  note: '',
  photo: '',
  thumb: '',
  createdAt: Date.now(),
});
const mkOutfit = (id, itemIds) => ({
  id,
  itemIds,
  temp: 20,
  scene: '日常',
  createdAt: Date.now(),
  wornDates: [],
  signature: '',
});

// 测试环境一律用假 AI / 假 Key，避免继承 shell 里的真实 YISHEN_AI_* 配置。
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

// 本地假 AI：images/generations 直接回 1x1 PNG；fail=true 时返回 500 模拟上游失败。
function startMockAi() {
  const state = { calls: [], fail: false, delayMs: 0 };
  const server = http.createServer(async (req, res) => {
    try {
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
        res.end(JSON.stringify({ choices: [{ message: { content: '{}' } }] }));
      }
    } catch {
      // 服务被杀死时连接会断开，写回失败无需处理。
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

function aiEnv(mock, extra = {}) {
  return {
    YISHEN_AI_BASE_URL: `http://127.0.0.1:${mock.port}/v1`,
    YISHEN_AI_KEY: 'test-key-not-real',
    YISHEN_AI_VISION_MODEL: 'mock-vision',
    YISHEN_AI_IMAGE_MODEL: 'mock-image',
    YISHEN_AI_DAILY_LIMIT: '50',
    YISHEN_AI_USER_DAILY_LIMIT: '20',
    YISHEN_AI_NEW_USER_DAILY_LIMIT: '20',
    ...extra,
  };
}

// 起临时 server；可通过 dbFile/tmpDir 复用同一个临时库（重启测试）。
async function startServer({ env = {}, dbFile = '', tmpDir = '' } = {}) {
  const tmp = tmpDir || fs.mkdtempSync(path.join(os.tmpdir(), 'ys-aijobs-'));
  const db = dbFile || path.join(tmp, 'test.sqlite');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: ROOT,
    env: {
      ...cleanEnv(),
      PORT: String(port),
      HOST: '127.0.0.1',
      YISHEN_DB: db,
      YISHEN_REG_LIMIT_PER_HOUR: '0',
      ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  let ready = false;
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(base + '/api/health');
      if (r.ok) { ready = true; break; }
    } catch {}
    await sleep(120);
  }
  const stop = async () => {
    try { child.kill('SIGTERM'); } catch {}
    await sleep(200);
    try { child.kill('SIGKILL'); } catch {}
  };
  const close = async () => {
    await stop();
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  };
  if (!ready) {
    const msg = out;
    await close();
    throw new Error('test server did not start:\n' + msg);
  }
  return { base, port, child, dbFile: db, tmp, stop, close, output: () => out };
}

function withDb(dbFile, fn) {
  const db = new DatabaseSync(dbFile);
  try { return fn(db); } finally { db.close(); }
}

class Client {
  constructor(name, base) {
    this.name = name;
    this.base = base;
    this.cookie = '';
    this.csrf = '';
    this.user = null;
  }
  async request(method, p, body) {
    const headers = {};
    if (this.cookie) headers.cookie = this.cookie;
    if (body !== undefined) headers['content-type'] = 'application/json';
    if (this.csrf && method !== 'GET' && method !== 'HEAD') headers['x-csrf-token'] = this.csrf;
    const res = await fetch(this.base + p, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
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
}

async function newUser(srv, email, name = 'Tester') {
  const c = new Client(name, srv.base);
  const r = await c.register(email, PASS, name);
  assert.equal(r.status, 201, `${email} should register: ${JSON.stringify(r.data)}`);
  return c;
}

async function addItem(c, id) {
  const r = await c.request('POST', '/api/items', { item: mkItem(id) });
  assert.equal(r.status, 201, `item ${id} should be created: ${JSON.stringify(r.data)}`);
  return r.data.item;
}

async function addOutfit(c, id, itemIds = [], extra = {}) {
  const r = await c.request('POST', '/api/outfits', { outfit: { ...mkOutfit(id, itemIds), ...extra } });
  assert.equal(r.status, 201, `outfit ${id} should be created: ${JSON.stringify(r.data)}`);
  return r.data.outfit;
}

const tryonBody = (jobId, overrides = {}) => ({
  ...(jobId ? { jobId } : {}),
  modelId: MODEL_ID,
  itemIds: ['it1'],
  garments: [IMG],
  omitImage: true,
  ...overrides,
});

/* ==================== 1. 带 jobId + outfitId：自动挂封面 + 历史 ==================== */

test('U1-1 带 jobId+outfitId 的虚拟模特试穿：完成后挂图鉴封面，列表/详情可查', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({ env: aiEnv(mock) });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  // 未登录不能看历史。
  assert.equal((await fetch(srv.base + '/api/ai/jobs')).status, 401);

  const A = await newUser(srv, 'u1-cover@example.test', 'Cover');
  await addItem(A, 'it1');
  await addItem(A, 'it2');
  await addOutfit(A, 'outfit-cover', ['it1', 'it2']);

  const jobId = mkJobId('cover');
  mock.state.delayMs = 500;
  const pending = A.request('POST', '/api/ai/tryon', tryonBody(jobId, {
    itemIds: ['it1', 'it2'],
    outfitId: 'outfit-cover',
  }));

  // 任务进行中：历史接口要能看到 running 行（失败/进行中任务也要可见）。
  let running = null;
  for (let i = 0; i < 30 && !running; i++) {
    await sleep(40);
    const l = await A.request('GET', '/api/ai/jobs');
    assert.equal(l.status, 200);
    running = l.data.jobs.find((j) => j.id === jobId && j.status === 'running') || null;
  }
  assert.ok(running, 'running job should be listed while the AI call is in flight');
  assert.deepEqual(running.itemIds, ['it1', 'it2']);
  assert.equal(running.modelId, MODEL_ID);
  assert.equal(running.outfitId, 'outfit-cover');
  assert.equal(running.attachedOutfitId, '');
  assert.equal(running.renderKey, '');
  assert.equal(running.statusCode, 0);
  assert.equal('image' in running, false, 'job history must not include image data');

  const r = await pending;
  mock.state.delayMs = 0;
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.renderKey, 'virtual model tryon returns renderKey');
  assert.equal(r.data.image, '', 'omitImage=true keeps the response small');
  assert.equal(r.data.attachedOutfitId, 'outfit-cover');
  assert.ok(r.data.outfit, 'response includes the updated outfit');
  assert.equal(r.data.outfit.id, 'outfit-cover');
  assert.equal(r.data.outfit.renderKey, r.data.renderKey);
  assert.equal(r.data.outfit.renderModel, MODEL_ID);
  assert.ok(Number(r.data.outfit.renderAt) > 0);

  // /api/state 里该 outfit 的封面已写入。
  let st = (await A.request('GET', '/api/state')).data;
  let cover = st.outfits.find((o) => o.id === 'outfit-cover');
  assert.ok(cover, 'outfit still exists in state');
  assert.equal(cover.renderKey, r.data.renderKey);
  assert.equal(cover.renderModel, MODEL_ID);
  assert.equal(cover.renderAt, r.data.outfit.renderAt);

  // 历史列表：done 条目 + renderKey + attachedOutfitId；不含 image/data URI。
  const list = await A.request('GET', '/api/ai/jobs');
  assert.equal(list.status, 200);
  const entry = list.data.jobs.find((j) => j.id === jobId);
  assert.ok(entry, 'done job should be listed');
  assert.equal(entry.status, 'done');
  assert.equal(entry.renderKey, r.data.renderKey);
  assert.equal(entry.attachedOutfitId, 'outfit-cover');
  assert.equal(entry.outfitId, 'outfit-cover');
  assert.equal(entry.cached, false);
  assert.equal(entry.error, '');
  assert.equal(entry.statusCode, 0);
  assert.equal(entry.modelId, MODEL_ID);
  assert.ok(entry.createdAt > 0 && entry.updatedAt >= entry.createdAt);
  assert.equal('image' in entry, false);
  assert.ok(!JSON.stringify(list.data).includes('data:image'), 'history response must never include data URIs');

  // 详情优先命中内存 AI_JOBS（带 image 字段，omitImage 下为空串）和 outfit。
  const job = await A.request('GET', `/api/ai/jobs/${jobId}`);
  assert.equal(job.status, 200);
  assert.equal(job.data.id, jobId);
  assert.equal(job.data.status, 'done');
  assert.equal(job.data.renderKey, r.data.renderKey);
  assert.equal(job.data.modelId, MODEL_ID);
  assert.equal(job.data.attachedOutfitId, 'outfit-cover');
  assert.equal(job.data.outfit?.id, 'outfit-cover');
  assert.equal('image' in job.data, true, 'in-memory job keeps the original image field');
  assert.equal(job.data.image, '');

  // 审计：ai.tryon_cover 记录。
  const audits = (await A.request('GET', '/api/security/audit')).data.audits;
  assert.equal(audits.filter((a) => a.action === 'ai.tryon_cover').length, 1);
  assert.equal(audits.filter((a) => a.action === 'ai.tryon').length, 1);

  // done 但成图缓存已被清掉的条目不返回（避免历史里出现坏图）。
  withDb(srv.dbFile, (db) => {
    db.prepare('DELETE FROM ai_renders WHERE user_id = ? AND cache_key = ?').run(A.user.id, r.data.renderKey);
  });
  const afterPrune = await A.request('GET', '/api/ai/jobs');
  assert.equal(afterPrune.status, 200);
  assert.equal(afterPrune.data.jobs.some((j) => j.id === jobId), false, 'done job without its render must be filtered out');
});

/* ==================== 2. 重启后仍可查 done + 短地址取图 ==================== */

test('U1-2 重启 server（同 DB）后：历史仍列出，GET 返回 done+renderKey，短地址仍可取图', async (t) => {
  const mock = await startMockAi();
  const env = aiEnv(mock);
  let srv = await startServer({ env });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  const A = await newUser(srv, 'u1-restart@example.test', 'Restart');
  await addItem(A, 'it1');
  await addOutfit(A, 'outfit-restart', ['it1']);

  const jobId = mkJobId('restart');
  const r = await A.request('POST', '/api/ai/tryon', tryonBody(jobId, { outfitId: 'outfit-restart' }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const renderKey = r.data.renderKey;
  assert.ok(renderKey);

  // 重启：新进程、同 DB、新随机端口；内存 AI_JOBS 已清空。
  await srv.stop();
  srv = await startServer({ env, dbFile: srv.dbFile, tmpDir: srv.tmp });
  A.base = srv.base;

  const list = await A.request('GET', '/api/ai/jobs');
  assert.equal(list.status, 200);
  const entry = list.data.jobs.find((j) => j.id === jobId);
  assert.ok(entry, 'job must survive server restart');
  assert.equal(entry.status, 'done');
  assert.equal(entry.renderKey, renderKey);
  assert.equal(entry.attachedOutfitId, 'outfit-restart');

  const job = await A.request('GET', `/api/ai/jobs/${jobId}`);
  assert.equal(job.status, 200, JSON.stringify(job.data));
  assert.equal(job.data.status, 'done');
  assert.equal(job.data.image, '', 'DB-backed done job returns no inline image');
  assert.equal(job.data.renderKey, renderKey);
  assert.equal(job.data.modelId, MODEL_ID);
  assert.equal(job.data.cached, false);
  assert.equal(job.data.attachedOutfitId, 'outfit-restart');
  assert.equal(job.data.outfitId, 'outfit-restart');
  assert.equal(typeof job.data.remaining, 'number');
  assert.equal(job.data.outfit?.id, 'outfit-restart', 'DB-backed job restores attached outfit for sync');

  const imgRes = await fetch(srv.base + `/api/ai/renders/${renderKey}`, { headers: { cookie: A.cookie } });
  assert.equal(imgRes.status, 200, 'render short URL still works after restart');
  assert.match(imgRes.headers.get('content-type') || '', /^image\/png/);
  const bytes = Buffer.from(await imgRes.arrayBuffer());
  assert.ok(bytes.length > 16);

  // 重启后内存里没有该 job，即使渲染缓存被删，详情仍从 DB 返回 done（短地址会 404，由前端降级）。
  const st = (await A.request('GET', '/api/state')).data;
  assert.equal(st.outfits.find((o) => o.id === 'outfit-restart')?.renderKey, renderKey);
});

/* ==================== 3. autoSave + outfitDraft ==================== */

test('U1-3 autoSave+outfitDraft：新建/覆盖图鉴并强制服务端封面；旧客户端不自动保存', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({ env: aiEnv(mock) });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  const A = await newUser(srv, 'u1-autosave@example.test', 'AutoSave');
  await addItem(A, 'it1');
  await addItem(A, 'it2');

  // 客户端伪造的 renderKey/renderModel/renderAt 必须被丢弃。
  const forgedRenderKey = 'f'.repeat(32);
  const draft = {
    id: 'draft-1',
    itemIds: ['ghost', 'it1'],
    temp: 23,
    scene: '通勤',
    signature: 'sig-1',
    createdAt: 1700000000000,
    wornDates: ['2026-01-02'],
    renderKey: forgedRenderKey,
    renderModel: 'forged-model',
    renderAt: 123,
  };
  const jobId = mkJobId('autosave');
  let r = await A.request('POST', '/api/ai/tryon', tryonBody(jobId, {
    itemIds: ['it1', 'it2', 'ghost'],
    autoSave: true,
    outfitDraft: draft,
  }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.ok(r.data.renderKey);
  assert.equal(r.data.attachedOutfitId, 'draft-1');
  assert.equal(r.data.outfit?.id, 'draft-1');
  assert.deepEqual(r.data.outfit.itemIds, ['it1', 'it2'], 'itemIds = task ids that still exist in the closet');
  assert.equal(r.data.outfit.renderKey, r.data.renderKey, 'server renderKey wins');
  assert.equal(r.data.outfit.renderModel, MODEL_ID);
  assert.notEqual(r.data.outfit.renderModel, 'forged-model');
  assert.notEqual(r.data.outfit.renderKey, forgedRenderKey);
  assert.ok(r.data.outfit.renderAt > 0);
  assert.notEqual(r.data.outfit.renderAt, 123);
  assert.equal(r.data.outfit.temp, 23);
  assert.equal(r.data.outfit.scene, '通勤');
  assert.equal(r.data.outfit.signature, 'sig-1');
  assert.equal(r.data.outfit.createdAt, 1700000000000);
  assert.deepEqual(r.data.outfit.wornDates, ['2026-01-02']);

  let st = (await A.request('GET', '/api/state')).data;
  assert.equal(st.outfits.length, 1, 'draft outfit auto-created');
  let o = st.outfits[0];
  assert.equal(o.id, 'draft-1');
  assert.deepEqual(o.itemIds, ['it1', 'it2']);
  assert.equal(o.renderKey, r.data.renderKey);
  assert.equal(o.renderModel, MODEL_ID);
  assert.equal(o.renderAt, r.data.outfit.renderAt);

  const job = await A.request('GET', `/api/ai/jobs/${jobId}`);
  assert.equal(job.data.attachedOutfitId, 'draft-1');
  assert.equal(job.data.outfit?.id, 'draft-1');
  const audits1 = (await A.request('GET', '/api/security/audit')).data.audits;
  assert.equal(audits1.filter((a) => a.action === 'ai.tryon_autosave').length, 1);

  // 同 id 再保存：覆盖而不是新增；itemIds 以新任务 ids 里仍存在的为准。
  const jobId2 = mkJobId('autosave');
  const draft2 = { ...draft, temp: 25, signature: 'sig-2' };
  r = await A.request('POST', '/api/ai/tryon', tryonBody(jobId2, {
    itemIds: ['it2'],
    autoSave: true,
    outfitDraft: draft2,
  }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.attachedOutfitId, 'draft-1');
  assert.notEqual(r.data.renderKey, o.renderKey);
  st = (await A.request('GET', '/api/state')).data;
  assert.equal(st.outfits.length, 1, 'same draft id overwrites the existing outfit');
  o = st.outfits[0];
  assert.equal(o.id, 'draft-1');
  assert.equal(o.temp, 25);
  assert.equal(o.signature, 'sig-2');
  assert.deepEqual(o.itemIds, ['it2']);
  assert.equal(o.renderKey, r.data.renderKey);
  const audits2 = (await A.request('GET', '/api/security/audit')).data.audits;
  assert.equal(audits2.filter((a) => a.action === 'ai.tryon_autosave').length, 2);

  // 旧客户端（不带 jobId）即使传 autoSave/outfitDraft 也不自动保存、不挂封面。
  const oldDraft = { ...mkOutfit('draft-old', ['it1']), renderKey: '', temp: 18 };
  r = await A.request('POST', '/api/ai/tryon', {
    modelId: MODEL_ID,
    itemIds: ['it1'],
    garments: [IMG],
    omitImage: true,
    autoSave: true,
    outfitDraft: oldDraft,
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal('attachedOutfitId' in r.data, false, 'old client payload stays unchanged');
  st = (await A.request('GET', '/api/state')).data;
  assert.equal(st.outfits.length, 1);
  assert.equal(st.outfits.some((x) => x.id === 'draft-old'), false);

  // 无效 outfitDraft（缺 id）：AI 成图仍返回 200，只是不自动保存。
  const jobId3 = mkJobId('autosave');
  r = await A.request('POST', '/api/ai/tryon', tryonBody(jobId3, {
    itemIds: ['it1'],
    autoSave: true,
    outfitDraft: { itemIds: ['it1'] },
  }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.attachedOutfitId, '');
  st = (await A.request('GET', '/api/state')).data;
  assert.equal(st.outfits.length, 1);
  const badJob = await A.request('GET', '/api/ai/jobs');
  assert.equal(badJob.data.jobs.find((j) => j.id === jobId3)?.status, 'done');
});

/* ==================== 4. 用户自己的照片不落库 ==================== */

test('U1-4 用我的照片（无 modelId）带 jobId：仍走内存任务，ai_jobs 无行、历史不含', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({ env: aiEnv(mock) });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  const A = await newUser(srv, 'u1-person@example.test', 'Person');
  await addItem(A, 'it1');

  const jobId = mkJobId('person');
  const r = await A.request('POST', '/api/ai/tryon', {
    jobId,
    person: IMG,
    itemIds: ['it1'],
    garments: [IMG],
    omitImage: true,
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.image, /^data:image\/png;base64,/);
  assert.equal(r.data.renderKey, '');
  assert.equal(r.data.modelId, '');

  // 内存任务仍可取回（含 image）。
  const job = await A.request('GET', `/api/ai/jobs/${jobId}`);
  assert.equal(job.status, 200, JSON.stringify(job.data));
  assert.equal(job.data.status, 'done');
  assert.match(job.data.image, /^data:image\/png;base64,/);
  assert.equal(job.data.renderKey, '');

  // 历史列表不含该任务；DB 里也没有行。
  const list = await A.request('GET', '/api/ai/jobs');
  assert.equal(list.status, 200);
  assert.equal(list.data.jobs.length, 0, 'person-photo tryon must never appear in history');
  withDb(srv.dbFile, (db) => {
    const row = db.prepare('SELECT COUNT(*) AS c FROM ai_jobs WHERE user_id = ?').get(A.user.id);
    assert.equal(row.c, 0, 'person-photo tryon must not create ai_jobs rows');
    const renders = db.prepare('SELECT COUNT(*) AS c FROM ai_renders WHERE user_id = ?').get(A.user.id);
    assert.equal(renders.c, 0, 'person-photo tryon must not persist result images');
  });
});

/* ==================== 5. 失败路径：上游失败 / 额度不足 ==================== */

test('U1-5 任务失败可见：mock 上游失败与额度不足写入 error，不挂封面；重启后仍可读', async (t) => {
  const mock = await startMockAi();
  // 每账号每天只允许 1 次成功，方便覆盖额度不足的失败路径。
  const env = aiEnv(mock, {
    YISHEN_AI_DAILY_LIMIT: '10',
    YISHEN_AI_USER_DAILY_LIMIT: '1',
    YISHEN_AI_NEW_USER_DAILY_LIMIT: '1',
  });
  let srv = await startServer({ env });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  const A = await newUser(srv, 'u1-fail@example.test', 'Fail');
  await addItem(A, 'it1');
  // 用不同的温度避开 /api/outfits 15 秒内同内容去重，确保三套独立存在。
  await addOutfit(A, 'f1', ['it1'], { temp: 18 });
  await addOutfit(A, 'f2', ['it1'], { temp: 19 });
  await addOutfit(A, 'f3', ['it1'], { temp: 20 });

  // (a) 上游失败：500 -> 任务 error/502，不挂封面。
  mock.state.fail = true;
  const failId = mkJobId('fail');
  let r = await A.request('POST', '/api/ai/tryon', tryonBody(failId, { outfitId: 'f1' }));
  assert.equal(r.status, 502, JSON.stringify(r.data));
  assert.match(r.data.message, /mock ai failure|AI 服务/);

  let st = (await A.request('GET', '/api/state')).data;
  let cover = st.outfits.find((o) => o.id === 'f1');
  assert.equal(cover.renderKey, '', 'failed tryon must not attach a cover');
  assert.equal(cover.renderAt, 0);

  let list = await A.request('GET', '/api/ai/jobs');
  assert.equal(list.status, 200);
  let row = list.data.jobs.find((j) => j.id === failId);
  assert.ok(row, 'failed job should be visible in history');
  assert.equal(row.status, 'error');
  assert.equal(row.statusCode, 502);
  assert.match(row.error, /mock ai failure|AI 服务/);
  assert.equal(row.renderKey, '');
  assert.equal(row.attachedOutfitId, '');

  const mem = await A.request('GET', `/api/ai/jobs/${failId}`);
  assert.equal(mem.status, 200);
  assert.equal(mem.data.status, 'error');
  assert.equal(mem.data.statusCode, 502);
  assert.ok(mem.data.message || mem.data.error);

  withDb(srv.dbFile, (db) => {
    const dbRow = db.prepare('SELECT status, error, status_code, render_key, attached_outfit_id FROM ai_jobs WHERE user_id = ? AND id = ?').get(A.user.id, failId);
    assert.equal(dbRow.status, 'error');
    assert.equal(dbRow.status_code, 502);
    assert.match(dbRow.error, /mock ai failure|AI 服务/);
    assert.equal(dbRow.render_key, '');
    assert.equal(dbRow.attached_outfit_id, '');
  });

  // 重启后内存清空：错误详情从 ai_jobs 行恢复。
  await srv.stop();
  srv = await startServer({ env, dbFile: srv.dbFile, tmpDir: srv.tmp });
  A.base = srv.base;
  list = await A.request('GET', '/api/ai/jobs');
  assert.equal(list.status, 200);
  row = list.data.jobs.find((j) => j.id === failId);
  assert.ok(row, 'error job should survive restart');
  assert.equal(row.status, 'error');
  assert.equal(row.statusCode, 502);
  const dbErr = await A.request('GET', `/api/ai/jobs/${failId}`);
  assert.equal(dbErr.status, 200, JSON.stringify(dbErr.data));
  assert.equal(dbErr.data.status, 'error');
  assert.equal(dbErr.data.statusCode, 502);
  assert.match(dbErr.data.error, /mock ai failure|AI 服务/);
  assert.equal(dbErr.data.message, dbErr.data.error, 'DB error detail keeps old poller compatible');
  assert.equal(dbErr.data.attachedOutfitId, '');

  // (b) 额度不足：先成功 1 次（挂上 f2），再第 2 次 -> 429，任务 error/429，f3 不挂封面。
  mock.state.fail = false;
  const okId = mkJobId('ok');
  r = await A.request('POST', '/api/ai/tryon', tryonBody(okId, { outfitId: 'f2' }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.attachedOutfitId, 'f2');

  const quotaId = mkJobId('quota');
  // force=true 跳过成图缓存，才会真正去预占额度；额度已用完 -> 429。
  r = await A.request('POST', '/api/ai/tryon', tryonBody(quotaId, { outfitId: 'f3', force: true }));
  assert.equal(r.status, 429, JSON.stringify(r.data));
  assert.match(r.data.message, /首日最多使用 1 次|每天最多 1 次/);

  st = (await A.request('GET', '/api/state')).data;
  cover = st.outfits.find((o) => o.id === 'f2');
  assert.ok(cover.renderKey, 'successful attempt attaches its cover');
  cover = st.outfits.find((o) => o.id === 'f3');
  assert.equal(cover.renderKey, '', 'quota-failed attempt must not attach a cover');

  const quotaList = await A.request('GET', '/api/ai/jobs');
  const quotaRow = quotaList.data.jobs.find((j) => j.id === quotaId);
  assert.ok(quotaRow, 'quota-failed job should be visible');
  assert.equal(quotaRow.status, 'error');
  assert.equal(quotaRow.statusCode, 429);
  assert.match(quotaRow.error, /首日最多使用 1 次|每天最多 1 次/);
  assert.equal(quotaRow.attachedOutfitId, '');
  const quotaGet = await A.request('GET', `/api/ai/jobs/${quotaId}`);
  assert.equal(quotaGet.data.status, 'error');
  assert.equal(quotaGet.data.statusCode, 429);
});

/* ==================== 6. 清理 / 隔离 / 级联 / 列表上限 ==================== */

test('U1-6 清理与隔离：/api/data/clear 删 ai_jobs，用户互不可见，删账号级联，列表最多 12 条', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({ env: aiEnv(mock) });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  const A = await newUser(srv, 'u1-clear-a@example.test', 'A');
  const B = await newUser(srv, 'u1-clear-b@example.test', 'B');
  const C = await newUser(srv, 'u1-clear-c@example.test', 'C');

  await addItem(A, 'a-it1');
  await addItem(B, 'b-it1');
  await addItem(C, 'c-it1');
  await addOutfit(A, 'a-outfit', ['a-it1']);
  await addOutfit(B, 'b-outfit', ['b-it1']);
  await addOutfit(C, 'c-outfit', ['c-it1']);

  const jobA = mkJobId('a');
  const jobB = mkJobId('b');
  const jobC = mkJobId('c');
  let r = await A.request('POST', '/api/ai/tryon', tryonBody(jobA, { itemIds: ['a-it1'], outfitId: 'a-outfit' }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await B.request('POST', '/api/ai/tryon', tryonBody(jobB, { itemIds: ['b-it1'], outfitId: 'b-outfit' }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  r = await C.request('POST', '/api/ai/tryon', tryonBody(jobC, { itemIds: ['c-it1'], outfitId: 'c-outfit' }));
  assert.equal(r.status, 200, JSON.stringify(r.data));

  // 用户隔离：列表只含自己的；按 id 查别人的任务 404。
  let listA = await A.request('GET', '/api/ai/jobs');
  assert.deepEqual(listA.data.jobs.map((j) => j.id), [jobA]);
  let listB = await B.request('GET', '/api/ai/jobs');
  assert.deepEqual(listB.data.jobs.map((j) => j.id), [jobB]);
  assert.equal((await B.request('GET', `/api/ai/jobs/${jobA}`)).status, 404);
  assert.equal((await A.request('GET', `/api/ai/jobs/${jobB}`)).status, 404);
  assert.equal((await fetch(srv.base + `/api/ai/jobs/${jobA}`)).status, 401);

  // 清空 A：删除 A 的 ai_jobs（和 ai_renders），不影响 B。
  r = await A.request('POST', '/api/data/clear', {});
  assert.equal(r.status, 200);
  listA = await A.request('GET', '/api/ai/jobs');
  assert.equal(listA.status, 200);
  assert.deepEqual(listA.data.jobs, [], 'cleared user should have no history');
  withDb(srv.dbFile, (db) => {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_jobs WHERE user_id = ?').get(A.user.id).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_renders WHERE user_id = ?').get(A.user.id).c, 0);
  });
  listB = await B.request('GET', '/api/ai/jobs');
  assert.deepEqual(listB.data.jobs.map((j) => j.id), [jobB], 'other user history must remain');
  const bJob = await B.request('GET', `/api/ai/jobs/${jobB}`);
  assert.equal(bJob.status, 200);
  assert.equal(bJob.data.status, 'done');

  // 删账号：ai_jobs / ai_renders 靠 FK 级联删除。
  r = await C.request('POST', '/api/auth/delete-account', { password: PASS });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  withDb(srv.dbFile, (db) => {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_jobs WHERE user_id = ?').get(C.user.id).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_renders WHERE user_id = ?').get(C.user.id).c, 0);
  });

  // 列表最多 12 条、按 created_at 倒序（直接 seed 15 条 error 任务，不调用 AI）。
  const base = Date.now() + 10_000;
  withDb(srv.dbFile, (db) => {
    const ins = db.prepare(
      `INSERT INTO ai_jobs (user_id,id,kind,status,item_ids,model_id,outfit_id,attached_outfit_id,auto_save,outfit_draft,cached,render_key,error,status_code,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    );
    for (let i = 0; i < 15; i++) {
      ins.run(A.user.id, `seeded-error-${String(i).padStart(2, '0')}`, 'tryon', 'error', '["a-it1"]', MODEL_ID, '', '', 0, '', 0, '', 'seeded failure', 500, base + i * 1000, base + i * 1000);
    }
  });
  const capped = await A.request('GET', '/api/ai/jobs');
  assert.equal(capped.status, 200);
  assert.equal(capped.data.jobs.length, 12, 'history list is capped at 12 rows');
  assert.ok(capped.data.jobs.every((j) => j.status === 'error' && j.error === 'seeded failure'));
  const times = capped.data.jobs.map((j) => j.createdAt);
  assert.deepEqual(times, [...times].sort((x, y) => y - x), 'jobs are ordered newest first');
  assert.equal(capped.data.jobs[0].id, 'seeded-error-14');
  assert.equal(capped.data.jobs.some((j) => j.id === jobA), false, 'older cleared job is not resurrected');
});

/* ==================== 7. 服务重启时中断的 running 任务 ==================== */

test('U1-7 服务重启中断 running 任务：启动后标为 error（失败可见），不挂封面', async (t) => {
  const mock = await startMockAi();
  const env = aiEnv(mock);
  let srv = await startServer({ env });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  const A = await newUser(srv, 'u1-stale@example.test', 'Stale');
  await addItem(A, 'it1');
  await addOutfit(A, 'stale-outfit', ['it1']);

  const jobId = mkJobId('stale');
  mock.state.delayMs = 2500;
  // 请求还在 AI 上游等待时杀掉服务；客户端请求会失败，这里吞掉。
  const pending = A.request('POST', '/api/ai/tryon', tryonBody(jobId, { outfitId: 'stale-outfit' }))
    .catch((err) => ({ status: 0, error: String(err?.message || err) }));

  let running = null;
  for (let i = 0; i < 40 && !running; i++) {
    await sleep(40);
    const l = await A.request('GET', '/api/ai/jobs');
    running = l.data.jobs.find((j) => j.id === jobId && j.status === 'running') || null;
  }
  assert.ok(running, 'task should be running before the server is killed');

  await srv.stop();
  await pending;

  // 新进程启动时会把遗留的 running 行标成 error。
  srv = await startServer({ env, dbFile: srv.dbFile, tmpDir: srv.tmp });
  A.base = srv.base;

  const list = await A.request('GET', '/api/ai/jobs');
  assert.equal(list.status, 200);
  const row = list.data.jobs.find((j) => j.id === jobId);
  assert.ok(row, 'interrupted job should still be visible after restart');
  assert.equal(row.status, 'error');
  assert.equal(row.statusCode, 503);
  assert.match(row.error, /服务重启/);
  assert.equal(row.renderKey, '');
  assert.equal(row.attachedOutfitId, '');

  const job = await A.request('GET', `/api/ai/jobs/${jobId}`);
  assert.equal(job.status, 200);
  assert.equal(job.data.status, 'error');
  assert.equal(job.data.statusCode, 503);
  assert.match(job.data.error, /服务重启/);

  const st = (await A.request('GET', '/api/state')).data;
  assert.equal(st.outfits.find((o) => o.id === 'stale-outfit')?.renderKey, '', 'interrupted task must not attach a cover');
});

/* ==================== 8. 带 jobId 但没有搭配上下文 / outfitId 失效回退 ==================== */

test('U1-8 无搭配上下文只记历史不改图鉴；outfitId 失效时回退 autoSave draft；旧客户端响应兼容', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({ env: aiEnv(mock) });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  const A = await newUser(srv, 'u1-context@example.test', 'Context');
  await addItem(A, 'it1');
  await addItem(A, 'it2');
  await addOutfit(A, 'keep-outfit', ['it1']);

  // 只带 jobId（旧客户端行为）：仍返回原 payload（含 data URI image），只记历史，不挂任何封面。
  const job1 = mkJobId('plain');
  let r = await A.request('POST', '/api/ai/tryon', {
    jobId: job1,
    modelId: MODEL_ID,
    itemIds: ['it1'],
    garments: [IMG],
  });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.match(r.data.image, /^data:image\/png;base64,/, 'old client still receives the inline image');
  assert.ok(r.data.renderKey);
  assert.equal(r.data.attachedOutfitId, '');
  assert.equal('outfit' in r.data, false, 'no outfit is attached when there is no outfit context');
  let st = (await A.request('GET', '/api/state')).data;
  assert.equal(st.outfits.length, 1);
  assert.equal(st.outfits[0].renderKey, '', 'existing outfit is not touched without outfitId/autoSave');

  const list = await A.request('GET', '/api/ai/jobs');
  const entry = list.data.jobs.find((j) => j.id === job1);
  assert.ok(entry);
  assert.equal(entry.status, 'done');
  assert.equal(entry.outfitId, '');
  assert.equal(entry.attachedOutfitId, '');
  assert.equal(entry.renderKey, r.data.renderKey);
  const job = await A.request('GET', `/api/ai/jobs/${job1}`);
  assert.equal(job.status, 200);
  assert.equal(job.data.id, job1);
  assert.match(job.data.image, /^data:image\/png;base64,/);

  // 缓存命中 + autoSave=false：即使带了 outfitDraft 也不保存图鉴。
  const job2 = mkJobId('noauto');
  r = await A.request('POST', '/api/ai/tryon', tryonBody(job2, {
    autoSave: false,
    outfitDraft: mkOutfit('no-save', ['it1']),
  }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.cached, true, 'same model+items hits the render cache');
  assert.equal(r.data.attachedOutfitId, '');
  assert.equal('outfit' in r.data, false);
  st = (await A.request('GET', '/api/state')).data;
  assert.equal(st.outfits.length, 1);
  assert.equal(st.outfits.some((o) => o.id === 'no-save'), false);

  // outfitId 指向已不存在的套装：优先 outfitId 落空 -> 回退 autoSave + outfitDraft。
  const job3 = mkJobId('fallback');
  r = await A.request('POST', '/api/ai/tryon', tryonBody(job3, {
    itemIds: ['it2'],
    outfitId: 'missing-outfit',
    autoSave: true,
    outfitDraft: mkOutfit('fallback-1', ['it2']),
  }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.attachedOutfitId, 'fallback-1');
  assert.equal(r.data.outfit?.id, 'fallback-1');
  assert.deepEqual(r.data.outfit.itemIds, ['it2']);
  assert.equal(r.data.outfit.renderKey, r.data.renderKey);
  st = (await A.request('GET', '/api/state')).data;
  assert.equal(st.outfits.length, 2);
  assert.equal(st.outfits.find((o) => o.id === 'fallback-1')?.renderKey, r.data.renderKey);
  assert.equal(st.outfits.find((o) => o.id === 'keep-outfit')?.renderKey, '');

  // 既有有效 outfitId 又有 autoSave/outfitDraft：优先 outfitId，不按 draft 新建套装。
  const job4 = mkJobId('priority');
  r = await A.request('POST', '/api/ai/tryon', tryonBody(job4, {
    itemIds: ['it1'],
    outfitId: 'keep-outfit',
    autoSave: true,
    outfitDraft: mkOutfit('should-not-create', ['it1']),
  }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.attachedOutfitId, 'keep-outfit');
  assert.equal(r.data.outfit?.id, 'keep-outfit');
  st = (await A.request('GET', '/api/state')).data;
  assert.equal(st.outfits.length, 2, 'draft must not create a second outfit when outfitId wins');
  assert.equal(st.outfits.some((o) => o.id === 'should-not-create'), false);
  assert.equal(st.outfits.find((o) => o.id === 'keep-outfit')?.renderKey, r.data.renderKey);
});

/* ==================== 9. 成图缓存清理保护图鉴封面 ==================== */

test('U1-9 成图清理：图鉴引用的旧封面永不删，未被引用旧图仍按 40 条裁剪', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({ env: aiEnv(mock) });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  const A = await newUser(srv, 'u1-prune@example.test', 'Prune');
  await addItem(A, 'it-new');

  // 预置 41 张不同 key 的成图：seed-0 最旧且被图鉴引用，seed-1 次旧且未被引用。
  const base = Date.now() - 60_000;
  const keys = Array.from({ length: 41 }, (_, i) => crypto.createHash('sha256').update(`prune-${i}`).digest('hex'));
  const referencedKey = keys[0];
  const unreferencedOldKey = keys[1];
  const outfit = {
    ...mkOutfit('outfit-cover-protect', ['it-new']),
    renderKey: referencedKey,
    renderModel: MODEL_ID,
    renderAt: base,
  };
  let r = await A.request('POST', '/api/outfits', { outfit });
  assert.equal(r.status, 201, JSON.stringify(r.data));
  assert.equal(r.data.outfit.renderKey, referencedKey, 'outfit keeps the old cover reference');
  withDb(srv.dbFile, (db) => {
    const ins = db.prepare('INSERT INTO ai_renders (user_id, cache_key, image, thumb, model_id, item_ids, created_at) VALUES (?,?,?,?,?,?,?)');
    keys.forEach((key, i) => ins.run(A.user.id, key, IMG, '', MODEL_ID, '["it-new"]', base + i * 1000));
  });
  const oldCover = await fetch(srv.base + `/api/ai/renders/${referencedKey}`, { headers: { cookie: A.cookie } });
  assert.equal(oldCover.status, 200, 'seeded referenced cover is readable before prune');

  // 再生成一张新成图，触发 pruneAiRenders。
  r = await A.request('POST', '/api/ai/tryon', { modelId: MODEL_ID, itemIds: ['it-new'], garments: [IMG], omitImage: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const newKey = r.data.renderKey;
  assert.ok(newKey && newKey !== referencedKey);
  assert.equal(keys.includes(newKey), false);

  // 被引用的最旧 key 仍可 GET；未引用的旧 key 被删。
  const kept = await fetch(srv.base + `/api/ai/renders/${referencedKey}`, { headers: { cookie: A.cookie } });
  assert.equal(kept.status, 200, 'outfit-referenced old render must survive pruning');
  assert.match(kept.headers.get('content-type') || '', /^image\/png/);
  const dropped = await A.request('GET', `/api/ai/renders/${unreferencedOldKey}`);
  assert.equal(dropped.status, 404, 'unreferenced oldest render beyond the 40 limit should be pruned');
  assert.equal((await A.request('GET', `/api/ai/renders/${newKey}`)).status, 200);

  withDb(srv.dbFile, (db) => {
    const rows = db.prepare('SELECT cache_key FROM ai_renders WHERE user_id = ?').all(A.user.id);
    const set = new Set(rows.map((x) => x.cache_key));
    assert.equal(rows.length, 41, '1 referenced + latest 40 unreferenced');
    assert.ok(set.has(referencedKey), 'referenced key kept');
    assert.ok(!set.has(unreferencedOldKey), 'oldest unreferenced key dropped');
    assert.ok(set.has(newKey), 'new render kept');
  });

  // 图鉴引用没有被改动，封面仍指向旧 key。
  const st = (await A.request('GET', '/api/state')).data;
  const cover = st.outfits.find((o) => o.id === 'outfit-cover-protect');
  assert.ok(cover);
  assert.equal(cover.renderKey, referencedKey);
});

test('U1-10 缓存命中不扣额度且刷新 created_at，常用旧图不会被 40 条上限裁掉', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({ env: aiEnv(mock) });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  const A = await newUser(srv, 'u1-touch@example.test', 'Touch');
  await addItem(A, 'it1');
  const body = { modelId: MODEL_ID, itemIds: ['it1'], garments: [IMG], omitImage: true };
  let r = await A.request('POST', '/api/ai/tryon', body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.cached, undefined, 'first call generates a new render');
  const renderKey = r.data.renderKey;
  assert.ok(renderKey);
  const callsAfterFirst = mock.state.calls.length;
  assert.ok(callsAfterFirst >= 1, 'first call should hit the mock AI');
  let used = (await A.request('GET', '/api/ai/status')).data.used;
  assert.equal(used, 1, 'first generation consumes one quota');

  const oldTs = Date.now() - 30 * 24 * 60 * 60 * 1000;
  withDb(srv.dbFile, (db) => {
    db.prepare('UPDATE ai_renders SET created_at = ? WHERE user_id = ? AND cache_key = ?').run(oldTs, A.user.id, renderKey);
  });

  r = await A.request('POST', '/api/ai/tryon', body);
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(r.data.cached, true, 'same model+items hits the render cache');
  assert.equal(r.data.renderKey, renderKey);
  assert.equal(r.data.image, '', 'omitImage still hides inline image on a cache hit');

  assert.equal(mock.state.calls.length, callsAfterFirst, 'cache hit must not call the model again');
  used = (await A.request('GET', '/api/ai/status')).data.used;
  assert.equal(used, 1, 'cache hit must not consume quota');
  withDb(srv.dbFile, (db) => {
    const row = db.prepare('SELECT created_at FROM ai_renders WHERE user_id = ? AND cache_key = ?').get(A.user.id, renderKey);
    assert.ok(row);
    assert.ok(row.created_at > oldTs, `cache hit should touch created_at (old=${oldTs}, now=${row.created_at})`);
    assert.ok(row.created_at <= Date.now() + 1000, 'touch uses current time');
  });
});

/* ==================== 10. /api/data/clear 清空内存 AI 任务 + 在途代际防护 ==================== */

test('U1-11 清空数据：删掉内存 AI 任务（含用户照片临时成图），在途试穿完成后不回写', async (t) => {
  const mock = await startMockAi();
  const srv = await startServer({ env: aiEnv(mock) });
  t.after(async () => { await srv.close(); await stopMock(mock); });

  const A = await newUser(srv, 'u1-clear-mem-a@example.test', 'ClearA');
  const B = await newUser(srv, 'u1-clear-mem-b@example.test', 'ClearB');
  await addItem(A, 'a-it1');
  await addItem(B, 'b-it1');
  await addOutfit(A, 'a-outfit', ['a-it1']);

  // 1) 用户照片试穿：只存内存，不落 ai_jobs / ai_renders。
  const personJob = mkJobId('person-clear');
  let r = await A.request('POST', '/api/ai/tryon', { jobId: personJob, person: IMG, itemIds: ['a-it1'], garments: [IMG], omitImage: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const job = await A.request('GET', `/api/ai/jobs/${personJob}`);
  assert.equal(job.status, 200);
  assert.match(job.data.image, /^data:image\/png;base64,/);

  // 2) 虚拟模特试穿：内存 + DB 都有。
  const modelJob = mkJobId('model-clear');
  r = await A.request('POST', '/api/ai/tryon', tryonBody(modelJob, { itemIds: ['a-it1'], outfitId: 'a-outfit' }));
  assert.equal(r.status, 200, JSON.stringify(r.data));
  const renderKey = r.data.renderKey;
  assert.equal((await A.request('GET', `/api/ai/jobs/${modelJob}`)).status, 200);

  // 3) B 的临时任务不应被 A 的清空影响。
  const bJob = mkJobId('person-b');
  r = await B.request('POST', '/api/ai/tryon', { jobId: bJob, person: IMG, itemIds: ['b-it1'], garments: [IMG], omitImage: true });
  assert.equal(r.status, 200, JSON.stringify(r.data));

  // A 清空：内存 jobId 全部失效，DB 也清空。
  r = await A.request('POST', '/api/data/clear', {});
  assert.equal(r.status, 200);
  assert.equal((await A.request('GET', `/api/ai/jobs/${personJob}`)).status, 404, 'person-photo temp result must be gone after clear');
  assert.equal((await A.request('GET', `/api/ai/jobs/${modelJob}`)).status, 404, 'model job memory must be gone after clear');
  assert.equal((await A.request('GET', `/api/ai/renders/${renderKey}`)).status, 404);
  withDb(srv.dbFile, (db) => {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_jobs WHERE user_id = ?').get(A.user.id).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_renders WHERE user_id = ?').get(A.user.id).c, 0);
  });
  assert.equal((await B.request('GET', `/api/ai/jobs/${bJob}`)).status, 200, 'other users memory jobs must survive');

  // 4) 在途试穿：清空后完成也不回写成图/任务/封面，额度退回。
  const C = await newUser(srv, 'u1-clear-inflight@example.test', 'ClearC');
  await addItem(C, 'c-it1');
  const callsBefore = mock.state.calls.length;
  mock.state.delayMs = 700;
  const inflightJob = mkJobId('inflight');
  const pending = C.request('POST', '/api/ai/tryon', tryonBody(inflightJob, {
    itemIds: ['c-it1'],
    autoSave: true,
    outfitDraft: mkOutfit('inflight-draft', ['c-it1']),
  }));
  // 等任务真正进入 AI 调用再清空。
  let inFlight = false;
  for (let i = 0; i < 80 && !inFlight; i++) {
    await sleep(25);
    inFlight = mock.state.calls.length > callsBefore;
  }
  assert.ok(inFlight, 'tryon should reach the mock AI before clear');
  r = await C.request('POST', '/api/data/clear', {});
  assert.equal(r.status, 200);
  assert.equal((await C.request('GET', `/api/ai/jobs/${inflightJob}`)).status, 404, 'in-flight job memory is removed immediately');
  const done = await pending;
  mock.state.delayMs = 0;
  assert.equal(done.status, 409, JSON.stringify(done.data));
  assert.match(done.data.message, /数据已清空/);

  // 在途结果没有回写。
  assert.equal((await C.request('GET', `/api/ai/jobs/${inflightJob}`)).status, 404);
  assert.deepEqual((await C.request('GET', '/api/ai/jobs')).data.jobs, []);
  assert.equal((await C.request('GET', '/api/ai/status')).data.used, 0, 'discarded in-flight result refunds quota');
  const stC = (await C.request('GET', '/api/state')).data;
  assert.deepEqual(stC.outfits, [], 'stale in-flight tryon must not recreate an outfit after clear');
  withDb(srv.dbFile, (db) => {
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_jobs WHERE user_id = ?').get(C.user.id).c, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM ai_renders WHERE user_id = ?').get(C.user.id).c, 0);
  });
});
