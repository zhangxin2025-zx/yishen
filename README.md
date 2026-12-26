# 一身 · 今天穿什么（v0.1）

给自己用的电子衣橱 PWA。手机优先，纯前端，无构建步骤，数据存在手机浏览器的 IndexedDB 里。

![一身 v0.1 总览](screenshots/overview.png)

## 线上地址

**https://zhangxin2025-zx.github.io/yishen/**

公开 HTTPS 部署，手机流量也能打开。iPhone Safari 打开后「分享 → 添加到主屏幕」。
数据仍然只在本机浏览器里，不上传。

部署走 GitHub Pages 的 `gh-pages` 分支（根目录，已放 `.nojekyll`）。改完 `main` 后同步：

```bash
git push origin main
git push origin main:gh-pages --force
```

```
yishen/
  index.html        入口
  app.js            页面 + 交互
  styles.css        暖纸色 / 陶土色样式
  js/logic.js       温度→厚薄→搭配的纯函数（有单测）
  js/store.js       IndexedDB 封装
  js/sample.js      26 件示例衣橱（SVG 画的小图）
  js/icons.js       内联图标
  manifest.webmanifest / sw.js / icons/    PWA
  server.mjs        局域网静态服务器
  tests/logic.test.mjs
```

## 启动

Mac 上双击 `一身-启动.command`，或在终端里：

```bash
cd yishen
node server.mjs
```

终端会打印一个 `http://192.168.x.x:5173/` 地址。让 iPhone 和 Mac 连同一个 Wi-Fi，用
Safari 打开，再点底部「分享 → 添加到主屏幕」。

> 局域网用 `http://` 打开时，Safari 不会启用 Service Worker（离线缓存要 HTTPS 或 localhost 才生效）。
> 所以现在它是一个「能加到主屏幕的网页 App」；要做到离线、推送、装到桌面像原生 App，
> 下一步需要把它部署到 HTTPS（或打包成 iOS App）。

第一次打开可以先点「载入 26 件示例试试」，熟悉流程后再录自己的衣服。
在「我的 → 天气」里填城市，会调 open-meteo 的免费天气 API（无需 Key），把今天的体感温度带进「今天穿什么」。

## v0.1 做了什么

- **今天**：温度滑块（-10～38℃）、场合 chip、自然语言要求（`想穿 12 号`、`不要裙子`）、一键搭一套
- **衣橱**：拍照 / 相册录入（压到 900px JPEG 存本地）、名称/类别/颜色/厚薄/场合/备注、搜索、分类筛选、编辑、删除
- **搭配结果**：换一套、逐件「换」（只允许换同类别）、存进图鉴、今天穿这套
- **图鉴**：保存的搭配、穿过次数、今天穿这套、删除
- **我的**：城市天气、导出/导入 JSON 备份、示例衣橱、清空数据
- **今日生活小签**：8 条吃/睡/穿/住的小知识，给后续「生活说明书」占位
- PWA manifest、图标、service worker（HTTPS 环境生效）

## 搭配逻辑（目前是规则，不是大模型）

- 温度 → 目标厚薄档位 `tempPlan()`；按厚薄差、场合匹配、最近 3 天是否穿过打分
- 上装 + 下装，或连衣裙；≤21℃ 会加外套；鞋、配饰尽量补上
- 指定「12 号」（衣橱卡片左上角的编号）会强制选那件；「不要裙子 / 不要外套 / 不要羽绒」会排除
- 缺上装/下装时会提示缺什么，不会硬搭
- 单测：`node tests/logic.test.mjs`（13 条，覆盖温度档、指定单品、排除、换一套、缺件）

## 自动化测试

先起好 `server.mjs`，再跑：

```bash
node tests/logic.test.mjs   # 纯逻辑单测，不依赖浏览器
node tests/smoke.mjs        # 用无头 Chrome 走完整流程并截图到 /tmp/ys-smoke
```

smoke 覆盖：空状态 → 载入示例（26 件）→ 14℃ 搭一套 → 换一套 → 换一件 → 存图鉴 → 今天穿这套 → 图鉴 → 衣橱 → 编辑页 → 搜索 → 添加单品 → 我的。

## 数据 & 隐私

- 所有照片、单品、图鉴、穿着记录只在当前浏览器的 IndexedDB 中，不上传服务器
- 换浏览器、清网站数据会丢 → 「我的 → 导出备份」存一个 JSON，可以再导入
- 天气请求会把城市名发给 open-meteo.com（免费、无需账号）

## 还没做（下一步的候选）

1. 接视觉模型：拍照自动识别品类/颜色/厚薄，自动抠图（目前要手动选）
2. 用大模型生成搭配理由 / 学习灵感截图风格
3. AI 试穿（贵、慢，且「模特上身」不是本人，放第二期）
4. 生活模块：蛋白质计算器、今天吃什么、今晚被子/空调建议
5. 自定义域名；再考虑 Capacitor 打包成 iOS App

## 上线前要记得的事

- 公开上线不能只靠「体验版」：需要企业/个体工商户主体、ICP 备案、隐私政策，
  含 AI 生成能力还要「深度合成」类目与算法备案材料（个人主体拿不到）
- 营养 / 健康内容要引权威来源，并写清不适用人群与就医提示
- 应用商店 Android/iOS、支付、会员体系都需要另外的合规准备
- 定价、会员、按次 AI 额度等盈利方式见对话里的建议

已上线 GitHub Pages（HTTPS）：Service Worker 和离线缓存生效。
