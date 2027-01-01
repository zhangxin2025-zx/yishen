// 安全网络访问辅助（SSRF 防护）。
// 只使用 Node 内置模块，方便单测：resolver 与 connect 都可注入。
//
// 规则：
// - 只允许 http/https；调用方可要求 https。
// - 字面 IP、DNS 解析结果都必须不是私网/环回/链路本地/CGNAT/组播/保留地址；
//   IPv4-mapped IPv6（::ffff:127.0.0.1）、IPv4-compatible、NAT64、6to4 等都会还原成 IPv4 再判断。
// - DNS 解析后直接连接解析出的 IP（自定义 lookup 固定结果），保留 Host 头与 TLS SNI，防 rebinding。
// - 重定向每一跳都重新校验；默认禁止跳到私网；跨域重定向会移除 Authorization。
// - 限制响应大小与超时；返回可读中文错误。
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import { isIP } from 'node:net';
import zlib from 'node:zlib';

export class NetSafetyError extends Error {
  constructor(message, code = 'UNSAFE_TARGET', status = 400) {
    super(message);
    this.name = 'NetSafetyError';
    this.code = code;
    this.status = status;
  }
}

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const DEFAULT_MAX_BYTES = 16 * 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 30_000;

function parseIPv4(input) {
  const s = String(input ?? '').trim();
  const parts = s.split('.');
  if (parts.length !== 4) return null;
  const bytes = [];
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    // 前导 0 可能被不同组件当成八进制，统一拒绝。
    if (part.length > 1 && part.startsWith('0')) return null;
    const n = Number(part);
    if (n < 0 || n > 255) return null;
    bytes.push(n);
  }
  return bytes;
}

function parseIPv6(input) {
  let s = String(input ?? '').trim().toLowerCase();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  let zone = false;
  const pct = s.indexOf('%');
  if (pct >= 0) {
    zone = true;
    s = s.slice(0, pct);
  }
  if (!s.includes(':')) return null;

  // 末尾内嵌 IPv4（::ffff:127.0.0.1 / 64:ff9b::127.0.0.1）先换成两个 hextet。
  if (s.includes('.')) {
    const idx = s.lastIndexOf(':');
    const v4 = parseIPv4(s.slice(idx + 1));
    if (!v4) return null;
    s = `${s.slice(0, idx + 1)}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`;
  }

  let groups;
  const dbl = s.indexOf('::');
  if (dbl >= 0) {
    if (s.indexOf('::', dbl + 2) >= 0) return null;
    const left = s.slice(0, dbl);
    const right = s.slice(dbl + 2);
    const a = left ? left.split(':') : [];
    const b = right ? right.split(':') : [];
    const missing = 8 - a.length - b.length;
    if (missing < 1) return null;
    groups = [...a, ...Array(missing).fill('0'), ...b];
  } else {
    groups = s.split(':');
    if (groups.length !== 8) return null;
  }

  const bytes = [];
  for (const g of groups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    const n = parseInt(g, 16);
    bytes.push((n >> 8) & 0xff, n & 0xff);
  }
  if (bytes.length !== 16) return null;
  return { bytes, zone };
}

function ipv4IsPublic(b) {
  const [a, b1, b2] = b;
  if (a === 0) return false; // 0.0.0.0/8
  if (a === 10) return false; // 10/8
  if (a === 100 && b1 >= 64 && b1 <= 127) return false; // 100.64/10 CGNAT（含云元数据 100.100.100.200）
  if (a === 127) return false; // 环回
  if (a === 169 && b1 === 254) return false; // 链路本地（含 169.254.169.254 元数据）
  if (a === 172 && b1 >= 16 && b1 <= 31) return false; // 172.16/12
  if (a === 192 && b1 === 168) return false; // 192.168/16
  if (a === 192 && b1 === 0 && (b2 === 0 || b2 === 2)) return false; // 192.0.0/24, 192.0.2/24
  if (a === 192 && b1 === 88 && b2 === 99) return false; // 6to4 relay anycast
  if (a === 198 && (b1 === 18 || b1 === 19)) return false; // 198.18/15 benchmark
  if (a === 198 && b1 === 51 && b2 === 100) return false; // 198.51.100/24 docs
  if (a === 203 && b1 === 0 && b2 === 113) return false; // 203.0.113/24 docs
  if (a >= 224) return false; // 组播 + 保留 + 广播
  return true;
}

function ipv6IsPublic(bytes, zone) {
  if (zone) return false;
  const zero = (from, to) => bytes.slice(from, to).every((x) => x === 0);

  // ::ffff:0:0/96 IPv4-mapped
  if (zero(0, 10) && bytes[10] === 0xff && bytes[11] === 0xff) return ipv4IsPublic(bytes.slice(12));
  // ::/96 IPv4-compatible（含 :: 与 ::1）
  if (zero(0, 12)) return ipv4IsPublic(bytes.slice(12));
  // 64:ff9b::/96 NAT64 well-known prefix：按内嵌 IPv4 判断
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && zero(4, 12)) {
    return ipv4IsPublic(bytes.slice(12));
  }
  // 64:ff9b:1::/48 local-use NAT64
  if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b && bytes[4] === 0x00 && bytes[5] === 0x01) return false;
  // 仅允许 2000::/3 全球单播；其余（ULA、链路本地、站点本地、组播等）一律拦截。
  if ((bytes[0] & 0xe0) !== 0x20) return false;
  // 2001:db8::/32 文档
  if (bytes[0] === 0x20 && bytes[1] === 0x01 && bytes[2] === 0x0d && bytes[3] === 0xb8) return false;
  if (bytes[0] === 0x20 && bytes[1] === 0x01) {
    if (bytes[2] === 0x00 && bytes[3] === 0x00) return false; // 2001::/32 Teredo
    if (bytes[2] === 0x00 && bytes[3] === 0x02 && bytes[4] === 0x00 && bytes[5] === 0x00) return false; // 2001:2::/48 benchmark
    if (bytes[2] === 0x00 && ((bytes[3] & 0xf0) === 0x10 || (bytes[3] & 0xf0) === 0x20)) return false; // 2001:10::/28, 2001:20::/28 ORCHID
  }
  if (bytes[0] === 0x20 && bytes[1] === 0x02) return false; // 2002::/16 6to4
  if (bytes[0] === 0x3f && bytes[1] === 0xff && (bytes[2] & 0xf0) === 0x00) return false; // 3fff::/20 docs
  return true;
}

/** true = 私网/环回/链路本地/CGNAT/组播/保留/无法识别（一律按不安全处理）。 */
export function isPrivateIp(input) {
  let s = String(input ?? '').trim();
  if (s.startsWith('[') && s.endsWith(']')) s = s.slice(1, -1);
  if (!s) return true;
  const v4 = parseIPv4(s);
  if (v4) return !ipv4IsPublic(v4);
  const v6 = parseIPv6(s);
  if (v6) return !ipv6IsPublic(v6.bytes, v6.zone);
  return true;
}

export function isPublicIp(input) {
  return !isPrivateIp(input);
}

/** 明显不能访问的主机名（本地名、内部域、单标签名）。 */
export function isBlockedHostname(hostname) {
  let h = String(hostname ?? '').trim().toLowerCase();
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  h = h.replace(/\.+$/, '');
  if (!h) return true;
  if (!h.includes('.')) return true; // localhost / intranet / metadata 等单标签名
  return h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')
    || h.endsWith('.home.arpa') || h.endsWith('.lan') || h.endsWith('.intranet') || h.endsWith('.corp');
}

function parseHostname(url) {
  let h = String(url.hostname || '');
  if (h.startsWith('[') && h.endsWith(']')) h = h.slice(1, -1);
  return h.replace(/\.+$/, '');
}

async function defaultResolver(hostname) {
  const rows = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return rows.map((r) => ({ address: r.address, family: r.family }));
}

function normalizeResolved(value) {
  const list = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of list) {
    if (!item) continue;
    const address = typeof item === 'string' ? item : String(item.address || '');
    if (!address) continue;
    out.push({ address, family: Number(item.family) || isIP(address) || 0 });
  }
  return out;
}

/**
 * 解析并校验目标地址。返回的连接地址是校验过的 IP，后续必须连它（不要重新 DNS）。
 * @param {URL} url
 * @param {{resolver?: Function, allowPrivate?: boolean, requireHttps?: boolean}} opts
 */
export async function resolveSafeTarget(url, { resolver = defaultResolver, allowPrivate = false, requireHttps = true } = {}) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new NetSafetyError('只支持 http/https 地址', 'BAD_PROTOCOL', 400);
  }
  if (requireHttps && url.protocol !== 'https:') {
    throw new NetSafetyError('AI 地址必须使用 https://', 'HTTPS_REQUIRED', 400);
  }
  if (url.username || url.password) {
    throw new NetSafetyError('地址里不能包含用户名或密码', 'BAD_URL', 400);
  }
  const hostname = parseHostname(url);
  if (!hostname) throw new NetSafetyError('地址格式不对', 'BAD_URL', 400);
  const hostHeader = url.host;

  const literalFamily = isIP(hostname);
  if (literalFamily) {
    if (!allowPrivate && isPrivateIp(hostname)) {
      throw new NetSafetyError('不允许访问本机或内网地址', 'PRIVATE_ADDRESS', 400);
    }
    return { url, hostname, address: hostname, family: literalFamily, hostHeader };
  }

  if (!allowPrivate && isBlockedHostname(hostname)) {
    throw new NetSafetyError('不允许访问本机或内网地址', 'PRIVATE_ADDRESS', 400);
  }

  let resolved;
  try {
    resolved = await (resolver || defaultResolver)(hostname);
  } catch {
    throw new NetSafetyError('AI 地址解析失败，请检查 Base URL 后再试', 'DNS_FAILED', 400);
  }
  const list = normalizeResolved(resolved);
  if (!list.length) throw new NetSafetyError('AI 地址解析失败，请检查 Base URL 后再试', 'DNS_FAILED', 400);
  if (!allowPrivate) {
    // 只要有一条解析结果是私网就整体拒绝，避免 DNS 轮询/重绑定绕过。
    for (const row of list) {
      if (!isIP(row.address) || isPrivateIp(row.address)) {
        throw new NetSafetyError('不允许访问本机或内网地址', 'PRIVATE_ADDRESS', 400);
      }
    }
  }
  const chosen = list.find((r) => r.family === 4) || list[0];
  return {
    url,
    hostname,
    address: chosen.address,
    family: chosen.family || isIP(chosen.address) || 4,
    hostHeader,
  };
}

function normalizeHeaders(input) {
  const out = {};
  if (!input) return out;
  if (typeof input.entries === 'function') {
    for (const [k, v] of input.entries()) out[String(k).toLowerCase()] = String(v);
    return out;
  }
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined && v !== null) out[String(k).toLowerCase()] = String(v);
  }
  return out;
}

function headerValue(headers, name) {
  const v = headers?.[name];
  return Array.isArray(v) ? v[0] : v;
}

function requestOnce(target, { method, headers, body, timeoutMs, maxBytes, connect }) {
  return new Promise((resolve, reject) => {
    const isTls = target.url.protocol === 'https:';
    const transport = isTls ? https : http;
    let settled = false;
    let timer = null;
    let req = null;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (err) reject(err);
      else resolve(value);
    };

    const options = {
      protocol: target.url.protocol,
      hostname: target.hostname,
      port: target.url.port ? Number(target.url.port) : (isTls ? 443 : 80),
      path: target.url.pathname + target.url.search,
      method,
      headers,
      agent: false,
    };
    // 保留 SNI：证书按原主机名校验；连接目标由 lookup 固定为已校验的 IP。
    if (isTls && !isIP(target.hostname)) options.servername = target.hostname;

    if (connect) {
      // 仅测试注入：把“已校验的公网主机名”路由到本机 mock，同时保留 Host/SNI。
      const dial = connect(target) || {};
      const dialAddress = String(dial.address || target.address);
      const dialFamily = Number(dial.family) || isIP(dialAddress) || 4;
      options.lookup = (hostname, lookupOpts, cb) => {
        if (lookupOpts && lookupOpts.all) cb(null, [{ address: dialAddress, family: dialFamily }]);
        else cb(null, dialAddress, dialFamily);
      };
    } else if (!isIP(target.hostname)) {
      options.lookup = (hostname, lookupOpts, cb) => {
        if (lookupOpts && lookupOpts.all) cb(null, [{ address: target.address, family: target.family }]);
        else cb(null, target.address, target.family);
      };
    }

    const fail = (message, code, status = 502) => finish(new NetSafetyError(message, code, status));

    try {
      req = transport.request(options, (res) => {
        const status = res.statusCode || 0;
        const respHeaders = {};
        for (const [k, v] of Object.entries(res.headers)) {
          respHeaders[String(k).toLowerCase()] = Array.isArray(v) ? v.join(', ') : v;
        }
        const declared = Number(res.headers['content-length']);
        if (Number.isFinite(declared) && declared > maxBytes) {
          res.resume();
          req.destroy();
          fail('AI 返回内容太大了', 'TOO_LARGE');
          return;
        }
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          if (settled) return;
          total += chunk.length;
          if (total > maxBytes) {
            req.destroy();
            fail('AI 返回内容太大了', 'TOO_LARGE');
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          if (settled) return;
          let buf = Buffer.concat(chunks);
          const enc = String(res.headers['content-encoding'] || '').toLowerCase();
          try {
            if (enc === 'gzip' || enc === 'x-gzip') buf = zlib.gunzipSync(buf, { maxOutputLength: maxBytes });
            else if (enc === 'deflate') buf = zlib.inflateSync(buf, { maxOutputLength: maxBytes });
            else if (enc === 'br') buf = zlib.brotliDecompressSync(buf, { maxOutputLength: maxBytes });
          } catch {
            fail('AI 返回内容解压失败', 'BAD_ENCODING');
            return;
          }
          if (buf.length > maxBytes) {
            fail('AI 返回内容太大了', 'TOO_LARGE');
            return;
          }
          finish(null, { status, headers: respHeaders, body: buf });
        });
        res.on('error', () => fail('AI 响应中断，请稍后再试', 'RESPONSE_ERROR'));
      });
    } catch {
      fail('AI 服务连接失败，请检查网络或 Base URL 后再试', 'NETWORK_ERROR');
      return;
    }

    timer = setTimeout(() => {
      const err = new NetSafetyError('AI 服务响应超时，请稍后再试', 'TIMEOUT', 504);
      try { req.destroy(err); } catch {}
      finish(err);
    }, timeoutMs);

    req.on('error', (err) => {
      if (err instanceof NetSafetyError) { finish(err); return; }
      if (err?.code === 'ETIMEDOUT' || err?.code === 'ESOCKETTIMEDOUT') {
        fail('AI 服务响应超时，请稍后再试', 'TIMEOUT', 504);
        return;
      }
      fail('AI 服务连接失败，请检查网络或 Base URL 后再试', 'NETWORK_ERROR');
    });

    if (body && body.length) req.write(body);
    req.end();
  });
}

/**
 * 安全地发一次 HTTP(S) 请求。
 *
 * @param {string|URL} rawUrl
 * @param {{method?: string, headers?: object, body?: any}} options
 * @param {{
 *   resolver?: Function,       // 可注入 DNS 解析：hostname => [{address, family}]
 *   allowPrivate?: boolean,    // 官方/管理员配置可用本机 mock；用户自配必须为 false
 *   requireHttps?: boolean,    // 用户自配 Base URL 必须 https
 *   maxRedirects?: number,
 *   maxBytes?: number,
 *   timeoutMs?: number,
 *   connect?: Function,        // 仅测试注入：把已校验主机路由到本机 mock
 * }} safety
 * @returns {Promise<{status: number, headers: object, body: Buffer, url: string}>}
 */
export async function safeFetch(rawUrl, options = {}, safety = {}) {
  const {
    resolver = defaultResolver,
    allowPrivate = false,
    requireHttps = true,
    maxRedirects = 3,
    maxBytes = DEFAULT_MAX_BYTES,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    connect = null,
  } = safety;

  let current;
  try {
    current = rawUrl instanceof URL ? new URL(rawUrl.toString()) : new URL(String(rawUrl));
  } catch {
    throw new NetSafetyError('地址格式不对', 'BAD_URL', 400);
  }

  let method = String(options.method || 'GET').toUpperCase();
  let body = options.body;
  if (body !== undefined && body !== null && typeof body !== 'string' && !Buffer.isBuffer(body)) {
    body = Buffer.from(body);
  }
  const headers = normalizeHeaders(options.headers);
  // 不允许调用方覆盖连接相关头；统一要求不压缩，压缩响应由下面解压并同样限制大小。
  for (const k of ['host', 'connection', 'content-length', 'transfer-encoding', 'accept-encoding', 'upgrade', 'proxy-authorization']) {
    delete headers[k];
  }
  headers['accept-encoding'] = 'identity';

  let redirects = 0;
  for (;;) {
    // 每一跳（包括重定向后的地址）都重新解析并校验，禁止跳到私网。
    const target = await resolveSafeTarget(current, { resolver, allowPrivate, requireHttps });
    const reqHeaders = { ...headers, host: target.hostHeader };
    let reqBody = body;
    if (reqBody !== undefined && reqBody !== null) {
      const buf = Buffer.isBuffer(reqBody) ? reqBody : Buffer.from(String(reqBody));
      reqHeaders['content-length'] = String(buf.length);
      reqBody = buf;
    } else {
      delete reqHeaders['content-length'];
    }

    const res = await requestOnce(target, { method, headers: reqHeaders, body: reqBody, timeoutMs, maxBytes, connect });
    const location = headerValue(res.headers, 'location');
    if (REDIRECT_STATUSES.has(res.status) && location) {
      if (redirects >= maxRedirects) {
        throw new NetSafetyError('AI 服务跳转次数太多，请稍后再试', 'TOO_MANY_REDIRECTS', 502);
      }
      let next;
      try {
        next = new URL(String(location), current);
      } catch {
        throw new NetSafetyError('AI 服务返回了无法识别的跳转地址', 'BAD_REDIRECT', 502);
      }
      // 跨域跳转不能把 API Key 带过去。
      if (next.origin !== current.origin) {
        delete headers.authorization;
        delete headers['proxy-authorization'];
      }
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET' && method !== 'HEAD')) {
        method = 'GET';
        body = undefined;
        delete headers['content-type'];
      }
      redirects += 1;
      current = next;
      continue;
    }
    return { status: res.status, headers: res.headers, body: res.body, url: current.toString() };
  }
}

/**
 * 用户/管理员配置 AI Base URL 时的同步校验（不做 DNS 解析，调用时还会再校验）。
 * - 用户自配：只允许 https，拒绝字面私网和本地主机名。
 * - 官方/管理员配置（official=true）：允许 http 与本机/内网 mock，便于本地开发和自托管。
 */
export function validateBaseUrl(raw, { official = false } = {}) {
  let u;
  try {
    u = new URL(String(raw ?? '').trim());
  } catch {
    throw new NetSafetyError('Base URL 格式不对', 'BAD_URL', 400);
  }
  if (u.protocol !== 'https:' && !(official && u.protocol === 'http:')) {
    throw new NetSafetyError(official ? 'Base URL 要用 http:// 或 https://' : 'Base URL 要用 https://', 'BAD_PROTOCOL', 400);
  }
  if (u.username || u.password) {
    throw new NetSafetyError('Base URL 里不能包含用户名或密码', 'BAD_URL', 400);
  }
  const hostname = parseHostname(u);
  if (!official) {
    if (isIP(hostname)) {
      if (isPrivateIp(hostname)) throw new NetSafetyError('Base URL 不能用本机或内网地址', 'PRIVATE_ADDRESS', 400);
    } else if (isBlockedHostname(hostname)) {
      throw new NetSafetyError('Base URL 不能用本机或内网地址', 'PRIVATE_ADDRESS', 400);
    }
  }
  return u.toString().replace(/\/+$/, '');
}
