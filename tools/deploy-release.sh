#!/usr/bin/env bash
set -euo pipefail

# 原子发布：把 git ref clone 成不可变 release，写入 build.json，再原子切换 current 软链。
# 生产 systemd 的 WorkingDirectory / ExecStart 必须指向 current 软链（见 tools/yishen.service）。
#
# 用法：
#   tools/deploy-release.sh [--repo URL] [--ref main] [--releases DIR] [--current LINK]
#                           [--service NAME] [--health URL] [--node BIN] [--no-restart]
#
# 环境变量同名覆盖：YISHEN_REPO_URL / YISHEN_REF / YISHEN_RELEASES / YISHEN_CURRENT /
# YISHEN_SERVICE / YISHEN_HEALTH_URL / YISHEN_NODE。

REPO_URL="${YISHEN_REPO_URL:-https://github.com/zhangxin2025-zx/yishen.git}"
REF="${YISHEN_REF:-main}"
RELEASES="${YISHEN_RELEASES:-/opt/yishen-releases}"
CURRENT="${YISHEN_CURRENT:-/opt/yishen-current}"
SERVICE="${YISHEN_SERVICE:-yishen}"
HEALTH_URL="${YISHEN_HEALTH_URL:-http://127.0.0.1:5173/api/health}"
NODE_BIN="${YISHEN_NODE:-$(command -v node || true)}"
RESTART=1

while [ $# -gt 0 ]; do
  case "$1" in
    --repo) REPO_URL="$2"; shift 2 ;;
    --ref) REF="$2"; shift 2 ;;
    --releases) RELEASES="$2"; shift 2 ;;
    --current) CURRENT="$2"; shift 2 ;;
    --service) SERVICE="$2"; shift 2 ;;
    --health) HEALTH_URL="$2"; shift 2 ;;
    --node) NODE_BIN="$2"; shift 2 ;;
    --no-restart) RESTART=0; shift ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

die() { echo "ERROR: $*" >&2; exit 1; }
[ -n "$NODE_BIN" ] && [ -x "$NODE_BIN" ] || die "找不到 node（可用 --node 指定）"
command -v git >/dev/null 2>&1 || die "找不到 git"
[ ! -e "$CURRENT" ] || [ -L "$CURRENT" ] || die "$CURRENT 不是软链；拒绝覆盖目录"
if [ "$RESTART" = 1 ]; then
  [ "$(id -u)" = 0 ] || die "需要 root 才能重启 systemd 服务；本地演练请加 --no-restart"
  command -v systemctl >/dev/null 2>&1 || die "找不到 systemctl"
  UNIT_EXEC="$(systemctl show -p ExecStart --value "$SERVICE" 2>/dev/null || true)"
  case "$UNIT_EXEC" in
    *"$CURRENT/server.mjs"*) ;;
    *) die "服务 $SERVICE 的 ExecStart 还不在 $CURRENT/server.mjs；请先按 tools/yishen.service 切换 unit" ;;
  esac
fi

mkdir -p "$RELEASES"
STAGE="$RELEASES/.staging-$(date +%s)-$$"
REL=""
cleanup() {
  if [ -n "${STAGE:-}" ] && [ -d "$STAGE" ]; then rm -rf "$STAGE"; fi
}
trap cleanup EXIT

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

OLD_TARGET="$(readlink "$CURRENT" 2>/dev/null || true)"
swap_link "$REL" "$CURRENT"
echo "==> current -> $REL"
echo "==> build $BUILD"

if [ "$RESTART" = 0 ]; then
  echo "==> --no-restart，跳过服务重启与健康检查"
  exit 0
fi

echo "==> restart $SERVICE"
systemctl restart "$SERVICE"
OK=0
for _ in $(seq 1 40); do
  HEALTH_JSON="$(curl -fsS -m 5 "$HEALTH_URL" 2>/dev/null || true)"
  case "$HEALTH_JSON" in
    *"\"build\":\"$BUILD\""*) OK=1; break ;;
  esac
  sleep 0.5
done
if [ "$OK" = 1 ]; then
  echo "==> health ok: $HEALTH_JSON"
  exit 0
fi

echo "ERROR: 新构建健康检查失败，尝试回滚" >&2
if [ -n "$OLD_TARGET" ] && [ -e "$OLD_TARGET" ]; then
  swap_link "$OLD_TARGET" "$CURRENT"
  systemctl restart "$SERVICE" || true
  echo "已回滚 current -> $OLD_TARGET" >&2
else
  echo "没有可回滚的旧 release，请手动处理" >&2
fi
exit 1
