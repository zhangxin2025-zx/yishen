// 一身 · 本地静态服务器：把页面开到家里 Wi-Fi 下的 iPhone。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 5173);
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
};

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://localhost');
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    const file = path.normalize(path.join(ROOT, rel));
    if (!file.startsWith(ROOT + path.sep)) {
      res.writeHead(403);
      res.end('forbidden');
      return;
    }
    fs.readFile(file, (err, data) => {
      if (err) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 not found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
        'Cache-Control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : data);
    });
  } catch (err) {
    res.writeHead(500);
    res.end('server error');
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
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const addr of list || []) {
      if (addr.family === 'IPv4' && !addr.internal) out.push({ name, address: addr.address });
    }
  }
  return out;
}

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  一身 · 今天穿什么   v0.1');
  console.log('  ---------------------------------------');
  console.log(`  本机打开：      http://localhost:${PORT}/`);
  const lans = lanAddresses();
  if (lans.length) {
    for (const x of lans) console.log(`  iPhone（同一 Wi-Fi）打开： http://${x.address}:${PORT}/   (${x.name})`);
  } else {
    console.log('  没有找到局域网地址：确认 Mac 连着 Wi-Fi。');
  }
  console.log('');
  console.log('  iPhone Safari 打开后：分享 → 添加到主屏幕');
  console.log('  按 Ctrl+C 停止。');
  console.log('');
});
