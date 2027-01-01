// 一身 v0.13 —— 静态页面 + Node JSON API（账号、恢复码、会话、数据隔离、审计、注册、AI 任务、成图缩略图与额度防护）。
// 只用 Node 内置模块：http、node:sqlite、crypto。开发：node server.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { isIP } from 'node:net';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { execFile } from 'node:child_process';
import { CATS, CAT_LABEL, COLORS, SCENES } from './js/logic.js';
import { VIRTUAL_MODELS, BODY_SHAPE_IDS, BODY_FIT_IDS } from './js/virtual-models.js';
import { safeFetch, NetSafetyError, validateBaseUrl } from './js/net-safety.js';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '0.0.0.0';
const DB_FILE = process.env.YISHEN_DB || path.join(ROOT, 'data', 'yishen.sqlite');

// 页面 meta、Service Worker 缓存名、/api/health 共用同一个构建号。
// 生产由 tools/deploy-release.sh 写入 build.json；本地开发保留 v0.12.0-dev。
const safeBuildValue = (value, fallback) => {
  const s = String(value ?? '').trim();
  return /^[A-Za-z0-9._-]{1,100}$/.test(s) ? s : fallback;
};
const BUILD_INFO = (() => {
  let file = {};
  try {
    file = JSON.parse(fs.readFileSync(path.join(ROOT, 'build.json'), 'utf8'));
  } catch (err) {
    console.warn('[build] build.json 读取失败，使用开发构建号', String(err?.message || err).slice(0, 120));
  }
  const version = safeBuildValue(process.env.YISHEN_VERSION, safeBuildValue(file.version, 'v0.12.0-dev'));
  const build = safeBuildValue(process.env.YISHEN_BUILD, safeBuildValue(file.build, `${version}-dev`));
  return { version, build };
})();
const VERSION = BUILD_INFO.version;
const BUILD = BUILD_INFO.build;

const SESSION_TTL = 30 * 24 * 60 * 60 * 1000;
const COOKIE = 'ys_session';
const MAX_BODY = 30 * 1024 * 1024;
const MAX_PHOTO = 2_000_000;
const MAX_THUMB = 600_000;
const MAX_ITEMS = 2000;
const MAX_ITEM_CODE = 1_000_000;

// 安全相关环境变量（默认值写在这里；0 表示关闭对应限制）：
//   YISHEN_REG_LIMIT_PER_HOUR       每个 IP 每小时最多注册请求数（默认 5；0 = 关闭，测试可用 0 或调大）
//   YISHEN_AI_USER_DAILY_LIMIT      普通账号每日官方 AI 调用上限（默认 15；0 = 不额外限制，仍受全局上限）
//   YISHEN_AI_NEW_USER_DAILY_LIMIT  注册 24 小时内新账号的每日上限（默认 5；0 = 沿用普通账号上限）
//   YISHEN_ADMIN_EMAIL              显式指定管理员邮箱（大小写不敏感；不再自动把第一个注册账号设为管理员）
function envCount(name, fallback) {
  const raw = process.env[name];
  if (raw === undefined || String(raw).trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.floor(n));
}
const REG_LIMIT_PER_HOUR = envCount('YISHEN_REG_LIMIT_PER_HOUR', 5);
const AI_USER_DAILY_LIMIT = envCount('YISHEN_AI_USER_DAILY_LIMIT', 15);
const AI_NEW_USER_DAILY_LIMIT = envCount('YISHEN_AI_NEW_USER_DAILY_LIMIT', 5);
const ADMIN_EMAIL = String(process.env.YISHEN_ADMIN_EMAIL || '').trim().toLowerCase();
const REG_WINDOW_MS = 60 * 60 * 1000;
const NEW_USER_WINDOW_MS = 24 * 60 * 60 * 1000;

fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });
const DB = new DatabaseSync(DB_FILE);
try { fs.chmodSync(DB_FILE, 0o600); } catch {}
DB.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'user' CHECK(role IN ('user','admin')),
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    last_login_at INTEGER,
    password_changed_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    csrf TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT ''
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

  CREATE TABLE IF NOT EXISTS states (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    data TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1,
    updated_at INTEGER NOT NULL
  );

  -- 单品原图独立存储：state JSON 里只保留 /api/photos/<sha256> 引用，避免大图反复进 JSON。
  CREATE TABLE IF NOT EXISTS item_photos (
    user_id TEXT,
    hash TEXT,
    mime TEXT,
    data BLOB,
    size INTEGER,
    created_at INTEGER,
    PRIMARY KEY (user_id, hash),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    ip TEXT NOT NULL DEFAULT '',
    user_agent TEXT NOT NULL DEFAULT '',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_audit_user ON audit_logs(user_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_audit_time ON audit_logs(created_at);

  CREATE TABLE IF NOT EXISTS ai_usage (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    day TEXT NOT NULL,
    kind TEXT NOT NULL,
    count INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, day, kind)
  );

  CREATE TABLE IF NOT EXISTS ai_user_models (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    base_url TEXT NOT NULL,
    api_key TEXT NOT NULL,
    vision_model TEXT NOT NULL,
    image_model TEXT NOT NULL,
    updated_at INTEGER NOT NULL
  );

  -- AI 真人上身图：按「虚拟模特 + 套装内容 + 单品版本」缓存，图鉴只存引用，避免状态 JSON 膨胀。
  CREATE TABLE IF NOT EXISTS ai_renders (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    cache_key TEXT NOT NULL,
    image TEXT NOT NULL,
    thumb TEXT NOT NULL DEFAULT '',
    model_id TEXT NOT NULL DEFAULT '',
    item_ids TEXT NOT NULL DEFAULT '[]',
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, cache_key)
  );
  CREATE INDEX IF NOT EXISTS idx_ai_renders_user_time ON ai_renders(user_id, created_at);

  -- AI 试穿任务历史：只存任务元数据和成图引用（render_key -> ai_renders），
  -- 不存用户上传的人像/衣服照片和成图本体；用户照片试穿仍只走内存 AI_JOBS，不写这张表。
  CREATE TABLE IF NOT EXISTS ai_jobs (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'tryon',
    status TEXT NOT NULL DEFAULT 'running',
    item_ids TEXT NOT NULL DEFAULT '[]',
    model_id TEXT NOT NULL DEFAULT '',
    outfit_id TEXT NOT NULL DEFAULT '',
    attached_outfit_id TEXT NOT NULL DEFAULT '',
    auto_save INTEGER NOT NULL DEFAULT 0,
    outfit_draft TEXT NOT NULL DEFAULT '',
    cached INTEGER NOT NULL DEFAULT 0,
    render_key TEXT NOT NULL DEFAULT '',
    error TEXT NOT NULL DEFAULT '',
    status_code INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, id)
  );
  CREATE INDEX IF NOT EXISTS idx_ai_jobs_user_time ON ai_jobs(user_id, created_at);

  CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );

  -- S5/U4 一次性账号恢复码：每用户只保留一条，重新生成会覆盖旧码；只存 scrypt 哈希，不存明文。
  CREATE TABLE IF NOT EXISTS recovery_codes (
    user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL,
    created_at INTEGER NOT NULL
  );
`);

{
  const userCols = DB.prepare('PRAGMA table_info(users)').all();
  if (!userCols.some((c) => c.name === 'is_super')) {
    DB.exec('ALTER TABLE users ADD COLUMN is_super INTEGER NOT NULL DEFAULT 0');
  }
}

// v0.13：AI 成图缩略图（360px WebP）。旧库没有 thumb 列时补列，历史成图 thumb 为空、按需懒生成。
{
  const renderCols = DB.prepare('PRAGMA table_info(ai_renders)').all();
  if (!renderCols.some((c) => c.name === 'thumb')) {
    DB.exec("ALTER TABLE ai_renders ADD COLUMN thumb TEXT NOT NULL DEFAULT ''");
  }
}

// 上一个进程里还在 running 的试穿任务在新进程里已无法继续（AI 调用在进程内完成）。
// 启动时统一标成 error，避免历史列表里永远「生成中」；已完成的 done 不受影响。
try {
  DB.prepare(
    "UPDATE ai_jobs SET status = 'error', error = ?, status_code = ?, updated_at = ? WHERE status = 'running'",
  ).run('服务重启，任务已中断，请重新试一次', 503, Date.now());
} catch (err) {
  console.warn('[ai-jobs] cleanup stale running failed', String(err?.message || err).slice(0, 200));
}

// 官方模型（所有人共用，管理员通过服务器环境变量配置，Key 不下发到浏览器）。
const AI_CONFIG = {
  baseUrl: String(process.env.YISHEN_AI_BASE_URL || '').replace(/\/+$/, ''),
  apiKey: String(process.env.YISHEN_AI_KEY || ''),
  visionModel: String(process.env.YISHEN_AI_VISION_MODEL || 'qwen3-vl-plus'),
  imageModel: String(process.env.YISHEN_AI_IMAGE_MODEL || 'qwen-image-2.1-pro'),
  dailyLimit: Number(process.env.YISHEN_AI_DAILY_LIMIT || 30),
};

try {
  const row = DB.prepare("SELECT value FROM app_settings WHERE key = 'official_ai'").get();
  if (row) {
    const c = JSON.parse(row.value);
    if (c.baseUrl) AI_CONFIG.baseUrl = String(c.baseUrl).replace(/\/+$/, '');
    if (c.apiKey) AI_CONFIG.apiKey = String(c.apiKey);
    if (c.visionModel) AI_CONFIG.visionModel = String(c.visionModel);
    if (c.imageModel) AI_CONFIG.imageModel = String(c.imageModel);
    if (Number.isFinite(Number(c.dailyLimit))) AI_CONFIG.dailyLimit = Number(c.dailyLimit);
  }
} catch (err) { console.warn('load official ai config failed', err.message); }

// qwen-image-2.1-pro 图生图对白底照片经常只回一个「没有真实 alpha」的 RGBA 图。
// 本地 rembg 只对模型已经分离出来的衣物图做蒙版（不是原图，所以不会把人留下），再裁成 900px WebP。
const REMBG_PYTHON = String(process.env.YISHEN_REMBG_PYTHON || '/opt/yishen-rembg-venv/bin/python');
const REMBG_SCRIPT = path.join(ROOT, 'tools', 'remove-bg.py');
function localMatte(dataUrl) {
  if (!fs.existsSync(REMBG_PYTHON) || !fs.existsSync(REMBG_SCRIPT)) return Promise.resolve(null);
  return new Promise((resolve, reject) => {
    const child = execFile(REMBG_PYTHON, [REMBG_SCRIPT], {
      timeout: 120000,
      maxBuffer: 8 * 1024 * 1024,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      if (err) { reject(new Error(String(stderr || err.message).slice(0, 300))); return; }
      const s = String(stdout || '').trim();
      if (!/^data:image\/webp;base64,/.test(s)) { reject(new Error('rembg returned no webp')); return; }
      resolve(s);
    });
    child.stdin.end(JSON.stringify({ image: dataUrl }), 'utf8');
    child.stdin.on('error', () => {});
  });
}

// 长的 AI 调用可能超过 Cloudflare/Safari 的单请求时限。请求虽然断了，服务端还在算；
// 把 jobId 的结果暂存在内存里供前端通过短请求取回，避免用户看到「连不上服务器」。
const AI_JOBS = new Map();
function putAiJob(userId, id, value) {
  const key = userId + ':' + id;
  AI_JOBS.delete(key);
  // 内存结果也带上 id，方便前端把轮询结果和任务历史合并。
  AI_JOBS.set(key, { ...value, id, at: now() });
  for (const [k, v] of AI_JOBS) if (now() - v.at > 15 * 60 * 1000) AI_JOBS.delete(k);
  while (AI_JOBS.size > 12) AI_JOBS.delete(AI_JOBS.keys().next().value);
  // U1：有对应 ai_jobs 行的任务（虚拟模特试穿）同步状态；抠图/照片试穿没有行，只更新 0 行。
  try { syncAiJobRow(userId, id, value); } catch (err) {
    console.warn('[ai-jobs] sync failed', String(err?.message || err).slice(0, 200));
  }
}
function getAiJob(userId, id) {
  const v = AI_JOBS.get(userId + ':' + id);
  if (!v) return null;
  const { at, ...rest } = v;
  return rest;
}
function aiJobIdFromBody(body) {
  const id = typeof body?.jobId === 'string' ? body.jobId : '';
  return /^[A-Za-z0-9_-]{16,80}$/.test(id) ? id : '';
}

// v0.14：用户清空数据时递增「清空代际」，并清掉该用户在内存 AI_JOBS 里的全部任务
// （含「用我的照片」的临时成图）。在途 AI 任务完成时若代际已变，就丢弃结果，
// 不再回写 ai_renders / ai_jobs / 图鉴封面，避免清空后被旧任务「复活」。
const AI_CLEAR_EPOCH = new Map();
function aiClearEpoch(userId) {
  return AI_CLEAR_EPOCH.get(userId) || 0;
}
function bumpAiClearEpoch(userId) {
  AI_CLEAR_EPOCH.set(userId, aiClearEpoch(userId) + 1);
}
function clearAiJobsForUser(userId) {
  const prefix = userId + ':';
  for (const key of [...AI_JOBS.keys()]) {
    if (key.startsWith(prefix)) AI_JOBS.delete(key);
  }
}
// 任务是否仍属于当前代际；清空后旧任务不能再往内存 / ai_jobs 写状态。
function aiJobStillCurrent(job) {
  if (!job) return false;
  return job.epoch === undefined || aiClearEpoch(job.userId) === job.epoch;
}

// 每个账号最多保留最近 30 条试穿任务元数据；成图本体仍由 ai_renders 的 40 条缓存上限管理。
const AI_JOB_KEEP = 30;
function aiJobRow(userId, id) {
  return DB.prepare('SELECT * FROM ai_jobs WHERE user_id = ? AND id = ?').get(userId, id) || null;
}
function parseAiJobItemIds(raw) {
  try {
    const arr = JSON.parse(raw || '[]');
    return Array.isArray(arr) ? arr.map((x) => String(x)).filter(Boolean) : [];
  } catch {
    return [];
  }
}
// 列表/详情对外的统一字段；不包含 image（成图走 /api/ai/renders/<renderKey>）。
function publicAiJob(row) {
  return {
    id: row.id,
    kind: row.kind || 'tryon',
    status: row.status || 'running',
    itemIds: parseAiJobItemIds(row.item_ids),
    modelId: row.model_id || '',
    outfitId: row.outfit_id || '',
    attachedOutfitId: row.attached_outfit_id || '',
    cached: !!row.cached,
    error: row.error || '',
    statusCode: Number(row.status_code) || 0,
    createdAt: Number(row.created_at) || 0,
    updatedAt: Number(row.updated_at) || 0,
    renderKey: row.render_key || '',
  };
}
function pruneAiJobs(userId) {
  DB.prepare(
    `DELETE FROM ai_jobs
      WHERE user_id = ?
        AND rowid NOT IN (
          SELECT rowid FROM ai_jobs WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT ${AI_JOB_KEEP}
        )`,
  ).run(userId, userId);
}
// 新建虚拟模特试穿任务（running）。只在 jobId + 已校验的虚拟模特时调用。
function insertAiJob(userId, id, data = {}) {
  const t = now();
  DB.prepare(
    `INSERT INTO ai_jobs (user_id,id,kind,status,item_ids,model_id,outfit_id,attached_outfit_id,auto_save,outfit_draft,cached,render_key,error,status_code,created_at,updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(user_id,id) DO UPDATE SET
       kind = excluded.kind, status = excluded.status, item_ids = excluded.item_ids, model_id = excluded.model_id,
       outfit_id = excluded.outfit_id, attached_outfit_id = excluded.attached_outfit_id,
       auto_save = excluded.auto_save, outfit_draft = excluded.outfit_draft, cached = excluded.cached,
       render_key = excluded.render_key, error = excluded.error, status_code = excluded.status_code,
       created_at = excluded.created_at, updated_at = excluded.updated_at`,
  ).run(
    userId,
    id,
    'tryon',
    'running',
    JSON.stringify(Array.isArray(data.itemIds) ? data.itemIds : []),
    String(data.modelId || ''),
    String(data.outfitId || ''),
    '',
    data.autoSave ? 1 : 0,
    String(data.outfitDraft || ''),
    0,
    '',
    '',
    0,
    t,
    t,
  );
  pruneAiJobs(userId);
}
// putAiJob 的值同步到已有行；status=error 时把 message/statusCode 落库，done/running 时清掉旧错误。
function syncAiJobRow(userId, id, value) {
  if (!value || typeof value !== 'object') return;
  const sets = [];
  const args = [];
  if (value.status !== undefined) {
    const status = String(value.status);
    sets.push('status = ?');
    args.push(status);
    if (status === 'error') {
      sets.push('error = ?');
      args.push(String(value.message ?? value.error ?? '').slice(0, 500));
      sets.push('status_code = ?');
      args.push(Number(value.statusCode) || 0);
    } else {
      sets.push('error = ?');
      args.push('');
      sets.push('status_code = ?');
      args.push(Number(value.statusCode) || 0);
    }
  }
  if (value.renderKey !== undefined) {
    sets.push('render_key = ?');
    args.push(String(value.renderKey || ''));
  }
  if (value.cached !== undefined) {
    sets.push('cached = ?');
    args.push(value.cached ? 1 : 0);
  }
  if (value.attachedOutfitId !== undefined) {
    sets.push('attached_outfit_id = ?');
    args.push(String(value.attachedOutfitId || ''));
  }
  if (!sets.length) return;
  sets.push('updated_at = ?');
  args.push(now());
  args.push(userId, id);
  DB.prepare(`UPDATE ai_jobs SET ${sets.join(', ')} WHERE user_id = ? AND id = ?`).run(...args);
}

// AI 真人上身图缓存：虚拟模特 + 每件单品 id/updatedAt + 渲染版本。
// 同一套搭配换模特或换单品会得到新的 key；相同内容重复生成直接复用，不再扣额度。
const RENDER_VERSION = 'v3';
const RENDER_KEEP = 40;
function tryonRenderKey(modelId, itemIds, state) {
  const keyParts = [...itemIds].sort().map((id) => {
    const it = (state.items || []).find((x) => x.id === id);
    return `${id}:${it ? (Number(it.updatedAt) || Number(it.createdAt) || 0) : 'missing'}`;
  });
  return sha256(`${RENDER_VERSION}|${modelId}|${keyParts.join('|')}`);
}
function virtualModelPicture(model) {
  try {
    const rel = String(model.asset || '').replace(/^\.\//, '');
    const buf = fs.readFileSync(path.join(ROOT, rel));
    const mime = rel.endsWith('.png') ? 'image/png' : rel.endsWith('.jpg') ? 'image/jpeg' : 'image/webp';
    return `data:${mime};base64,${buf.toString('base64')}`;
  } catch {
    throw bad('虚拟模特素材没有找到，请刷新后再试', 500);
  }
}
function pruneAiRenders(userId) {
  // 图鉴封面引用的成图永不删除：超过缓存上限也要保证卡片封面不 404。
  // 其余未被引用的成图仍按 created_at 只保留最近 RENDER_KEEP 条。
  let state = null;
  try { state = readState(userId); } catch { state = null; }
  const referenced = new Set();
  for (const outfit of (Array.isArray(state?.outfits) ? state.outfits : [])) {
    const key = typeof outfit?.renderKey === 'string' ? outfit.renderKey : '';
    if (key) referenced.add(key);
  }
  const rows = DB.prepare(
    'SELECT cache_key FROM ai_renders WHERE user_id = ? ORDER BY created_at DESC, rowid DESC',
  ).all(userId);
  const remove = [];
  let keptUnreferenced = 0;
  for (const row of rows) {
    if (referenced.has(row.cache_key)) continue; // 被图鉴引用：不删除，也不占最近 40 条名额
    if (keptUnreferenced < RENDER_KEEP) { keptUnreferenced += 1; continue; }
    remove.push(row.cache_key);
  }
  if (!remove.length) return;
  const del = DB.prepare('DELETE FROM ai_renders WHERE user_id = ? AND cache_key = ?');
  DB.exec('BEGIN IMMEDIATE');
  try {
    for (const key of remove) del.run(userId, key);
    DB.exec('COMMIT');
  } catch (err) {
    DB.exec('ROLLBACK');
    throw err;
  }
}

const CAT_IDS = new Set(CATS.map((c) => c.id));
const COLOR_SET = new Set(COLORS);
const SCENE_SET = new Set(SCENES);
const META_KEYS = new Set(['lastTemp', 'lastScene', 'tipOffset', 'weather', 'bodyProfile']);

class HttpError extends Error {
  constructor(status, message, headers = {}) {
    super(message);
    this.status = status;
    this.headers = headers;
  }
}
const bad = (message, status = 400, headers = {}) => new HttpError(status, message, headers);

/* ---------- 基础工具 ---------- */

const now = () => Date.now();
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const randomId = (prefix) => `${prefix}_${crypto.randomBytes(12).toString('base64url')}`;

function normalizeIp(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.startsWith('[')) {
    // [IPv6]:port
    const end = s.indexOf(']');
    if (end > 0) s = s.slice(1, end);
  } else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(s)) {
    // 1.2.3.4:5678
    s = s.slice(0, s.lastIndexOf(':'));
  }
  s = s.replace(/^::ffff:/i, '');
  return isIP(s) ? s : '';
}

function isLoopbackIp(ip) {
  return ip === '127.0.0.1' || ip === '::1' || /^127\./.test(ip);
}

function isHttps(req) {
  if (req.socket.encrypted) return true;
  if (!isLoopbackIp(normalizeIp(req.socket?.remoteAddress || ''))) return false;
  return String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() === 'https';
}

// 生产是 cloudflared（跑在本机、连 127.0.0.1）→ Node。只有请求来自 loopback 时才相信
// CF-Connecting-IP / X-Forwarded-For，避免公网客户端伪造这两个头绕过注册限流或污染审计；
// 直接连进来的外部请求一律使用 socket 的真实地址。
function clientIp(req) {
  const socketIp = normalizeIp(req.socket?.remoteAddress || '') || String(req.socket?.remoteAddress || '');
  if (!isLoopbackIp(socketIp)) return socketIp;
  const cf = normalizeIp(req.headers['cf-connecting-ip']);
  if (cf) return cf;
  const xff = String(req.headers['x-forwarded-for'] || '')
    .split(',')
    .map((x) => normalizeIp(x))
    .find(Boolean);
  return xff || socketIp;
}

function audit(userId, action, detail = '', req = null) {
  DB.prepare('INSERT INTO audit_logs (user_id, action, detail, ip, user_agent, created_at) VALUES (?,?,?,?,?,?)').run(
    userId || null,
    action,
    String(detail).slice(0, 500),
    req ? clientIp(req) : '',
    req ? String(req.headers['user-agent'] || '').slice(0, 300) : '',
    now(),
  );
}

/* ---------- 官方 AI 模型 ---------- */

function aiDayKey() {
  return new Date().toISOString().slice(0, 10);
}
function aiUsed(userId) {
  return DB.prepare('SELECT COALESCE(SUM(count),0) AS c FROM ai_usage WHERE user_id = ? AND day = ?').get(userId, aiDayKey()).c || 0;
}
function aiGlobalUsed() {
  return DB.prepare('SELECT COALESCE(SUM(count),0) AS c FROM ai_usage WHERE day = ?').get(aiDayKey()).c || 0;
}

// 每个账号的每日硬上限：
// - 普通账号默认 15 次/天；注册 24 小时内默认 5 次/天（YISHEN_AI_* 可覆盖）；
// - 管理员不额外收紧，保持原先可用到全局上限的行为，但仍计入全局额度；
// - 任何账号都不会超过全局上限（AI_CONFIG.dailyLimit，生产当前 100/天）。
function aiUserDailyLimit(userId) {
  const user = DB.prepare('SELECT role, created_at FROM users WHERE id = ?').get(userId);
  if (!user) return 0;
  const globalLimit = AI_CONFIG.dailyLimit;
  if (user.role === 'admin') return globalLimit;
  const normalLimit = AI_USER_DAILY_LIMIT > 0 ? AI_USER_DAILY_LIMIT : Infinity;
  const isNew = now() - Number(user.created_at || 0) < NEW_USER_WINDOW_MS;
  const newLimit = AI_NEW_USER_DAILY_LIMIT > 0 ? AI_NEW_USER_DAILY_LIMIT : Infinity;
  return Math.min(isNew ? Math.min(normalLimit, newLimit) : normalLimit, globalLimit);
}

function ownAiRow(userId) {
  return DB.prepare('SELECT base_url, api_key, vision_model, image_model, updated_at FROM ai_user_models WHERE user_id = ?').get(userId) || null;
}
function aiConfigFor(userId) {
  const row = ownAiRow(userId);
  if (row && row.api_key && row.base_url) {
    return {
      baseUrl: row.base_url.replace(/\/+$/, ''),
      apiKey: row.api_key,
      visionModel: row.vision_model || 'qwen3-vl-plus',
      imageModel: row.image_model || 'qwen-image-2.1-pro',
      own: true,
    };
  }
  return { ...AI_CONFIG, own: false };
}
// 同一个模型名可能同时存在于百炼按量计费与 Token Plan 套餐，实际走哪条计费通道
// 由「API Key + endpoint」决定。这里只做通道识别，绝不把 Key 回传给浏览器。
function isTokenPlanCfg(cfg) {
  return /(^|\.)token-plan\./i.test(String(cfg?.baseUrl || '')) || /^sk-sp-/.test(String(cfg?.apiKey || ''));
}
function aiStatus(userId) {
  const eff = aiConfigFor(userId);
  const officialReady = Boolean(AI_CONFIG.baseUrl && AI_CONFIG.apiKey);
  // 生效配置可能是用户自己的模型；只看官方配置会误报“未配置”。
  const ready = Boolean(eff.baseUrl && eff.apiKey);
  const used = aiUsed(userId);
  const globalUsed = aiGlobalUsed();
  const globalLimit = AI_CONFIG.dailyLimit;
  const limit = aiUserDailyLimit(userId);
  const tokenPlan = isTokenPlanCfg(AI_CONFIG);
  return {
    ready,
    official: !eff.own,
    officialReady,
    label: eff.own ? '我的模型' : (tokenPlan ? 'Token Plan 套餐' : '官方模型 · 通义千问'),
    tokenPlan: eff.own ? false : tokenPlan,
    visionModel: eff.visionModel,
    imageModel: eff.imageModel,
    used,
    limit: eff.own ? 0 : limit,
    remaining: eff.own ? 0 : (officialReady ? Math.max(0, Math.min(limit - used, globalLimit - globalUsed)) : 0),
    ownConfigured: Boolean(ownAiRow(userId)),
    globalUsed,
    globalLimit,
  };
}

// 在真正调用 AI 之前原子地预占 1 次额度（同步 SQLite 事务，并发请求不会同时越过上限）。
// 返回的 day/kind 用于失败时退款；只有 AI 成功返回后额度才真正计入统计。
function aiReserve(userId, kind) {
  if (!AI_CONFIG.baseUrl || !AI_CONFIG.apiKey) throw bad('官方 AI 模型还没有配置好', 503);
  const day = aiDayKey();
  DB.exec('BEGIN IMMEDIATE');
  try {
    const userUsed = aiUsed(userId);
    const globalUsed = aiGlobalUsed();
    const userLimit = aiUserDailyLimit(userId);
    const globalLimit = AI_CONFIG.dailyLimit;
    if (globalUsed >= globalLimit) {
      DB.exec('ROLLBACK');
      throw bad(`今天全站共享的官方 AI 额度（${globalLimit} 次/天）已用完，明天再来或让管理员调高上限`, 429);
    }
    if (userUsed >= userLimit) {
      DB.exec('ROLLBACK');
      const user = DB.prepare('SELECT role, created_at FROM users WHERE id = ?').get(userId);
      const isNew = user && user.role !== 'admin'
        && now() - Number(user.created_at || 0) < NEW_USER_WINDOW_MS;
      throw bad(isNew
        ? `新注册账号首日最多使用 ${userLimit} 次官方 AI，今天的次数已用完，24 小时后恢复普通账号上限`
        : `今天的官方 AI 次数用完了（每个账号每天最多 ${userLimit} 次），明天再来或让管理员调高上限`, 429);
    }
    DB.prepare(
      `INSERT INTO ai_usage (user_id, day, kind, count) VALUES (?,?,?,1)
       ON CONFLICT(user_id, day, kind) DO UPDATE SET count = count + 1`,
    ).run(userId, day, kind);
    DB.exec('COMMIT');
    return { day, kind };
  } catch (e) {
    try { DB.exec('ROLLBACK'); } catch {}
    throw e;
  }
}

function aiRefund(userId, reservation) {
  if (!reservation) return;
  try {
    DB.prepare('UPDATE ai_usage SET count = MAX(count - 1, 0) WHERE user_id = ? AND day = ? AND kind = ?')
      .run(userId, reservation.day, reservation.kind);
    DB.prepare('DELETE FROM ai_usage WHERE user_id = ? AND day = ? AND kind = ? AND count <= 0')
      .run(userId, reservation.day, reservation.kind);
  } catch (err) {
    console.warn('[ai quota] refund failed', String(err.message || err).slice(0, 200));
  }
}

// AI 调用的网络策略：
// - 用户自配模型走不可信出口：只允许 https + 公网地址；DNS 解析、重定向、原生图片 URL 下载都会拦截私网。
// - 官方/管理员配置（环境变量或管理员后台）是可信来源：允许 http 和本机 mock，本地开发/自动化测试可用。
// - YISHEN_AI_ALLOW_PRIVATE_TEST=1 仅在 NODE_ENV=test 的测试进程放行自配模型的本地 mock。
//   两个条件必须同时满足；生产 unit 即使误设该变量（未设 NODE_ENV=test）也不会放行。
function aiSafetyOptions(cfg, maxBytes = 24 * 1024 * 1024, { imageDownload = false } = {}) {
  const own = Boolean(cfg?.own);
  // 结果图 URL 来自上游响应，按不可信输入处理：无论官方还是自配模型，都不允许指向本机/内网或 http。
  if (imageDownload) {
    return { allowPrivate: false, requireHttps: true, maxBytes, maxRedirects: 3 };
  }
  const testAllowPrivate = own
    && process.env.NODE_ENV === 'test'
    && process.env.YISHEN_AI_ALLOW_PRIVATE_TEST === '1';
  return own
    ? { allowPrivate: testAllowPrivate, requireHttps: !testAllowPrivate, maxBytes, maxRedirects: 3 }
    : { allowPrivate: true, requireHttps: false, maxBytes, maxRedirects: 3 };
}

async function aiCall(cfg, pathname, payload, timeoutMs = 180000) {
  // 百炼控制台给的是 .../compatible-mode/v1；也有人只填 workspace 根地址。两种都认。
  const base = cfg.baseUrl.replace(/\/+$/, '');
  const suffix = '/compatible-mode/v1';
  const pathToCall = pathname.startsWith(suffix) && (base.endsWith(suffix) || base.endsWith('/v1'))
    ? pathname.slice(suffix.length)
    : pathname;
  let res;
  try {
    res = await safeFetch(base + pathToCall, {
      method: 'POST',
      headers: { Authorization: `Bearer ${cfg.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    }, { ...aiSafetyOptions(cfg), timeoutMs });
  } catch (err) {
    if (err instanceof NetSafetyError) throw bad(err.message, err.status || 400);
    throw bad('AI 服务连接失败，请检查网络或 Base URL 后再试', 502);
  }
  let data = null;
  try { data = JSON.parse(res.body.toString('utf8')); } catch {}
  if (res.status < 200 || res.status >= 300) {
    const msg = String(data?.error?.message || data?.message || '').slice(0, 200);
    console.warn('[ai]', res.status, msg);
    if (/arrearage|overdue payment|account is in good standing|access denied/i.test(msg)) {
      if (isTokenPlanCfg(cfg)) {
        throw bad(`Token Plan 套餐调用被拒绝：${msg || '额度或权限受限'}`, 503);
      }
      throw bad('当前配置的是百炼按量计费 API Key，返回 Arrearage（欠费或受限）。如果你有 Token Plan 套餐，请改用套餐专属 API Key 和 token-plan 端点；否则请到百炼控制台查看该 Key 的按量账单。', 503);
    }
    throw bad(msg ? `AI 服务返回：${msg}` : 'AI 服务暂时不可用，请稍后再试', 502);
  }
  return data || {};
}

// 图像生成有两种协议：
// - OpenAI 兼容 .../images/generations：老配置的 qwen-image-2.1-pro 用这个；
// - 百炼原生 /api/v1/services/aigc/multimodal-generation/generation：
//   Token Plan 的套餐 Key，以及 wan2.7-image / qwen-image-3.0 系列用这个。
// 原生协议返回临时图片 URL（24 小时有效），这里立即取回并统一成 b64_json 给后续流程。
function imageApiIsNative(cfg) {
  const base = String(cfg.baseUrl || '');
  const tokenPlan = /(^|\.)token-plan\./i.test(base);
  const dashscopeHost = /maas\.aliyuncs\.com|dashscope\.aliyuncs\.com|dashscope-intl\.aliyuncs\.com/i.test(base);
  return tokenPlan
    || (dashscopeHost && (/^wan2\.7-image/i.test(String(cfg.imageModel || '')) || /^qwen-image-3\.0/i.test(String(cfg.imageModel || ''))));
}
async function aiImageCall(cfg, { prompt, images, size = '', promptExtend = false }) {
  const list = (Array.isArray(images) ? images : [images]).filter(Boolean);
  if (!list.length) throw bad('缺少要生成的图片');
  if (imageApiIsNative(cfg)) {
    const parameters = { n: 1, watermark: false };
    if (size) parameters.size = String(size).replace(/x/i, '*');
    // 用户可能把 Base URL 填成 .../compatible-mode/v1；原生图像接口挂在根地址下。
    const nativeBase = String(cfg.baseUrl || '').replace(/\/+$/, '').replace(/\/compatible-mode\/v1$/i, '').replace(/\/v1$/i, '');
    const data = await aiCall({ ...cfg, baseUrl: nativeBase }, '/api/v1/services/aigc/multimodal-generation/generation', {
      model: cfg.imageModel,
      input: {
        messages: [{
          role: 'user',
          content: [...list.map((image) => ({ image })), { text: prompt }],
        }],
      },
      parameters,
    }, 300000);
    const content = data?.output?.choices?.[0]?.message?.content;
    const item = Array.isArray(content) ? content.find((x) => x && x.image) : null;
    const got = item?.image ? String(item.image) : '';
    if (!got) throw bad('AI 没有返回图片，再试一次', 502);
    if (got.startsWith('data:image/')) {
      const comma = got.indexOf(',');
      const b64 = comma >= 0 ? got.slice(comma + 1) : '';
      if (!b64) throw bad('AI 返回的图片格式不对，再试一次', 502);
      return { data: [{ b64_json: b64 }] };
    }
    // 原生接口返回的是临时图片 URL，属于上游可控输入：同样要做 DNS/私网/重定向校验并限制大小。
    let imgRes;
    try {
      imgRes = await safeFetch(got, { method: 'GET', headers: {} }, {
        ...aiSafetyOptions(cfg, 12 * 1024 * 1024, { imageDownload: true }),
        timeoutMs: 120000,
      });
    } catch (err) {
      if (err instanceof NetSafetyError) throw bad(`AI 返回的图片地址不安全，已拒绝下载：${err.message}`, 502);
      throw bad('AI 生成的图片下载失败，再试一次', 502);
    }
    if (imgRes.status < 200 || imgRes.status >= 300) throw bad('AI 生成的图片下载失败，再试一次', 502);
    const buf = imgRes.body;
    if (!buf.length || buf.length > 12 * 1024 * 1024) throw bad('AI 生成的图片太大或为空，再试一次', 502);
    return { data: [{ b64_json: buf.toString('base64') }] };
  }
  return aiCall(cfg, '/compatible-mode/v1/images/generations', {
    model: cfg.imageModel,
    prompt,
    image: list.length === 1 ? list[0] : list,
    n: 1,
    ...(size ? { size } : {}),
    watermark: false,
    prompt_extend: promptExtend,
    response_format: 'b64_json',
  });
}

function parseAiJson(text) {
  let s = String(text || '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a >= 0 && b > a) s = s.slice(a, b + 1);
  try { return JSON.parse(s); } catch { return null; }
}

const AI_COLOR_ALIASES = {
  米白: '米色', 米黄: '米色', 杏色: '米色', 卡其: '米色', 卡其色: '米色', 驼色: '棕色', 咖啡色: '棕色',
  深蓝: '蓝色', 浅蓝: '蓝色', 藏青: '蓝色', 牛仔蓝: '蓝色', 酒红: '红色', 深红: '红色', 墨绿: '绿色',
  深绿: '绿色', 浅绿: '绿色', 浅灰: '灰色', 深灰: '灰色', 咖色: '棕色', 肉色: '粉色',
};
function aiColor(value) {
  const s = String(value || '').trim();
  if (COLOR_SET.has(s)) return s;
  if (AI_COLOR_ALIASES[s]) return AI_COLOR_ALIASES[s];
  for (const c of Object.keys(AI_COLOR_ALIASES)) if (s.includes(c)) return AI_COLOR_ALIASES[c];
  for (const c of COLORS) if (s.includes(c)) return c;
  return '其他';
}
function aiAnalysis(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const category = String(raw.category || '').trim();
  if (!CAT_IDS.has(category)) return null;
  const warmth = Number(raw.warmth);
  if (!Number.isInteger(warmth) || warmth < 1 || warmth > 5) return null;
  return {
    name: cleanText(raw.name, 24) || '',
    category,
    color: aiColor(raw.color),
    warmth,
    occasions: Array.isArray(raw.occasions) ? [...new Set(raw.occasions.filter((x) => SCENE_SET.has(x)))].slice(0, 5) : ['日常'],
  };
}

/* ---------- 密码 / 会话 ---------- */

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('base64url');
  const N = 16384, r = 8, p = 1;
  const key = crypto.scryptSync(password, salt, 64, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt}$${key.toString('base64url')}`;
}

function verifyPassword(password, stored) {
  try {
    const [alg, N, r, p, salt, expected] = String(stored || '').split('$');
    if (alg !== 'scrypt') return false;
    const actual = crypto.scryptSync(password, salt, 64, { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
    const want = Buffer.from(expected, 'base64url');
    return actual.length === want.length && crypto.timingSafeEqual(actual, want);
  } catch {
    return false;
  }
}

// 不存在的邮箱也走一次等时的 scrypt，避免用耗时判断账号是否存在。
const DUMMY_PASSWORD_HASH = hashPassword('not-a-real-account-' + crypto.randomBytes(8).toString('hex'));

// S5/U4 恢复码：20 位无歧义字符（31 字符表，约 99 bit 熵）。
// 展示时按 5 位一组加连字符；校验时忽略大小写、空格和连字符。
// 与密码一样只存 scrypt 哈希，明文只在生成响应里出现一次。
const RECOVERY_CODE_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
const RECOVERY_CODE_LENGTH = 20;
const RECOVERY_CODE_RE = new RegExp(`^[${RECOVERY_CODE_ALPHABET}]{${RECOVERY_CODE_LENGTH}}$`);
function generateRecoveryCode() {
  let out = '';
  for (let i = 0; i < RECOVERY_CODE_LENGTH; i++) out += RECOVERY_CODE_ALPHABET[crypto.randomInt(RECOVERY_CODE_ALPHABET.length)];
  return out;
}
function formatRecoveryCode(code) {
  return String(code).match(/.{5}/g)?.join('-') || String(code);
}
function normalizeRecoveryCode(raw) {
  return String(raw ?? '').toUpperCase().replace(/[\s-]+/g, '');
}

function readCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return '';
}

function cookieLine(req, token, maxAgeSeconds) {
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${isHttps(req) ? '; Secure' : ''}`;
}

function createSession(userId, req) {
  const token = crypto.randomBytes(32).toString('base64url');
  const id = sha256(token);
  const csrf = crypto.randomBytes(24).toString('base64url');
  const t = now();
  DB.prepare(
    'INSERT INTO sessions (id,user_id,csrf,created_at,last_seen_at,expires_at,ip,user_agent) VALUES (?,?,?,?,?,?,?,?)',
  ).run(id, userId, csrf, t, t, t + SESSION_TTL, clientIp(req), String(req.headers['user-agent'] || '').slice(0, 300));
  return { token, id, csrf };
}

/** 从 Cookie 找会话；过期的顺手删掉。返回 join 了 users 的会话行。 */
function getSession(req) {
  const token = readCookie(req, COOKIE);
  if (!token) return null;
  const row = DB.prepare(
    `SELECT s.*, u.email, u.name, u.role, u.is_super, u.disabled, u.created_at AS user_created_at
       FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?`,
  ).get(sha256(token));
  if (!row) return null;
  if (row.expires_at < now()) {
    DB.prepare('DELETE FROM sessions WHERE id = ?').run(row.id);
    return null;
  }
  if (row.disabled) return null;
  if (now() - row.last_seen_at > 60_000) {
    DB.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE id = ?').run(now(), now() + SESSION_TTL, row.id);
  }
  return row;
}

function publicUser(row) {
  return {
    id: row.id,
    email: row.email,
    name: row.name,
    role: row.role,
    isSuper: Boolean(row.is_super),
    disabled: Boolean(row.disabled),
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at || null,
  };
}

function sessionAuth(req) {
  const s = getSession(req);
  if (!s) return null;
  return {
    sessionId: s.id,
    csrf: s.csrf,
    user: {
      id: s.user_id,
      email: s.email,
      name: s.name,
      role: s.role,
      isSuper: Boolean(s.is_super),
      disabled: Boolean(s.disabled),
      createdAt: s.user_created_at,
    },
  };
}

function requireAuth(req) {
  const auth = sessionAuth(req);
  if (!auth) throw bad('需要登录', 401);
  return auth;
}

function requireAdmin(req) {
  const auth = requireAuth(req);
  if (auth.user.role !== 'admin') throw bad('没有管理员权限', 403);
  return auth;
}

// 用户/管理员可填第三方 Base URL。
// - 用户自配：仅允许 https，拒绝字面私网/本地主机名；真正调用前还会做 DNS 解析、重定向与下载校验。
// - 官方/管理员配置：允许 http 与本机 mock（本地开发和自托管场景）。
function validatedAiBaseUrl(raw, { official = false } = {}) {
  try {
    return validateBaseUrl(raw, { official });
  } catch (err) {
    if (err instanceof NetSafetyError) throw bad(err.message, (err.status || 400));
    throw err;
  }
}

/** 所有写操作都要带上会话里的 CSRF 头。 */
function checkWrite(req, auth) {
  if (req.method === 'GET' || req.method === 'HEAD') return;
  if (req.headers['x-csrf-token'] !== auth.csrf) throw bad('安全校验失败，请刷新页面再试', 403);
  const origin = req.headers.origin;
  if (origin) {
    try {
      if (new URL(origin).host !== req.headers.host) throw bad('来源不被允许', 403);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw bad('来源不被允许', 403);
    }
  }
}

/* ---------- 输入校验 ---------- */

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// 注册临时/一次性邮箱黑名单：只拦新注册，登录 / 重置密码 / 修改邮箱等已有账号流程不受影响。
// 匹配时大小写不敏感，并同时拒绝这些域名的任意子域名（如 xx.mailinator.com）。
const DISPOSABLE_EMAIL_DOMAINS = [
  // 常见一次性/临时邮箱（任务指定）
  'mailinator.com', '10minutemail.com', 'guerrillamail.com', 'tempmail.com', 'temp-mail.org',
  'throwawaymail.com', 'yopmail.com', 'trashmail.com', 'sharklasers.com', 'getnada.com',
  'dispostable.com', 'maildrop.cc', 'mintemail.com', 'fakeinbox.com', 'emailondeck.com',
  'spamgourmet.com',
  // 同族 / 其它常见临时邮箱服务
  'mailinator.net', 'mailinator.org', 'mailinator2.com', 'mailinater.com',
  '10minutemail.net', '10minutemail.org', '10minutemail.info', '10minutemail.de',
  '20minutemail.com', '30minutemail.com', '10mail.org',
  '1secmail.com', '1secmail.net', '1secmail.org',
  'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org', 'guerrillamail.biz',
  'guerrillamail.de', 'grr.la', 'guerrillamailblock.com',
  'tempmail.net', 'tempmail.org', 'tempmail.io', 'tempmailo.com', 'temp-mail.io',
  'temp-mail.com', 'temp-mail.net', 'tempr.email', 'tempail.com', 'tempinbox.com',
  'tmpmail.net', 'tmpmail.org', 'tmpeml.com', 'mailtemp.info', 'mail-temp.com',
  'yopmail.net', 'yopmail.fr', 'yopmail.org',
  'trash-mail.com', 'mytrashmail.com', 'trashmail.net', 'trashmail.org',
  'mailnesia.com', 'mailcatch.com', 'mailnull.com',
  'getnada.net', 'nada.email', 'inboxkitten.com', 'mail.tm', 'throwaway.email',
  'throwawaymail.net', 'discard.email', 'discardmail.com', 'discardmail.de',
  'spam4.me', 'spamfree24.org', 'spamgourmet.net', 'spamgourmet.org', 'burnermail.io',
  'mohmal.com', 'luxusmail.org', 'getairmail.com', 'harakirimail.com', 'mailbones.com',
  'mailforspam.com', 'mailsac.com', 'mailpoof.com', 'mailscrap.com', 'mailtothis.com',
  'mailmoat.com', 'mailnator.com', 'onetimeusemail.com', 'fakeinbox.net',
];
const DISPOSABLE_EMAIL_DOMAIN_SET = new Set(DISPOSABLE_EMAIL_DOMAINS);
function isDisposableEmail(email) {
  const domain = String(email || '').toLowerCase().split('@').pop() || '';
  if (!domain) return false;
  if (DISPOSABLE_EMAIL_DOMAIN_SET.has(domain)) return true;
  // 子域名（如 x.mailinator.com）同样拦截；逐级截掉标签判断。
  const labels = domain.split('.');
  for (let i = 1; i < labels.length - 1; i++) {
    if (DISPOSABLE_EMAIL_DOMAIN_SET.has(labels.slice(i).join('.'))) return true;
  }
  return false;
}

function cleanText(value, max = 200) {
  return String(value ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim().slice(0, max);
}

function cleanEmail(value) {
  const email = cleanText(value, 254).toLowerCase();
  if (!EMAIL_RE.test(email)) throw bad('邮箱格式不对');
  return email;
}

const PASSWORD_RULE = '密码至少 8 位，且必须同时包含字母和数字；不能是纯数字、纯字母或 12345678、password、11111111 这类常见弱口令';
const COMMON_WEAK_PASSWORDS = new Set([
  '12345678', '123456789', '1234567890', '11111111', '00000000', '88888888', '66666666',
  'password', 'password1', 'password123', 'passw0rd', 'p@ssw0rd', 'p@ssword', 'p@ssw0rd1',
  'qwerty123', 'qwertyuiop', 'qwerty1234', 'abc12345', 'abcd1234', 'a1234567', 'a12345678',
  '1q2w3e4r', '1qaz2wsx', 'qwer1234', 'iloveyou', 'admin123', 'admin1234', 'welcome1',
  'welcome123', 'letmein1', 'changeme', 'woaini1314', 'woaini520', '5201314520', 'asdf1234',
  'zxcv1234', 'test1234', 'user1234', 'aa123456', 'abc123456', 'qwe123456', '1234abcd',
  '1234qwer', '123456abc', '123456a', '1a2b3c4d', 'a1b2c3d4', 'asd123456', 'qaz123456',
  'qweasdzxc', 'qweasd123', 'qwerasdf', 'asdfghjkl', 'zxcvbnm123', 'abc123456789',
]);
const COMMON_WEAK_BASES = new Set([
  'password', 'passw0rd', 'pssw0rd', 'admin', 'administrator', 'qwerty', 'qwertyuiop', 'abc',
  'abcd', 'abcde', 'abcdef', 'abcdefg', 'iloveyou', 'welcome', 'letmein', 'woaini', 'asdf',
  'asdfgh', 'zxcv', 'zxcvbn', 'qweasd', 'qweasdzxc', 'asd', 'qaz', 'test', 'user', 'root',
  'login', 'guest', 'master', 'monkey', 'dragon', 'football', 'baseball', 'superman',
  '12345678', '123456789', '1234567890', '11111111', '00000000', '88888888',
]);
const WEAK_SEQUENCES = [
  '12345678', '123456789', '0123456789', '87654321', '987654321', 'abcdefgh', 'qwertyui',
  'asdfghjk', 'zxcvbnm', '1q2w3e4r', '1qaz2wsx', 'qazwsxedc', 'qweasdzxc', 'qweasd123',
];
// 注册和改密共用：至少 8 位且同时包含字母和数字；拒绝纯数字、纯字母、常见弱口令及其「词 + 数字」变体。
// 登录不走这里，因此老用户用旧密码仍然可以登录。
function checkPassword(password) {
  const s = String(password ?? '');
  if (s.length > 128) throw bad('密码太长了');
  if (s.length < 8 || !/[A-Za-z]/.test(s) || !/\d/.test(s)) throw bad(PASSWORD_RULE);
  const lower = s.toLowerCase();
  const compact = lower.replace(/[^a-z0-9]/g, '');
  const base = compact.replace(/\d+$/, '');
  if (
    COMMON_WEAK_PASSWORDS.has(lower)
    || COMMON_WEAK_PASSWORDS.has(compact)
    || (base.length >= 3 && COMMON_WEAK_BASES.has(base))
    || WEAK_SEQUENCES.some((seq) => compact.includes(seq))
    || /(.)\1{5,}/.test(compact)
  ) throw bad(PASSWORD_RULE);
  return s;
}

/* ---------- 单品编号（P10） ---------- */

function isItemCode(value) {
  const c = Number(value);
  return Number.isInteger(c) && c > 0 && c <= MAX_ITEM_CODE;
}

function itemCodeSet(items, exceptId = '') {
  const used = new Set();
  for (const it of items) {
    if (!it || it.id === exceptId) continue;
    if (isItemCode(it.code)) used.add(Number(it.code));
  }
  return used;
}

function nextItemCode(items, exceptId = '') {
  const used = itemCodeSet(items, exceptId);
  let max = 0;
  for (const c of used) if (c > max) max = c;
  for (let c = max + 1; c <= MAX_ITEM_CODE; c++) if (!used.has(c)) return c;
  for (let c = 1; c <= MAX_ITEM_CODE; c++) if (!used.has(c)) return c;
  throw bad('单品编号已经用完了，暂时不能再添加单品');
}

// 新建：客户端传来的编号合理且未占用就保留，否则取现有最大编号 +1（示例 1–26 之后从 27 开始）。
function assignItemCode(items, item) {
  const provided = Number(item.code);
  if (isItemCode(provided) && !itemCodeSet(items).has(provided)) return provided;
  return nextItemCode(items);
}

// 导入 / 示例：保留第一个合法且不重复的编号，缺失或冲突的从最大编号往后补。
function normalizeItemCodes(items) {
  const used = new Set();
  let max = 0;
  for (const it of items) {
    const c = Number(it.code);
    if (isItemCode(c) && !used.has(c)) {
      used.add(c);
      if (c > max) max = c;
    } else {
      it.code = 0;
    }
  }
  for (const it of items) {
    if (it.code) continue;
    let c = max + 1;
    while (c <= MAX_ITEM_CODE && used.has(c)) c++;
    if (c > MAX_ITEM_CODE) {
      c = 1;
      while (c <= MAX_ITEM_CODE && used.has(c)) c++;
    }
    if (c > MAX_ITEM_CODE) throw bad('单品编号已经用完了，暂时不能再添加单品');
    it.code = c;
    used.add(c);
    if (c > max) max = c;
  }
  return items;
}

/* ---------- 单品原图：独立 BLOB 存储，按内容寻址 ---------- */

const PHOTO_URL_RE = /^\/api\/photos\/([a-f0-9]{64})$/;
const PHOTO_HASH_RE = /^[a-f0-9]{64}$/;

function photoHashFromUrl(value) {
  const m = PHOTO_URL_RE.exec(typeof value === 'string' ? value : '');
  return m ? m[1] : '';
}

function photoUrl(hash) {
  return '/api/photos/' + hash;
}

// 把 data:image/... 解析成真实 MIME 和原始字节。支持 base64 与百分号编码（示例 SVG 用后者）。
// 返回 null 表示格式不合法；迁移遇到这种旧数据会清空照片而不是把 data URI 留在 state 里。
function decodePhotoDataUri(value) {
  if (typeof value !== 'string' || !value.startsWith('data:')) return null;
  const comma = value.indexOf(',');
  if (comma < 0) return null;
  const meta = value.slice(5, comma);
  const payload = value.slice(comma + 1);
  const segs = meta.split(';');
  const mime = String(segs.shift() || '').trim().toLowerCase();
  if (!/^image\/[a-z0-9][a-z0-9.+-]*$/.test(mime)) return null;
  const isBase64 = segs.some((s) => s.trim().toLowerCase() === 'base64');
  let data;
  if (isBase64) {
    const clean = payload.replace(/\s+/g, '');
    if (!clean || !/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) return null;
    if (clean.length % 4 === 1) return null;
    if (clean.includes('=') && clean.length % 4 !== 0) return null;
    const padded = clean.length % 4 === 0 ? clean : clean + '='.repeat(4 - (clean.length % 4));
    data = Buffer.from(padded, 'base64');
  } else {
    let text;
    try { text = decodeURIComponent(payload); } catch { return null; }
    data = Buffer.from(text, 'utf8');
  }
  if (!data || !data.length) return null;
  return { mime, data };
}

function insertPhotoBytes(userId, mime, data) {
  const hash = crypto.createHash('sha256').update(data).digest('hex');
  DB.prepare(
    `INSERT OR IGNORE INTO item_photos (user_id, hash, mime, data, size, created_at) VALUES (?,?,?,?,?,?)`,
  ).run(userId, hash, mime, data, data.length, now());
  return photoUrl(hash);
}

function storePhotoFromDataUri(userId, dataUri) {
  const parsed = decodePhotoDataUri(dataUri);
  if (!parsed) throw bad('照片格式不对');
  return insertPhotoBytes(userId, parsed.mime, parsed.data);
}

function storedPhotoMime(userId, photo) {
  const hash = photoHashFromUrl(photo);
  if (!hash) return '';
  const row = DB.prepare('SELECT mime FROM item_photos WHERE user_id = ? AND hash = ?').get(userId, hash);
  return row ? row.mime : '';
}

function resolveItemPhotos(userId, items) {
  const belongsToUser = DB.prepare('SELECT 1 AS ok FROM item_photos WHERE user_id = ? AND hash = ?');
  // 先校验所有已存 URL 的归属、所有 data URI 是否能解码（不写库）；全部通过后再入库，
  // 避免半途失败留下孤儿 BLOB 或只换了一半的 state。
  for (const item of items) {
    for (const field of ['photo', 'thumb']) {
      const value = typeof item[field] === 'string' ? item[field] : '';
      if (!value) continue;
      if (value.startsWith('data:image/')) {
        if (!decodePhotoDataUri(value)) throw bad(field === 'photo' ? '照片格式不对' : '缩略图格式不对');
        continue;
      }
      const hash = photoHashFromUrl(value);
      if (!hash) throw bad(field === 'photo' ? '照片格式不对' : '缩略图格式不对');
      if (!belongsToUser.get(userId, hash)) {
        throw bad(field === 'photo' ? '这张照片不存在或不属于当前账号' : '这张缩略图不存在或不属于当前账号', 400);
      }
    }
  }
  for (const item of items) {
    if (item.photo.startsWith('data:image/')) item.photo = storePhotoFromDataUri(userId, item.photo);
    if (item.thumb.startsWith('data:image/')) item.thumb = storePhotoFromDataUri(userId, item.thumb);
    // SVG 示例本身就是几 KB 的矢量图，不必再生成位图缩略图；直接复用原图 URL。
    if (!item.thumb && item.photo && storedPhotoMime(userId, item.photo) === 'image/svg+xml') {
      item.thumb = item.photo;
    }
  }
  return items;
}

// 服务端内部需要把独立存的原图重新交给 AI 时用；结果只进入本次上游请求，不写回 state。
function storedPhotoDataUri(userId, photo) {
  if (typeof photo === 'string' && photo.startsWith('data:image/')) return photo;
  const hash = photoHashFromUrl(photo);
  if (!hash) return '';
  const row = DB.prepare('SELECT mime, data FROM item_photos WHERE user_id = ? AND hash = ?').get(userId, hash);
  if (!row) return '';
  return `data:${row.mime};base64,${Buffer.from(row.data).toString('base64')}`;
}

/* ---------- 单品缩略图：启动时用 Pillow 补图，helper 不可用时降级跳过 ---------- */

const THUMB_SCRIPT = path.join(ROOT, 'tools', 'make-thumb.py');
const THUMB_MAX_DIM = 240;
const THUMB_QUALITY = 72;
// AI 成图缩略图（GET /api/ai/renders/<key>?w=... 使用）：比单品列表的 240px 稍大，用于图鉴封面网格。
const RENDER_THUMB_MAX_DIM = 360;
const RENDER_THUMB_QUALITY = 72;
// w 在 1..512 之间视为「要缩略图」；其它值/不传仍返回原图。
const RENDER_THUMB_W_MAX = 512;
const THUMB_TIMEOUT_MS = 15000;

// 优先 YISHEN_THUMB_PYTHON，其次现有 REMBG_PYTHON（默认生产 venv），最后尝试 PATH 里的 python3。
function resolveThumbPython() {
  const candidates = [
    String(process.env.YISHEN_THUMB_PYTHON || '').trim(),
    String(REMBG_PYTHON || '').trim(),
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (candidate === 'python3' || fs.existsSync(candidate)) return candidate;
  }
  return 'python3';
}

// 调 tools/make-thumb.py：stdin JSON，stdout 一行 data:image/webp;base64,...。失败/超时都 reject，由调用方降级。
// maxDim/quality 可选，默认沿用单品缩略图的 240/72；AI 成图传 360。
function makeThumbDataUri(python, imageDataUri, maxDim = THUMB_MAX_DIM, quality = THUMB_QUALITY) {
  if (!python || !fs.existsSync(THUMB_SCRIPT)) return Promise.reject(new Error('thumbnail helper missing'));
  return new Promise((resolve, reject) => {
    const child = execFile(python, [THUMB_SCRIPT], {
      timeout: THUMB_TIMEOUT_MS,
      maxBuffer: 4 * 1024 * 1024,
      encoding: 'utf8',
    }, (err, stdout, stderr) => {
      if (err) { reject(new Error(String(stderr || err.message).slice(0, 200))); return; }
      const s = String(stdout || '').trim();
      if (!/^data:image\/webp;base64,[A-Za-z0-9+/]+={0,2}$/.test(s)) {
        reject(new Error('thumbnail helper returned no webp'));
        return;
      }
      resolve(s);
    });
    child.stdin.end(JSON.stringify({ image: imageDataUri, maxDim, quality }), 'utf8');
    child.stdin.on('error', () => {});
  });
}

// AI 成图缩略图：生成失败/helper 不可用时返回空串，绝不阻断成图入库或原图读取。
async function makeRenderThumb(python, imageDataUri) {
  try {
    if (!python || !fs.existsSync(THUMB_SCRIPT)) return '';
    const dataUri = await makeThumbDataUri(python, imageDataUri, RENDER_THUMB_MAX_DIM, RENDER_THUMB_QUALITY);
    const parsed = decodePhotoDataUri(dataUri);
    if (!parsed || parsed.mime !== 'image/webp' || !parsed.data.length) return '';
    return dataUri;
  } catch {
    return '';
  }
}

function sanitizeItem(input) {
  if (!input || typeof input !== 'object') throw bad('单品数据不对');
  const id = cleanText(input.id, 100);
  if (!id) throw bad('单品缺少 id');
  const category = String(input.category || '');
  // 新上传的照片可以先存成「识别中」：类别留空，aiPending='recognize'，后台识别后再补。
  if (category && !CAT_IDS.has(category)) throw bad('单品类别不对');
  const aiPending = ['recognize', 'cutout'].includes(input.aiPending) ? input.aiPending : '';
  const warmth = Number(input.warmth);
  if (!Number.isInteger(warmth) || warmth < 1 || warmth > 5) throw bad('厚薄档位不对');
  const photo = typeof input.photo === 'string' ? input.photo : '';
  if (photo.length > MAX_PHOTO) throw bad('这张照片太大了', 413);
  if (photo && !/^data:image\//.test(photo) && !PHOTO_URL_RE.test(photo)) throw bad('照片格式不对');
  const thumb = typeof input.thumb === 'string' ? input.thumb : '';
  if (thumb.length > MAX_THUMB) throw bad('这张缩略图太大了', 413);
  if (thumb && !/^data:image\//.test(thumb) && !PHOTO_URL_RE.test(thumb)) throw bad('缩略图格式不对');
  const occasions = Array.isArray(input.occasions) ? [...new Set(input.occasions.filter((x) => SCENE_SET.has(x)))] : [];
  return {
    id,
    code: isItemCode(input.code) ? Number(input.code) : 0,
    name: cleanText(input.name, 80) || `${input.color || ''}${CATS.find((c) => c.id === category)?.label || '单品'}`,
    category,
    color: COLOR_SET.has(input.color) ? input.color : '其他',
    warmth,
    occasions: occasions.length ? occasions : ['日常'],
    note: cleanText(input.note, 500),
    photo,
    thumb,
    createdAt: Number(input.createdAt) || now(),
    updatedAt: now(),
    isSample: Boolean(input.isSample),
    aiPending,
  };
}

function sanitizeOutfit(input) {
  if (!input || typeof input !== 'object') throw bad('搭配数据不对');
  const id = cleanText(input.id, 100);
  if (!id) throw bad('搭配缺少 id');
  const itemIds = Array.isArray(input.itemIds) ? input.itemIds.map((x) => cleanText(x, 100)).filter(Boolean).slice(0, 30) : [];
  return {
    id,
    itemIds,
    temp: Number.isFinite(Number(input.temp)) ? Number(input.temp) : 20,
    scene: SCENE_SET.has(input.scene) ? input.scene : '',
    createdAt: Number(input.createdAt) || now(),
    wornDates: Array.isArray(input.wornDates) ? [...new Set(input.wornDates.filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)))].slice(0, 400) : [],
    signature: cleanText(input.signature, 800),
    // 图鉴卡片可引用一张服务端缓存的 AI 真人上身图；图片本体不进 state JSON。
    renderKey: /^[a-f0-9]{32,64}$/.test(String(input.renderKey || '')) ? String(input.renderKey) : '',
    renderModel: cleanText(input.renderModel, 40),
    renderAt: Number(input.renderAt) || 0,
  };
}

function sanitizeWeather(w) {
  if (!w || typeof w !== 'object') return null;
  return {
    city: cleanText(w.city, 80),
    admin: cleanText(w.admin, 80),
    latitude: Number(w.latitude) || 0,
    longitude: Number(w.longitude) || 0,
    temp: Number(w.temp) || 0,
    apparent: Number(w.apparent) || 0,
    code: Number(w.code) || 0,
    fetchedAt: Number(w.fetchedAt) || now(),
  };
}

function isValidDateKey(value) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ''));
  if (!m) return false;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]);
}

// 身材档案完全可选。只保存身高、体型自述和版型偏好；不保存体重，也不做评分。
// strict 用于用户主动保存时给出明确报错；导入/读取旧数据时则忽略无效字段。
function sanitizeBodyProfile(input, { strict = false } = {}) {
  const p = input && typeof input === 'object' ? input : {};
  const out = {};
  if (p.height !== '' && p.height != null) {
    const height = Number(p.height);
    if (!Number.isFinite(height) || height < 120 || height > 220) {
      if (strict) throw bad('身高请填 120–220cm 之间的数字');
    } else out.height = Math.round(height);
  }
  const shape = String(p.shape || '');
  if (shape) {
    if (!BODY_SHAPE_IDS.has(shape)) {
      if (strict) throw bad('体型选项不对');
    } else out.shape = shape;
  }
  const fit = String(p.fit || '');
  if (fit) {
    if (!BODY_FIT_IDS.has(fit)) {
      if (strict) throw bad('版型偏好选项不对');
    } else out.fit = fit;
  }
  if (out.height || out.shape || out.fit) out.updatedAt = now();
  return out;
}

function sanitizeCalendarPlan(input) {
  if (!Array.isArray(input)) return [];
  const byDate = new Map();
  for (const x of input) {
    if (!x || typeof x !== 'object') continue;
    const date = String(x.date || '');
    const outfitId = cleanText(x.outfitId, 100);
    if (!isValidDateKey(date) || !outfitId) continue;
    byDate.set(date, { date, outfitId });
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date)).slice(0, 400);
}

function sanitizeMeta(input) {
  const meta = input && typeof input === 'object' ? input : {};
  const out = {};
  if (Number.isFinite(Number(meta.lastTemp))) out.lastTemp = Number(meta.lastTemp);
  if (SCENE_SET.has(meta.lastScene) || meta.lastScene === '') out.lastScene = meta.lastScene;
  if (Number.isFinite(Number(meta.tipOffset))) out.tipOffset = Number(meta.tipOffset);
  if (meta.weather) out.weather = sanitizeWeather(meta.weather);
  if (meta.bodyProfile && typeof meta.bodyProfile === 'object') {
    const profile = sanitizeBodyProfile(meta.bodyProfile);
    if (Object.keys(profile).length) out.bodyProfile = profile;
  }
  if (Array.isArray(meta.calendarPlan)) out.calendarPlan = sanitizeCalendarPlan(meta.calendarPlan);
  if (Array.isArray(meta.wearLog)) {
    out.wearLog = meta.wearLog
      .filter((x) => x && typeof x === 'object' && /^\d{4}-\d{2}-\d{2}$/.test(x.date))
      .slice(0, 400)
      .map((x) => ({
        date: x.date,
        outfitId: cleanText(x.outfitId, 100),
        itemIds: Array.isArray(x.itemIds) ? x.itemIds.map((i) => cleanText(i, 100)).filter(Boolean).slice(0, 30) : [],
      }));
  }
  return out;
}

function sanitizeState(input) {
  if (!input || typeof input !== 'object') throw bad('衣橱数据不对');
  const items = (Array.isArray(input.items) ? input.items : []).map(sanitizeItem);
  if (items.length > MAX_ITEMS) throw bad(`衣橱最多保存 ${MAX_ITEMS} 件单品`, 400);
  normalizeItemCodes(items);
  const outfits = (Array.isArray(input.outfits) ? input.outfits : []).map(sanitizeOutfit);
  return { items, outfits, meta: sanitizeMeta(input.meta || {}) };
}

/* ---------- 数据读写（所有查询都按 user_id 过滤） ---------- */

function emptyState() {
  return { items: [], outfits: [], meta: {} };
}

function readState(userId) {
  const row = DB.prepare('SELECT data FROM states WHERE user_id = ?').get(userId);
  if (!row) return emptyState();
  try {
    const d = JSON.parse(row.data);
    return { items: d.items || [], outfits: d.outfits || [], meta: d.meta || {} };
  } catch {
    return emptyState();
  }
}

// 只保留当前 state 里仍被 items[].photo 或 items[].thumb 引用的图片；删单品/移示例/清空/导入覆盖后旧图自动释放。
// 逐行删除而不是 NOT IN (?,?,...)：衣橱最多 2000 件，避免超过 SQLite 绑定变量上限。
function pruneUnreferencedPhotos(userId, state) {
  const keep = new Set();
  for (const item of Array.isArray(state?.items) ? state.items : []) {
    const photo = photoHashFromUrl(item?.photo);
    if (photo) keep.add(photo);
    const thumb = photoHashFromUrl(item?.thumb);
    if (thumb) keep.add(thumb);
  }
  const existing = DB.prepare('SELECT hash FROM item_photos WHERE user_id = ?').all(userId);
  const del = DB.prepare('DELETE FROM item_photos WHERE user_id = ? AND hash = ?');
  for (const row of existing) {
    if (!keep.has(row.hash)) del.run(userId, row.hash);
  }
}

function writeState(userId, state) {
  DB.exec('BEGIN IMMEDIATE');
  try {
    DB.prepare(
      `INSERT INTO states (user_id, data, version, updated_at) VALUES (?,?,1,?)
       ON CONFLICT(user_id) DO UPDATE SET data = excluded.data, version = version + 1, updated_at = excluded.updated_at`,
    ).run(userId, JSON.stringify(state), now());
    pruneUnreferencedPhotos(userId, state);
    DB.exec('COMMIT');
  } catch (err) {
    DB.exec('ROLLBACK');
    throw err;
  }
  return state;
}

// U1：虚拟模特试穿完成后，把成图挂成图鉴封面。
// 优先 job 上记录的 outfitId（必须仍存在）；否则 autoSave + outfitDraft 时按 draft 创建/更新套装。
// draft 的 itemIds 以任务 item_ids 中仍在衣橱里的为准；render* 一律用服务端的值。
// 任何失败都只记日志，不影响已生成的成图和任务 done 结果。
function attachTryonOutfit(userId, job, renderKey, modelId, req) {
  const result = { attachedOutfitId: '' };
  if (!job) return result;
  try {
    const state = readState(userId);
    const nowTs = now();
    let attached = null;
    const outfitId = job.outfit_id || '';
    if (outfitId) {
      const i = state.outfits.findIndex((o) => o.id === outfitId);
      if (i >= 0) {
        attached = {
          ...state.outfits[i],
          renderKey,
          renderModel: modelId,
          renderAt: nowTs,
        };
        state.outfits[i] = attached;
        writeState(userId, state);
        audit(userId, 'ai.tryon_cover', `${outfitId} · ${(attached.itemIds || []).length} 件`, req);
      }
    }
    if (!attached && job.auto_save && job.outfit_draft) {
      let draft = null;
      try {
        draft = sanitizeOutfit(JSON.parse(job.outfit_draft));
      } catch {
        draft = null;
      }
      if (draft) {
        const existingItemIds = new Set(state.items.map((x) => x.id));
        const itemIds = [...new Set(parseAiJobItemIds(job.item_ids))].filter((id) => existingItemIds.has(id));
        const outfit = {
          ...draft,
          itemIds,
          renderKey,
          renderModel: modelId,
          renderAt: nowTs,
        };
        const i = state.outfits.findIndex((o) => o.id === outfit.id);
        if (i >= 0) state.outfits[i] = outfit;
        else state.outfits.unshift(outfit);
        writeState(userId, state);
        audit(userId, 'ai.tryon_autosave', `${outfit.id} · ${outfit.itemIds.length} 件`, req);
        attached = outfit;
      }
    }
    if (attached) {
      DB.prepare('UPDATE ai_jobs SET attached_outfit_id = ?, updated_at = ? WHERE user_id = ? AND id = ?')
        .run(attached.id, now(), userId, job.id);
      result.attachedOutfitId = attached.id;
      result.outfit = attached;
    }
  } catch (err) {
    console.warn('[ai-jobs] attach outfit failed', String(err?.message || err).slice(0, 200));
  }
  return result;
}

// 启动迁移：把旧 state JSON 里的 data:image 原图/缩略图入库并替换为 URL，再给缺失缩略图的单品补图。
// 先插图、再写回 state，整体在同一事务里，进程中途退出会回滚，不会出现「state 还是 data URI」或「图已换 URL 但 BLOB 丢了」。
// 幂等：再次启动时 state 里已没有 data:image、thumb 均已就绪/无可补，不会改动任何账号的 version。
// 缩略图生成失败不中断启动：helper 不可用时记住并跳过本轮的补图，其余迁移照常完成。
async function migrateItemPhotos() {
  const rows = DB.prepare('SELECT user_id, data FROM states').all();
  let migratedPhotos = 0;
  let migratedUsers = 0;
  let droppedPhotos = 0;
  let migratedThumbs = 0;
  let generatedThumbs = 0;
  let reusedSvgThumbs = 0;
  let droppedThumbs = 0;
  let skippedThumbs = 0;
  let thumbPython = '';
  let thumbHelperUnavailable = false;
  const photoOwnerStmt = DB.prepare('SELECT 1 AS ok FROM item_photos WHERE user_id = ? AND hash = ?');
  const photoMimeStmt = DB.prepare('SELECT mime FROM item_photos WHERE user_id = ? AND hash = ?');
  DB.exec('BEGIN IMMEDIATE');
  try {
    for (const row of rows) {
      let state;
      try { state = JSON.parse(row.data); } catch { continue; }
      if (!state || !Array.isArray(state.items)) continue;
      let changed = false;
      for (const item of state.items) {
        if (!item || typeof item !== 'object') continue;

        // 1) 原图 data URI -> URL。
        if (typeof item.photo === 'string' && item.photo.startsWith('data:image/')) {
          const parsed = decodePhotoDataUri(item.photo);
          if (!parsed) {
            // 无法解码的旧照片留着只会让 state 继续膨胀，也无法展示；清空并计数（日志不输出图片内容）。
            item.photo = '';
            droppedPhotos += 1;
            changed = true;
          } else {
            item.photo = insertPhotoBytes(row.user_id, parsed.mime, parsed.data);
            migratedPhotos += 1;
            changed = true;
          }
        }

        // 2) thumb data URI -> URL；已有 URL 但库里没有（或不属于本用户）/格式非法 -> 清空。
        if (typeof item.thumb === 'string' && item.thumb.startsWith('data:image/')) {
          const parsed = decodePhotoDataUri(item.thumb);
          if (!parsed) {
            item.thumb = '';
            droppedThumbs += 1;
            changed = true;
          } else {
            item.thumb = insertPhotoBytes(row.user_id, parsed.mime, parsed.data);
            migratedThumbs += 1;
            changed = true;
          }
        } else if (item.thumb !== undefined && item.thumb !== null && item.thumb !== '' && typeof item.thumb !== 'string') {
          item.thumb = '';
          droppedThumbs += 1;
          changed = true;
        } else if (typeof item.thumb === 'string' && item.thumb) {
          const hash = photoHashFromUrl(item.thumb);
          if (!hash || !photoOwnerStmt.get(row.user_id, hash)) {
            item.thumb = '';
            droppedThumbs += 1;
            changed = true;
          }
        } else if (item.thumb === null) {
          item.thumb = '';
          droppedThumbs += 1;
          changed = true;
        }

        // 3) thumb 仍为空且有 photo URL：SVG 直接复用；位图用 Pillow 生成（失败则本轮跳过）。
        if (!item.thumb && typeof item.photo === 'string' && item.photo) {
          const photoHash = photoHashFromUrl(item.photo);
          const prow = photoHash ? photoMimeStmt.get(row.user_id, photoHash) : null;
          if (prow && prow.mime === 'image/svg+xml') {
            item.thumb = item.photo;
            reusedSvgThumbs += 1;
            changed = true;
          } else if (prow && typeof prow.mime === 'string' && prow.mime.startsWith('image/')) {
            if (thumbHelperUnavailable) {
              skippedThumbs += 1;
            } else {
              const source = storedPhotoDataUri(row.user_id, item.photo);
              if (!source) {
                skippedThumbs += 1;
              } else {
                if (!thumbPython) thumbPython = resolveThumbPython();
                try {
                  const thumbDataUri = await makeThumbDataUri(thumbPython, source);
                  const parsed = decodePhotoDataUri(thumbDataUri);
                  if (!parsed || parsed.mime !== 'image/webp') throw new Error('thumbnail helper returned non-webp');
                  item.thumb = insertPhotoBytes(row.user_id, parsed.mime, parsed.data);
                  generatedThumbs += 1;
                  changed = true;
                } catch {
                  // 不记录 helper 的原始输出，避免任何图片内容进入日志；只记住不可用并跳过本轮剩余补图。
                  thumbHelperUnavailable = true;
                  skippedThumbs += 1;
                }
              }
            }
          }
        }
      }
      if (changed) {
        DB.prepare('UPDATE states SET data = ?, version = version + 1, updated_at = ? WHERE user_id = ?')
          .run(JSON.stringify(state), now(), row.user_id);
        migratedUsers += 1;
      }
    }
    DB.exec('COMMIT');
  } catch (err) {
    DB.exec('ROLLBACK');
    throw err;
  }
  if (migratedPhotos || droppedPhotos || migratedThumbs || generatedThumbs || reusedSvgThumbs || droppedThumbs) {
    console.log(`[media] 启动迁移：${migratedPhotos} 张单品原图已入库并替换为 URL（${migratedUsers} 个账号），清理 ${droppedPhotos} 张无法解码的旧照片；缩略图：回写入库 ${migratedThumbs} 张、SVG 复用 ${reusedSvgThumbs} 张、新生成 ${generatedThumbs} 张、清理 ${droppedThumbs} 张${skippedThumbs ? `、跳过 ${skippedThumbs} 张（helper 不可用）` : ''}。`);
  }
  if (skippedThumbs) {
    console.warn(`[media] 缩略图 helper 不可用，本次启动跳过 ${skippedThumbs} 张补图（下次启动会重试）。`);
  }
  return { migratedPhotos, migratedUsers, droppedPhotos, migratedThumbs, generatedThumbs, reusedSvgThumbs, droppedThumbs, skippedThumbs };
}

function stateRecord(userId) {
  const row = DB.prepare('SELECT data, version FROM states WHERE user_id = ?').get(userId);
  if (!row) return { ...emptyState(), version: 0 };
  try {
    const d = JSON.parse(row.data);
    return {
      items: d.items || [],
      outfits: d.outfits || [],
      meta: d.meta || {},
      version: Number(row.version) || 0,
    };
  } catch {
    return { ...emptyState(), version: Number(row.version) || 0 };
  }
}

function deleteItemFromState(state, itemId) {
  const idx = state.items.findIndex((x) => x.id === itemId);
  if (idx < 0) return null;
  state.items.splice(idx, 1);
  const removedOutfits = [];
  state.outfits = state.outfits.filter((o) => {
    if (!o.itemIds.includes(itemId)) return true;
    o.itemIds = o.itemIds.filter((x) => x !== itemId);
    if (o.itemIds.length >= 2) return true;
    removedOutfits.push(o.id);
    return false;
  });
  if (Array.isArray(state.meta.wearLog)) {
    state.meta.wearLog = state.meta.wearLog
      .map((w) => ({ ...w, itemIds: (w.itemIds || []).filter((x) => x !== itemId) }))
      .filter((w) => !removedOutfits.includes(w.outfitId));
  }
  if (Array.isArray(state.meta.calendarPlan) && removedOutfits.length) {
    state.meta.calendarPlan = state.meta.calendarPlan.filter((p) => !removedOutfits.includes(p.outfitId));
  }
  return { removedOutfits };
}

// P8：批量移除示例衣橱。只删除 isSample:true 的单品；包含示例单品的搭配整条删除
// （即使里面还有实物，因为它已不再完整），再清理指向被删搭配的排期与穿着记录，
// 并把剩余穿着记录里残留的示例单品 id 去掉。返回删除件数与搭配数，调用方只写一次 state。
function removeSampleItemsFromState(state) {
  const sampleItems = state.items.filter((x) => x.isSample);
  if (!sampleItems.length) return { removed: 0, outfitsRemoved: 0 };
  const sampleIds = new Set(sampleItems.map((x) => x.id));
  state.items = state.items.filter((x) => !x.isSample);
  const removedOutfitIds = new Set();
  state.outfits = state.outfits.filter((o) => {
    if (!Array.isArray(o.itemIds) || !o.itemIds.some((id) => sampleIds.has(id))) return true;
    removedOutfitIds.add(o.id);
    return false;
  });
  if (Array.isArray(state.meta.wearLog)) {
    state.meta.wearLog = state.meta.wearLog
      .filter((w) => !removedOutfitIds.has(w.outfitId))
      .map((w) => ({ ...w, itemIds: (w.itemIds || []).filter((id) => !sampleIds.has(id)) }));
  }
  if (Array.isArray(state.meta.calendarPlan) && removedOutfitIds.size) {
    state.meta.calendarPlan = state.meta.calendarPlan.filter((p) => !removedOutfitIds.has(p.outfitId));
  }
  return { removed: sampleItems.length, outfitsRemoved: removedOutfitIds.size };
}

/* ---------- 审计 / 读接口 ---------- */

function auditRow(row) {
  return {
    id: row.id,
    userId: row.user_id,
    email: row.email || '',
    action: row.action,
    detail: row.detail,
    ip: row.ip,
    userAgent: row.user_agent,
    createdAt: row.created_at,
  };
}

function readAudit(userId, limit = 80) {
  return DB.prepare(
    `SELECT a.*, u.email FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      WHERE a.user_id = ? ORDER BY a.id DESC LIMIT ?`,
  ).all(userId, limit).map(auditRow);
}

function readAllAudit(limit = 100) {
  return DB.prepare(
    `SELECT a.*, u.email FROM audit_logs a LEFT JOIN users u ON u.id = a.user_id
      ORDER BY a.id DESC LIMIT ?`,
  ).all(limit).map(auditRow);
}

function adminAiView() {
  return {
    hasKey: Boolean(AI_CONFIG.apiKey),
    keyHint: AI_CONFIG.apiKey ? AI_CONFIG.apiKey.slice(-4) : '',
    baseUrl: AI_CONFIG.baseUrl,
    visionModel: AI_CONFIG.visionModel,
    imageModel: AI_CONFIG.imageModel,
    dailyLimit: AI_CONFIG.dailyLimit,
    // 全站今日已用官方 AI 次数（与 dailyLimit 配套，管理后台显示「已用 X / Y 次」）。
    globalUsed: aiGlobalUsed(),
    // 每个账号的每日上限（普通 / 新注册 24 小时内）；管理员只受上面的全站上限约束。
    userDailyLimit: AI_USER_DAILY_LIMIT,
    newUserDailyLimit: AI_NEW_USER_DAILY_LIMIT,
  };
}

function adminOverview() {
  const users = DB.prepare('SELECT id,email,name,role,disabled,created_at,last_login_at FROM users ORDER BY created_at ASC').all();
  const stateRows = DB.prepare('SELECT user_id, data FROM states').all();
  const stateMap = new Map(stateRows.map((r) => [r.user_id, r]));
  const list = users.map((u) => {
    let st = emptyState();
    try { st = JSON.parse(stateMap.get(u.id)?.data || '{}'); } catch {}
    return {
      ...publicUser(u),
      itemCount: (st.items || []).length,
      outfitCount: (st.outfits || []).length,
    };
  });
  return {
    stats: {
      users: users.length,
      disabledUsers: users.filter((u) => u.disabled).length,
      admins: users.filter((u) => u.role === 'admin').length,
      items: list.reduce((n, u) => n + u.itemCount, 0),
      outfits: list.reduce((n, u) => n + u.outfitCount, 0),
      audits: DB.prepare('SELECT COUNT(*) AS c FROM audit_logs').get().c,
    },
    users: list,
    audits: readAllAudit(100),
    ai: adminAiView(),
  };
}

/* ---------- HTTP ---------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

function commonHeaders(req) {
  const h = {
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'strict-origin-when-cross-origin',
    'Permissions-Policy': 'camera=(self), microphone=(), geolocation=()',
    // 全站只在这里发一次；不要在任何路由/反代再追加，避免重复的 x-robots-tag。
    'X-Robots-Tag': 'noindex, nofollow',
    'Content-Security-Policy':
      "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self' https://api.open-meteo.com https://geocoding-api.open-meteo.com; font-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
  };
  if (isHttps(req)) h['Strict-Transport-Security'] = 'max-age=31536000; includeSubDomains';
  return h;
}

function sendJson(req, res, status, value, headers = {}) {
  const body = Buffer.from(JSON.stringify(value));
  res.writeHead(status, {
    ...commonHeaders(req),
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': body.length,
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

async function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    let failed = false;
    const chunks = [];
    req.on('data', (c) => {
      if (failed) return;
      size += c.length;
      if (size > MAX_BODY) {
        failed = true;
        reject(bad('请求数据太大了', 413));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (failed) return;
      if (!chunks.length) return resolve({});
      try {
        const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not object');
        resolve(value);
      } catch {
        reject(bad('请求格式不对'));
      }
    });
    req.on('error', () => reject(bad('请求中断了')));
  });
}

const rateBuckets = new Map();
function rateLimitInfo(key, limit, windowMs) {
  const t = now();
  let b = rateBuckets.get(key);
  if (!b || t > b.reset) {
    b = { n: 0, reset: t + windowMs };
    rateBuckets.set(key, b);
  }
  b.n += 1;
  if (rateBuckets.size > 5000) {
    for (const [k, v] of rateBuckets) if (v.reset < t) rateBuckets.delete(k);
  }
  return { ok: b.n <= limit, retryAfter: Math.max(1, Math.ceil((b.reset - t) / 1000)) };
}
function rateLimit(key, limit, windowMs) {
  return rateLimitInfo(key, limit, windowMs).ok;
}

// 登录失败限流（内存固定窗口，进程重启清零）。两个维度分开计：
// - 邮箱+IP：同一组合 10 分钟内 10 次失败 → 该组合暂时 429。不按邮箱做全局锁定，
//   否则知道邮箱的人可以故意输错，把受害者从任何 IP 都锁在门外（账号级 DoS）；
//   其他 IP 用正确密码仍可登录。
// - IP：同一 IP 10 分钟内跨邮箱累计 20 次失败 → 该 IP 暂时 429，防止换邮箱撞库。
// 只统计真正 401 的失败；被 429 拒绝的尝试不延长锁定。锁定时返回 Retry-After 秒数。
const LOGIN_FAIL_WINDOW_MS = 10 * 60_000;
const LOGIN_FAIL_EMAIL_IP_LIMIT = 10;
const LOGIN_FAIL_IP_LIMIT = 20;
const LOGIN_THROTTLE_MESSAGE = '登录尝试太频繁了，请稍后再试';
const loginFailureBuckets = new Map();
const loginFailureKey = (kind, value) => kind + ':' + value;
function loginFailureBlock(key, limit) {
  const b = loginFailureBuckets.get(key);
  if (!b || b.n < limit) return 0;
  const t = now();
  if (b.reset <= t) {
    loginFailureBuckets.delete(key);
    return 0;
  }
  return Math.max(1, Math.ceil((b.reset - t) / 1000));
}
function recordLoginFailure(key) {
  const t = now();
  let b = loginFailureBuckets.get(key);
  if (!b || b.reset <= t) {
    b = { n: 0, reset: t + LOGIN_FAIL_WINDOW_MS };
    loginFailureBuckets.set(key, b);
  }
  b.n += 1;
  if (loginFailureBuckets.size > 5000) {
    for (const [k, v] of loginFailureBuckets) if (v.reset <= t) loginFailureBuckets.delete(k);
  }
}

// v0.14：当前密码二次验证（改密 / 生成恢复码 / 删除账号）独立失败桶：同一 user+IP 10 分钟最多 10 次失败。
// 只统计当前密码校验失败；成功立即清桶；429 自带 Retry-After 与剩余秒数；审计只记场景，不记密码。
const REAUTH_FAIL_LIMIT = 10;
const reauthFailureKey = (userId, ip) => loginFailureKey('reauth-user-ip', String(userId) + '\x00' + String(ip));
const reauthThrottleMessage = (seconds) => `当前密码验证失败次数太多，请 ${Math.max(1, Math.ceil(Number(seconds) || 0))} 秒后再试`;
function requireCurrentPassword({ req, body, fresh, scene, field = 'currentPassword', wrongMessage = '当前密码不对' }) {
  const key = reauthFailureKey(fresh.id, clientIp(req));
  const lockSeconds = loginFailureBlock(key, REAUTH_FAIL_LIMIT);
  if (lockSeconds > 0) {
    throw bad(reauthThrottleMessage(lockSeconds), 429, { 'Retry-After': String(lockSeconds) });
  }
  if (!verifyPassword(String(body?.[field] || ''), fresh.password_hash)) {
    recordLoginFailure(key);
    audit(fresh.id, 'auth.reauth_failed', `${scene}：当前密码不对`, req);
    throw bad(wrongMessage, 401);
  }
  loginFailureBuckets.delete(key);
  return true;
}

// S5/U4 恢复码重置失败限流：沿用上面的固定窗口桶结构，但用独立 key 前缀，
// 只按「邮箱+IP」累计（10 分钟 10 次失败）；不按邮箱全局锁定，避免用错误恢复码把受害者锁在门外。
// 只统计真正失败的尝试，成功不延长窗口；被 429 拒绝的尝试不计数。
const RESET_FAIL_EMAIL_IP_LIMIT = 10;
// v0.13：reset 相关 429 的文案带剩余秒数，N 与 Retry-After 响应头一致（前端倒计时用）。
const resetThrottleMessage = (seconds) => `尝试太频繁了，请 ${Math.max(1, Math.ceil(Number(seconds) || 0))} 秒后再试`;
const resetFailureKey = (email, ip) => loginFailureKey('reset-email-ip', email + '\x00' + ip);

// 注册专用：每个 IP 每小时最多 REG_LIMIT_PER_HOUR 次「注册请求」（含失败/重复请求），
// 计数在内存中，进程重启清零。0 = 关闭（本地自动化测试可用）。
const registrationBuckets = new Map();
function registrationAllowed(ip) {
  if (REG_LIMIT_PER_HOUR <= 0) return true;
  const t = now();
  let b = registrationBuckets.get(ip);
  if (!b || t >= b.reset) {
    b = { n: 0, reset: t + REG_WINDOW_MS };
    registrationBuckets.set(ip, b);
  }
  b.n += 1;
  if (registrationBuckets.size > 5000) {
    for (const [k, v] of registrationBuckets) if (v.reset <= t) registrationBuckets.delete(k);
  }
  return b.n <= REG_LIMIT_PER_HOUR;
}

const WRITE_ACTIONS = {
  'item.create': '添加单品',
  'item.update': '修改单品',
  'item.delete': '删除单品',
  'items.sample_add': '加入示例衣橱',
  'items.sample_remove': '移除示例衣橱',
  'outfit.create': '保存搭配',
  'outfit.delete': '删除搭配',
  'outfit.wear': '记录今天穿什么',
  'data.import': '导入备份',
  'data.clear': '清空衣橱',
};
void WRITE_ACTIONS;

/* ---------- API 路由 ---------- */

async function handleApi(req, res, url) {
  const m = req.method;
  const p = url.pathname;
  const ip = clientIp(req);

  if (!rateLimit('api:' + ip, 900, 60_000)) throw bad('请求太频繁了，稍后再试', 429);

  /* ===== 不需要登录的接口 ===== */
  if ((m === 'GET' || m === 'HEAD') && p === '/api/health') {
    return sendJson(req, res, 200, { ok: true, time: now(), build: BUILD });
  }

  if (m === 'POST' && p === '/api/auth/register') {
    // 先计数再读 body：弱密码、重复邮箱、非法 JSON 等失败请求同样占用额度，不能用来绕过限流。
    if (!registrationAllowed(ip)) {
      throw bad(`同一 IP 每小时最多注册 ${REG_LIMIT_PER_HOUR} 次，请稍后再试`, 429);
    }
    if (!rateLimit('auth:' + ip, 30, 10 * 60_000)) throw bad('操作太频繁了，稍后再试', 429);
    const body = await readBody(req);
    const email = cleanEmail(body.email);
    if (isDisposableEmail(email)) throw bad('不支持临时邮箱注册，请使用常用邮箱');
    const password = checkPassword(body.password);
    const name = cleanText(body.name, 30) || email.split('@')[0];
    if (DB.prepare('SELECT id FROM users WHERE email = ?').get(email)) throw bad('这个邮箱已经注册过了，直接登录吧', 409);
    // 管理员只由 YISHEN_ADMIN_EMAIL 显式指定（大小写不敏感）；不再自动授予第一个注册账号。
    const role = ADMIN_EMAIL && email === ADMIN_EMAIL ? 'admin' : 'user';
    const id = randomId('usr');
    const t = now();
    DB.exec('BEGIN IMMEDIATE');
    try {
      DB.prepare('INSERT INTO users (id,email,name,password_hash,role,created_at,password_changed_at) VALUES (?,?,?,?,?,?,?)').run(
        id, email, name, hashPassword(password), role, t, t,
      );
      DB.prepare('INSERT INTO states (user_id,data,version,updated_at) VALUES (?,?,1,?)').run(id, JSON.stringify(emptyState()), t);
      DB.exec('COMMIT');
    } catch (e) {
      DB.exec('ROLLBACK');
      throw e;
    }
    const s = createSession(id, req);
    audit(id, 'auth.register', role === 'admin' ? '管理员 · 邮箱匹配 YISHEN_ADMIN_EMAIL' : '', req);
    audit(id, 'auth.login', '', req);
    const user = DB.prepare('SELECT * FROM users WHERE id = ?').get(id);
    res.setHeader('Set-Cookie', cookieLine(req, s.token, Math.floor(SESSION_TTL / 1000)));
    return sendJson(req, res, 201, { user: publicUser(user), csrfToken: s.csrf });
  }

  if (m === 'POST' && p === '/api/auth/login') {
    // 保留原有按 IP 的 auth 请求令牌桶（30 次/10 分钟，注册与登录共用）：先计数再读 body。
    const authBucket = rateLimitInfo('auth:' + ip, 30, 10 * 60_000);
    if (!authBucket.ok) throw bad(LOGIN_THROTTLE_MESSAGE, 429, { 'Retry-After': String(authBucket.retryAfter) });
    const body = await readBody(req);
    const email = cleanText(body.email, 254).toLowerCase();
    const password = String(body.password || '');
    // 失败锁定在验证密码之前检查；两个维度共用同一文案，避免暴露邮箱是否存在。
    const emailIpKey = loginFailureKey('email-ip', email + '\x00' + ip);
    const ipKey = loginFailureKey('ip', ip);
    const lockSeconds = Math.max(
      loginFailureBlock(emailIpKey, LOGIN_FAIL_EMAIL_IP_LIMIT),
      loginFailureBlock(ipKey, LOGIN_FAIL_IP_LIMIT),
    );
    if (lockSeconds > 0) throw bad(LOGIN_THROTTLE_MESSAGE, 429, { 'Retry-After': String(lockSeconds) });
    const user = DB.prepare('SELECT * FROM users WHERE email = ?').get(email);
    const ok = user ? verifyPassword(password, user.password_hash) : (verifyPassword(password, DUMMY_PASSWORD_HASH), false);
    if (!ok) {
      recordLoginFailure(emailIpKey);
      recordLoginFailure(ipKey);
      audit(user?.id || null, 'auth.login_failed', email, req);
      throw bad('邮箱或密码不对', 401);
    }
    if (user.disabled) throw bad('这个账号已被停用，请联系管理员', 403);
    DB.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(now(), user.id);
    const s = createSession(user.id, req);
    audit(user.id, 'auth.login', '', req);
    res.setHeader('Set-Cookie', cookieLine(req, s.token, Math.floor(SESSION_TTL / 1000)));
    const fresh = DB.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
    return sendJson(req, res, 200, { user: publicUser(fresh), csrfToken: s.csrf });
  }

  // S5/U4 忘记密码：邮箱 + 一次性恢复码重置密码（不需要登录，不自动登录）。
  // 邮箱不存在 / 未生成恢复码 / 恢复码格式或内容不对 / 已过期（用过）统一 400「邮箱或恢复码不对」，
  // 未知邮箱和未生成恢复码的账号也走一次等时 scrypt，避免按耗时枚举账号。
  if (m === 'POST' && p === '/api/auth/reset-password') {
    // 与登录/注册共用按 IP 的 auth 令牌桶（30 次/10 分钟）：先计数再读 body。
    const authBucket = rateLimitInfo('auth:' + ip, 30, 10 * 60_000);
    if (!authBucket.ok) {
      throw bad(resetThrottleMessage(authBucket.retryAfter), 429, { 'Retry-After': String(authBucket.retryAfter) });
    }
    const body = await readBody(req);
    const email = cleanEmail(body.email);
    const emailIpKey = resetFailureKey(email, ip);
    const lockSeconds = loginFailureBlock(emailIpKey, RESET_FAIL_EMAIL_IP_LIMIT);
    if (lockSeconds > 0) {
      throw bad(resetThrottleMessage(lockSeconds), 429, { 'Retry-After': String(lockSeconds) });
    }
    const nextPassword = checkPassword(body.newPassword);
    const code = normalizeRecoveryCode(body.code);
    const formatOk = RECOVERY_CODE_RE.test(code);
    const user = DB.prepare('SELECT id FROM users WHERE email = ?').get(email);
    const rec = user ? DB.prepare('SELECT code_hash FROM recovery_codes WHERE user_id = ?').get(user.id) : null;
    // formatOk 为 false 时直接算失败（不做 scrypt）；格式合法但邮箱/恢复码不存在时对 dummy 哈希做等时校验。
    const ok = formatOk && verifyPassword(code, rec ? rec.code_hash : DUMMY_PASSWORD_HASH) && Boolean(user && rec);
    if (!ok) {
      recordLoginFailure(emailIpKey);
      audit(user?.id || null, 'auth.password_reset_failed', email, req);
      throw bad('邮箱或恢复码不对', 400);
    }
    const t = now();
    DB.exec('BEGIN IMMEDIATE');
    try {
      DB.prepare('UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?').run(hashPassword(nextPassword), t, user.id);
      // 所有设备立即退出；恢复码一次性消耗（成功后再次使用会走上面的统一失败路径）。
      DB.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      DB.prepare('DELETE FROM recovery_codes WHERE user_id = ?').run(user.id);
      DB.exec('COMMIT');
    } catch (e) {
      DB.exec('ROLLBACK');
      throw e;
    }
    // 停用账号允许重置（不自动启用）；登录仍由 disabled 检查拦截。审计绝不写恢复码或密码。
    audit(user.id, 'auth.password_reset', '使用恢复码重置密码，已退出全部会话', req);
    return sendJson(req, res, 200, { ok: true });
  }

  if (m === 'GET' && p === '/api/auth/me') {
    const auth = requireAuth(req);
    const u = DB.prepare('SELECT * FROM users WHERE id = ?').get(auth.user.id);
    return sendJson(req, res, 200, { user: publicUser(u), csrfToken: auth.csrf });
  }

  /* ===== 以下都要登录 ===== */
  const auth = requireAuth(req);
  if (m !== 'GET' && m !== 'HEAD') checkWrite(req, auth);

  // 图鉴里的 AI 真人上身图：只允许本人按缓存 key 读取，图片不进 state JSON。
  const aiRenderMatch = p.match(/^\/api\/ai\/renders\/([a-f0-9]{32,64})$/);
  if (m === 'GET' && aiRenderMatch) {
    const row = DB.prepare('SELECT image, thumb FROM ai_renders WHERE user_id = ? AND cache_key = ?')
      .get(auth.user.id, aiRenderMatch[1]);
    if (!row) throw bad('这张 AI 上身图不存在或已过期', 404);
    const parts = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/.exec(row.image);
    if (!parts) throw bad('这张 AI 上身图格式不对', 500);
    const sendRenderImage = (mime, img) => {
      res.writeHead(200, {
        ...commonHeaders(req),
        'Content-Type': mime,
        'Cache-Control': 'private, max-age=31536000, immutable',
        'Content-Length': String(img.length),
      });
      res.end(img);
    };
    const WEBP_DATA_URI_RE = /^data:image\/webp;base64,([A-Za-z0-9+/=\s]+)$/;
    const wParam = url.searchParams.get('w');
    const wantThumb = wParam !== null && /^\d+$/.test(wParam)
      && Number(wParam) >= 1 && Number(wParam) <= RENDER_THUMB_W_MAX;
    if (wantThumb) {
      // 有缩略图直接返回；旧数据没有 thumb 时按需生成并回写（下一次请求命中）；生成失败回退原图。
      const stored = WEBP_DATA_URI_RE.exec(typeof row.thumb === 'string' ? row.thumb : '');
      if (stored) {
        sendRenderImage('image/webp', Buffer.from(stored[1], 'base64'));
        return;
      }
      const generated = await makeRenderThumb(resolveThumbPython(), row.image);
      const genParts = generated ? WEBP_DATA_URI_RE.exec(generated) : null;
      if (genParts) {
        DB.prepare('UPDATE ai_renders SET thumb = ? WHERE user_id = ? AND cache_key = ?')
          .run(generated, auth.user.id, aiRenderMatch[1]);
        sendRenderImage('image/webp', Buffer.from(genParts[1], 'base64'));
        return;
      }
      // 缩略图生成失败：回退原图，行为与没有 w 时一致。
    }
    sendRenderImage(`image/${parts[1]}`, Buffer.from(parts[2], 'base64'));
    return;
  }

  // 单品原图：仅本人可读；不存在与别人的照片统一 404，避免泄露 hash 是否存在。
  const photoMatch = p.match(/^\/api\/photos\/(.*)$/);
  if (photoMatch && (m === 'GET' || m === 'HEAD')) {
    const hash = photoMatch[1];
    if (!PHOTO_HASH_RE.test(hash)) throw bad('这张照片不存在', 404);
    const row = DB.prepare('SELECT mime, data FROM item_photos WHERE user_id = ? AND hash = ?')
      .get(auth.user.id, hash);
    if (!row) throw bad('这张照片不存在', 404);
    const img = Buffer.from(row.data);
    const etag = `"p-${hash}"`;
    const seen = String(req.headers['if-none-match'] || '')
      .split(',')
      .map((x) => x.trim().replace(/^W\//, ''));
    const cacheControl = 'private, max-age=31536000, immutable';
    if (seen.includes(etag) || seen.includes('*')) {
      res.writeHead(304, {
        ...commonHeaders(req),
        'Cache-Control': cacheControl,
        ETag: etag,
      });
      res.end();
      return;
    }
    res.writeHead(200, {
      ...commonHeaders(req),
      'Content-Type': row.mime,
      'Cache-Control': cacheControl,
      ETag: etag,
      'Content-Length': String(img.length),
    });
    res.end(m === 'HEAD' ? undefined : img);
    return;
  }

  if (m === 'POST' && p === '/api/auth/logout') {
    DB.prepare('DELETE FROM sessions WHERE id = ?').run(auth.sessionId);
    audit(auth.user.id, 'auth.logout', '', req);
    res.setHeader('Set-Cookie', cookieLine(req, '', 0));
    return sendJson(req, res, 200, { ok: true });
  }

  // S5/U4 账号恢复码：只返回是否存在和生成时间，绝不返回明文或哈希。
  if (m === 'GET' && p === '/api/auth/recovery') {
    const rec = DB.prepare('SELECT created_at FROM recovery_codes WHERE user_id = ?').get(auth.user.id);
    return sendJson(req, res, 200, { exists: Boolean(rec), createdAt: rec ? rec.created_at : null });
  }

  // 已登录时生成/重新生成恢复码；明文只在这一个响应里出现，旧码立即失效（覆盖写入）。
  // 走上面的 checkWrite（CSRF / Origin）校验。
  if (m === 'POST' && p === '/api/auth/recovery') {
    const body = await readBody(req);
    const fresh = DB.prepare('SELECT * FROM users WHERE id = ?').get(auth.user.id);
    requireCurrentPassword({ req, body, fresh, scene: 'recovery_create' });
    const code = generateRecoveryCode();
    const t = now();
    DB.prepare(
      `INSERT INTO recovery_codes (user_id, code_hash, created_at) VALUES (?,?,?)
       ON CONFLICT(user_id) DO UPDATE SET code_hash = excluded.code_hash, created_at = excluded.created_at`,
    ).run(auth.user.id, hashPassword(code), t);
    audit(auth.user.id, 'account.recovery_create', '', req);
    return sendJson(req, res, 200, { code: formatRecoveryCode(code), createdAt: t });
  }

  if (m === 'POST' && p === '/api/auth/password') {
    const body = await readBody(req);
    const fresh = DB.prepare('SELECT * FROM users WHERE id = ?').get(auth.user.id);
    requireCurrentPassword({ req, body, fresh, scene: 'password_change' });
    const next = checkPassword(body.newPassword);
    DB.prepare('UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?').run(hashPassword(next), now(), fresh.id);
    const r = DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?').run(fresh.id, auth.sessionId);
    audit(fresh.id, 'auth.password_change', `已退出其他 ${r.changes || 0} 个登录会话`, req);
    return sendJson(req, res, 200, { ok: true, revokedSessions: r.changes || 0 });
  }

  if (m === 'GET' && p === '/api/auth/sessions') {
    const rows = DB.prepare(
      'SELECT id,created_at,last_seen_at,expires_at,ip,user_agent FROM sessions WHERE user_id = ? AND expires_at > ? ORDER BY last_seen_at DESC',
    ).all(auth.user.id, now());
    return sendJson(req, res, 200, {
      sessions: rows.map((r) => ({
        id: r.id,
        current: r.id === auth.sessionId,
        createdAt: r.created_at,
        lastSeenAt: r.last_seen_at,
        expiresAt: r.expires_at,
        ip: r.ip,
        userAgent: r.user_agent,
      })),
    });
  }

  if (m === 'POST' && p === '/api/auth/sessions/revoke-others') {
    const r = DB.prepare('DELETE FROM sessions WHERE user_id = ? AND id <> ?').run(auth.user.id, auth.sessionId);
    audit(auth.user.id, 'auth.logout_others', `退出其他 ${r.changes || 0} 个会话`, req);
    return sendJson(req, res, 200, { ok: true, revokedSessions: r.changes || 0 });
  }

  const sessionMatch = p.match(/^\/api\/auth\/sessions\/([^/]+)$/);
  if (m === 'DELETE' && sessionMatch) {
    const sid = decodeURIComponent(sessionMatch[1]);
    const row = DB.prepare('SELECT id FROM sessions WHERE id = ? AND user_id = ?').get(sid, auth.user.id);
    if (!row) throw bad('找不到这个会话', 404);
    DB.prepare('DELETE FROM sessions WHERE id = ?').run(sid);
    audit(auth.user.id, 'auth.session_revoke', sid === auth.sessionId ? '退出当前会话' : '退出一个登录设备', req);
    if (sid === auth.sessionId) res.setHeader('Set-Cookie', cookieLine(req, '', 0));
    return sendJson(req, res, 200, { ok: true, self: sid === auth.sessionId });
  }

  if (m === 'POST' && p === '/api/auth/delete-account') {
    const body = await readBody(req);
    const fresh = DB.prepare('SELECT * FROM users WHERE id = ?').get(auth.user.id);
    requireCurrentPassword({ req, body, fresh, scene: 'delete_account', field: 'password', wrongMessage: '密码不对' });
    DB.exec('BEGIN IMMEDIATE');
    try {
      DB.prepare('DELETE FROM audit_logs WHERE user_id = ?').run(fresh.id);
      DB.prepare('DELETE FROM users WHERE id = ?').run(fresh.id);
      DB.exec('COMMIT');
    } catch (e) {
      DB.exec('ROLLBACK');
      throw e;
    }
    res.setHeader('Set-Cookie', cookieLine(req, '', 0));
    return sendJson(req, res, 200, { ok: true });
  }

  if (m === 'PATCH' && p === '/api/me') {
    const body = await readBody(req);
    const name = cleanText(body.name, 30);
    if (!name) throw bad('昵称不能为空');
    DB.prepare('UPDATE users SET name = ? WHERE id = ?').run(name, auth.user.id);
    audit(auth.user.id, 'account.profile_update', '', req);
    const u = DB.prepare('SELECT * FROM users WHERE id = ?').get(auth.user.id);
    return sendJson(req, res, 200, { user: publicUser(u) });
  }

  if (m === 'GET' && p === '/api/state') {
    const rec = stateRecord(auth.user.id);
    const etag = `"s-${rec.version}"`;
    const seen = String(req.headers['if-none-match'] || '')
      .split(',')
      .map((x) => x.trim().replace(/^W\//, ''));
    if (seen.includes(etag)) {
      res.writeHead(304, {
        ...commonHeaders(req),
        'Cache-Control': 'no-store',
        ETag: etag,
      });
      res.end();
      return;
    }
    return sendJson(req, res, 200, rec, { ETag: etag });
  }

  if (m === 'GET' && p === '/api/security/audit') {
    return sendJson(req, res, 200, { audits: readAudit(auth.user.id, 80) });
  }

  if (m === 'POST' && p === '/api/items') {
    const body = await readBody(req);
    const item = sanitizeItem(body.item);
    // 先入库/校验归属（photo 与 thumb 一起），再参与重复检测：内容寻址下同一原图得到同一个 URL，x.photo === item.photo 仍成立。
    resolveItemPhotos(auth.user.id, [item]);
    const state = readState(auth.user.id);
    const i = state.items.findIndex((x) => x.id === item.id);
    if (i < 0) {
      // 同一件照片在 12 秒内被重复提交（重复点击/页面重渲染后重点）：只保留第一次那条。
      const recent = state.items.find((x) => x.category === item.category && x.name === item.name
        && x.photo === item.photo && now() - Number(x.createdAt || 0) < 12000);
      if (recent) {
        // 去重丢弃新条目时，刚入库但未被引用的新缩略图一并释放，避免留下孤儿 BLOB。
        pruneUnreferencedPhotos(auth.user.id, state);
        return sendJson(req, res, 200, { item: recent, deduplicated: true });
      }
      if (state.items.length >= MAX_ITEMS) throw bad(`衣橱最多保存 ${MAX_ITEMS} 件单品`);
      item.code = assignItemCode(state.items, item);
      state.items.push(item);
    } else {
      // 更新不改编号：始终保留该单品原来的 code（只有历史遗留的 0/非法编号才补一个）。
      const prev = state.items[i];
      const prevCode = Number(prev.code);
      const keepCode = isItemCode(prevCode) && !itemCodeSet(state.items, prev.id).has(prevCode);
      item.code = keepCode ? prevCode : nextItemCode(state.items, prev.id);
      state.items[i] = { ...prev, ...item, code: item.code, createdAt: prev.createdAt || item.createdAt };
    }
    writeState(auth.user.id, state);
    audit(auth.user.id, i >= 0 ? 'item.update' : 'item.create', item.name || item.id, req);
    return sendJson(req, res, i >= 0 ? 200 : 201, { item });
  }

  if (m === 'POST' && p === '/api/items/sample') {
    const body = await readBody(req);
    if (!Array.isArray(body.items)) throw bad('示例数据不对');
    const state = readState(auth.user.id);
    const incoming = body.items.slice(0, 100).map(sanitizeItem);
    // v0.13：示例按 isSample + code 做 upsert。新版本示例的 id 每次加载都随机生成，但 code 稳定（1..26），
    // 所以重复 POST 不能按 id 追加；旧版条目即使 id 不同，也按 code 只换插画（photo/thumb）。
    // 已匹配的示例保留原 id（搭配/排期/穿着记录仍引用它）与原 code，不触碰 outfit/calendar/worn 数据。
    const byId = new Map(state.items.map((x) => [x.id, x]));
    const sampleByCode = new Map();
    for (const x of state.items) {
      const code = Number(x.code);
      if (x.isSample && isItemCode(code)) sampleByCode.set(code, x);
    }
    const seenNewIds = new Set();
    const addList = [];
    const updateList = [];
    for (const x of incoming) {
      const code = Number(x.code);
      const sameId = byId.get(x.id);
      if (sameId) {
        // 保留现有按 id 去重：同 id 已存在时绝不追加；只有双方都是示例且 code 相同才按 code 刷新。
        if (x.isSample && sameId.isSample && isItemCode(code) && Number(sameId.code) === code) {
          updateList.push({ target: sameId, incoming: x });
        }
        continue;
      }
      if (seenNewIds.has(x.id)) continue;
      if (x.isSample && isItemCode(code)) {
        const existing = sampleByCode.get(code);
        if (existing) {
          updateList.push({ target: existing, incoming: x });
          continue;
        }
      }
      seenNewIds.add(x.id);
      addList.push(x);
    }
    if (state.items.length + addList.length > MAX_ITEMS) throw bad(`衣橱最多保存 ${MAX_ITEMS} 件单品`);
    // 只给真正会加入/更新的示例图入库，重复 id 被跳过时不会留下孤儿 BLOB。
    resolveItemPhotos(auth.user.id, [...addList, ...updateList.map((u) => u.incoming)]);
    const added = [];
    for (const x of addList) {
      x.code = assignItemCode(state.items, x);
      state.items.push(x);
      added.push(x);
    }
    const updated = [];
    for (const { target, incoming: x } of updateList) {
      const idx = state.items.indexOf(target);
      if (idx < 0) continue;
      // 刷新示例只换插画：保留用户可能改过的 id/code/name/category/color/warmth/occasions/note/createdAt 等字段。
      if (x.photo === target.photo && x.thumb === target.thumb) continue;
      const next = { ...target, photo: x.photo, thumb: x.thumb, updatedAt: now() };
      state.items[idx] = next;
      updated.push(next);
    }
    writeState(auth.user.id, state);
    audit(auth.user.id, 'items.sample_add', `加入 ${added.length} 件、更新 ${updated.length} 件示例单品`, req);
    return sendJson(req, res, 200, { state, added: added.length, updated: updated.length });
  }

  // P8：登录后写请求，自动经过上面的登录校验与 checkWrite（CSRF / Origin）。
  if (m === 'POST' && p === '/api/items/remove-samples') {
    const state = readState(auth.user.id);
    const { removed, outfitsRemoved } = removeSampleItemsFromState(state);
    writeState(auth.user.id, state);
    audit(auth.user.id, 'items.sample_remove', `移除 ${removed} 件示例单品 / ${outfitsRemoved} 套搭配`, req);
    return sendJson(req, res, 200, { state, removed, outfitsRemoved });
  }

  const itemMatch = p.match(/^\/api\/items\/([^/]+)$/);
  if (m === 'DELETE' && itemMatch) {
    const id = decodeURIComponent(itemMatch[1]);
    const state = readState(auth.user.id);
    const item = state.items.find((x) => x.id === id);
    if (!item) throw bad('找不到这件单品', 404);
    const r = deleteItemFromState(state, id);
    writeState(auth.user.id, state);
    audit(auth.user.id, 'item.delete', item.name || id, req);
    void r;
    return sendJson(req, res, 200, { state });
  }

  if (m === 'POST' && p === '/api/outfits') {
    const body = await readBody(req);
    const outfit = sanitizeOutfit(body.outfit);
    const state = readState(auth.user.id);
    const i = state.outfits.findIndex((x) => x.id === outfit.id);
    if (i < 0) {
      const sig = [...outfit.itemIds].sort().join('|');
      const recent = state.outfits.find((x) => [...(x.itemIds || [])].sort().join('|') === sig
        && Number(x.temp) === Number(outfit.temp) && (x.scene || '') === (outfit.scene || '')
        && now() - Number(x.createdAt || 0) < 15000);
      if (recent) return sendJson(req, res, 200, { outfit: recent, deduplicated: true });
      state.outfits.unshift(outfit);
    } else state.outfits[i] = outfit;
    writeState(auth.user.id, state);
    audit(auth.user.id, 'outfit.create', `${outfit.temp}℃ · ${outfit.itemIds.length} 件`, req);
    return sendJson(req, res, 201, { outfit });
  }

  const wearMatch = p.match(/^\/api\/outfits\/([^/]+)\/wear$/);
  if (m === 'POST' && wearMatch) {
    const id = decodeURIComponent(wearMatch[1]);
    const body = await readBody(req);
    const date = String(body.date || '');
    if (!isValidDateKey(date)) throw bad('日期格式不对');
    const state = readState(auth.user.id);
    const outfit = state.outfits.find((o) => o.id === id);
    if (!outfit) throw bad('找不到这套搭配', 404);
    outfit.wornDates = [...new Set([...(outfit.wornDates || []), date])];
    const log = Array.isArray(state.meta.wearLog) ? state.meta.wearLog.filter((x) => x.date !== date) : [];
    log.push({ date, outfitId: id, itemIds: [...outfit.itemIds] });
    state.meta.wearLog = log;
    // 真正穿上的这一天，不再保留「计划」标记。
    if (Array.isArray(state.meta.calendarPlan)) state.meta.calendarPlan = state.meta.calendarPlan.filter((x) => x.date !== date);
    writeState(auth.user.id, state);
    audit(auth.user.id, 'outfit.wear', `${date} · ${outfit.itemIds.length} 件`, req);
    return sendJson(req, res, 200, { outfit, meta: state.meta });
  }

  const outfitMatch = p.match(/^\/api\/outfits\/([^/]+)$/);
  if (m === 'DELETE' && outfitMatch) {
    const id = decodeURIComponent(outfitMatch[1]);
    const state = readState(auth.user.id);
    if (!state.outfits.some((o) => o.id === id)) throw bad('找不到这套搭配', 404);
    state.outfits = state.outfits.filter((o) => o.id !== id);
    if (Array.isArray(state.meta.wearLog)) state.meta.wearLog = state.meta.wearLog.filter((x) => x.outfitId !== id);
    if (Array.isArray(state.meta.calendarPlan)) state.meta.calendarPlan = state.meta.calendarPlan.filter((x) => x.outfitId !== id);
    writeState(auth.user.id, state);
    audit(auth.user.id, 'outfit.delete', id, req);
    return sendJson(req, res, 200, { state });
  }

  // 穿搭日历：每天最多排一套图鉴里的搭配；outfitId 为空表示取消这一天的排期。
  // 排期只写 calendarPlan，不动 wornDates / wearLog，所以未来的安排不会被算成「穿过」。
  if (m === 'POST' && p === '/api/calendar') {
    const body = await readBody(req);
    const date = String(body.date || '');
    if (!isValidDateKey(date)) throw bad('日期格式不对');
    const outfitId = cleanText(body.outfitId, 100);
    const state = readState(auth.user.id);
    const plan = (Array.isArray(state.meta.calendarPlan) ? state.meta.calendarPlan : []).filter((x) => x.date !== date);
    if (outfitId) {
      if (!state.outfits.some((o) => o.id === outfitId)) throw bad('找不到这套搭配', 404);
      plan.push({ date, outfitId });
    }
    state.meta.calendarPlan = plan.sort((a, b) => a.date.localeCompare(b.date));
    writeState(auth.user.id, state);
    audit(auth.user.id, outfitId ? 'calendar.plan' : 'calendar.clear', date, req);
    return sendJson(req, res, 200, { meta: state.meta });
  }

  if (m === 'PATCH' && p === '/api/meta') {
    const body = await readBody(req);
    const key = String(body.key || '');
    if (!META_KEYS.has(key)) throw bad('不支持这个设置项');
    const state = readState(auth.user.id);
    if (key === 'weather') state.meta.weather = sanitizeWeather(body.value);
    else if (key === 'lastTemp') state.meta.lastTemp = Number(body.value);
    else if (key === 'lastScene') state.meta.lastScene = SCENE_SET.has(body.value) || body.value === '' ? body.value : '';
    else if (key === 'tipOffset') state.meta.tipOffset = Number(body.value) || 0;
    else if (key === 'bodyProfile') state.meta.bodyProfile = sanitizeBodyProfile(body.value, { strict: true });
    writeState(auth.user.id, state);
    if (key === 'bodyProfile') {
      audit(auth.user.id, Object.keys(state.meta.bodyProfile).length ? 'account.body_profile_update' : 'account.body_profile_clear', '', req);
      return sendJson(req, res, 200, { ok: true, bodyProfile: state.meta.bodyProfile });
    }
    return sendJson(req, res, 200, { ok: true });
  }

  if (m === 'POST' && p === '/api/import') {
    const body = await readBody(req);
    const state = sanitizeState(body);
    resolveItemPhotos(auth.user.id, state.items);
    // 导入到别的账号时，旧账号的 renderKey 不再可用；清掉引用，避免图鉴里出现坏图。
    for (const o of state.outfits) {
      if (o.renderKey && !DB.prepare('SELECT 1 AS ok FROM ai_renders WHERE user_id = ? AND cache_key = ?').get(auth.user.id, o.renderKey)) {
        o.renderKey = '';
        o.renderModel = '';
        o.renderAt = 0;
      }
    }
    const outfitIds = new Set(state.outfits.map((o) => o.id));
    if (Array.isArray(state.meta.calendarPlan)) {
      state.meta.calendarPlan = state.meta.calendarPlan.filter((p) => outfitIds.has(p.outfitId));
    }
    writeState(auth.user.id, state);
    audit(auth.user.id, 'data.import', `${state.items.length} 件单品 / ${state.outfits.length} 套图鉴`, req);
    return sendJson(req, res, 200, { state });
  }

  if (m === 'POST' && p === '/api/data/clear') {
    // 先递增代际并清掉该用户的内存 AI 任务：清空后不能凭 jobId 再读回 15 分钟内的临时成图，
    // 在途任务完成时也会因代际不一致而不再回写。
    bumpAiClearEpoch(auth.user.id);
    clearAiJobsForUser(auth.user.id);
    const state = emptyState();
    writeState(auth.user.id, state);
    DB.prepare('DELETE FROM ai_renders WHERE user_id = ?').run(auth.user.id);
    DB.prepare('DELETE FROM ai_jobs WHERE user_id = ?').run(auth.user.id);
    audit(auth.user.id, 'data.clear', '清空衣橱、图鉴、穿着记录和 AI 试穿历史', req);
    return sendJson(req, res, 200, { state });
  }

  /* ===== 官方 AI 模型（所有用户共用；每日额度） ===== */
  if (m === 'GET' && p === '/api/ai/status') {
    return sendJson(req, res, 200, aiStatus(auth.user.id));
  }

  // U1：虚拟模特试穿历史（最近 12 条）。成图可用的 done 才返回；running/error 也返回，失败可见。
  // 只返回本账号；不返回 image / data URI，成图由 /api/ai/renders/<renderKey> 取。
  if (m === 'GET' && p === '/api/ai/jobs') {
    const rows = DB.prepare(
      `SELECT j.* FROM ai_jobs j
         LEFT JOIN ai_renders r ON r.user_id = j.user_id AND r.cache_key = j.render_key
        WHERE j.user_id = ? AND j.kind = 'tryon'
          AND (j.status <> 'done' OR (j.render_key <> '' AND r.cache_key IS NOT NULL))
        ORDER BY j.created_at DESC, j.id DESC
        LIMIT 12`,
    ).all(auth.user.id);
    return sendJson(req, res, 200, { jobs: rows.map(publicAiJob) });
  }

  const aiJobMatch = p.match(/^\/api\/ai\/jobs\/([A-Za-z0-9_-]{16,80})$/);
  if (m === 'GET' && aiJobMatch) {
    const j = getAiJob(auth.user.id, aiJobMatch[1]);
    if (j) return sendJson(req, res, 200, j);
    // 内存已过期/服务重启后，从 ai_jobs 里恢复（done 只给短地址，不再回 big image）。
    const row = aiJobRow(auth.user.id, aiJobMatch[1]);
    if (!row) throw bad('这个 AI 结果已经过期或不存在，请重新试一次', 404);
    const view = publicAiJob(row);
    if (row.status === 'done') {
      let outfit = null;
      if (row.attached_outfit_id) {
        outfit = readState(auth.user.id).outfits.find((o) => o.id === row.attached_outfit_id) || null;
      }
      return sendJson(req, res, 200, {
        ...view,
        status: 'done',
        image: '',
        attachedOutfitId: row.attached_outfit_id || '',
        outfitId: row.outfit_id || '',
        remaining: aiStatus(auth.user.id).remaining,
        ...(outfit ? { outfit } : {}),
      });
    }
    if (row.status === 'error') {
      // 兼容旧轮询（读 message）和任务历史（读 error）。
      return sendJson(req, res, 200, {
        ...view,
        status: 'error',
        error: row.error || '',
        message: row.error || '',
        statusCode: Number(row.status_code) || 0,
      });
    }
    return sendJson(req, res, 200, { ...view, status: row.status || 'running' });
  }

  if (m === 'GET' && p === '/api/ai/config') {
    const row = ownAiRow(auth.user.id);
    return sendJson(req, res, 200, row ? {
      configured: true,
      baseUrl: row.base_url,
      visionModel: row.vision_model,
      imageModel: row.image_model,
      keyHint: row.api_key.slice(-4),
      updatedAt: row.updated_at,
    } : { configured: false });
  }

  if (m === 'PUT' && p === '/api/ai/config') {
    const body = await readBody(req);
    const old = ownAiRow(auth.user.id);
    const baseUrl = validatedAiBaseUrl(body.baseUrl ?? old?.base_url ?? '');
    const apiKey = cleanText(body.apiKey ?? old?.api_key ?? '', 500);
    const visionModel = cleanText(body.visionModel ?? old?.vision_model ?? 'qwen3-vl-plus', 80) || 'qwen3-vl-plus';
    const imageModel = cleanText(body.imageModel ?? old?.image_model ?? 'qwen-image-2.1-pro', 80) || 'qwen-image-2.1-pro';
    if (!apiKey) throw bad('请填 API Key');
    DB.prepare(`INSERT INTO ai_user_models (user_id,base_url,api_key,vision_model,image_model,updated_at)
      VALUES (?,?,?,?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET base_url=excluded.base_url, api_key=excluded.api_key,
        vision_model=excluded.vision_model, image_model=excluded.image_model, updated_at=excluded.updated_at`)
      .run(auth.user.id, baseUrl, apiKey, visionModel, imageModel, now());
    audit(auth.user.id, 'ai.config_update', visionModel + ' / ' + imageModel, req);
    return sendJson(req, res, 200, { ok: true, configured: true, keyHint: apiKey.slice(-4), baseUrl, visionModel, imageModel });
  }

  if (m === 'DELETE' && p === '/api/ai/config') {
    DB.prepare('DELETE FROM ai_user_models WHERE user_id = ?').run(auth.user.id);
    audit(auth.user.id, 'ai.config_remove', '', req);
    return sendJson(req, res, 200, { ok: true });
  }

  if (m === 'POST' && p === '/api/ai/recognize') {
    const aiCfg = aiConfigFor(auth.user.id);
    const body = await readBody(req);
    const image = typeof body.image === 'string' ? body.image : '';
    if (!/^data:image\/(jpeg|jpg|png|webp);base64,/.test(image)) throw bad('先上传一张衣服照片');
    if (image.length > 4_000_000) throw bad('这张照片太大了', 413);
    const prompt = '你是一个服装识别助手。识别图中最主要的那一件衣物。只输出 JSON，不要 markdown 代码块，不要解释。格式：{"name":"简短中文名称（最多24字）","category":"top|bottom|dress|outer|shoes|accessory 之一","color":"米色|白色|黑色|灰色|棕色|蓝色|绿色|红色|粉色|黄色|紫色|花色|其他 之一","warmth":1到5的整数（1最薄，5最厚）,"occasions":["日常","通勤","约会","运动","面试"]中的若干项}';
    let reservation = null;
    if (!aiCfg.own) reservation = aiReserve(auth.user.id, 'recognize');
    try {
      const data = await aiCall(aiCfg, '/compatible-mode/v1/chat/completions', {
        model: aiCfg.visionModel,
        messages: [{
          role: 'user',
          content: [
            { type: 'image_url', image_url: { url: image } },
            { type: 'text', text: prompt },
          ],
        }],
        temperature: 0.1,
      });
      let txt = data?.choices?.[0]?.message?.content;
      if (Array.isArray(txt)) txt = txt.map((x) => x.text || '').join('');
      const out = aiAnalysis(parseAiJson(txt));
      if (!out) throw bad('AI 没认出这件衣服，换一张清晰一点的照片试试', 422);
      audit(auth.user.id, 'ai.recognize', `${out.name} · ${out.category} · ${out.color}`, req);
      reservation = null; // AI 成功返回：保留预占的额度
      return sendJson(req, res, 200, { ...out, remaining: aiStatus(auth.user.id).remaining });
    } catch (err) {
      aiRefund(auth.user.id, reservation);
      throw err;
    }
  }

  if (m === 'POST' && p === '/api/ai/cutout') {
    const aiCfg = aiConfigFor(auth.user.id);
    const aiEpoch = aiClearEpoch(auth.user.id);
    const body = await readBody(req);
    // 读请求体期间用户清空了数据：本次操作取消，避免把旧任务重新写回内存。
    if (aiEpoch !== aiClearEpoch(auth.user.id)) throw bad('数据已清空，请重新操作', 409);
    const jobId = aiJobIdFromBody(body);
    if (jobId) { req.aiJob = { userId: auth.user.id, id: jobId, epoch: aiEpoch }; putAiJob(auth.user.id, jobId, { status: 'running' }); }
    const image = typeof body.image === 'string' ? body.image : '';
    if (!/^data:image\/(jpeg|jpg|png|webp);base64,/.test(image)) throw bad('先上传一张衣服照片');
    if (image.length > 4_000_000) throw bad('这张照片太大了', 413);
    const itemName = cleanText(body.name, 24);
    const what = itemName || '这件衣物';
    const prompt = `这是一张「${what}」的穿着照或平铺照。请只保留最外层这件「${what}」，做成一件平铺的商品图。完全移除模特、头、双手、手臂、裤子、鞋、包和所有背景。只显示这件衣物本身，不要人体，透明背景 PNG，边缘干净。不要文字，不要阴影。`;
    let reservation = null;
    if (!aiCfg.own) reservation = aiReserve(auth.user.id, 'cutout');
    try {
      const data = await aiImageCall(aiCfg, { prompt, images: [image] });
      const b64 = data?.data?.[0]?.b64_json;
      if (!b64) throw bad('AI 抠图没有返回图片，再试一次', 502);
      let outImage = `data:image/png;base64,${b64}`;
      try {
        const matted = await localMatte(outImage);
        if (matted) outImage = matted;
      } catch (err) {
        console.warn('[rembg]', String(err.message || err).slice(0, 200));
      }
      audit(auth.user.id, 'ai.cutout', '官方模型抠图', req);
      const payload = { image: outImage, remaining: aiStatus(auth.user.id).remaining };
      // 清空发生在 AI 调用期间：结果仍可返回，但不再写回内存任务。
      if (req.aiJob && aiJobStillCurrent(req.aiJob)) putAiJob(req.aiJob.userId, req.aiJob.id, { status: 'done', ...payload });
      reservation = null; // AI 成功返回：保留预占的额度
      return sendJson(req, res, 200, payload);
    } catch (err) {
      aiRefund(auth.user.id, reservation);
      throw err;
    }
  }

  if (m === 'POST' && p === '/api/ai/tryon') {
    const aiCfg = aiConfigFor(auth.user.id);
    const aiEpoch = aiClearEpoch(auth.user.id);
    const body = await readBody(req);
    // 读请求体期间用户清空了数据：本次试穿直接取消，不建任务、不调模型。
    if (aiEpoch !== aiClearEpoch(auth.user.id)) throw bad('数据已清空，请重新试穿', 409);
    // 新客户端只用短地址取虚拟模特的成图；默认仍返回 image，兼容旧客户端和现有接口测试。
    const omitImage = body.omitImage === true;
    const jobId = aiJobIdFromBody(body);
    if (jobId) { req.aiJob = { userId: auth.user.id, id: jobId, epoch: aiEpoch }; putAiJob(auth.user.id, jobId, { status: 'running' }); }
    const modelId = cleanText(body.modelId, 40);
    const virtualModel = modelId ? VIRTUAL_MODELS.find((m) => m.id === modelId) : null;
    if (modelId && !virtualModel) throw bad('没有这个虚拟模特，换一个试试');
    const person = typeof body.person === 'string' ? body.person : '';
    const ids = Array.isArray(body.itemIds) ? body.itemIds.map((x) => cleanText(x, 100)).filter(Boolean).slice(0, 8) : [];
    // U1：只有带 jobId 的虚拟模特试穿才写入 ai_jobs（用户照片试穿仍只走内存 AI_JOBS，不落库）。
    // outfitId / autoSave / outfitDraft 只在会持久化时解析；旧客户端不传时行为不变。
    if (jobId && virtualModel) {
      let outfitDraft = '';
      if (body.autoSave === true && body.outfitDraft && typeof body.outfitDraft === 'object' && !Array.isArray(body.outfitDraft)) {
        try {
          const draft = sanitizeOutfit(body.outfitDraft);
          // 封面字段只能由服务端在成图后写入：丢弃客户端 draft 里的 renderKey/renderModel/renderAt。
          draft.renderKey = '';
          draft.renderModel = '';
          draft.renderAt = 0;
          outfitDraft = JSON.stringify(draft);
        } catch (err) {
          // 无效 draft 视为不可用：不影响 AI 成图，只是不自动保存图鉴。
          console.warn('[ai-jobs] invalid outfitDraft ignored', String(err?.message || err).slice(0, 120));
        }
      }
      insertAiJob(auth.user.id, jobId, {
        itemIds: ids,
        modelId: virtualModel.id,
        outfitId: cleanText(body.outfitId, 100),
        autoSave: body.autoSave === true,
        outfitDraft,
      });
    }
    if (!virtualModel && !/^data:image\/(jpeg|jpg|png|webp);base64,/.test(person)) throw bad('先上传一张你的全身照');
    if (!virtualModel && person.length > 4_000_000) throw bad('人像照片太大了', 413);
    if (!ids.length) throw bad('先选一套要试穿的衣服');
    const st = readState(auth.user.id);
    let photos = Array.isArray(body.garments)
      ? body.garments
          .filter((p) => typeof p === 'string' && /^data:image\/(jpeg|jpg|png|webp);base64,/.test(p) && p.length <= 4_000_000)
          .slice(0, 8)
      : [];
    if (!photos.length) {
      photos = ids
        .map((id) => storedPhotoDataUri(auth.user.id, st.items.find((x) => x.id === id)?.photo || ''))
        .filter((p) => /^data:image\/(jpeg|jpg|png|webp);base64,/.test(p))
        .slice(0, 8);
    }
    if (!photos.length) throw bad('这套里没有可用于试穿的实物照片');
    if (photos.reduce((n, p) => n + p.length, 0) > 24_000_000) throw bad('试穿图片总大小太大了', 413);

    // 虚拟模特：服务端自己加载固定人像，按套装内容缓存；命中缓存不调用模型、不扣额度。
    // 用户自己的照片：仍按原链路直接生成，不落盘（隐私考虑）。
    let renderKey = '';
    if (virtualModel) {
      renderKey = tryonRenderKey(virtualModel.id, ids, st);
      const cached = DB.prepare('SELECT image FROM ai_renders WHERE user_id = ? AND cache_key = ?')
        .get(auth.user.id, renderKey);
      if (cached && body.force !== true) {
        // 命中缓存不调模型、不扣额度；刷新 created_at 让常用旧图排到前面，避免被 40 条上限裁掉。
        DB.prepare('UPDATE ai_renders SET created_at = ? WHERE user_id = ? AND cache_key = ?')
          .run(now(), auth.user.id, renderKey);
        // 缓存命中也是任务完成：同样按任务记录挂图鉴封面。
        const jobRow = jobId ? aiJobRow(auth.user.id, jobId) : null;
        const attach = jobRow ? attachTryonOutfit(auth.user.id, jobRow, renderKey, virtualModel.id, req) : null;
        const payload = { image: omitImage ? '' : cached.image, remaining: aiStatus(auth.user.id).remaining, renderKey, modelId: virtualModel.id, cached: true, ...(attach || {}) };
        if (req.aiJob) putAiJob(req.aiJob.userId, req.aiJob.id, { status: 'done', ...payload });
        return sendJson(req, res, 200, payload);
      }
    }

    let reservation = null;
    if (!aiCfg.own) reservation = aiReserve(auth.user.id, 'tryon');
    try {
      const itemList = ids
        .map((id) => {
          const it = st.items.find((x) => x.id === id);
          return it ? `${it.name}（${CAT_LABEL[it.category] || it.category || '单品'}）` : '';
        })
        .filter(Boolean)
        .join('、');
      const prompt = virtualModel
        ? `第一张图片是虚拟模特的全身照。请保持人物的脸、发型、体型、姿势和背景不变，让同一个人自然穿上后面图片里的服饰。本次必须出现的服饰清单：${itemList || '见后面的服饰图片'}。请逐件核对清单：每一件都必须出现在画面中，颜色、款式、材质与参考图一致，尤其不要漏掉鞋子和配饰；如果清单里有包，请让模特手提或斜挎。请用这些服饰替换人物原本的基础衣物，清单里没有的衣物不要添加。只改变身上的衣物，不要改变人物长相、姿势和背景，不要增加物品，不要文字。生成一张自然真实的全身穿搭照片。`
        : `第一张图片是人物全身照。请保持人物的脸、发型、体型、姿势和背景不变，让同一个人自然穿上后面图片里的衣服。本次必须出现的服饰清单：${itemList || '见后面的服饰图片'}。请逐件核对清单：每一件都必须出现在画面中，颜色、款式、材质与参考图一致，尤其不要漏掉鞋子和配饰；如果清单里有包，请让模特手提或斜挎。只改变身上的衣物，不要改变人物长相和姿势，不要增加物品，不要文字。生成一张自然的全身试穿照片。`;
      const data = await aiImageCall(aiCfg, {
        prompt,
        images: [virtualModel ? virtualModelPicture(virtualModel) : person, ...photos],
        size: '1024x1536',
      });
      const b64 = data?.data?.[0]?.b64_json;
      if (!b64) throw bad('AI 试穿没有返回图片，再试一次', 502);
      const image = `data:image/png;base64,${b64}`;
      // 清空代际校验：AI 调用期间用户清空了数据，就丢弃这次成图，不回写缓存 / 封面 / 任务；
      // 下面的 catch 会退回本次预占的额度。
      if (aiEpoch !== aiClearEpoch(auth.user.id)) throw bad('数据已清空，本次试穿结果已丢弃，请重新试穿', 409);
      if (virtualModel) {
        // 入库时尽量预生成 360px WebP 缩略图；失败/helper 不可用不阻断成图入库（thumb 留空，读取时再懒生成）。
        const thumb = await makeRenderThumb(resolveThumbPython(), image);
        // 生成缩略图期间也可能发生清空，入库前再校验一次。
        if (aiEpoch !== aiClearEpoch(auth.user.id)) throw bad('数据已清空，本次试穿结果已丢弃，请重新试穿', 409);
        DB.prepare(
          `INSERT INTO ai_renders (user_id, cache_key, image, thumb, model_id, item_ids, created_at)
           VALUES (?,?,?,?,?,?,?)
           ON CONFLICT(user_id, cache_key) DO UPDATE SET image = excluded.image, thumb = excluded.thumb,
             model_id = excluded.model_id, item_ids = excluded.item_ids, created_at = excluded.created_at`,
        ).run(auth.user.id, renderKey, image, thumb, virtualModel.id, JSON.stringify(ids), now());
        pruneAiRenders(auth.user.id);
      }
      audit(auth.user.id, 'ai.tryon', `${ids.length} 件${virtualModel ? ` · 虚拟模特 ${virtualModel.name}` : ''}`, req);
      const jobRow = jobId ? aiJobRow(auth.user.id, jobId) : null;
      const attach = jobRow ? attachTryonOutfit(auth.user.id, jobRow, renderKey, virtualModel.id, req) : null;
      const payload = { image: omitImage && virtualModel ? '' : image, remaining: aiStatus(auth.user.id).remaining, renderKey, modelId: virtualModel ? virtualModel.id : '', ...(attach || {}) };
      if (req.aiJob) putAiJob(req.aiJob.userId, req.aiJob.id, { status: 'done', ...payload });
      reservation = null; // AI 成功返回：保留预占的额度
      return sendJson(req, res, 200, payload);
    } catch (err) {
      aiRefund(auth.user.id, reservation);
      throw err;
    }
  }

  /* ===== 管理员后台 ===== */
  if (m === 'GET' && p === '/api/admin/overview') {
    requireAdmin(req);
    return sendJson(req, res, 200, adminOverview());
  }

  if (m === 'POST' && p === '/api/admin/ai') {
    const superAuth = requireAdmin(req);
    if (!superAuth.user.isSuper) throw bad('只有超级管理员可以修改官方模型', 403);
    const body = await readBody(req);
    const baseUrl = validatedAiBaseUrl(body.baseUrl ?? AI_CONFIG.baseUrl, { official: true });
    const apiKey = cleanText(body.apiKey ?? AI_CONFIG.apiKey, 500);
    const visionModel = cleanText(body.visionModel ?? AI_CONFIG.visionModel, 80) || AI_CONFIG.visionModel;
    const imageModel = cleanText(body.imageModel ?? AI_CONFIG.imageModel, 80) || AI_CONFIG.imageModel;
    const dailyLimit = Math.max(1, Math.min(500, Math.floor(Number(body.dailyLimit ?? AI_CONFIG.dailyLimit) || AI_CONFIG.dailyLimit)));
    if (!apiKey) throw bad('请填 API Key');
    AI_CONFIG.baseUrl = baseUrl; AI_CONFIG.apiKey = apiKey; AI_CONFIG.visionModel = visionModel; AI_CONFIG.imageModel = imageModel; AI_CONFIG.dailyLimit = dailyLimit;
    DB.prepare(`INSERT INTO app_settings (key,value) VALUES ('official_ai',?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value`).run(JSON.stringify({
        baseUrl, apiKey, visionModel, imageModel, dailyLimit,
      }));
    audit(superAuth.user.id, 'admin.ai_update', visionModel + ' / ' + imageModel + ' / 每日 ' + dailyLimit + ' 次', req);
    return sendJson(req, res, 200, { ok: true, ai: adminAiView() });
  }

  const disableMatch = p.match(/^\/api\/admin\/users\/([^/]+)\/disable$/);
  if (m === 'POST' && disableMatch) {
    requireAdmin(req);
    const id = decodeURIComponent(disableMatch[1]);
    const body = await readBody(req);
    if (id === auth.user.id) throw bad('不能停用自己的账号');
    const target = DB.prepare('SELECT id,email,name,role,is_super,disabled FROM users WHERE id = ?').get(id);
    if (!target) throw bad('找不到这个用户', 404);
    // 权限边界：超级管理员账号任何管理员都不能停用/恢复；管理员账号只有超级管理员能停用/恢复。
    if (target.is_super) throw bad('不能停用或恢复超级管理员账号', 403);
    if (target.role === 'admin' && !auth.user.isSuper) throw bad('只有超级管理员可以停用或恢复管理员账号', 403);
    const disabled = Boolean(body.disabled);
    DB.prepare('UPDATE users SET disabled = ? WHERE id = ?').run(disabled ? 1 : 0, id);
    if (disabled) DB.prepare('DELETE FROM sessions WHERE user_id = ?').run(id);
    audit(auth.user.id, disabled ? 'admin.user_disable' : 'admin.user_enable', target.email, req);
    return sendJson(req, res, 200, { ok: true });
  }

  throw bad('接口不存在', 404);
}

/* ---------- 静态文件 ---------- */

// 只暴露明确的静态文件和目录；server.mjs / package.json / README / .git / data 等永不进入白名单。
const STATIC_EXACT = new Set(['/index.html', '/app.js', '/styles.css', '/manifest.webmanifest', '/sw.js', '/.nojekyll']);
const STATIC_DIRS = ['/js/', '/assets/', '/icons/', '/screenshots/'];
function isAllowedStatic(rel) {
  if (STATIC_EXACT.has(rel)) return true;
  return STATIC_DIRS.some((dir) => rel.startsWith(dir));
}

// 静态路径解码与规范化：多层解码后仍拒绝 NUL、反斜杠、`.`/`..` 段和未规范化的重复斜杠。
// 先做完这些检查，再进入白名单与 realpath 校验，避免 /js/..%2fserver.mjs 这类白名单绕过。
function decodeStaticPath(rawPathname) {
  let cur = String(rawPathname || '');
  if (!cur.startsWith('/')) return { error: 400 };
  for (let i = 0; i < 8; i += 1) {
    if (cur.includes('\u0000') || cur.includes('\\')) return { error: 400 };
    let decoded;
    try { decoded = decodeURIComponent(cur); } catch { return { error: 400 }; }
    if (decoded.includes('\u0000') || decoded.includes('\\')) return { error: 400 };
    const segments = decoded.split('/');
    if (segments.some((seg) => seg === '..' || seg === '.')) return { error: 400 };
    if (decoded === cur) break;
    cur = decoded;
    if (i === 7) return { error: 400 }; // 异常多层编码，直接拒绝
  }
  if (!cur.startsWith('/')) return { error: 400 };
  if (path.posix.normalize(cur) !== cur) return { error: 400 };
  if (cur.endsWith('/')) cur += 'index.html';
  if (!isAllowedStatic(cur)) return { error: 404 };
  return { rel: cur };
}

// 返回 null 表示通过；否则返回应回复的 HTTP 状态码。realpath 必须仍在 ROOT 内，
// 且仍位于该文件所属的静态白名单根目录下（防止 js/ 里的符号链接指向 data/ 或 server.mjs）。
async function resolveStaticFile(rel) {
  const base = path.resolve(ROOT);
  const candidate = path.resolve(base, `.${rel}`);
  if (candidate !== base && !candidate.startsWith(base + path.sep)) return 403;
  let real;
  try { real = await fs.promises.realpath(candidate); } catch { return 404; }
  if (!real.startsWith(base + path.sep)) return 403;
  const top = rel.split('/')[1] || '';
  const allowedRoot = STATIC_DIRS.includes(`/${top}/`) ? path.join(base, top) : '';
  if (allowedRoot) {
    if (real !== allowedRoot && !real.startsWith(allowedRoot + path.sep)) return 403;
  } else if (real !== candidate) {
    return 403;
  }
  try {
    const st = await fs.promises.stat(real);
    if (!st.isFile()) return 404;
  } catch {
    return 404;
  }
  return { file: real };
}

// 构建号只在服务端注入，避免页面 meta、SW 缓存名、/api/health 三处各写一份。
function injectBuildMeta(rel, data) {
  if (rel === '/index.html') {
    const html = data.toString('utf8')
      .replaceAll('__YISHEN_VERSION__', VERSION)
      .replaceAll('__YISHEN_BUILD__', BUILD);
    return Buffer.from(html);
  }
  if (rel === '/sw.js') {
    return Buffer.from(data.toString('utf8').replaceAll('__YISHEN_BUILD__', BUILD));
  }
  return data;
}

function sendStaticError(req, res, status) {
  const text = status === 404 ? '404 not found' : status === 405 ? 'method not allowed' : 'bad path';
  res.writeHead(status, { ...commonHeaders(req), 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(text);
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    sendStaticError(req, res, 405);
    return;
  }
  const decoded = decodeStaticPath(url.pathname);
  if (decoded.error) {
    sendStaticError(req, res, decoded.error);
    return;
  }
  const rel = decoded.rel;
  const resolved = await resolveStaticFile(rel);
  if (resolved.status) {
    sendStaticError(req, res, resolved.status);
    return;
  }
  let data;
  try { data = await fs.promises.readFile(resolved.file); } catch { sendStaticError(req, res, 404); return; }
  const body = injectBuildMeta(rel, data);
  res.writeHead(200, {
    ...commonHeaders(req),
    'Content-Type': MIME[path.extname(resolved.file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'Content-Length': body.length,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

const server = http.createServer(async (req, res) => {
  const started = now();
  let url;
  try {
    url = new URL(req.url, 'http://localhost');
  } catch {
    res.writeHead(400);
    res.end('bad request');
    return;
  }
  try {
    if (req.method === 'GET' || req.method === 'HEAD') {
      if (url.pathname === '/reset' || url.pathname === '/reset/') {
        // 旧版 PWA 的 Service Worker 会把旧 app.js 缓存在客户端；服务器已更新后，
        // 打开 /reset 可让客户端清掉旧缓存再回到应用，不需要用户重新登录。
        const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>更新一身</title><style>html,body{margin:0;background:#f4eee2;color:#2b2620;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}main{max-width:480px;margin:0 auto;padding:18vh 28px;text-align:center}h1{font-family:"Songti SC","STSong",serif;font-size:32px;margin:0 0 12px}p{font-size:14px;line-height:1.8;color:#5e5345}a{color:#963f22}</style></head><body><main><h1>正在更新新版一身…</h1><p id="resetStatus">清理旧缓存后会自动打开最新版。</p><p><a href="/">如果几秒后没有自动打开，点这里</a></p></main><script src="/js/reset-cache.js"></script></body></html>`;
        const body = Buffer.from(html);
        res.writeHead(200, {
          ...commonHeaders(req),
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'Content-Length': body.length,
        });
        res.end(req.method === 'HEAD' ? undefined : body);
        return;
      }
    }
    if (url.pathname.startsWith('/api/')) {
      await handleApi(req, res, url);
    } else {
      await serveStatic(req, res, url);
    }
  } catch (err) {
    if (res.headersSent) {
      try { res.end(); } catch {}
      return;
    }
    const status = err instanceof HttpError ? err.status : 500;
    if (status >= 500) console.error('[api]', req.method, url.pathname, err);
    const message = err instanceof HttpError ? err.message : '服务器出了点问题，稍后再试';
    // 限流等错误可以自带响应头（例如 Retry-After）；在 sendJson 写入状态行之前设置。
    if (err instanceof HttpError) {
      for (const [name, value] of Object.entries(err.headers || {})) {
        try { res.setHeader(name, value); } catch {}
      }
    }
    // 用户清空数据后的旧任务不再写回错误状态，避免凭旧 jobId 又能读到内存任务。
    if (req.aiJob && aiJobStillCurrent(req.aiJob)) {
      putAiJob(req.aiJob.userId, req.aiJob.id, { status: 'error', statusCode: status, message });
    }
    if (url.pathname.startsWith('/api/')) {
      sendJson(req, res, status, { message });
    } else {
      res.writeHead(status, { ...commonHeaders(req), 'Content-Type': 'text/plain; charset=utf-8' });
      res.end(status >= 500 ? 'server error' : err.message);
    }
  } finally {
    if (process.env.YISHEN_LOG_REQUESTS === '1') console.log(`${req.method} ${url.pathname} ${res.statusCode} ${now() - started}ms`);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`端口 ${PORT} 已被占用：很可能「一身」已经在运行了。直接打开下面对应地址试试：`);
    console.log(`  http://localhost:${PORT}/`);
    for (const x of lanAddresses()) console.log(`  http://${x.address}:${PORT}/`);
    process.exit(0);
  }
  throw err;
});

function lanAddresses() {
  const out = [];
  const isPrivate = (ip) =>
    /^10\./.test(ip) || /^192\.168\./.test(ip) || /^172\.(1[6-9]|2\d|3[01])\./.test(ip);
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    // 只列真实局域网网卡，别把 docker / bridge / VPN 的虚拟地址当成“手机同 Wi-Fi”地址。
    if (!/^(en|eth|wlan)/i.test(name)) continue;
    for (const addr of list || []) {
      if (addr.family === 'IPv4' && !addr.internal && isPrivate(addr.address)) out.push({ name, address: addr.address });
    }
  }
  return out;
}

// 先完成旧数据迁移（含潜在的单品缩略图补图），再开始监听端口，保证健康检查与第一个 /api/state
// 请求拿到的就已经是最终状态；补图失败只跳过，不会让服务起不来。
await migrateItemPhotos();

server.listen(PORT, HOST, () => {
  console.log('');
  console.log(`  一身 · 今天穿什么   ${VERSION}（构建 ${BUILD}）`);
  console.log('  ---------------------------------------');
  console.log(`  本机打开：      http://localhost:${PORT}/`);
  for (const x of lanAddresses()) console.log(`  iPhone 同 Wi-Fi： http://${x.address}:${PORT}/   (${x.name})`);
  console.log('');
  console.log(`  数据文件：${DB_FILE}`);
  if (ADMIN_EMAIL) console.log(`  管理员邮箱：${ADMIN_EMAIL}（YISHEN_ADMIN_EMAIL）`);
  else console.log('  未设置 YISHEN_ADMIN_EMAIL：新注册账号都是普通用户。');
  console.log('  按 Ctrl+C 停止。');
  console.log('');
});
