#!/usr/bin/env bash
set -euo pipefail

# 原子发布：把 git ref clone 成不可变 release，写入 build.json，再原子切换 current 软链。
# 生产 systemd 的 WorkingDirectory / ExecStart 必须指向 current 软链（见 tools/yishen.service）。
#
# 用法：
#   tools/deploy-release.sh [--repo URL] [--ref main] [--releases DIR] [--current LINK]
#                           [--service NAME] [--health URL] [--node BIN] [--no-restart]
#                           [--db FILE] [--backup-dir DIR] [--no-backup]
#                           [--backup-keep N] [--release-keep N] [--health-timeout SEC]
#                           [--allow-non-root]
#
# 发布流程：预检 → 备份 SQLite（可关）→ clone 新 release → 原子切 current → 重启并等 health
#           → 成功：清理旧 release；失败/中断：自动回滚到切换前的 OLD_TARGET 并重启旧服务。
#
# 默认值与行为：
#   repo=YISHEN_REPO_URL 或 https://github.com/zhangxin2025-zx/yishen.git
#   ref=main，releases=/opt/yishen-releases，current=/opt/yishen-current，service=yishen
#   health=http://127.0.0.1:5173/api/health（JSON 里的 build 必须等于本次发布的 build）
#   db=YISHEN_DB_PATH / YISHEN_DB 或 /var/lib/yishen/yishen.sqlite
#   backup-dir=YISHEN_BACKUP_DIR 或 /var/backups/yishen
#   backup-keep=14（至少 1），release-keep=5（可为 0；不含 current/OLD_TARGET 的保护名额）
#   health-timeout=60 秒（至少 1）
#   备份：用 Node 24 的 node:sqlite backup() 在线备份（WAL 已提交数据会进入备份），先写临时文件，
#         对临时文件做 PRAGMA integrity_check，再原子 rename；文件权限 600、备份目录 700。
#         默认数据库不存在时跳过（非生产环境）；显式 --db 不存在则报错。备份失败中止发布（此时未切 current）。
#   回滚：restart 非 0、health 超时/不匹配、脚本被 INT/TERM/HUP 中断都会回滚，且只回滚一次到 OLD_TARGET
#         并重启旧服务；health 成功才成功退出。没有旧 release 时无法回滚，会明确报错。
#   清理：只在 health 成功后执行。只删 releases 目录内、名称匹配 <8位hex>-<YYYYMMDD-HHMMSS> 的真实目录，
#         realpath 必须在 releases 内、不跟软链；保留 current、OLD_TARGET 和最近 N 个 release。
#         失败/中断以及 --no-restart 都不清理。
#   --no-restart 不重启、不健康检查、不清理旧 release（本地演练；此时发布是否成功无法由 health 验证）。
#   --allow-non-root 仅供测试/演练：允许非 root 调用 PATH 里的 systemctl（可配假命令）；生产不要使用。
#
# 环境变量同名覆盖：YISHEN_REPO_URL / YISHEN_REF / YISHEN_RELEASES / YISHEN_CURRENT /
# YISHEN_SERVICE / YISHEN_HEALTH_URL / YISHEN_NODE / YISHEN_DB_PATH / YISHEN_DB /
# YISHEN_BACKUP_DIR / YISHEN_BACKUP_KEEP / YISHEN_RELEASE_KEEP / YISHEN_HEALTH_TIMEOUT /
# YISHEN_ALLOW_NON_ROOT。

REPO_URL="${YISHEN_REPO_URL:-https://github.com/zhangxin2025-zx/yishen.git}"
REF="${YISHEN_REF:-main}"
RELEASES="${YISHEN_RELEASES:-/opt/yishen-releases}"
CURRENT="${YISHEN_CURRENT:-/opt/yishen-current}"
SERVICE="${YISHEN_SERVICE:-yishen}"
HEALTH_URL="${YISHEN_HEALTH_URL:-http://127.0.0.1:5173/api/health}"
NODE_BIN="${YISHEN_NODE:-$(command -v node || true)}"
RESTART=1
BACKUP=1
ALLOW_NON_ROOT="${YISHEN_ALLOW_NON_ROOT:-0}"
DB_PATH="${YISHEN_DB_PATH:-${YISHEN_DB:-/var/lib/yishen/yishen.sqlite}}"
DB_EXPLICIT=0
BACKUP_DIR="${YISHEN_BACKUP_DIR:-/var/backups/yishen}"
BACKUP_KEEP="${YISHEN_BACKUP_KEEP:-14}"
RELEASE_KEEP="${YISHEN_RELEASE_KEEP:-5}"
HEALTH_TIMEOUT="${YISHEN_HEALTH_TIMEOUT:-60}"

STAGE=""
SWAPPED=0
ROLLED_BACK=0
SUCCESS=0
OLD_TARGET=""

die() { echo "ERROR: $*" >&2; exit 1; }

abspath() {
  case "$1" in
    /*) printf '%s\n' "$1" ;;
    *) printf '%s/%s\n' "$(pwd)" "$1" ;;
  esac
}

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) [ $# -ge 2 ] || die "--repo 缺少值"; REPO_URL="$2"; shift 2 ;;
    --ref) [ $# -ge 2 ] || die "--ref 缺少值"; REF="$2"; shift 2 ;;
    --releases) [ $# -ge 2 ] || die "--releases 缺少值"; RELEASES="$2"; shift 2 ;;
    --current) [ $# -ge 2 ] || die "--current 缺少值"; CURRENT="$2"; shift 2 ;;
    --service) [ $# -ge 2 ] || die "--service 缺少值"; SERVICE="$2"; shift 2 ;;
    --health) [ $# -ge 2 ] || die "--health 缺少值"; HEALTH_URL="$2"; shift 2 ;;
    --node) [ $# -ge 2 ] || die "--node 缺少值"; NODE_BIN="$2"; shift 2 ;;
    --db) [ $# -ge 2 ] || die "--db 缺少值"; DB_PATH="$2"; DB_EXPLICIT=1; shift 2 ;;
    --backup-dir) [ $# -ge 2 ] || die "--backup-dir 缺少值"; BACKUP_DIR="$2"; shift 2 ;;
    --no-backup) BACKUP=0; shift ;;
    --backup-keep) [ $# -ge 2 ] || die "--backup-keep 缺少值"; BACKUP_KEEP="$2"; shift 2 ;;
    --release-keep) [ $# -ge 2 ] || die "--release-keep 缺少值"; RELEASE_KEEP="$2"; shift 2 ;;
    --health-timeout) [ $# -ge 2 ] || die "--health-timeout 缺少值"; HEALTH_TIMEOUT="$2"; shift 2 ;;
    --no-restart) RESTART=0; shift ;;
    --allow-non-root) ALLOW_NON_ROOT=1; shift ;;
    -h|--help) awk 'NR <= 2 { next } /^#/ { print; next } /^[[:space:]]*$/ { next } { exit }' "$0"; exit 0 ;;
    *) die "未知参数：$1" ;;
  esac
done

case "$BACKUP_KEEP" in ''|*[!0-9]*) die "--backup-keep 必须是正整数" ;; esac
[ "$BACKUP_KEEP" -ge 1 ] || die "--backup-keep 必须 >= 1"
case "$RELEASE_KEEP" in ''|*[!0-9]*) die "--release-keep 必须是 >= 0 的整数" ;; esac
[ "$RELEASE_KEEP" -ge 0 ] || die "--release-keep 必须 >= 0"
case "$HEALTH_TIMEOUT" in ''|*[!0-9]*) die "--health-timeout 必须是正整数（秒）" ;; esac
[ "$HEALTH_TIMEOUT" -ge 1 ] || die "--health-timeout 必须 >= 1"

RELEASES="$(abspath "$RELEASES")"
CURRENT="$(abspath "$CURRENT")"
DB_PATH="$(abspath "$DB_PATH")"
BACKUP_DIR="$(abspath "$BACKUP_DIR")"

[ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ] || die "找不到 node（可用 --node 指定）"
command -v git >/dev/null 2>&1 || die "找不到 git"
[ ! -e "$CURRENT" ] || [ -L "$CURRENT" ] || die "$CURRENT 不是软链；拒绝覆盖目录"
if [ "$RESTART" = 1 ]; then
  if [ "$(id -u)" != 0 ] && [ "$ALLOW_NON_ROOT" != 1 ]; then
    die "需要 root 才能重启 systemd 服务；本地演练请加 --no-restart（测试可用假 systemctl + --allow-non-root）"
  fi
  command -v systemctl >/dev/null 2>&1 || die "找不到 systemctl"
  command -v curl >/dev/null 2>&1 || die "找不到 curl（健康检查需要）"
  UNIT_EXEC="$(systemctl show -p ExecStart --value "$SERVICE" 2>/dev/null || true)"
  case "$UNIT_EXEC" in
    *"$CURRENT/server.mjs"*) ;;
    *) die "服务 $SERVICE 的 ExecStart 还不在 $CURRENT/server.mjs；请先按 tools/yishen.service 切换 unit" ;;
  esac
fi

# macOS 的 mv 会跟随“指向目录的软链”，不能直接覆盖 current；用 Node 的 rename(2) 原子替换软链。
swap_link() {
  TARGET_LINK="$1" DEST_LINK="$2" "$NODE_BIN" -e '
    const fs = require("fs");
    const tmp = process.env.DEST_LINK + ".next-" + process.pid;
    try {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      fs.symlinkSync(process.env.TARGET_LINK, tmp);
      fs.renameSync(tmp, process.env.DEST_LINK);
    } catch (err) {
      try { fs.rmSync(tmp, { force: true }); } catch {}
      throw err;
    }
  '
}

# 回滚只执行一次：把 current 切回 OLD_TARGET 并重启旧服务；不删除 current / OLD_TARGET / 新 release。
rollback() {
  [ "$ROLLED_BACK" = 0 ] || return 0
  ROLLED_BACK=1
  [ "$SWAPPED" = 1 ] || return 0
  echo "ERROR: 发布失败，尝试回滚 current -> ${OLD_TARGET:-<无旧 release>}" >&2
  if [ -n "$OLD_TARGET" ] && [ -e "$OLD_TARGET" ]; then
    if swap_link "$OLD_TARGET" "$CURRENT"; then
      if [ "$RESTART" = 1 ]; then
        systemctl restart "$SERVICE" || echo "WARN: 回滚后重启 $SERVICE 失败，请人工检查旧服务" >&2
      fi
      echo "==> 已回滚 current -> $OLD_TARGET" >&2
    else
      echo "ERROR: 回滚切换 current 失败，请人工处理（current 可能仍指向新 release）" >&2
    fi
  else
    echo "ERROR: 没有可回滚的旧 release，请人工处理（current 仍指向新 release）" >&2
  fi
}

finalize() {
  local status=$?
  trap - EXIT
  # 回滚/收尾期间忽略后续中断，确保只回滚一次且能执行完；退出码沿用触发退出时的状态。
  trap '' INT TERM HUP
  if [ -n "${STAGE:-}" ] && [ -d "$STAGE" ]; then rm -rf "$STAGE" || true; fi
  if [ "$SUCCESS" != 1 ] && [ "$SWAPPED" = 1 ]; then
    rollback
  fi
  # 未走到成功出口就绝不能以 0 退出（例如 set -u 等 shell 级错误时 $? 可能不可靠）。
  if [ "$SUCCESS" != 1 ] && [ "$status" = 0 ]; then status=1; fi
  exit "$status"
}
trap finalize EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
trap 'exit 129' HUP

# 发布前在线备份 SQLite。失败（非 0）会由 set -e / EXIT trap 终止发布，此时 current 还没切。
if [ "$BACKUP" = 1 ]; then
  if [ ! -e "$DB_PATH" ]; then
    if [ "$DB_EXPLICIT" = 1 ]; then
      die "--db 指定的数据库不存在：$DB_PATH"
    fi
    echo "==> 跳过 SQLite 备份：数据库不存在（${DB_PATH}）"
  else
    [ -f "$DB_PATH" ] || die "数据库路径不是普通文件：$DB_PATH"
    echo "==> 备份 SQLite：$DB_PATH -> $BACKUP_DIR"
    YISHEN_BACKUP_DB="$DB_PATH" YISHEN_BACKUP_DIR="$BACKUP_DIR" YISHEN_BACKUP_KEEP="$BACKUP_KEEP" "$NODE_BIN" - <<'NODE'
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync, backup } = require("node:sqlite");

const dbPath = process.env.YISHEN_BACKUP_DB;
const dir = process.env.YISHEN_BACKUP_DIR;
const keep = Number(process.env.YISHEN_BACKUP_KEEP);
const nameRe = /^yishen-\d{8}-\d{6}-\d+-\d+\.sqlite$/;

function fail(msg) {
  console.error("ERROR: SQLite 备份失败：" + msg);
  process.exit(1);
}

(async () => {
  const now = new Date();
  const pad = (n, w = 2) => String(n).padStart(w, "0");
  const stamp =
    now.getUTCFullYear() + pad(now.getUTCMonth() + 1) + pad(now.getUTCDate()) + "-" +
    pad(now.getUTCHours()) + pad(now.getUTCMinutes()) + pad(now.getUTCSeconds());
  const ms = Date.now();
  const base = "yishen-" + stamp + "-" + ms + "-" + process.pid + ".sqlite";
  const target = path.join(dir, base);
  const tmp = path.join(dir, "." + base + ".tmp");
  const removeTmp = () => {
    for (const p of [tmp, tmp + "-wal", tmp + "-shm", tmp + "-journal"]) {
      try { fs.rmSync(p, { force: true }); } catch {}
    }
  };
  let source = null;
  let check = null;
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.chmodSync(dir, 0o700);
    removeTmp();
    source = new DatabaseSync(dbPath);
    source.exec("PRAGMA busy_timeout = 10000;");
    // node:sqlite 在线备份：源库处于 WAL 且被服务占用时，已提交但尚未 checkpoint 的数据也会进入备份。
    await backup(source, tmp, { rate: 100 });
    source.close();
    source = null;
    // 备份固化为单文件（rollback journal），恢复时不依赖 -wal/-shm。
    check = new DatabaseSync(tmp);
    check.exec("PRAGMA journal_mode = DELETE;");
    const rows = check.prepare("PRAGMA integrity_check").all();
    if (rows.length !== 1 || rows[0].integrity_check !== "ok") {
      throw new Error("integrity_check 未通过：" + JSON.stringify(rows));
    }
    check.close();
    check = null;
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, target);
    console.log("==> 备份完成：" + target + "（integrity_check=ok）");
  } catch (err) {
    if (source) { try { source.close(); } catch {} }
    if (check) { try { check.close(); } catch {} }
    removeTmp();
    fail(err && err.message ? err.message : String(err));
  }
  // 保留最近 keep 份；命名含毫秒时间戳 + pid，按时间从新到旧排序；刚生成的这份永不删除。
  try {
    const parsed = fs.readdirSync(dir).filter((f) => nameRe.test(f)).map((f) => {
      const m = f.match(/^yishen-\d{8}-\d{6}-(\d+)-(\d+)\.sqlite$/);
      return { f, ms: Number(m[1]), pid: Number(m[2]) };
    });
    parsed.sort((a, b) => (b.ms - a.ms) || (b.pid - a.pid) || (b.f < a.f ? 1 : -1));
    const keepNames = new Set(parsed.slice(0, keep).map((x) => x.f));
    keepNames.add(base);
    let removed = 0;
    for (const x of parsed) {
      if (keepNames.has(x.f)) continue;
      const full = path.join(dir, x.f);
      try {
        const st = fs.lstatSync(full);
        if (!st.isFile() || st.isSymbolicLink()) continue;
        fs.rmSync(full, { force: true });
        removed += 1;
      } catch (err) {
        console.error("WARN: 清理旧备份失败 " + full + "：" + (err && err.message ? err.message : err));
      }
    }
    if (removed > 0) console.log("==> 已清理 " + removed + " 份旧备份（保留最近 " + keep + " 份）");
  } catch (err) {
    console.error("WARN: 旧备份保留清理失败：" + (err && err.message ? err.message : err));
  }
})();
NODE
  fi
else
  echo "==> --no-backup，跳过 SQLite 备份"
fi

mkdir -p "$RELEASES"
STAGE="$RELEASES/.staging-$(date +%s)-$$"

echo "==> clone $REF"
git clone --quiet --depth 1 --branch "$REF" "$REPO_URL" "$STAGE"
SHORT="$(git -C "$STAGE" rev-parse --short=8 HEAD)"
PKG_VERSION="$(cd "$STAGE" && "$NODE_BIN" -p "JSON.parse(require('fs').readFileSync('package.json','utf8')).version")"
[ -n "$PKG_VERSION" ] || die "package.json 没有 version"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
VERSION="v$PKG_VERSION"
# build 只放 git 短号和发布时间；不把页面版本号塞进 health，避免违反 S6 的“health 不暴露版本”。
BUILD="$SHORT-$STAMP"
printf '{\n  "version": "%s",\n  "build": "%s"\n}\n' "$VERSION" "$BUILD" > "$STAGE/build.json"
rm -rf "$STAGE/.git"

REL="$RELEASES/$BUILD"
[ ! -e "$REL" ] || die "release 已存在：$REL"
if [ "$(id -u)" = 0 ]; then chown -R root:root "$STAGE"; fi
chmod -R a+rX "$STAGE"
mv "$STAGE" "$REL"
STAGE=""

# 记录切换前的目标（支持相对软链），之后所有 post-swap 失败都回到它。
OLD_LINK="$(readlink "$CURRENT" 2>/dev/null || true)"
if [ -n "$OLD_LINK" ]; then
  case "$OLD_LINK" in
    /*) OLD_TARGET="$OLD_LINK" ;;
    *) OLD_TARGET="$(cd "$(dirname "$CURRENT")" && pwd)/$OLD_LINK" ;;
  esac
fi
# 先标记已进入切换阶段：即使信号落在 rename 完成与下一行之间，EXIT trap 也会回滚。
SWAPPED=1
if ! swap_link "$REL" "$CURRENT"; then
  echo "ERROR: 切换 current 软链失败" >&2
  exit 1
fi
echo "==> current -> $REL"
echo "==> build $BUILD"

if [ "$RESTART" = 0 ]; then
  SUCCESS=1
  echo "==> --no-restart，跳过服务重启、健康检查与旧 release 清理"
  exit 0
fi

echo "==> restart $SERVICE"
if ! systemctl restart "$SERVICE"; then
  echo "ERROR: systemctl restart $SERVICE 返回非 0，回滚" >&2
  exit 1
fi
OK=0
HEALTH_JSON=""
DEADLINE=$((SECONDS + HEALTH_TIMEOUT))
while :; do
  HEALTH_JSON="$(curl -fsS -m 5 "$HEALTH_URL" 2>/dev/null || true)"
  case "$HEALTH_JSON" in
    *"\"build\":\"$BUILD\""*) OK=1; break ;;
  esac
  [ "$SECONDS" -lt "$DEADLINE" ] || break
  sleep 0.5
done
if [ "$OK" != 1 ]; then
  echo "ERROR: 新构建健康检查超时（${HEALTH_TIMEOUT}s，期望 build=${BUILD}），回滚" >&2
  exit 1
fi
echo "==> health ok: $HEALTH_JSON"
SUCCESS=1
# health 已通过，发布算成功；清理阶段忽略中断，避免把成功发布误报为失败或留下半截清理。
trap '' INT TERM HUP

# 只有 health 成功后才清理旧 release；失败/中断不清理，--no-restart 已提前退出。
echo "==> 清理旧 release（保留 current、OLD_TARGET 与最近 $RELEASE_KEEP 个）"
if ! YISHEN_CLEAN_RELEASES="$RELEASES" YISHEN_CLEAN_CURRENT="$CURRENT" YISHEN_CLEAN_OLD="$OLD_TARGET" YISHEN_CLEAN_KEEP="$RELEASE_KEEP" "$NODE_BIN" - <<'NODE'
const fs = require("node:fs");
const path = require("node:path");

const releases = process.env.YISHEN_CLEAN_RELEASES;
const current = process.env.YISHEN_CLEAN_CURRENT;
const oldTarget = process.env.YISHEN_CLEAN_OLD || "";
const keep = Number(process.env.YISHEN_CLEAN_KEEP);
const nameRe = /^[0-9a-f]{8}-\d{8}-\d{6}$/;

function real(p) {
  try { return fs.realpathSync(p); } catch { return null; }
}

let releasesReal;
try {
  releasesReal = fs.realpathSync(releases);
} catch {
  process.exit(0);
}

// 保护 current 与 OLD_TARGET（用 realpath 比较，避免相对路径/软链差异）。
const protectedReal = new Set();
for (const p of [current, oldTarget]) {
  const r = real(p);
  if (r) protectedReal.add(r);
}
try {
  const link = fs.readlinkSync(current);
  const r = real(path.resolve(path.dirname(current), link));
  if (r) protectedReal.add(r);
} catch {}

const candidates = [];
for (const ent of fs.readdirSync(releasesReal, { withFileTypes: true })) {
  // 只考虑 releases 下的真实目录：软链（即使名字像 build）一律跳过，不跟随。
  if (!ent.isDirectory() || ent.isSymbolicLink()) continue;
  if (!nameRe.test(ent.name)) continue;
  const full = path.join(releasesReal, ent.name);
  let lst;
  try { lst = fs.lstatSync(full); } catch { continue; }
  if (!lst.isDirectory() || lst.isSymbolicLink()) continue;
  const r = real(full);
  if (!r || r !== full || !r.startsWith(releasesReal + path.sep)) continue;
  if (protectedReal.has(r)) continue;
  candidates.push({ name: ent.name, full, stamp: ent.name.slice(9), mtime: lst.mtimeMs });
}
// “最近 N 个”按 build 名里的 UTC 时间戳排序（同一秒再按 mtime），保留前 N 个，其余删除。
candidates.sort((a, b) => (b.stamp.localeCompare(a.stamp)) || (b.mtime - a.mtime) || b.name.localeCompare(a.name));
let removed = 0;
for (const c of candidates.slice(keep)) {
  try {
    const lst = fs.lstatSync(c.full);
    if (!lst.isDirectory() || lst.isSymbolicLink()) continue;
    if (real(c.full) !== c.full) continue;
    fs.rmSync(c.full, { recursive: true, force: true });
    removed += 1;
    console.log("==> 清理旧 release：" + c.name);
  } catch (err) {
    console.error("WARN: 清理旧 release 失败 " + c.full + "：" + (err && err.message ? err.message : err));
  }
}
if (removed === 0) {
  console.log("==> 没有需要清理的旧 release（保留 current、OLD_TARGET 与最近 " + keep + " 个）");
}
NODE
then
  echo "WARN: 旧 release 清理失败（不影响本次发布）" >&2
fi
exit 0
