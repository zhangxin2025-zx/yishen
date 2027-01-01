// v0.2 的服务端 API 客户端。
// 所有衣橱数据都在服务端按账号隔离保存；这里只负责带 Cookie + CSRF 头调用。

let csrfToken = '';
let unauthorizedHandler = null;

export function setCsrfToken(token) {
  csrfToken = token || '';
}

export function getCsrfToken() {
  return csrfToken;
}

export function onUnauthorized(fn) {
  unauthorizedHandler = fn;
}

export class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export async function apiRequest(path, { method = 'GET', body, timeoutMs = 15000, ifNoneMatch = '' } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const verb = String(method).toUpperCase();
  if (verb !== 'GET' && verb !== 'HEAD' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;

  let res;
  let data = null;
  const controller = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), Math.max(1000, Number(timeoutMs) || 15000)) : null;
  try {
    res = await fetch(path, {
      method: verb,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: controller?.signal,
    });
    if (res.status === 304) return { __notModified: true };
    try {
      data = await res.json();
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
    }
  } catch (err) {
    const aborted = err?.name === 'AbortError';
    throw new ApiError(0, aborted ? '网络有点慢，请求超时了，再试一次' : '连不上服务器，检查网络后再试');
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!res.ok) {
    const message = data && data.message ? data.message : `请求失败（${res.status}）`;
    if (res.status === 401 && !path.startsWith('/api/auth/')) unauthorizedHandler?.();
    throw new ApiError(res.status, message);
  }
  return data;
}

export const getMe = (opts = {}) => apiRequest('/api/auth/me', opts);
export const login = (email, password) => apiRequest('/api/auth/login', { method: 'POST', body: { email, password } });
export const register = (email, password, name) => apiRequest('/api/auth/register', { method: 'POST', body: { email, password, name } });
export const logout = () => apiRequest('/api/auth/logout', { method: 'POST', body: {} });
export const resetPassword = (email, code, newPassword) =>
  apiRequest('/api/auth/reset-password', { method: 'POST', body: { email, code, newPassword } });
export const getRecoveryInfo = () => apiRequest('/api/auth/recovery');
export const createRecoveryCode = (currentPassword) =>
  apiRequest('/api/auth/recovery', { method: 'POST', body: { currentPassword } });

export const getState = (version = '') =>
  apiRequest('/api/state', {
    timeoutMs: 30000,
    ifNoneMatch: version ? `"s-${version}"` : '',
  });
export const saveItem = async (item) => (await apiRequest('/api/items', { method: 'POST', body: { item } })).item;
export const addSampleItems = (items) => apiRequest('/api/items/sample', { method: 'POST', body: { items } });
export const removeSampleItems = () => apiRequest('/api/items/remove-samples', { method: 'POST', body: {} });
export const deleteItem = async (id) => (await apiRequest(`/api/items/${encodeURIComponent(id)}`, { method: 'DELETE' })).state;
export const saveOutfit = async (outfit) => (await apiRequest('/api/outfits', { method: 'POST', body: { outfit } })).outfit;
export const wearOutfit = (id, date) => apiRequest(`/api/outfits/${encodeURIComponent(id)}/wear`, { method: 'POST', body: { date } });
export const setCalendarPlan = (date, outfitId) => apiRequest('/api/calendar', { method: 'POST', body: { date, outfitId } });
export const deleteOutfit = async (id) => (await apiRequest(`/api/outfits/${encodeURIComponent(id)}`, { method: 'DELETE' })).state;
export const patchMeta = (key, value) => apiRequest('/api/meta', { method: 'PATCH', body: { key, value } });
export const importData = async (state) => (await apiRequest('/api/import', { method: 'POST', body: state })).state;
export const clearData = async () => (await apiRequest('/api/data/clear', { method: 'POST', body: {} })).state;

export const updateProfile = async (name) => (await apiRequest('/api/me', { method: 'PATCH', body: { name } })).user;
export const changePassword = (currentPassword, newPassword) =>
  apiRequest('/api/auth/password', { method: 'POST', body: { currentPassword, newPassword } });
export const listSessions = async () => (await apiRequest('/api/auth/sessions')).sessions;
export const revokeSession = (id) => apiRequest(`/api/auth/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
export const revokeOtherSessions = () => apiRequest('/api/auth/sessions/revoke-others', { method: 'POST', body: {} });
export const deleteAccount = (password) => apiRequest('/api/auth/delete-account', { method: 'POST', body: { password } });
export const getSecurityAudit = async () => (await apiRequest('/api/security/audit')).audits;
export const getAdminOverview = () => apiRequest('/api/admin/overview');
export const setUserDisabled = (id, disabled) =>
  apiRequest(`/api/admin/users/${encodeURIComponent(id)}/disable`, { method: 'POST', body: { disabled } });

// 官方 AI 模型（服务端统一调用，浏览器只传图片、拿结果）。
export const getAiStatus = () => apiRequest('/api/ai/status');
export const aiRecognize = (image) =>
  apiRequest('/api/ai/recognize', { method: 'POST', body: { image }, timeoutMs: 60000 });

// 抠图 / 试穿可能要 60–90 秒，Cloudflare/Safari 会在结果出来前掐断长请求。
// 每次调用都带一个 jobId：请求断了不影响服务端继续算；前端用短请求把结果取回来。
function makeJobId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function pollAiJob(jobId) {
  const started = Date.now();
  let missingSince = 0;
  while (Date.now() - started < 5 * 60 * 1000) {
    await wait(1200);
    let j;
    try {
      j = await apiRequest('/api/ai/jobs/' + jobId);
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) {
        if (!missingSince) missingSince = Date.now();
        if (Date.now() - missingSince > 20000) return null;
        continue;
      }
      if (err instanceof ApiError && (err.status === 0 || err.status >= 500)) continue;
      throw err;
    }
    if (j.status === 'done') return j;
    if (j.status === 'error') throw new ApiError(j.statusCode || 502, j.message || 'AI 处理失败');
  }
  return null;
}

async function aiPostWithRecovery(path, body, jobId = makeJobId()) {
  try {
    return await apiRequest(path, { method: 'POST', body: { ...body, jobId } });
  } catch (err) {
    if (!(err instanceof ApiError) || !(err.status === 0 || err.status >= 500)) throw err;
    const recovered = await pollAiJob(jobId);
    if (recovered) {
      return {
        image: recovered.image,
        remaining: recovered.remaining,
        renderKey: recovered.renderKey || '',
        modelId: recovered.modelId || '',
        cached: !!recovered.cached,
        // 服务端在 done 时还会带回挂封面/自动存图鉴的结果；恢复通道必须原样透传，
        // 否则 POST 超时后前端就拿不到 outfit 和挂载关系了。
        attachedOutfitId: recovered.attachedOutfitId || '',
        outfitId: recovered.outfitId || '',
        ...(recovered.outfit && recovered.outfit.id ? { outfit: recovered.outfit } : {}),
        updatedAt: Number(recovered.updatedAt) || 0,
      };
    }
    throw err;
  }
}

export const aiCutout = (image, name = '') => aiPostWithRecovery('/api/ai/cutout', { image, name });
export const aiTryon = (person, itemIds, garments = [], { modelId = '', force = false } = {}) =>
  // 虚拟模特的成图由 /api/ai/renders/<key> 短地址加载，不再让几 MB 的 data URI 跟着 JSON 回来。
  aiPostWithRecovery('/api/ai/tryon', { person, itemIds, garments, modelId, force: !!force, omitImage: true });

// v0.10：AI 试穿改成后台任务。提交请求先返回 jobId，调用方不必等它结束；
// 页面离开/刷新后可以用 jobId 或 GET /api/ai/jobs 找回服务端结果。
export function startAiTryon(person, itemIds, garments = [], {
  modelId = '', force = false, outfitId = '', autoSave = false, outfitDraft = null,
} = {}) {
  const jobId = makeJobId();
  const promise = aiPostWithRecovery('/api/ai/tryon', {
    person,
    itemIds,
    garments,
    modelId,
    force: !!force,
    omitImage: true,
    jobId,
    outfitId,
    autoSave: !!autoSave,
    outfitDraft: autoSave ? outfitDraft : null,
  }, jobId).then(
    (res) => ({ ok: true, res }),
    (err) => ({ ok: false, err }),
  );
  return { jobId, promise };
}

export const getAiJob = (jobId) =>
  apiRequest('/api/ai/jobs/' + encodeURIComponent(jobId), { timeoutMs: 15000 });
export const listAiJobs = async () => {
  const r = await apiRequest('/api/ai/jobs', { timeoutMs: 15000 });
  return Array.isArray(r?.jobs) ? r.jobs : [];
};

export const getMyAiConfig = () => apiRequest('/api/ai/config');
export const saveMyAiConfig = (config) => apiRequest('/api/ai/config', { method: 'PUT', body: config });
export const removeMyAiConfig = () => apiRequest('/api/ai/config', { method: 'DELETE' });

export const saveAdminAi = (config) => apiRequest('/api/admin/ai', { method: 'POST', body: config });
