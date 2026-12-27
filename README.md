# 一身 · 今天穿什么（v0.2 账号版）

电子衣橱 PWA。v0.2 从「本地单机」改成了有账号、有服务端隔离的版本：

- 邮箱 + 密码注册 / 登录，退出登录
- 每个人的衣橱数据只属于自己：所有读写都按 `user_id` 过滤
- 会话 Cookie（HttpOnly / SameSite=Lax）、CSRF 校验、scrypt 密码哈希
- 设置页：昵称、改密码、登录设备、安全日志、数据导入导出、删除账号
- 管理员后台：用户列表、用量统计、全站审计日志（只能追加，不能在页面改）
- 登录失败记录 + 限流、停用/恢复账号、修改密码自动退出其他设备

> ⚠️ 公网 `https://zhangxin2025-zx.github.io/yishen/` 还是 **v0.1 纯静态版**（没有账号）。
> v0.2 需要 Node 服务端，目前只在本地跑。部署好服务端之前，不要把 v0.2 推到 `gh-pages` 分支。

![v0.2：登录 / 今天 / 设置 / 管理后台](screenshots/v0.2/overview.png)

## 启动 v0.2

```bash
cd yishen
node server.mjs
```

- 默认：`http://localhost:5173/`，同一 Wi-Fi 下的手机用启动日志里的地址
- 数据文件：`data/yishen.sqlite`（已 gitignore，不会进 Git）
- **第一个注册的账号自动成为管理员**（后面的是普通用户）
- 环境变量：`PORT`、`HOST`、`YISHEN_DB`（数据库路径）、`YISHEN_ADMIN_EMAIL`（额外指定管理员邮箱）

## 页面

| 入口 | 内容 |
|---|---|
| 未登录 | 登录 / 创建账号 |
| `#/today` | 温度、场景、要求 → 搭配结果 → 换／存图鉴／今天穿这套 |
| `#/closet` | 单品、搜索、分类、添加/编辑/删除（照片压到 900px） |
| `#/avatar` | 3D 写实试衣：MakeHuman CC0 写实女生（长马尾 + 刘海，脸型为近似），固定穿着白 Polo／藏青百褶裙／白袜运动鞋（不提供脱装）；衣橱单品透明底照片可拖拽或点击穿上，按上衣／裤装／外套／鞋／配饰自动对齐，支持叠穿、替换、位移、缩放、居中对齐和隐藏图层（固定正面视角；Three.js、HumanForge 与人体素材本地打包，离线可用） |
| `#/looks` | 穿搭图鉴 |
| `#/me` | 账号卡片、天气、统计、导出/导入、示例衣橱 |
| `#/settings` | 昵称、改密码、登录设备、安全日志、退出登录、删除账号 |
| `#/admin` | 管理员：用户 / 用量 / 全站审计 |

## 安全模型（本轮做了什么）

- **密码**：`crypto.scryptSync` + 随机盐（N=16384, r=8, p=1），存 `scrypt$…` 哈希，不存明文
- **会话**：随机 32 字节 token 只放 HttpOnly Cookie，服务端只存 SHA-256；30 天过期，活跃自动续期
- **CSRF**：会话里有独立 CSRF token，所有写请求必须带 `X-CSRF-Token`；同时校验 `Origin`
- **数据隔离**：`states.user_id` 主键；接口永远用会话里的 `user_id`，不接受请求里的 user id
- **审计**：登录/失败/改密/改设备/增删改单品/图鉴/穿着/导入清空/管理员操作都写 `audit_logs`
  - 普通用户看自己的安全日志；管理员在 `#/admin` 看全站日志
  - 没有修改/删除审计的接口
- **限流**：每 IP 令牌桶；同一邮箱 10 分钟内失败 10 次锁定登录；登录失败也进审计
- **账号停用**：管理员可停用/恢复；停用会立刻删掉该用户所有会话
- **安全头**：CSP、X-Content-Type-Options、X-Frame-Options、Referrer-Policy、Permissions-Policy；
  HTTPS 时带 HSTS
- **静态文件白名单**：`server.mjs`、`data/`、`.git/`、`tests/` 等通过 HTTP 拿不到
- **请求体上限** 30 MB；照片 data URL 上限约 2 MB；每人最多 2000 件单品

已有 API 的自动化测试见 `tests/security.test.mjs`（含越权、枚举、限流、改密、停用、删除账号）。
还有浏览器冒烟 `tests/smoke.mjs`（注册 → 添加 → 设置 → 后台 → 退出登录 → 第二个账号隔离）。

```bash
node tests/logic.test.mjs        # 13 条搭配逻辑单测
node tests/security.test.mjs     # API/隔离/会话/审计（自己起临时 server）
# 先起 server.mjs，再：
BASE_URL=http://127.0.0.1:5173/ node tests/smoke.mjs
```

## 上线前还要补的（诚实清单）

- 邮箱验证 / 忘记密码 / 重置密码（需要邮件服务）和 2FA、更多登录方式
- 生产部署：v0.2 要放能跑 Node 且磁盘持久的托管；GitHub Pages 只有静态，不能做账号 API
- HTTPS 反向代理（转发 `X-Forwarded-Proto: https`，Cookie 的 Secure 和 HSTS 才会生效）
- 数据备份 / 恢复演练、监控与日志轮转、审计保留期
- 隐私政策、用户协议、数据导出删除流程（部分已实现）、备案/主体等（公开运营前）
- 前端这次仍没接大模型（下面是下一步）

## 下一步：AI（v0.3 规划）

1. 衣物添加：拖拽/多张照片 → 通义千问 VL 等视觉模型识别名称/品类/颜色/厚薄 → 抠图（透明底）
2. 「我的人像」+ 虚拟试穿：上传全身照一次，选衣服生成试穿图（图片生成/试衣 API，按次计费）；
   3D 写实试衣：MakeHuman 人体 + 固定默认装 + 2D 单品抠图图层，支持拖拽、叠穿和图层微调；照片试穿走 2D 图像模型
3. 模型设置：用户自己的模型供应商（千问 DashScope / OpenAI 兼容接口等）→ API Key 只存服务端密文、
   不回传浏览器；按用途选模型（识别 / 搭配 / 生图）
4. 同款检索：先用识别出的属性拼搜索关键词去购物平台搜，官方视觉搜索/CPS 接口再说

```
yishen/
  index.html, styles.css, app.js  前端（无构建）
  js/logic.js                     纯搭配逻辑 + 单测
  js/store.js                     API 客户端
  server.mjs                     Node API + 静态（node:sqlite）
  tests/                         logic / security / chrome smoke
  data/                          本地 SQLite（gitignore）
```
