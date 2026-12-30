// E4：原子发布脚本把当前工作树做成不可变 release，写入 build.json，并原子替换 current 软链。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function run(cmd, args, cwd, env = {}) {
  const r = spawnSync(cmd, args, { cwd, env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.equal(r.status, 0, `${cmd} ${args.join(' ')} 失败：${r.stderr || r.stdout}`);
  return r;
}
async function freePort() {
  const s = net.createServer();
  await new Promise((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return port;
}

test('deploy-release.sh：不可变 release、build.json、current 原子替换、发布后可启动', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ys-release-test-'));
  let child = null;
  try {
    const repo = path.join(tmp, 'repo');
    fs.mkdirSync(repo);
    // 用当前工作树（含未提交改动）造一个临时 git 仓库，验证脚本本身，不依赖远端。
    fs.cpSync(ROOT, repo, {
      recursive: true,
      filter: (src) => {
        const rel = path.relative(ROOT, src);
        if (!rel) return true;
        if (rel === '.git' || rel.startsWith('.git' + path.sep)) return false;
        if (rel === 'data' || rel.startsWith('data' + path.sep)) return false;
        if (rel === 'screenshots' || rel.startsWith('screenshots' + path.sep)) return false;
        if (rel === 'node_modules' || rel.startsWith('node_modules' + path.sep)) return false;
        return true;
      },
    });
    run('git', ['init', '-q', '-b', 'main'], repo);
    run('git', ['add', '-A'], repo);
    run('git', ['-c', 'user.name=Release Test', '-c', 'user.email=release@example.test', 'commit', '-qm', 'release test'], repo);

    const releases = path.join(tmp, 'releases');
    const old = path.join(releases, 'old-release');
    fs.mkdirSync(old, { recursive: true });
    const current = path.join(tmp, 'current');
    fs.symlinkSync(old, current);

    const script = path.join(repo, 'tools', 'deploy-release.sh');
    const r = spawnSync('bash', [script, '--repo', repo, '--ref', 'main', '--releases', releases, '--current', current, '--node', process.execPath, '--no-restart'], {
      cwd: repo, env: process.env, encoding: 'utf8',
    });
    assert.equal(r.status, 0, `发布脚本失败：${r.stderr || r.stdout}`);
    const target = fs.readlinkSync(current);
    assert.notEqual(target, old, 'current 应切到新 release');
    assert.ok(target.startsWith(releases + path.sep), `current 指向 releases 内：${target}`);
    assert.ok(fs.existsSync(path.join(target, 'server.mjs')), 'release 应包含 server.mjs');
    assert.equal(fs.existsSync(path.join(target, '.git')), false, 'release 不应带 .git');
    const buildInfo = JSON.parse(fs.readFileSync(path.join(target, 'build.json'), 'utf8'));
    assert.equal(buildInfo.version, `v${PKG.version}`);
    assert.match(buildInfo.build, /^[0-9a-f]{8}-\d{8}-\d{6}$/, buildInfo.build);

    // 从 release 目录直接启动，health / SW / index 必须使用刚写入的 build。
    const port = await freePort();
    child = spawn(process.execPath, ['server.mjs'], {
      cwd: target,
      env: {
        ...process.env, PORT: String(port), HOST: '127.0.0.1', YISHEN_DB: path.join(tmp, 'test.sqlite'),
        YISHEN_AI_BASE_URL: '', YISHEN_AI_KEY: '', YISHEN_REG_LIMIT_PER_HOUR: '0',
        YISHEN_REMBG_PYTHON: '/nonexistent/yishen-test-rembg-python',
        YISHEN_THUMB_PYTHON: '/nonexistent/yishen-test-thumb-python',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });
    let health = null;
    for (let i = 0; i < 80; i++) {
      try {
        const r2 = await fetch(`http://127.0.0.1:${port}/api/health`);
        if (r2.ok) { health = await r2.json(); break; }
      } catch {}
      await sleep(150);
    }
    assert.ok(health, 'release server 未启动：' + out.slice(-400));
    assert.equal(health.build, buildInfo.build);
    const sw = await (await fetch(`http://127.0.0.1:${port}/sw.js`)).text();
    assert.ok(sw.includes(`const CACHE = 'yishen-${buildInfo.build}';`));
    const html = await (await fetch(`http://127.0.0.1:${port}/`)).text();
    assert.ok(html.includes(`<meta name="build" content="${buildInfo.build}">`));
  } finally {
    if (child) {
      try { child.kill('SIGTERM'); } catch {}
      await sleep(150);
      try { child.kill('SIGKILL'); } catch {}
    }
    try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  }
});
