# AGENTS.md

聚合客服台（Telegram / WhatsApp / Facebook 账号池）后端 + 前端。

## 常用命令

- 测试：`npm test`（node:test，158 项）
- 语法检查：`node --check src/<file>.js`
- 生产服务：`systemctl restart telegram-inbox`（`/opt/-/telegram-inbox`，端口 3000，nginx 反代 443）

## 生产环境（2026-12 迁到 Vultr）

- 机器：Vultr 新加坡 `139.180.128.136`，2 vCPU / 4G / 80G，Ubuntu 24.04，域名 `https://ailis.cc.cd`
- SSH：只认密钥（`/workspace/project/-/.deploy/deploy_key`），密码登录已关闭；改配置用 Vultr 网页 Console
- 旧机：阿里云吉隆坡 `47.254.194.57`（1G 内存，跑不动 Chrome），迁移后保留观察，确认稳定后再释放
- 迁移脚本：`deploy/migrate/export.sh`（旧机打包，DB 用 `VACUUM INTO` 取一致快照，整个 `data/` 都带上）→ `deploy/migrate/import.sh`（新机还原，自动清空 `FACEBOOK_CDP_URL`、装 Chrome/Playwright、健康检查）
- 迁移踩过的坑：① tar 解出来的文件属主是打包机 UID、权限 600，服务用户读不了 → 必须 `chown -R inbox:inbox`；② 路径里有 `/opt/-`，父目录 700 会让 systemd 的 `WorkingDirectory` 报 `200/CHDIR` → `chmod 755 /opt/-`；③ `npx playwright install` 要在项目目录里跑，否则 cwd 落到 `/root` 被拒
- 内存够用后不再需要 CDP 远端浏览器：`FACEBOOK_CDP_URL` 留空，`FACEBOOK_BROWSER_EXECUTABLE=/usr/bin/google-chrome`（系统 Chrome 159）

## 部署流程（必须遵守）

本地 `tar`（排除 `data`、`node_modules`、`desktop`、`public/downloads`、`.env`、`*.bak-*`）→ SFTP 到 `/tmp/deploy.tgz` → 解到 `/tmp/stage` → `sudo diff -rq` 确认只多不少 → 备份 `/opt/-/backup-*.tgz` → `sudo cp -a /tmp/stage/. /opt/-/telegram-inbox/` → `sudo chown -R inbox:inbox` → 重启 → 验证 `api/health`、`/app`、日志。

## 媒体链路

- Telegram 媒体**不落盘就靠实时回源**，服务器到 `api.telegram.org` 会间歇性抖动（历史上 24h 内 115 次失败），因此：
  - `src/telegram.js` `withRetry()` 只重试 `NETWORK_ERROR` / `BAD_RESPONSE` / `FILE_ERROR`，`API_ERROR`（如 file is too big）不重试。
  - 入站媒体在 `ingestUpdate` 后异步 `cacheInboundMedia()` 落盘到 `data/inbound-media`，写 `meta.localFile`，完成后广播 `message.updated`；外发媒体在 `sendMedia` 直接落盘 `data/outbound-media`。
  - `GET /api/messages/:id/media` 优先读本地文件，Telegram 渠道本地缺失才回源。
  - Bot API 只能下载 20MB 以内的文件，超出的文档永远 502（`MEDIA_MAX_BYTES`）。
- 前端 `appendImagePreview()` 首次失败自动重试一次，仍失败显示「图片加载失败，点击重试」。

## 已知坑

- `src/groups.js` 等生产文件是 600 权限，`diff` 必须加 `sudo`。
- 渠道账号（`channel_accounts`）与用户表（`users`）解耦，删除用户不影响 bot 收消息。
- 「平台信息 → 二维码」（`site.contact.qr`）：填图片地址直接当 `src`；填 `https://t.me/xxx` 这类链接由 `/api/site/contact/qr.png` 现生成 PNG（公开接口，登录页要能取），换链接靠 `?v=<sha1>` 自动刷新。别把链接直接塞进 `<img src>`，会变裂图。

## 数据大屏

- 入口：顶部「数据」按钮（`#statsBtn`）、访客页 `#viewerScreenBtn`；大屏内 `≡` 进旧明细弹窗、`×` 或 ESC 关闭。
- 文件：`public/screen.css`、`public/screen.js`，DOM 在 `public/index.html` 的 `#screenBoard`。
- 接口：`GET /api/stats/screen`（`requireAuth`，统计员可用），一次返回线索/账号/会话/套餐/邀请码/功能开关，按角色与分组隔离。
- 统计员（推广）只看本组挂的号：`accounts.listForGroup()`，不下发 session/凭据/邀请码（邀请码能开管理员账号），前端「推广账号」表格和访客页都用这份数据。
- `screen.css` 和 `style.css` 一样在 `/app` 里**内联**，避免跨境链路丢静态请求导致大屏没排版。
- 坑：绝对定位的装饰伪元素（如 `.screen-top::before` 那条横线）会盖住同层按钮的点击，必须写 `pointer-events: none`；批量改 CSS 别用正则会吃掉 `@keyframes` / `@media` 的花括号头，改完用 `test/app.test.js` 里的大屏用例兜底。

## 角色与分组

- 超管（`super_admin`）：无分组，看全站，建分组和组长。`POST /api/users` 里选「管理员（组长）」+ 分组时，会同步 `setGroupLeader`，分组卡片立刻显示管理员。
- 组长（`admin`）：必须有 `group_id`，否则上号会报「你还没有被加入分组」。上号自动挂本组，只能建本组的客服和统计员。
- 统计员 / 推广（`viewer`）：由组长在「团队 → 新增成员」里建，自动落到组长所在分组；只读，看本组账号、进人、重复，看不到会话、凭据和邀请码。
- 上号权限（`b10757a` 之后）：`super_admin` 只做配置，**不能上号**（`createAccount` / `beginLogin` / `logout` / `reconnect` / `importSession` 全 403）；`admin|agent|viewer` 是「组长级」，都能上本组的号，号自动归本组。服务层用 `LEADER_ROLES` / `isLeader()`，路由层用 `requireLeaderOrAdmin`（超管保留只读和改分组）。`GET /api/accounts`、`/api/users`、`/api/groups` 对组长级开放；没分组的组长级用户在 `/api/users` 里只看得到自己。
- 前端对应 `isGroupLeaderUser()`（`public/app.js`）控制 `#accountsBtn`、上号弹窗、`loadLeaderChannels()`（组长级走 `/api/accounts` 渲染，不能调 `/api/admin/diagnostics`）。
- 没分组的统计员看不到任何账号（`listForGroup` 返回空），前端提示「你的账号还没加入分组」。

## Facebook 网页渠道（浏览器驱动，原 Snapchat 已下线）

- **Snapchat 渠道 2026-12 整体下线**：`src/snapchat.js`、`scripts/snapchat-login.js`、前端入口、`SNAPCHAT_*` 配置全部删除；DB 的 `channel_accounts.channel` CHECK 里仍保留 `'snapchat'`，只是为了不重建生产表、兼容历史行，不要再往里加号。
- 下面的经验原本是在 Snapchat 上踩出来的，Facebook 走同一套 Playwright + CDP 逻辑，结论通用（代码里对应的变量名已换成 `FACEBOOK_*`）。

- 用 Playwright 驱动真实 Chrome（`FACEBOOK_BROWSER_EXECUTABLE`），必须传真实 Chrome UA：这些网页版会拒绝 `HeadlessChrome`，返回 `Browser not supported`，登录状态再好也进不去。
- 登录 cookie 会轮换（`__Host-sc-a-auth-session` 等），连上后必须把 `context.storageState()` 写回 `storage-state.json`，否则重启即掉登录。
- 实测 DOM：会话列表 `[role="listitem"]`，标题在 `[role="button"]` 的 `aria-labelledby="title-<uuid>"`，会话 id 就是这个 uuid；消息是 `li:has(> header time)`，正文 `span[dir="auto"]`，自己发的 header 是 `ME`。
- 左侧「开启通知」横幅（`div.UriZL`）会拦截点击，打开页面后要关掉。
- 打开过的会话会常驻内存，轮询只看列表预览、有新消息才点进去，否则 DOM 越跑越大。
- **实测结论（2026-12，生产 47.254.194.57）：894MB / 2vCPU 跑不动 Snapchat 网页版。** 数据：
  - Chrome（本项目参数，单渲染进程、图片关）：RSS 288~411MB；冷启动 `goto` 60s+，会话列表 120s 内出不来 → 连接被判「没有进入聊天界面」。
  - Firefox（Playwright 构建，`dom.ipc.processCount=1`、图片关）：加载后 RSS 445MB，机器 load 冲到 16~21。
  - `--single-process --no-zygote`：Chrome 158 直接崩，Playwright 报 `Target page, context or browser has been closed`，不能用。
  - 同一份 `storage-state.json` 在内存充裕的机器上 20s 就渲染出 3 个会话，说明 cookie 有效、问题纯在资源。
  - 结论：要 ≥2GB 内存（建议 4GB），或把浏览器放另一台机器用 CDP 连。已做的缓解：4G `/swapfile`、apt 定时任务限流（`CPUQuota=40%`+`Nice=19`）、`OOMScoreAdjust=-600`、浏览器 20 分钟回收（`FACEBOOK_RECYCLE_MINUTES`）、图片/媒体/字体请求拦截、登录检查窗口 120s、导航超时 90s。
- 内存门槛：Chrome 稳定工作集约 250~300MB，加上 node 与系统，1GB 档机器是临界值。**同一时刻只能跑一个浏览器**——两个同时开必崩，页面变成 Snapchat 的「Oops! Something went wrong…」，`waitForSelector` 超时、找不到输入框，看着像登录失效，其实是内存。服务器侧的配套：
  - 磁盘 swap（`/swapfile` 4G，已写进 `/etc/fstab`；zram 2G 之外再加真实 swap，zram 压缩不增加容量）；
  - `FACEBOOK_MIN_AVAILABLE_MB=300`；
  - systemd drop-in `/etc/systemd/system/telegram-inbox.service.d/oom.conf` 设 `OOMScoreAdjust=-600`，让内核优先杀 Chrome 而不是 node 服务（Chrome 被杀会自动重连）。
### 远端浏览器（CDP）模式：本机内存不够时用这条

- 服务器 `.env` 设 `FACEBOOK_CDP_URL=http://127.0.0.1:9222`，浏览器跑在别的机器上，服务器只做业务（实测 CDP 模式在 894MB 机器上内存占用几乎为零，会话/消息照常同步）。
- 用户机器上开 Chrome（必须带 `--user-data-dir`，否则 `--remote-debugging-port` 不生效）：
  - Windows：`"C:\Program Files\Google\Chrome\Application\chrome.exe" --remote-debugging-port=9222 --user-data-dir=%LOCALAPPDATA%\fb-cdp --window-size=1000,700`
  - macOS：`/Applications/Google\ Chrome.app/Contents/MacOS/Google\ Chrome --remote-debugging-port=9222 --user-data-dir=$HOME/fb-cdp`
- 隧道（用户机器执行，把服务器上的 9222 转到本机）：`ssh -N -R 9222:127.0.0.1:9222 admin@47.254.194.57`
- **绝不要把 9222 暴露到公网**：CDP 端口等于那台机器上 Chrome 的完全控制权。
- CDP 模式下的行为差异：跳过本机内存门槛、跳过「内存不足触发回收」（只按 `FACEBOOK_RECYCLE_MINUTES` 时间回收）、连不上时每 60 秒重试且不放弃（隧道随时开都能自动连上）。
- UA 用远端 Chrome 的真实版本号（`browser.version()`）拼，仍然不能用 HeadlessChrome。
- **CDP 模式下永远不要调 `browser.close()`**：那会把对方机器上的 Chrome 整个关掉（实测踩过，用户浏览器被关）。只能关自己创建的 context，然后丢引用。
- **发送前要等输入框挂载**：点开会话后 `div[contenteditable="true"][role="textbox"]` 大约 1.5s 才出现，固定等待就断言必然偶发失败；现在最多等 8s，失败再关遮罩重点一次会话等 15s。发送期间暂停轮询，避免轮询把页面点走。
- **隧道掉线必须自愈**：远端 Chrome 被关或隧道断掉时 `page` 直接失效，轮询会一直报 `Target page, context or browser has been closed`。服务侧在轮询错误里用 `isConnected()` 判断，丢掉失效会话后 `scheduleReconnect()`，远端模式每 30 秒重试且不设上限。实测：杀掉远端 Chrome → 30 秒一轮报「连不上远端浏览器」，重启 Chrome → 10 秒自动连回。
- Windows 客户端脚本在 `deploy/windows-cdp/`（`fb-cdp.bat` 起 Chrome + 自动重连隧道，`install-autostart.bat` 开机自启，`README.txt` 中文说明）。
- 专用 key 用受限写法挂在 `~admin/.ssh/authorized_keys`：`restrict,port-forwarding,permitlisten="127.0.0.1:9222",permitlisten="localhost:9222",command="/bin/false"` —— 只能做这一个转发，不能开 shell。**两个 permitlisten 都要写**：Windows 客户端用 `-R 9222:...` 时申请绑定的是 `localhost`，只写 `127.0.0.1` 会被拒（`TCP forwarding request denied`）。
- 客户端命令固定用 `-R 127.0.0.1:9222:127.0.0.1:9222`，别用 `-R 9222:...`。
- 排障：客户端只报 `Error: remote port forwarding failed for listen port 9222`，真正原因要去服务器看 —— `sudo journalctl --since -10min | grep -iE 'refused|bind .*9222'`。常见两种：
  - `bind [127.0.0.1]:9222: Address already in use` → 之前的会话没退干净，`sudo ss -ltnp | grep 9222` 找到 `sshd: admin` 的 pid，`kill` 掉即可（客户端会自动重试接上）。
  - `TCP forwarding request denied` → `permitlisten` 不匹配，见上一条。

- 判断「登录失效」还是「内存不足」：把 `storage-state.json` 拷到内存充裕的机器上，用普通 Playwright 打开 `facebook.com/messages`，能看到会话列表说明 cookie 有效。
