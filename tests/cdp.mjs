// 极简 Chrome DevTools Protocol 驱动：不依赖任何 npm 包（Node 22+ 自带 WebSocket）。
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export async function launchChrome({ port = 9333, profile = '/tmp/ys-e2e-profile', width = 390, height = 844, webgl = false } = {}) {
  fs.rmSync(profile, { recursive: true, force: true });
  const glFlags = webgl
    ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader']
    : ['--disable-gpu'];
  const child = spawn(CHROME, [
    '--headless=new', '--no-sandbox', ...glFlags, '--disable-crash-reporter', '--disable-breakpad',
    '--hide-scrollbars', '--no-first-run', '--remote-allow-origins=*',
    `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
    `--window-size=${width},${height}`, 'about:blank',
  ], { stdio: 'ignore' });

  let list;
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`);
      list = await res.json();
      if (list.some((t) => t.type === 'page')) break;
    } catch {}
    await sleep(250);
  }
  if (!list) throw new Error('Chrome did not start');
  const page = list.find((t) => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });

  let nextId = 1;
  const pending = new Map();
  const logs = [];
  const errors = [];
  const handlers = new Map();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (!msg.id && handlers.has(msg.method)) {
      for (const fn of handlers.get(msg.method)) {
        try { fn(msg.params); } catch (err) { console.error('cdp handler', err); }
      }
    }
    if (msg.id) {
      const p = pending.get(msg.id);
      if (p) { pending.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); }
    } else if (msg.method === 'Runtime.consoleAPICalled') {
      logs.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    } else if (msg.method === 'Runtime.exceptionThrown') {
      const d = msg.params.exceptionDetails;
      errors.push(d.exception?.description || d.text);
    } else if (msg.method === 'Log.entryAdded') {
      if (msg.params.entry.level === 'error') logs.push('[log] ' + msg.params.entry.text);
    }
  };

  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = nextId++;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });

  await send('Page.enable');
  await send('Runtime.enable');
  await send('Log.enable');
  await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: true });
  await send('Emulation.setTouchEmulationEnabled', { enabled: true });

  const evaluate = async (expression) => {
    const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true, userGesture: true });
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
    return r.result.value;
  };

  const goto = async (url) => {
    await send('Page.navigate', { url });
    for (let i = 0; i < 80; i++) {
      await sleep(200);
      try { if (await evaluate('document.readyState') === 'complete') break; } catch {}
    }
    await sleep(500);
  };

  const screenshot = async (file) => {
    const r = await send('Page.captureScreenshot', { format: 'png', fromSurface: true });
    fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    return file;
  };

  const waitFor = async (expr, { timeout = 8000, interval = 150 } = {}) => {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      try {
        const v = await evaluate(expr);
        if (v) return v;
      } catch {}
      await sleep(interval);
    }
    throw new Error('waitFor timeout: ' + expr);
  };

  const close = async () => {
    try { await send('Browser.close'); } catch {}
    await sleep(300);
    try { child.kill('SIGKILL'); } catch {}
  };

  // 订阅 CDP 事件（例如 Fetch.requestPaused），给需要拦截/模拟网络请求的测试用。
  const on = (method, fn) => {
    const list = handlers.get(method) || [];
    list.push(fn);
    handlers.set(method, list);
    return () => {
      const cur = handlers.get(method) || [];
      handlers.set(method, cur.filter((x) => x !== fn));
    };
  };

  return { send, on, evaluate, goto, screenshot, waitFor, close, logs, errors, child };
}

export const assert = (cond, msg) => { if (!cond) throw new Error('ASSERT: ' + msg); };
