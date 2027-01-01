// v0.14 安全网络 helper 单测：IP 分类、Base URL 策略、DNS/私网/重定向拦截、超时与大小限制。
// 全部用本机 mock + 注入 resolver/connect，不访问真实外网、不调用真实 AI。
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  isPrivateIp,
  isPublicIp,
  isBlockedHostname,
  validateBaseUrl,
  resolveSafeTarget,
  safeFetch,
  NetSafetyError,
} from '../js/net-safety.js';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function startMock(handler) {
  const hits = [];
  const server = http.createServer(async (req, res) => {
    hits.push({ url: req.url, method: req.method, host: req.headers.host, auth: req.headers.authorization || '' });
    try {
      await handler(req, res, hits);
    } catch {
      try { res.destroy(); } catch {}
    }
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  return {
    server,
    port,
    hits,
    close: () => new Promise((resolve) => {
      server.closeAllConnections?.();
      server.close(resolve);
    }),
  };
}

const PUBLIC_IP = '93.184.216.34';
const testResolver = async (hostname) => {
  if (hostname === 'api.public.test' || hostname === 'api2.public.test' || hostname === 'other.public.test') {
    return [{ address: PUBLIC_IP, family: 4 }];
  }
  if (hostname === 'private.public.test') return [{ address: '10.0.0.5', family: 4 }];
  if (hostname === 'loopback.public.test') return [{ address: '127.0.0.1', family: 4 }];
  if (hostname === 'metadata.public.test') return [{ address: '169.254.169.254', family: 4 }];
  if (hostname === 'mapped.public.test') return [{ address: '::ffff:127.0.0.1', family: 6 }];
  if (hostname === 'mixed.public.test') {
    return [{ address: PUBLIC_IP, family: 4 }, { address: '127.0.0.1', family: 4 }];
  }
  throw Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' });
};
// 把已校验的公网主机名路由到本机 mock，同时保留 Host/SNI。
const localConnect = () => ({ address: '127.0.0.1', family: 4 });

test('IP 分类：私网/环回/链路本地/CGNAT/IPv4-mapped/保留地址全部拦截，公网放行', () => {
  const privateIps = [
    '127.0.0.1', '127.255.255.254', '10.0.0.1', '172.16.0.1', '172.31.255.254', '192.168.1.1',
    '169.254.169.254', '100.64.0.1', '100.100.100.200', '0.0.0.0', '224.0.0.1', '240.0.0.1',
    '255.255.255.255', '198.18.0.1', '192.0.2.1', '198.51.100.1', '203.0.113.1',
    '::', '::1', 'fe80::1', 'febf::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '2001:db8::1',
    '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '::ffff:192.168.1.1',
    '::127.0.0.1', '64:ff9b::7f00:1', '64:ff9b::a00:1', '2002:7f00:1::1', '2001::1',
    'not-an-ip', '', '999.1.1.1', '127.1', '0x7f.0.0.1', 'fe80::1%eth0',
  ];
  for (const ip of privateIps) {
    assert.equal(isPrivateIp(ip), true, `${ip} 应被视为私网/不安全`);
    assert.equal(isPublicIp(ip), false, `${ip} 不应被视为公网`);
  }
  const publicIps = [
    '8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111',
    '2001:4860:4860::8888', '::ffff:8.8.8.8', '64:ff9b::808:808',
  ];
  for (const ip of publicIps) {
    assert.equal(isPrivateIp(ip), false, `${ip} 应被视为公网`);
    assert.equal(isPublicIp(ip), true, `${ip} 应被视为公网`);
  }
});

test('主机名与 Base URL 策略：用户只许 https 公网，官方/管理员允许本机 http mock', () => {
  assert.equal(isBlockedHostname('localhost'), true);
  assert.equal(isBlockedHostname('localhost.'), true);
  assert.equal(isBlockedHostname('foo.localhost'), true);
  assert.equal(isBlockedHostname('router.local'), true);
  assert.equal(isBlockedHostname('metadata.google.internal'), true);
  assert.equal(isBlockedHostname('intranet'), true);
  assert.equal(isBlockedHostname('api.example.com'), false);

  // 用户自配：http 公网也拒绝；https + 字面内网/本地主机名拒绝。
  for (const bad of [
    'http://example.com', 'http://93.184.216.34', 'https://127.0.0.1', 'https://localhost',
    'https://[::1]', 'https://[::ffff:127.0.0.1]', 'https://10.0.0.2', 'https://169.254.169.254',
    'https://100.64.0.1', 'https://router.local', 'https://2130706433', 'https://0x7f000001',
    'https://user:pass@example.com', 'ftp://example.com', 'not a url',
  ]) {
    assert.throws(() => validateBaseUrl(bad), (err) => err instanceof NetSafetyError && err.status === 400, `应拒绝 ${bad}`);
  }
  assert.equal(validateBaseUrl('https://example.com/v1'), 'https://example.com/v1');
  assert.equal(validateBaseUrl('https://api.example.com:8443/v1/'), 'https://api.example.com:8443/v1');
  // 官方/管理员配置保持本地 mock 可用。
  assert.equal(validateBaseUrl('http://127.0.0.1:5173/v1', { official: true }), 'http://127.0.0.1:5173/v1');
  assert.equal(validateBaseUrl('http://localhost:5173/v1', { official: true }), 'http://localhost:5173/v1');
  assert.equal(validateBaseUrl('https://example.com/v1', { official: true }), 'https://example.com/v1');
});

test('resolveSafeTarget：DNS 返回私网/混合结果一律拒绝；公网解析结果被固定为连接地址', async () => {
  const target = await resolveSafeTarget(new URL('https://api.public.test/v1'), { resolver: testResolver });
  assert.equal(target.address, PUBLIC_IP);
  assert.equal(target.family, 4);
  assert.equal(target.hostHeader, 'api.public.test');
  for (const host of ['private.public.test', 'loopback.public.test', 'metadata.public.test', 'mapped.public.test', 'mixed.public.test']) {
    await assert.rejects(
      () => resolveSafeTarget(new URL(`https://${host}/v1`), { resolver: testResolver }),
      (err) => err instanceof NetSafetyError && err.code === 'PRIVATE_ADDRESS' && err.status === 400,
      `${host} 应被拒绝`,
    );
  }
  await assert.rejects(
    () => resolveSafeTarget(new URL('https://unknown.example.test/v1'), { resolver: testResolver }),
    (err) => err instanceof NetSafetyError && err.code === 'DNS_FAILED',
  );
  await assert.rejects(
    () => resolveSafeTarget(new URL('http://api.public.test/v1'), { resolver: testResolver, requireHttps: true }),
    (err) => err instanceof NetSafetyError && err.code === 'HTTPS_REQUIRED',
  );
});

test('safeFetch 正常公网 mock：通过注入 resolver/connect 访问本机 mock，保留 Host 头，返回响应体', async (t) => {
  const mock = await startMock(async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json', 'x-mock': 'ok' });
    res.end(JSON.stringify({ ok: true, host: req.headers.host, url: req.url }));
  });
  t.after(() => mock.close());
  let resolveCalls = 0;
  const resolver = async (h) => { resolveCalls += 1; return testResolver(h); };
  const res = await safeFetch(
    `http://api.public.test:${mock.port}/v1/chat/completions?x=1`,
    { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer sk-test' }, body: '{"a":1}' },
    { resolver, requireHttps: false, allowPrivate: false, connect: localConnect, maxBytes: 1024 * 1024, timeoutMs: 5000 },
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers['x-mock'], 'ok');
  assert.deepEqual(JSON.parse(res.body.toString('utf8')), { ok: true, host: `api.public.test:${mock.port}`, url: '/v1/chat/completions?x=1' });
  assert.equal(resolveCalls, 1, '解析一次后连接固定 IP，不在连接阶段重新解析');
  assert.equal(mock.hits.length, 1);
  assert.equal(mock.hits[0].method, 'POST');
  assert.equal(mock.hits[0].host, `api.public.test:${mock.port}`);
  assert.equal(mock.hits[0].auth, 'Bearer sk-test');
});

test('safeFetch 本地官方 mock：allowPrivate + http 仍可用（官方/管理员配置不受公网限制）', async (t) => {
  const mock = await startMock(async (req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [] }));
  });
  t.after(() => mock.close());
  const res = await safeFetch(
    `http://127.0.0.1:${mock.port}/v1/chat/completions`,
    { method: 'POST', headers: { authorization: 'Bearer test' }, body: '{}' },
    { allowPrivate: true, requireHttps: false, timeoutMs: 5000 },
  );
  assert.equal(res.status, 200);
  assert.deepEqual(JSON.parse(res.body.toString('utf8')), { choices: [] });
  assert.equal(mock.hits[0].host, `127.0.0.1:${mock.port}`);
});

test('safeFetch 字面内网：127.0.0.1 / ::ffff:127.0.0.1 / CGNAT / 元数据 / http 公网（requireHttps）都在连接前拒绝', async (t) => {
  let connected = false;
  const connect = () => { connected = true; return { address: '127.0.0.1', family: 4 }; };
  for (const url of [
    'http://127.0.0.1:1/x', 'http://[::ffff:127.0.0.1]:1/x', 'https://[::ffff:7f00:1]:1/x',
    'https://10.0.0.2:1/x', 'https://169.254.169.254/latest/meta-data', 'https://100.64.0.1/x',
    'https://localhost:1/x', 'https://foo.localhost:1/x', 'https://[fe80::1]:1/x',
  ]) {
    await assert.rejects(
      () => safeFetch(url, {}, { allowPrivate: false, requireHttps: false, connect, timeoutMs: 1000 }),
      (err) => err instanceof NetSafetyError && err.code === 'PRIVATE_ADDRESS',
      `${url} 应被拒绝`,
    );
  }
  await assert.rejects(
    () => safeFetch('http://93.184.216.34/x', {}, { allowPrivate: false, requireHttps: true, connect, timeoutMs: 1000 }),
    (err) => err instanceof NetSafetyError && err.code === 'HTTPS_REQUIRED',
  );
  assert.equal(connected, false, '被拒绝的地址不应发起任何连接');
});

test('safeFetch DNS 返回私网/混合结果：不发起连接', async (t) => {
  let connected = false;
  const connect = () => { connected = true; return { address: '127.0.0.1', family: 4 }; };
  for (const host of ['private.public.test', 'loopback.public.test', 'metadata.public.test', 'mapped.public.test', 'mixed.public.test']) {
    await assert.rejects(
      () => safeFetch(`https://${host}/v1`, {}, { resolver: testResolver, allowPrivate: false, requireHttps: true, connect, timeoutMs: 1000 }),
      (err) => err instanceof NetSafetyError && err.code === 'PRIVATE_ADDRESS',
      `${host} 应被拒绝`,
    );
  }
  assert.equal(connected, false);
});

test('safeFetch 重定向：禁止跳到私网/环回，允许跳到公网；跨域重定向不携带 Authorization', async (t) => {
  const mock = await startMock(async (req, res) => {
    if (req.url === '/to-private') {
      res.writeHead(302, { location: `http://127.0.0.1:${mock.port}/secret` });
      res.end();
      return;
    }
    if (req.url === '/to-localhost') {
      res.writeHead(302, { location: 'http://localhost:1/secret' });
      res.end();
      return;
    }
    if (req.url === '/to-public') {
      res.writeHead(302, { location: '/ok' });
      res.end();
      return;
    }
    if (req.url === '/auth-redirect') {
      res.writeHead(302, { location: `http://other.public.test:${mock.port}/echo` });
      res.end();
      return;
    }
    if (req.url === '/loop') {
      res.writeHead(302, { location: '/loop' });
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ path: req.url, auth: req.headers.authorization || '' }));
  });
  t.after(() => mock.close());
  const opts = { resolver: testResolver, allowPrivate: false, requireHttps: false, connect: localConnect, timeoutMs: 3000 };
  const base = `http://api.public.test:${mock.port}`;

  for (const path of ['/to-private', '/to-localhost']) {
    await assert.rejects(
      () => safeFetch(base + path, {}, opts),
      (err) => err instanceof NetSafetyError && err.code === 'PRIVATE_ADDRESS',
      `${path} 应被拦截`,
    );
  }
  assert.equal(mock.hits.some((h) => h.url === '/secret'), false, '私网重定向目标不应被请求');

  const ok = await safeFetch(base + '/to-public', { headers: { authorization: 'Bearer secret-key' } }, opts);
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body.toString('utf8')), { path: '/ok', auth: 'Bearer secret-key' });
  assert.equal(mock.hits.filter((h) => h.url === '/ok').length, 1);

  const auth = await safeFetch(base + '/auth-redirect', { headers: { authorization: 'Bearer secret-key' } }, opts);
  assert.equal(auth.status, 200);
  assert.deepEqual(JSON.parse(auth.body.toString('utf8')), { path: '/echo', auth: '' }, '跨域重定向后不应带 API Key');

  await assert.rejects(() => safeFetch(base + '/loop', {}, opts), (err) => err instanceof NetSafetyError && err.code === 'TOO_MANY_REDIRECTS');
});

test('safeFetch 限制响应大小与超时', async (t) => {
  const mock = await startMock(async (req, res) => {
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': '5000' });
      res.end(Buffer.alloc(5000, 1));
      return;
    }
    if (req.url === '/chunked-big') {
      res.writeHead(200, { 'content-type': 'application/octet-stream' });
      for (let i = 0; i < 10; i += 1) res.write(Buffer.alloc(200, 1));
      res.end();
      return;
    }
    if (req.url === '/slow') {
      await sleep(400);
      res.writeHead(200, { 'content-type': 'text/plain' });
      res.end('late');
      return;
    }
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('answer');
  });
  t.after(() => mock.close());
  const opts = { allowPrivate: true, requireHttps: false, timeoutMs: 3000, maxBytes: 1000 };
  for (const path of ['/big', '/chunked-big']) {
    await assert.rejects(
      () => safeFetch(`http://127.0.0.1:${mock.port}${path}`, {}, opts),
      (err) => err instanceof NetSafetyError && err.code === 'TOO_LARGE',
      `${path} 应触发大小限制`,
    );
  }
  await assert.rejects(
    () => safeFetch(`http://127.0.0.1:${mock.port}/slow`, {}, { ...opts, timeoutMs: 60 }),
    (err) => err instanceof NetSafetyError && err.code === 'TIMEOUT',
  );
  const small = await safeFetch(`http://127.0.0.1:${mock.port}/ok`, {}, opts);
  assert.equal(small.body.toString('utf8'), 'answer');
});
