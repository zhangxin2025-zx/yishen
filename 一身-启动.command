#!/bin/bash
# 在 Mac 上双击：把「一身」开到家里 Wi-Fi 下的 iPhone。
cd "$(dirname "$0")" || exit 1

NODE="$(command -v node 2>/dev/null || true)"
if [ -z "$NODE" ]; then
  NODE="/Users/zhangxin/.dsh/dsh-runtimes/dsh-primary-runtime/dependencies/node/bin/node"
fi
if [ ! -x "$NODE" ]; then
  echo "没找到 node。请先安装 Node 22.13+（要跑账号和 AI 接口，python3 -m http.server 只能看静态页）"
  read -r _
  exit 1
fi

# 本机凭据库存在时，只加载官方 AI 需要的 YISHEN_AI_* 与 Token Plan 套餐变量（文件权限 600，不在仓库内）。
# 没配置也能启动：添加单品时手动选类别/厚薄即可，AI 入口会自动隐藏。
if [ -r "$HOME/.config/yishen/tokens.env" ]; then
  while IFS= read -r line; do
    case "$line" in
      YISHEN_AI_*=*|QWEN_TOKEN_PLAN_CN_API_KEY=*|TOKEN_PLAN_BASE_URL=*) export "$line" ;;
    esac
  done < "$HOME/.config/yishen/tokens.env"
fi

# Token Plan 套餐有单独的专属 Key 和端点。新版优先走套餐额度，
# 不再误用 workspace 下按量计费的通用 Key（同名模型也按 Key 决定计费通道）。
if [ -n "${QWEN_TOKEN_PLAN_CN_API_KEY:-}" ] && [ -n "${TOKEN_PLAN_BASE_URL:-}" ]; then
  export YISHEN_AI_BASE_URL="$TOKEN_PLAN_BASE_URL"
  export YISHEN_AI_KEY="$QWEN_TOKEN_PLAN_CN_API_KEY"
  export YISHEN_AI_VISION_MODEL="qwen3.8-max"
  export YISHEN_AI_IMAGE_MODEL="wan2.7-image-pro"
  export YISHEN_AI_DAILY_LIMIT="100"
  echo "AI 通道：Token Plan 套餐（qwen3.8-max / wan2.7-image-pro）"
fi

echo "正在启动一身……"
"$NODE" server.mjs
