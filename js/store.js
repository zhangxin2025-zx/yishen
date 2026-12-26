// v0.2 的服务端 API 客户端。
// 所有衣橱数据都在服务端按账号隔离保存；这里只负责带 Cookie + CSRF 头调用。

let csrfToken = '';
let unauthorizedHandler = null;

export function setCsrfToken(token) {
  csrfToken = token || '';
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

export async function apiRequest(path, { method = 'GET', body } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const verb = String(method).toUpperCase();
  if (verb !== 'GET' && verb !== 'HEAD' && csrfToken) headers['X-CSRF-Token'] = csrfToken;

  let res;
  try {
    res = await fetch(path, {
      method: verb,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError(0, '连不上服务器，检查网络后再试');
  }

  let data = null;
  try { data = await res.json(); } catch {}

  if (!res.ok) {
    const message = data && data.message ? data.message : `请求失败（${res.status}）`;
    if (res.status === 401 && !path.startsWith('/api/auth/')) unauthorizedHandler?.();
    throw new ApiError(res.status, message);
  }
  return data;
}

export const getMe = () => apiRequest('/api/auth/me');
export const login = (email, password) => apiRequest('/api/auth/login', { method: 'POST', body: { email, password } });
export const register = (email, password, name) => apiRequest('/api/auth/register', { method: 'POST', body: { email, password, name } });
export const logout = () => apiRequest('/api/auth/logout', { method: 'POST', body: {} });

export const getState = () => apiRequest('/api/state');
export const saveItem = async (item) => (await apiRequest('/api/items', { method: 'POST', body: { item } })).item;
export const addSampleItems = (items) => apiRequest('/api/items/sample', { method: 'POST', body: { items } });
export const deleteItem = async (id) => (await apiRequest(`/api/items/${encodeURIComponent(id)}`, { method: 'DELETE' })).state;
export const saveOutfit = async (outfit) => (await apiRequest('/api/outfits', { method: 'POST', body: { outfit } })).outfit;
export const wearOutfit = (id, date) => apiRequest(`/api/outfits/${encodeURIComponent(id)}/wear`, { method: 'POST', body: { date } });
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
export const aiRecognize = (image) => apiRequest('/api/ai/recognize', { method: 'POST', body: { image } });
export const aiCutout = (image, name = '') => apiRequest('/api/ai/cutout', { method: 'POST', body: { image, name } });
export const aiTryon = (person, itemIds, garments = []) => apiRequest('/api/ai/tryon', { method: 'POST', body: { person, itemIds, garments } });

export const getMyAiConfig = () => apiRequest('/api/ai/config');
export const saveMyAiConfig = (config) => apiRequest('/api/ai/config', { method: 'PUT', body: config });
export const removeMyAiConfig = () => apiRequest('/api/ai/config', { method: 'DELETE' });

export const saveAdminAi = (config) => apiRequest('/api/admin/ai', { method: 'POST', body: config });
