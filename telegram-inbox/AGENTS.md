# AGENTS.md

## 运行与验证

- 启动：`node server.js`（读取根目录 `.env`，SQLite 落在 `DATA_DIR`，默认 `./data`）
- 测试：`node --test`（全量，约 3 秒）；单文件 `node --test test/snapchat.test.js`
- 改前端后无需构建步骤，直接刷新 `/app`
- 手工冒烟：`DATA_DIR=/tmp/x PORT=3997 ADMIN_PASSWORD=testpass123 SNAPCHAT_ENABLED=true node server.js`，
  然后用 curl 登录 `POST /api/auth/login` 拿 cookie 调接口

## 结构要点

- 只有一个共用收件箱：所有渠道（Bot、Cloud API、个人号）的会话都在同一个列表里，个人号会话靠 `account_id` 标记来源号
- 渠道账号池：`channel_accounts` 由管理员独占管理（`/api/accounts*` 全部 `requireAdmin`），同一渠道可挂多个号；`shared` 字段恒为 1（历史遗留），新会话 `assignee_id` 为空，由管理员分配
- 会话过滤集中在 `src/store.js` 的 `applyAccountFilter`（按 `accountId` 筛选），员工固定只能看 `assignee_id = 自己`
- 旧数据迁移：`src/db.js` 的 `migrateChannelAccounts`（去掉 `UNIQUE(channel, owner_id)`）与 `migrateAccountsToAdmin`（账号归属改为管理员、`shared=1`），每次启动幂等执行
- 个人号渠道实现：`src/telegram-user.js`（MTProto）、`src/whatsapp-web.js`（Baileys）、`src/snapchat.js`（Playwright 驱动 web.snapchat.com）
- 前端是单文件 `public/app.js` + `public/index.html`，没有打包器
- 非管理员只能看 `assignee_id = 自己` 的会话（`listConversations`），会话详情权限见 `accessibleConversation`

## 本机部署（Agent Canvas 环境）

- 对外地址走 work host 的 12000 端口；服务用 `nohup node server.js >> logs/server.log 2>&1 &` 常驻，无 systemd
- `.env` 权限 600，含 `ADMIN_PASSWORD`；`.gitignore` 已忽略 `.env` 与 `data/`
- Snapchat 渠道依赖 `playwright`（未写入 package.json，用 `npm i --no-save playwright` 安装），
  并设 `SNAPCHAT_BROWSER_EXECUTABLE=/usr/bin/chromium` 复用系统 Chromium，避免下载浏览器
- Snapchat 首次登录需要可视化浏览器，无头环境无法扫码，需在有界面的机器上登录后拷贝 `data/accounts/<id>/` 会话目录
