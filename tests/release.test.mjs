// E4：原子发布脚本把当前工作树做成不可变 release，写入 build.json，并原子替换 current 软链。
// v0.14：发布前 SQLite 在线备份、restart/health/中断失败回滚、成功后旧 release 清理、--no-backup/--no-restart。
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const SCRIPT = path.join(ROOT, 'tools', 'deploy-release.sh');
const SERVICE_FILE = path.join(ROOT, 'tools', 'yishen.service');
const BUILD_RE = /^[0-9a-f]{8}-\d{8}-\d{6}$/;
const BACKUP_RE = /^yishen-\d{8}-\d{6}-\d+-\d+\.sqlite$/;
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

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'ys-release-test-'));
const readLog = (logs, name) => {
  try { return fs.readFileSync(path.join(logs, name), 'utf8'); } catch { return ''; }
};
const restartCount = (logs) => readLog(logs, 'systemctl.log').split('\n').filter((l) => l.startsWith('restart ')).length;

// 轻量 fixture：新测试只验证发布脚本本身，不需要整个工作树，clone 很快。
function makeFixtureRepo(root, version = '0.14.0') {
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo, { recursive: true });
  fs.writeFileSync(path.join(repo, 'package.json'), JSON.stringify({ name: 'yishen-release-fixture', version }) + '\n');
  fs.writeFileSync(path.join(repo, 'server.mjs'), '// release fixture\n');
  run('git', ['init', '-q', '-b', 'main'], repo);
  run('git', ['add', '-A'], repo);
  run('git', ['-c', 'user.name=Release Test', '-c', 'user.email=release@example.test', 'commit', '-qm', 'release fixture'], repo);
  return repo;
}

// 假 systemctl / curl：不依赖真实 root、systemd 或网络。systemctl restart 的第一次可配置为失败。
function makeFakeBin(root) {
  const bin = path.join(root, 'fake-bin');
  fs.mkdirSync(bin, { recursive: true });
  const systemctl = [
    '#!/bin/sh',
    "printf '%s\\n' \"$*\" >> \"$FAKE_LOG_DIR/systemctl.log\"",
    'case "$1" in',
    '  show)',
    "    printf 'ExecStart=/usr/bin/node %s/server.mjs\\n' \"$FAKE_CURRENT\"",
    '    ;;',
    '  restart)',
    '    n=$(cat "$FAKE_LOG_DIR/restart.count" 2>/dev/null || echo 0)',
    '    n=$((n + 1))',
    '    printf \'%s\' "$n" > "$FAKE_LOG_DIR/restart.count"',
    '    if [ "${FAKE_SYSTEMCTL_FAIL_FIRST:-0}" = "1" ] && [ "$n" = "1" ]; then',
    '      echo "fake systemctl: simulated restart failure" >&2',
    '      exit 1',
    '    fi',
    '    ;;',
    'esac',
    'exit 0',
    '',
  ].join('\n');
  const curl = [
    '#!/bin/sh',
    "printf '%s\\n' \"$*\" >> \"$FAKE_LOG_DIR/curl.log\"",
    'if [ -n "${FAKE_HEALTH_BUILD:-}" ]; then',
    "  printf '{\"ok\":true,\"status\":\"ok\",\"build\":\"%s\"}' \"$FAKE_HEALTH_BUILD\"",
    '  exit 0',
    'fi',
    'if [ -f "$FAKE_CURRENT/build.json" ]; then',
    "  build=$(tr -d '\\n ' < \"$FAKE_CURRENT/build.json\" | sed -n 's/.*\"build\":\"\\([^\"]*\\)\".*/\\1/p')",
    '  if [ -n "$build" ]; then',
    "    printf '{\"ok\":true,\"status\":\"ok\",\"build\":\"%s\"}' \"$build\"",
    '    exit 0',
    '  fi',
    'fi',
    'exit 22',
    '',
  ].join('\n');
  fs.writeFileSync(path.join(bin, 'systemctl'), systemctl, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), curl, { mode: 0o755 });
  return bin;
}

// 一个最小发布现场：repo + releases/<旧 release> + current -> 旧 release + 假命令 + 日志目录。
function setupFake(root, oldName = 'deadbeef-20260101-000000') {
  const repo = makeFixtureRepo(root);
  const releases = path.join(root, 'releases');
  const old = path.join(releases, oldName);
  fs.mkdirSync(old, { recursive: true });
  fs.writeFileSync(path.join(old, 'server.mjs'), '// old release\n');
  const current = path.join(root, 'current');
  fs.symlinkSync(old, current);
  const bin = makeFakeBin(root);
  const logs = path.join(root, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  return { repo, releases, old, oldName, current, bin, logs };
}

function fakeEnv(s, extra = {}) {
  return {
    PATH: `${s.bin}:${process.env.PATH}`,
    FAKE_LOG_DIR: s.logs,
    FAKE_CURRENT: s.current,
    ...extra,
  };
}

function deploy(repo, releases, current, { args = [], env = {}, timeout = 30000 } = {}) {
  return spawnSync('bash', [
    SCRIPT, '--repo', repo, '--ref', 'main', '--releases', releases, '--current', current, '--node', process.execPath,
    ...args,
  ], { cwd: repo, env: { ...process.env, ...env }, encoding: 'utf8', timeout });
}

// 只统计真实目录（名字像 build 的软链不算），与脚本清理时的判定一致。
function buildDirs(releases) {
  return fs.readdirSync(releases).filter((n) => {
    if (!BUILD_RE.test(n)) return false;
    try {
      const st = fs.lstatSync(path.join(releases, n));
      return st.isDirectory() && !st.isSymbolicLink();
    } catch {
      return false;
    }
  }).sort();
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

test('deploy-release.sh：WAL 中已提交数据进入在线备份；备份文件 600、目录 700、integrity_check=ok', () => {
  const tmp = tmpDir();
  let db = null;
  try {
    const repo = makeFixtureRepo(tmp);
    const releases = path.join(tmp, 'releases');
    const old = path.join(releases, 'deadbeef-20260101-000000');
    fs.mkdirSync(old, { recursive: true });
    const current = path.join(tmp, 'current');
    fs.symlinkSync(old, current);
    const dbPath = path.join(tmp, 'yishen.sqlite');
    const backupDir = path.join(tmp, 'backups');

    // 保持写连接打开且不 checkpoint：WAL 里只有已提交但未回写主库的数据。
    db = new DatabaseSync(dbPath);
    db.exec('PRAGMA journal_mode=WAL; CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT);');
    db.prepare('INSERT INTO items (name) VALUES (?)').run('wal-committed-row');
    db.prepare('INSERT INTO items (name) VALUES (?)').run('wal-committed-row-2');
    assert.ok(fs.statSync(dbPath + '-wal').size > 0, '测试前提：存在尚未 checkpoint 的 WAL');

    const r = deploy(repo, releases, current, { args: ['--db', dbPath, '--backup-dir', backupDir, '--no-restart'] });
    assert.equal(r.status, 0, `发布失败：${r.stderr || r.stdout}`);
    assert.match(r.stdout, /备份完成/);

    const backups = fs.readdirSync(backupDir).filter((f) => BACKUP_RE.test(f));
    assert.equal(backups.length, 1, `应生成 1 份备份：${JSON.stringify(backups)}`);
    assert.equal(fs.statSync(backupDir).mode & 0o777, 0o700, '备份目录权限应为 700');
    const backupPath = path.join(backupDir, backups[0]);
    assert.equal(fs.statSync(backupPath).mode & 0o777, 0o600, '备份文件权限应为 600');
    assert.deepEqual(
      fs.readdirSync(backupDir).filter((f) => f.startsWith('.')),
      [],
      '不应残留临时备份文件',
    );

    // 用独立连接验证备份完整性，并确认 WAL 里已提交的数据在备份中。
    const copy = new DatabaseSync(backupPath, { readOnly: true });
    try {
      const names = copy.prepare('SELECT name FROM items ORDER BY id').all().map((x) => x.name);
      assert.deepEqual(names, ['wal-committed-row', 'wal-committed-row-2']);
      const integrity = copy.prepare('PRAGMA integrity_check').all().map((x) => x.integrity_check);
      assert.deepEqual(integrity, ['ok']);
    } finally {
      copy.close();
    }

    const target = fs.readlinkSync(current);
    assert.ok(target.startsWith(releases + path.sep), `current 应指向新 release：${target}`);
    assert.ok(fs.existsSync(path.join(target, 'build.json')));
    assert.ok(fs.existsSync(old), '--no-restart 不清理旧 release');
  } finally {
    if (db) { try { db.close(); } catch {} }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('deploy-release.sh：显式 --db 不存在 / 备份损坏库失败时中止发布，不切 current、不留临时文件', () => {
  const tmp = tmpDir();
  try {
    const s = setupFake(tmp);
    const backupDir = path.join(tmp, 'backups');

    // 显式 --db 指向不存在的库：报错中止（不会走到 clone/swap）。
    const missing = deploy(s.repo, s.releases, s.current, {
      args: ['--db', path.join(tmp, 'missing.sqlite'), '--backup-dir', backupDir, '--no-restart'],
    });
    assert.notEqual(missing.status, 0);
    assert.match(missing.stderr, /数据库不存在/);
    assert.equal(fs.readlinkSync(s.current), s.old, '备份失败不应切换 current');
    assert.deepEqual(fs.readdirSync(s.releases), [s.oldName], '备份失败不应产生新 release 或 staging 残留');

    // 损坏的库文件：node:sqlite 打开/备份失败 → 中止发布，临时文件清理干净。
    const corruptDb = path.join(tmp, 'corrupt.sqlite');
    fs.writeFileSync(corruptDb, 'this is definitely not a sqlite database\n'.repeat(10));
    const corrupt = deploy(s.repo, s.releases, s.current, {
      args: ['--db', corruptDb, '--backup-dir', backupDir, '--no-restart'],
    });
    assert.notEqual(corrupt.status, 0);
    assert.match(corrupt.stderr, /备份失败/);
    assert.equal(fs.readlinkSync(s.current), s.old, '备份失败不应切换 current');
    assert.deepEqual(fs.readdirSync(s.releases), [s.oldName], '备份失败不应产生新 release');
    if (fs.existsSync(backupDir)) {
      assert.deepEqual(fs.readdirSync(backupDir), [], '备份失败不应留下备份或临时文件');
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('deploy-release.sh：--backup-keep 生效，只保留最近 N 份自有格式备份', () => {
  const tmp = tmpDir();
  let db = null;
  try {
    const repo = makeFixtureRepo(tmp);
    const releases = path.join(tmp, 'releases');
    const old = path.join(releases, 'deadbeef-20260101-000000');
    fs.mkdirSync(old, { recursive: true });
    const current = path.join(tmp, 'current');
    fs.symlinkSync(old, current);
    const dbPath = path.join(tmp, 'yishen.sqlite');
    db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE t (a INTEGER); INSERT INTO t VALUES (1);');
    db.close();
    db = null;
    const backupDir = path.join(tmp, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const oldBackups = [
      'yishen-20200101-000000-1577836800000-100.sqlite',
      'yishen-20200101-000001-1577836800100-200.sqlite',
      'yishen-20200101-000002-1577836800200-300.sqlite',
    ];
    for (const f of oldBackups) fs.writeFileSync(path.join(backupDir, f), 'old-backup');
    fs.writeFileSync(path.join(backupDir, 'README.txt'), 'not a backup');
    fs.writeFileSync(path.join(backupDir, 'unrelated.sqlite'), 'not ours');

    const r = deploy(repo, releases, current, {
      args: ['--db', dbPath, '--backup-dir', backupDir, '--backup-keep', '2', '--no-restart'],
    });
    assert.equal(r.status, 0, `发布失败：${r.stderr || r.stdout}`);
    const remaining = fs.readdirSync(backupDir).filter((f) => BACKUP_RE.test(f)).sort();
    assert.equal(remaining.length, 2, `应只保留 2 份：${JSON.stringify(remaining)}`);
    assert.equal(remaining.includes(oldBackups[2]), true, '保留最近一份旧备份');
    assert.equal(remaining.includes(oldBackups[1]), false, '较旧备份应被清理');
    assert.equal(remaining.includes(oldBackups[0]), false, '最旧备份应被清理');
    assert.equal(remaining.some((f) => !oldBackups.includes(f)), true, '应保留刚生成的备份');
    // 不符合命名格式的文件不碰。
    assert.equal(fs.readFileSync(path.join(backupDir, 'README.txt'), 'utf8'), 'not a backup');
    assert.equal(fs.existsSync(path.join(backupDir, 'unrelated.sqlite')), true);
  } finally {
    if (db) { try { db.close(); } catch {} }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('deploy-release.sh：--no-backup 不生成/不清理备份，但仍原子切换 current', () => {
  const tmp = tmpDir();
  let db = null;
  try {
    const repo = makeFixtureRepo(tmp);
    const releases = path.join(tmp, 'releases');
    const old = path.join(releases, 'deadbeef-20260101-000000');
    fs.mkdirSync(old, { recursive: true });
    const current = path.join(tmp, 'current');
    fs.symlinkSync(old, current);
    const dbPath = path.join(tmp, 'yishen.sqlite');
    db = new DatabaseSync(dbPath);
    db.exec('CREATE TABLE t (a INTEGER); INSERT INTO t VALUES (1);');
    db.close();
    db = null;
    const backupDir = path.join(tmp, 'backups');
    fs.mkdirSync(backupDir, { recursive: true });
    const existing = ['yishen-20200101-000000-1577836800000-100.sqlite', 'yishen-20200101-000001-1577836800100-200.sqlite'];
    for (const f of existing) fs.writeFileSync(path.join(backupDir, f), 'old-backup');
    const before = fs.readdirSync(backupDir).sort();

    const r = deploy(repo, releases, current, {
      args: ['--no-backup', '--db', dbPath, '--backup-dir', backupDir, '--backup-keep', '1', '--no-restart'],
    });
    assert.equal(r.status, 0, `发布失败：${r.stderr || r.stdout}`);
    assert.match(r.stdout, /--no-backup/);
    assert.deepEqual(fs.readdirSync(backupDir).sort(), before, '--no-backup 不应生成新备份，也不应触发保留清理');
    const target = fs.readlinkSync(current);
    assert.notEqual(target, old);
    assert.match(path.basename(target), BUILD_RE);
    assert.equal(fs.existsSync(old), true, '--no-restart 不清理旧 release');
  } finally {
    if (db) { try { db.close(); } catch {} }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('deploy-release.sh：restart 返回非 0 时 current 回到旧 release 并重启旧服务（只回滚一次）', () => {
  const tmp = tmpDir();
  try {
    const s = setupFake(tmp);
    const r = deploy(s.repo, s.releases, s.current, {
      args: ['--no-backup', '--allow-non-root', '--health-timeout', '5'],
      env: fakeEnv(s, { FAKE_SYSTEMCTL_FAIL_FIRST: '1' }),
    });
    assert.notEqual(r.status, 0, 'restart 失败时发布必须失败退出');
    assert.equal(fs.readlinkSync(s.current), s.old, 'current 应回到旧 release');
    assert.match(r.stderr, /回滚/);
    assert.equal(restartCount(s.logs), 2, `应重启新服务失败一次 + 回滚重启旧服务一次：\n${readLog(s.logs, 'systemctl.log')}`);
    assert.equal(fs.existsSync(path.join(s.logs, 'curl.log')), false, 'restart 失败后不应再请求 health');
    // 新 release 保留用于排查，旧 release 不删除。
    assert.equal(buildDirs(s.releases).length, 2);
    assert.ok(fs.existsSync(s.old));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('deploy-release.sh：health 超时/旧 build 时回滚到旧 release、重启旧服务，且不清理旧 release', () => {
  const tmp = tmpDir();
  try {
    const s = setupFake(tmp);
    const extraOld = ['11111111-20260102-000001', '22222222-20260103-000002'];
    for (const n of extraOld) fs.mkdirSync(path.join(s.releases, n), { recursive: true });

    const r = deploy(s.repo, s.releases, s.current, {
      args: ['--no-backup', '--allow-non-root', '--health-timeout', '1', '--release-keep', '0'],
      env: fakeEnv(s, { FAKE_HEALTH_BUILD: '00000000-20200101-000000' }),
    });
    assert.notEqual(r.status, 0, 'health 失败时发布必须失败退出');
    assert.equal(fs.readlinkSync(s.current), s.old, 'current 应回到旧 release');
    assert.match(r.stderr, /健康检查/);
    assert.match(r.stderr, /回滚/);
    assert.equal(restartCount(s.logs), 2, '应先重启新服务，回滚时再重启旧服务');
    const curlCalls = readLog(s.logs, 'curl.log').trim().split('\n').filter(Boolean);
    assert.ok(curlCalls.length >= 2, `health 应轮询到超时：${curlCalls.length} 次`);
    // 失败不清理：旧 release 全部保留；新 release 也保留。
    assert.equal(buildDirs(s.releases).length, 4, `旧 release 应全部保留：${JSON.stringify(buildDirs(s.releases))}`);
    assert.ok(fs.existsSync(s.old));
    for (const n of extraOld) assert.ok(fs.existsSync(path.join(s.releases, n)));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('deploy-release.sh：health 成功后清理旧 release，保留 current、OLD_TARGET 与最近 N 个，不跟软链', () => {
  const tmp = tmpDir();
  try {
    const s = setupFake(tmp);
    const oldNames = [
      '11111111-20260101-000001',
      '22222222-20260102-000002',
      '33333333-20260103-000003',
      '44444444-20260104-000004',
      '55555555-20260105-000005',
    ];
    for (const n of oldNames) {
      if (n === s.oldName) continue;
      fs.mkdirSync(path.join(s.releases, n), { recursive: true });
      fs.writeFileSync(path.join(s.releases, n, 'server.mjs'), '// old\n');
    }
    // 已有 current/OLD_TARGET 仍是 55555555...，先把它切过去。
    const oldTarget = path.join(s.releases, '55555555-20260105-000005');
    fs.rmSync(s.current, { force: true });
    fs.symlinkSync(oldTarget, s.current);

    // 非 build 命名目录、staging 目录、以及名字像 build 的软链（指向 releases 外）都不能被删/跟随。
    const nonBuild = ['old-release', 'not-a-build', '.staging-1700000000-1'];
    for (const n of nonBuild) fs.mkdirSync(path.join(s.releases, n), { recursive: true });
    const outside = path.join(tmp, 'outside-target');
    fs.mkdirSync(outside, { recursive: true });
    fs.writeFileSync(path.join(outside, 'sentinel.txt'), 'keep me');
    const linkName = '66666666-20260106-000006';
    fs.symlinkSync(outside, path.join(s.releases, linkName));

    const r = deploy(s.repo, s.releases, s.current, {
      args: ['--no-backup', '--allow-non-root', '--health-timeout', '5', '--release-keep', '2'],
      env: fakeEnv(s),
    });
    assert.equal(r.status, 0, `发布失败：${r.stderr || r.stdout}`);
    assert.match(r.stderr + r.stdout, /health ok/);
    const newTarget = fs.readlinkSync(s.current);
    assert.ok(newTarget.startsWith(s.releases + path.sep), `current 应指向 releases 内：${newTarget}`);
    const newName = path.basename(newTarget);
    assert.match(newName, BUILD_RE);
    assert.ok(fs.existsSync(newTarget), '新 release 应保留');

    // current + OLD_TARGET + 最近 2 个（4444、3333）；1111、2222 被清理。
    assert.deepEqual(buildDirs(s.releases), [oldNames[2], oldNames[3], oldNames[4], newName].sort());
    assert.ok(fs.existsSync(oldTarget), 'OLD_TARGET 必须保留');
    for (const n of ['11111111-20260101-000001', '22222222-20260102-000002']) {
      assert.equal(fs.existsSync(path.join(s.releases, n)), false, `较旧 release 应被清理：${n}`);
    }
    for (const n of nonBuild) assert.ok(fs.existsSync(path.join(s.releases, n)), `非 build 命名目录不应被清理：${n}`);
    assert.equal(fs.lstatSync(path.join(s.releases, linkName)).isSymbolicLink(), true, '名字像 build 的软链不应被删除');
    assert.equal(fs.readFileSync(path.join(outside, 'sentinel.txt'), 'utf8'), 'keep me', '软链目标不应被跟随/删除');

    assert.equal(restartCount(s.logs), 1, 'health 成功时只重启新服务一次，不回滚');
    assert.ok(readLog(s.logs, 'curl.log').trim().length > 0, '应执行过 health 检查');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('deploy-release.sh：--no-restart 不重启、不健康检查、也不清理旧 release', () => {
  const tmp = tmpDir();
  try {
    const s = setupFake(tmp);
    for (const n of ['11111111-20260101-000001', '22222222-20260102-000002', '33333333-20260103-000003']) {
      fs.mkdirSync(path.join(s.releases, n), { recursive: true });
    }
    const r = deploy(s.repo, s.releases, s.current, {
      args: ['--no-restart', '--no-backup', '--release-keep', '0'],
      env: fakeEnv(s),
    });
    assert.equal(r.status, 0, `发布失败：${r.stderr || r.stdout}`);
    assert.match(r.stdout, /--no-restart/);
    const target = fs.readlinkSync(s.current);
    assert.notEqual(target, s.old);
    assert.match(path.basename(target), BUILD_RE);
    assert.equal(buildDirs(s.releases).length, 5, '--no-restart 时不得清理任何旧 release');
    assert.equal(readLog(s.logs, 'systemctl.log'), '', '--no-restart 不应调用 systemctl');
    assert.equal(readLog(s.logs, 'curl.log'), '', '--no-restart 不应调用 curl');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('deploy-release.sh：健康等待期间被 TERM 中断也会回滚到旧 release，且不清理旧 release', async () => {
  const tmp = tmpDir();
  let child = null;
  try {
    const s = setupFake(tmp);
    const extraOld = ['11111111-20260102-000001', '22222222-20260103-000002'];
    for (const n of extraOld) fs.mkdirSync(path.join(s.releases, n), { recursive: true });
    child = spawn('bash', [
      SCRIPT, '--repo', s.repo, '--ref', 'main', '--releases', s.releases, '--current', s.current, '--node', process.execPath,
      '--no-backup', '--allow-non-root', '--health-timeout', '60', '--release-keep', '0',
    ], {
      cwd: s.repo,
      env: { ...process.env, ...fakeEnv(s, { FAKE_HEALTH_BUILD: '00000000-20200101-000000' }) },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    child.stderr.on('data', (d) => { out += d; });

    let inHealth = false;
    for (let i = 0; i < 200; i++) {
      if (readLog(s.logs, 'curl.log').trim().length > 0) { inHealth = true; break; }
      if (child.exitCode !== null) break;
      await sleep(25);
    }
    assert.ok(inHealth, '应已切入新 release 并进入健康检查：' + out);
    assert.match(fs.readlinkSync(s.current), /[0-9a-f]{8}-\d{8}-\d{6}$/, '此时 current 应指向新 release');

    child.kill('SIGTERM');
    const result = await new Promise((resolve) => {
      const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve({ code: null, signal: 'TIMEOUT' }); }, 5000);
      child.once('exit', (code, signal) => { clearTimeout(timer); resolve({ code, signal }); });
    });
    assert.notEqual(result.code, 0, `被中断应非 0 退出：${JSON.stringify(result)}`);
    assert.equal(fs.readlinkSync(s.current), s.old, '中断后 current 应回到旧 release');
    assert.equal(restartCount(s.logs), 2, '中断回滚也应重启旧服务一次');
    assert.equal(buildDirs(s.releases).length, 4, '中断时不得清理旧 release');
    assert.ok(fs.existsSync(s.old));
    for (const n of extraOld) assert.ok(fs.existsSync(path.join(s.releases, n)));
  } finally {
    if (child && child.exitCode === null && child.signalCode === null) {
      try { child.kill('SIGKILL'); } catch {}
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('发布运维默认值：yishen.service 的 YISHEN_DB/HOST/UMask 与脚本默认参数', () => {
  const unit = fs.readFileSync(SERVICE_FILE, 'utf8');
  assert.match(unit, /^Environment=YISHEN_DB=\/var\/lib\/yishen\/yishen\.sqlite$/m);
  assert.match(unit, /^Environment=HOST=127\.0\.0\.1$/m);
  assert.match(unit, /^UMask=0077$/m);
  assert.match(unit, /^EnvironmentFile=\/etc\/yishen\.env$/m, '必须保留 EnvironmentFile（同名项以它为准）');
  assert.match(unit, /^WorkingDirectory=\/opt\/yishen-current$/m);
  assert.match(unit, /^ExecStart=.*\/opt\/yishen-current\/server\.mjs$/m);

  const script = fs.readFileSync(SCRIPT, 'utf8');
  for (const needle of [
    'DB_PATH="${YISHEN_DB_PATH:-${YISHEN_DB:-/var/lib/yishen/yishen.sqlite}}"',
    'BACKUP_DIR="${YISHEN_BACKUP_DIR:-/var/backups/yishen}"',
    'BACKUP_KEEP="${YISHEN_BACKUP_KEEP:-14}"',
    'RELEASE_KEEP="${YISHEN_RELEASE_KEEP:-5}"',
    'HEALTH_TIMEOUT="${YISHEN_HEALTH_TIMEOUT:-60}"',
    'node:sqlite',
    'integrity_check',
  ]) {
    assert.ok(script.includes(needle), `deploy-release.sh 应包含默认值/能力：${needle}`);
  }
});
