# 仓库上下文（给后续会话看）

## 生产环境

- 站点：https://ailis.cc.cd ，代码在服务器 `/opt/-/telegram-inbox`，服务名 `telegram-inbox.service`，用户 `inbox`。
- 生产分支：`feat/admin-channel-account-pool`（比本仓库 `telegram-inbox/` 里的快照新很多：多了工单池、桌面端、多 Bot、分享卡片）。
- **不要**把本仓库 `telegram-inbox/` 的旧代码覆盖到服务器，会回退掉这些功能。改线上请在服务器上改，或基于生产分支改。
- 线上支持渠道：`whatsapp_web`、`telegram_user`（飞机号）、`telegram_bot`、`snapchat`。
- 渠道账号只有 `role = admin` 能管理；线上只有 `biegege` 是管理员，`admin1~4` 是客服角色。

## 分支 feat/snapchat-channel

基于生产分支做的 Snapchat 渠道，代码在 `/workspace/server-src/-`（clone 出来的工作副本）。

- `src/snapchat.js`：Playwright 驱动 web.snapchat.com，轮询会话抓私聊文本、回复。
- 登录：Snapchat 网页版没有二维码。在**有图形界面的电脑**上跑 `node scripts/snapchat-login.js` 生成 `storage-state.json`，管理员在「管理 → 渠道账号」给对应账号点「上传登录状态」。
- 新接口：`POST /api/accounts/:id/session`（仅管理员，body `{ storageState }`）。
- DB：`channel_accounts` 的 CHECK 已加 `snapchat`，迁移会重建表并保留已有账号与会话。
- 配置：`SNAPCHAT_ENABLED`、`SNAPCHAT_BROWSER_EXECUTABLE`、`SNAPCHAT_SELECTORS`、`SNAPCHAT_POLL_MS`、`SNAPCHAT_HEADLESS`。
- 已在 2026-12-01 部署到线上（未走 GitHub，直接拷文件到 `/opt/-/telegram-inbox`，服务器工作区因此是 dirty 状态）。

## 测试

- 生产分支：`cd telegram-inbox && npm test`（node --test）。
- 加 Snapchat 后全量 88 条通过（新增 10 条）。

## 线上 Snapchat 运行环境（已配好）

- playwright 装在 `/opt/-/telegram-inbox/node_modules`（`npm i --no-save`，不进 package.json）。
- chromium 用 playwright 自带版本，路径 `/var/lib/telegram-inbox/.cache/ms-playwright`。
- 系统依赖已用 `playwright install-deps chromium` 装好；系统账户 `inbox` 的 HOME 是 `/home/admin`（不可写），所以：
  - systemd drop-in `/etc/systemd/system/telegram-inbox.service.d/playwright.conf` 设置了 `HOME` 和 `PLAYWRIGHT_BROWSERS_PATH`；
  - 手动跑 node/npm 时要显式带 `HOME=/var/lib/telegram-inbox`。
- 机器只有 894MB 内存，已加 1GB swap（`/swapfile`，写进 `/etc/fstab`）。
- `.env` 已加 `SNAPCHAT_ENABLED=true`、`SNAPCHAT_POLL_MS=5000`；改前备份在 `/opt/-/telegram-inbox/data/backups/pre-snapchat-*.db` 与 `/tmp/env.bak.*`。

## 2026-12-01 交接状态（暂停，等新服务器）

### 线上现状
- `SNAPCHAT_ENABLED=false`（已主动关闭），避免 Chrome 把 894MB 的机器拖死。
- 服务器已装官方 `google-chrome`（158.0.8127.88），`.env` 里有 `SNAPCHAT_BROWSER_EXECUTABLE=/usr/bin/google-chrome`。
- 服务 `telegram-inbox` active，`/api/health` 200；Telegram 渠道正常。
- VNC 相关（Xvfb/x11vnc/websockify、nginx `/vnc/` 反代、basic auth 文件）**已全部拆除**，不要再装回来：带界面浏览器会压垮这台机器。

### 为什么暂停（实测结论，不是猜测）
拿已上传的 `storage-state.json`（40 个 cookie，含 `__Host-sc-a-auth-session`、`sc-a-dbsc-session`）在服务器上用官方 Chrome 探测：
- 页面能打开 `https://www.snapchat.com/web/`，标题正常；
- 但 DOM 只有约 90 个节点、正文为空、**0 个 API/GraphQL 请求**，登录框与聊天列表都没渲染；
- 探测过程中 Chrome 被 OOM 杀掉（`Target page, context or browser has been closed`）。
- 机器 2 核 / 894MB，Chrome 一开 load 冲到 6~7；日志里 Telegram API 也间歇连不上（大陆网络）。

结论：Snapchat 网页版在这台机器上跑不起来，与登录状态无关。

### 代码位置
- 分支 `feat/snapchat-channel`（**已推 GitHub，未开 PR**），最新提交 `3e91ff5`：
  - 修 `connect()` 竞态（`Cannot read properties of null (reading 'isLoggedIn')`）——改用局部 `session` 引用 + 空值保护；
  - `isLoggedIn()` 改为 45 秒内轮询；失败信息带当前页面 URL。
- 测试：`node --test` 88/88 通过。
- 服务器 `/opt/-/telegram-inbox/src/snapchat.js` 已同步该修复。

### 用户侧已有产物
- 本机登录脚本已发布到 `https://ailis.cc.cd/snapchat-login.js`（源文件在服务器 `public/snapchat-login.js`），用 `channel: "chrome"` 走本机正版 Chrome。
- 已上传的登录状态：`/opt/-/telegram-inbox/data/accounts/snapchat/4-6a13bd4a-4a6f-42ac-a498-aa7fee664562/storage-state.json`（会过期，恢复前需重跑 `node login.js`）。

### 换服务器后的恢复步骤
1. 新机（建议 2 核 4G，香港/新加坡/日本，Ubuntu 24.04）跑 `telegram-inbox/deploy/setup.sh`。
2. **第一件事**：装 `google-chrome`，用 `headless: true` 打开 `web.snapchat.com`，确认 DOM 有内容、有 API 请求、能出现登录框 —— 过不了就说明 IP 被风控，改走本机 agent 方案。
3. `rsync` 老机 `data/inbox.db`、`data/accounts/`、`.env` 到新机。
4. 起服务自测 → DNS 切 A 记录 → certbot 签证书 → 打开 `SNAPCHAT_ENABLED=true`。
5. 老机观察 3~5 天再释放。

### 踩过的坑（省时间）
- `pkill -f "xxx"` 会匹配到执行它的 shell 自己，杀进程要用脚本文件或 `pkill -x`。
- 手工跑 node/npm 必须带 `HOME=/var/lib/telegram-inbox`，否则 Chrome 写 `.local` 失败直接崩。
- Playwright 自带 Chromium 会被 Snapchat 拒（`Try another browser`），**只能用官方 Chrome**（`channel: "chrome"` 或 `executablePath`）。
- `node --test test/` 会当成文件解析报错，用 `node --test`。
