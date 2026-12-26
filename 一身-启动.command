#!/bin/bash
# 在 Mac 上双击：把「一身」开到家里 Wi-Fi 下的 iPhone。
cd "$(dirname "$0")" || exit 1

NODE="$(command -v node 2>/dev/null || true)"
if [ -z "$NODE" ]; then
  NODE="/Users/zhangxin/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node"
fi
if [ ! -x "$NODE" ]; then
  echo "没找到 node。请先安装 Node 20+，或直接改用：python3 -m http.server 5173"
  read -r _
  exit 1
fi

echo "正在启动一身……"
"$NODE" server.mjs
