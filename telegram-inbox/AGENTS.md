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

## Facebook 渠道：秒发秒收（2026-12 优化，2 核机器上跑通）

目标：客服点开会话后，发送 <2 秒、收到新消息 <3 秒，不靠加机器。

架构（`src/facebook.js`，共 3 个标签页）：

1. **列表页**（常驻 `/messages/t/`）：只读 DOM，不重载。`ensureListPage()` 用 `new URL().pathname` 判断是否还在列表页——早先用正则 `\/messages\/t\/` 判断，列表页 URL 本身就命中，导致每轮整页重载（6 秒白等）。
2. **工作页**：抓取非活跃会话用，抓完 `goto("about:blank")` 停掉，别让 FB 在后台烧 CPU。
3. **发送页**：发送专用，独立队列；客服点开会话时（`POST /api/conversations/:id/read` → `accounts.warm()`）提前把它导航到该会话，真正发送时只差输入+回车。

关键实现：

- **热会话热读**：发送页停在某会话时，`fetchMessages()` 直接读它的消息区（30-100ms），不再重新加载；`hotThreadId()` 暴露给 service，每轮轮询都读一次 → 活跃会话收消息 ≈ 轮询间隔（1.2s）。
- **发送**：`keyboard.insertText()`（不要逐字 `type`，25ms/字太慢）+ `Enter`，失败再点发送按钮；轮询输入框清空确认，别用固定 sleep。
- **方向判断**：FB 消息行没有 aria 标记，用几何位置——气泡右边距 < 左边距 = 我方发出（`mainRect.right - rect.right < rect.left - mainRect.left`）。早先用 `justifyContent` 判断，永远判成 "in"，导致自己发的话变成"客户发来的"。
- **去重**：发送路径用 `fb-out-<ts>` 入库，轮询用 `stableMessageId()`，两者不同 → 同一条消息进两次。靠 `recentOutbound` Map（发送时记内容，10 分钟内轮询跳过同内容 out 消息）+ store 里 5 分钟 out 去重窗口。
- **变更检测**：列表 `activity` 用 `innerText`（`textContent` 没有换行，解析全空）；比较时把数字换成 `#`，"5分钟前→6分钟前"不算新消息；"刚刚/分钟"这类新鲜活动即使预览没变也抓（客户连发同样的话）。
- **状态持久化**：`thread-state.json` 存 `fetchedAt/activityKey`，重启后不再全量重抓 16 个会话。
- 其他：viewport 900x620、注入 CSS 关动画、路由拦截图片/媒体/字体、发送期间暂停轮询（`sending` 计数）。

实测（Vultr 2 vCPU）：发送 0.7-2s，活跃会话收消息 1.2-2.5s，空闲轮询一轮 30-100ms，load 6.4 → 2.3。

FB 登录：会话 cookie（`c_user`/`xs`）失效时页面跳 `/login`，profile 里的 cookie 会被 FB 删掉，只能重新导出 cookie 覆盖 `data/accounts/facebook/<id>/storage-state.json` 再重连。

### 掉线韧性（2026-12 第二批）

- **待发队列**：FB 发送失败（`NOT_CONFIGURED` / `SEND_FAILED` / `INVALID_INPUT`）时，`POST /api/conversations/:id/messages` 返回 **202 + `queued:true`**，消息以 `delivery_status='failed'` 入库（`meta.queued`），前端提示「已保存，恢复后自动补发」。`src/facebook.js` 的 `flushFailed()` 每 30 秒扫一次 24 小时内的 failed 消息（一次最多 3 条，失败即停，避免刷屏），发成功后置 `sent` 并广播 `message.updated`。手动重发：`POST /api/messages/:id/retry`。附件（`sendMedia`）目前不进队列。
- **掉线不放弃**：`scheduleReconnect()` 识别登录类错误后不再受 `MAX_RECONNECT_ATTEMPTS` 限制，固定 10 分钟重试一次——管理员重新导入 cookie 后服务自己接上，不用重启。
- **告警**：`src/ops.js` 的 `accountProblems()` 已覆盖 `facebook`，掉线超过 grace（默认 2 分钟）会推 Telegram 告警，文案带「需要重新导入 cookie」。
- **自适应轮询**：`lastActivityAt` 在发送、`warm()`、补发时刷新；闲置超 5 分钟轮询间隔从 `FACEBOOK_POLL_INTERVAL_MS`（1.2s）降到 5s，省 CPU 也少给 FB 送自动化特征。
- **反自动化**：启动参数加 `--disable-blink-features=AutomationControlled`，`addInitScript` 抹掉 `navigator.webdriver`/`languages`/`plugins`。
- **前端在线状态**：`public/app.js` 每 60 秒拉 `/api/accounts`，`activeChannelConfigured()` 会因账号 `running=false` 返回 false → 复用 `#telegramWarning` 红条并禁用输入框。
- **注意 Messenger 的 markdown**：输入 `__文本__` 会渲染成粗体、`_文本_` 变斜体，发测试消息时别用下划线/星号包裹（曾用 `__QUEUE_TEST__` 测试，客户看到的是粗体 `QUEUE_TEST`）。
- **FB 支持撤回**：会话里悬停消息 → `aria-label="更多操作"` → 菜单项「撤回」→ 确认。`src/facebook.js` 的 `deleteMessage()` 目前仍抛 `NOT_SUPPORTED`，需要时可按这个路径实现。

### 防掉线（2026-12 第三批）

FB 一天踢三次登录，除了 cookie 本身失效，服务自己的行为也在"自证是机器人"。改的是行为特征，不是功能：

- **开会话频率是最大的机器人特征**。原来的 `fresh` 判断把"34分钟"也算新鲜，每个会话每 45 秒重开一次（≈120 次/小时）；空读取失败还会 1.2 秒一次连开 3 次。现在：
  - `isFreshActivity()` 只认 ≤1 分钟（刚刚/秒/1分钟）
  - 预览文本变了（真来新消息）→ 间隔 2 秒就抓；只是"未读/刚发过"→ 60 秒才看一次
  - 空读取失败 → 8 秒后再试（`nextTryAt`），不再连环开
  - 预览最后一条是"你: ..."（自己发的）→ 直接跳过，不开会话
  - 全局兜底：一分钟最多开 15 个会话
- **轮询加抖动**：固定 1.2 秒的节拍太机械，`nextPollDelay()` 加 0-350ms 随机。
- **cookie 自动续期**：FB 会不停轮换 `xs`/`datr`，`snapshotCookies()` 每 5 分钟把浏览器里的 cookie 写回 `storage-state.json`（只在 `c_user` 还在时才写），重启时不用再找管理员导入。
- **掉登录必须被识别**：列表返回 0 个且 URL 是 `/login`、发送时发送页停在登录页、首次轮询失败，三种情况都会 `handleLoginLost()`：`running=false` + 停轮询 + 关浏览器 + 10 分钟后自探。之前只会静默返回 0 个，UI 还显示在线。
- **导入提示**：上传登录状态弹窗里写明"别退出登录、别在别的设备重复登录、导出线路尽量和服务器同地区（新加坡）"。

实测开会话频率：~120 次/小时 → 稳定期个位数/小时。

### 漏消息修复（2026-12 第四批）

现象：客户发了消息，界面一直不来，但服务显示在线、列表预览明明变了。根因有四个，都在接收链路：

1. **加密会话渲染慢**：点开会话后输入框 0.5 秒就出现，但消息要 2-3 秒才解密出来。原来固定等 600ms 就读，读到 0 条。
2. **读 0 条仍标记已读**：`emptyButHasPreview && attempts < 3` 之后会走"成功"分支写入 `activityKey`，消息被永久标记成已读，再也不会重抓。
3. **同文本消息撞 ID**：`stableMessageId(conv, direction, body, occurrence)` 里 occurrence 只按本次读取结果计数，客户重复发同一句话时算出的 ID 和历史上的一样，`INSERT OR IGNORE` 静默丢弃。
4. **热会话（发送页）兜底缺失**：正在聊的会话由发送页热读，热读没读到新消息时也会把预览记成已读，工作页又因为 `id === hotId` 直接跳过。

修复：

- `fetchMessages` 读之前 `scrollMessagesToBottom()`，并轮询等消息渲染（最多 4.5s）
- `previewMatchesRows(activity, rows)`：只比**最后一条**，方向和"你:"前缀都要对上；占位预览（`?` / 端到端加密提示）不算真实消息，直接放过
- 读不全就退避重试 8s→16s→…→5min，最多 6 次后告警放弃，**绝不标记已读**
- `ingestThreadMessages` 用游标：先在库里找最后一条消息在本次读取结果里的位置，之后的才算新消息；occurrence 从库里已有条数往上加，不再和历史重复行撞 ID。注意 `conversation.id` 是 FB 会话号，要先用 `chatKeyFor()` 映射成数据库主键
- 热会话读不全（`hotComplete` 为假）不再 settle，交给工作页打开兜底

验证：07:05 丢失的那条英文消息已补回（DB 46801）；重复组 0；3 分钟内开会话 4 次（其中 2 次是读不全会话的退避重试）。

## 图片收发（2026-12 第五批）

**收图**（`src/facebook.js`）
- 之前为省 CPU 把 `image` 请求全 abort，加密会话的图连解密后的 blob 都拿不到 → 现在只拦头像/表情（`t39.30808-1`、`rsrc.php`、`static.xx.fbcdn.net`），消息图片放行。
- FB 收到的图渲染成 `data:image/...;base64`，且**没有 `div[dir=auto]` 文本节点**，行选择器扫不到 → 在文本行之外补"纯图片气泡"，按 DOM 顺序插回消息序列；方向用图片自身矩形判断（外层容器是整行宽，永远判成"收"）。
- 取字节三条路：`data:` 直接 base64 解码；`blob:` 在页面内 `fetch` 转 base64（加密图只有这条路）；`https://scontent` 用 `context.request.get`（不受页面 route 拦截）。
- 入库 `message_type='photo'`，文件落 `data/inbound-media/`，走现有 `/api/messages/:id/media`。

**发图**（`sendMedia` + `sendAttachment`）
- Messenger 的图片入口是隐藏的 `input[type=file]`，`setInputFiles` 塞文件后**必须点 `[aria-label="按 Enter 键发送"]`**——直接按回车只会把图挂在输入框里不发出。成功标志是 `[aria-label="移除附件"]` 消失。
- 实测 3.2-4.9s/张（含打开会话与 FB 上传），文件落 `data/outbound-media/`。

**去重规则（重要变更）**
- 入库改成**按内容去重**，不再用"游标 + 出现次数"算 ID：图片用字节 SHA1，文字用 `direction+body`。
- 原因：客户重发同一句话时会和库里旧行撞 ID 被静默丢弃（就是"卡住"的真凶）；图片排在最后一条文字之前也永远补不进来。
- 代价：完全相同的文字/图片只留一条。测试 `test/facebook.test.js` 已同步改。
- 自己发的图会被线程读回来：发送时把字节哈希和页面 `src` 哈希写入 `data/facebook-sent-images.json`（24h TTL），读取时命中就跳过，重启不丢。

## FB 消息识别精准度（2026-12 第六批）

**问题**：客户只发了一句「嗨 你在吗」，会话里却同时多出一张图，而且图片时间显示成"刚刚"。

**根因**
- 图片消息在 FB 里**没有 `time[datetime]` 节点**，`createdAt` 只能退化成"读到的那一刻"，所以几分钟前的老图会被排到最新。
- 同一张图 FB 会按视口渲染多份（缩略图 / 原图，分辨率不同），用**字节哈希**做消息 ID 时两份哈希不同 → 同一张图存成两条。

**修法**：用每条消息外层自带的 aria-label 做身份
- 形如 `Enter，消息由Joe Robert发送于15:56：附加了一张图片` / `消息由你发送于11:16：…`。
- `messageKeyFromLabel()` 用 `会话+方向+label` 算 ID → 换分辨率、重发都能正确区分。
- `sentAtFromLabel()` 从 label 里取 `HH:MM` 当入库时间（标签没有日期，跨零点时往前挪一天）。
- 方向也从 label 判：`消息由你发送于` = out。
- 取 label 要**从消息容器往下找**（`labelledEls` + `contains`），因为 label 元素不一定是 img 的祖先，单纯爬 `parentElement` 找不到。

**三重去重**（缺一不可）
1. label ID —— 跨次读取去重；
2. 内容哈希 `contentHash`（写进 meta，`meta_json LIKE` 查）—— 同一次读取里同一张图的两份渲染；
3. 我方图片时间窗（±3 分钟，`existsOwnPhotoNear`）—— 自己从台子发的图被 FB 重新编码后读回来，字节哈希对不上。

**代价**：`in` 方向的消息不再按内容合并，客户在不同时间重发同一句话会存两条（这是对的）；`out` 仍按内容去重。

## 分组卡片界面（2026-12 第六批）

`renderGroups()` 重写：原来所有控件挤在一个 flex 行里（分配规则和"停用/删除"并排），现在按功能分区：

`标题行（组名 + 状态 + 停用/删除）` → `管理员/成员/客服 概览` → `套餐与期限` → `管理员` → `本组接单号` → `接待规则` → `邀请码`

样式类：`.group-section` / `.group-section-title` / `.group-field-row` / `.group-field` / `.group-field-actions` / `.group-hint` / `.group-checkline`（见 `public/style.css` 末尾）。
所有 `data-group-*` 钩子保持不变，`handleGroupAction` 不用改。

## 派单上限的坑（2026-12 第六批）

- `assignment_settings.maxActive = 0` 会被 `normalizeMaxActive` 当成 1（`base || 1`），界面上看不出差别。
- 分组没单独配 `assignment_json` 时，原来回落到**代码默认值 1** 而不是全局设置 —— 管理员改全局对分组客服无效。已改为回落到全局。

## 组长端界面与派单（2026-12 第七批）

**问题**：组长的「团队」弹窗乱；派单时下拉只有名字，看不出谁手上还有客户，只能一个个试，撞到上限才报「手上还有未结束的客户」。

**改动**
- 团队弹窗顶部加一行概览 `#teamSummary`：可接待 N 人 · 接待中 x/y · 空闲 n 人 · 未分配会话 m。
- 成员行加 `.team-load` 徽标（`接待中 3/5` / `空闲 0/5` / `已满 5/5`），数据来自 `/api/users` 已有的 `activeConversationCount`。
- 「自动分配」按角色改标题：组长看到的是「本组接待规则」，超管看到的是「平台默认自动分配」。
  组长这条链路其实一直可用：`assignmentScopeGroupId()` 对非超管返回本组 id，提交走 `PUT /api/groups/:id/assignment`。
- 会话里的客服下拉带占用：`华东（接待 3/5）`，满了置灰且标「已满」。
- 新增「派给最闲的」按钮（`#assigneeQuickBtn`）：组内接待最少且未满的人，一键派。
- `userCapacity()` 统一算上限（分组规则 → 全局 → 0）。**0 表示规则还没拿到**，调用方只显示占用、不做拦截；
  组长进页面时在 `enterInbox()` 里顺带 `loadGroups()`，避免刚登录时把所有人误判成「已满」。

**注意**：`PUT /api/groups/:id/assignment` 明确拒绝超管（「组内接待规则由本组组长设置」），
所以「分组与管理员」只给超管看，组长的规则入口在团队弹窗底部。

## 上号卡片与资料入口（2026-12 第八批）

- `channelSummaryCards()`（app.js）原来写死三张卡：Telegram Bot / 飞机号 / WhatsApp 个人号，**漏了 Facebook**，已补 `{ key: "facebook", label: "Facebook 号" }`。
  容器 `.admin-channel-summary` 是 `auto-fit minmax(150px,1fr)`，四张卡能并排，不用改 CSS。
- 会话头部「资料」按钮（`#customerBtn`）已移除。`#customerPanel`（标签 + 内部备注）和它的保存逻辑仍在，
  只是没有入口；要彻底删掉得连 `renderCustomerPanel` / `saveCustomerProfile` / `#tagForm` 等绑定一起删，
  否则 `$()` 拿到 null 会在初始化时抛错。

## 列表内直接派单（2026-12 第九批）

组长不用点开会话，直接在左侧列表把客户派给组内客服。

- `buildConversationItem()` 的容器从 `<button>` 改成 `<div role="button" tabindex="0">`：
  button 里不能再套 button，而这一行要放派单按钮。键盘 Enter/Space 仍可选会话。
- 行内新增 `.assign-chip`：已分配显示「华东 ▾」，未分配显示「派单 ▾」，点击开浮层。
  超管看没有分组的会话时不显示（和聊天头部 `canAssign` 规则一致）。
- `openAssignMenu()`：浮层列出本组客服 + 各自接待量，满了置灰，底部「取消分配」。
  点外面 / Esc / 滚动 / 缩放自动关闭；`setTimeout(0)` 之后再挂 document 监听，否则刚开就被自己关掉。
- `assignConversationTo()`：直接 `PATCH /api/conversations/:id { assigneeId }`，
  成功后 `upsertConversation` + 重绘列表 + `scheduleSidebarStats`。

**注意**：`systemctl restart telegram-inbox` 会清掉内存里的实时连接，但 session 存在 SQLite `sessions` 表里，
正常情况下不会把人踢下线；如果浏览器端登录态丢了，重新登录即可。

## 列表重绘改成复用节点（2026-12 第十批）

**症状**：`elementHandle.click: Element is not attached to the DOM`，点击偶尔落空。

**根因**：`renderConversationListNow()` 原来每次都 `list.replaceChildren()` 整表重建。
实时事件 + 5 秒兜底轮询都会触发重绘，所以行元素在「按下」和「抬起」之间可能被换成新节点：
真人偶尔点不动，自动化工具直接报元素已脱离 DOM。

**改法**
- `conversationNodeCache`（id → 节点）+ `conversationSignature()`：内容没变就复用原节点，变了才重建该行。
- `teamSectionCache`：分组头/分组容器同样复用，只更新计数和折叠态。
- `syncChildren()`：顺序没变就不动 DOM，变了才 `replaceChildren`（传入的是同一批节点对象，不算重建）。
- 选中态改由 `updateConversationSelection()` 统一维护（复用的节点不会自己改 class）。

**顺带修的**：派单浮层原来在 document 上用**捕获阶段**监听 click 来关闭，
点菜单项时菜单先被移除、再执行菜单项的处理 —— 自动化工具同样会报 detached。
现在改成冒泡阶段 + `contains()` 判断，菜单内点击不再先关菜单；菜单内部滚动也不会把菜单关掉。

## 进入会话停在聊天记录中间（2026-12 第十一批）

**症状**：点开 Joe Robert Bennett 这类带图的会话，视图停在聊天记录中间，看不到最新几条。

**根因**（两个叠加）
1. `.message-list` 有 `scroll-behavior: smooth`。`list.scrollTop = list.scrollHeight` 会走平滑动画，
   而图片是 `loading="lazy"` + 无固定高度，加载时不断撑高内容，动画目标过期，最后停在半路。
2. 图片 `load` 之后没有任何补偿，撑高多少就往下漏多少。

**改法**
- `jumpToBottom()`：临时把 `scroll-behavior` 置 `auto`，赋值后还原 —— 贴底必须瞬间完成。
- `chatPinnedToBottom` + `#messageList` 的 scroll 监听：只有用户还在底部时才自动贴底，滚上去看历史不打扰。
- 图片 `load` 回调里 `keepChatPinned()`，加载一张补一次。
- 顺带修了「加载更早消息」：原来 `renderMessages()` 是下一帧才重绘，紧接着量 `scrollHeight` 量到的是旧高度，
  恢复位置算成 0 → 视图跳到顶部。改成同步 `renderMessagesNow()` 后再量。

**验证**：本地做了对照页（smooth + 延迟加载图片，24 条消息）。
旧逻辑停在第 10~13 条，新逻辑停在 22~24 条（底部）。

## FB 消息发错人（2026-12 第十二批）

**症状**：在 proscaApp 会话里发「2」，客户没收到；Joe Robert Bennett 的会话里却出现了「2」。

**排查**：DB 里 46951「2」记在 conversation 22（proscaApp），meta.remoteConversationId=1076502332205297 也对，
说明**接口层没发错**。问题在浏览器端：FB 的发送标签页其实还停在 Joe 的会话上，字打进了那个输入框。

**根因**（`src/facebook.js` → `openConversationOn`）
```js
await target.waitForURL(/\/t\/<id>/, { timeout: 8000 }).catch(() => {});  // 超时被吞
const state = await waitForComposer(target, 8000);                        // 旧会话的输入框也算 ok
if (state === "ok") return true;                                          // 明明没切过去也报成功
```
输入框在上一个会话里同样存在，所以"有输入框"不能证明切过去了。

**改法**
- 新增 `ensureThreadOpen(target, remoteId, timeout)`：以 URL 是否命中 `/messages/(e2ee/)?t/<id>` 为准。
- `openConversationOn` 的「点列表切换」和「直接 goto」两条路径都要求地址真的命中。
- `sendMessageOnce` / `sendAttachment` 在**输入前**再确认一次，不匹配就抛
  「Facebook 没有切换到目标会话，已中止发送（避免把消息发错人）」—— 宁可发失败，也不能发错人。

**注意**：这类失败会以 `delivery_status=failed` 或报错形式出现，不会再静默记成"已发送"。

## 发错人：第二轮（2026-12 第十三批）

上一批只校验 URL 还不够 —— 用户复测仍然发错。05:30 的日志显示发送时页面地址已经是 proscaApp，
但「2」还是进了 Joe 的会话：**地址先变、消息面板和输入框后换**，那几百毫秒里输入框还连着上一个人。

**最终改法**
- `openConversationOn(target, remoteId, { skipClick: true })`：**发送路径不再点列表**，一律整页打开目标会话。
  点列表是前端路由，天生有这个竞态；整页加载后 DOM 一定属于目标会话。
- 读消息（轮询）仍然走点列表，快且没有发错人的风险。
- 打字前再断言一次地址命中目标会话，不匹配就中止。
- 每次发送打一行日志：`[fb] 发送 conv=<id> 页面=<url> 沿用当前会话|需要切换`，方便下次定位。

**代价**：切换到不同会话发送时要整页加载（几秒）。这是拿速度换"绝不发错人"。

## 发错人：定案（2026-12 第十四批）

线上实测（07:14–07:21）确认了两个独立的坑，都已修好并验证。

**坑一：点列表切换是前端路由，地址先变、面板后换**
- 只校验 URL 会在"地址已是新会话、输入框还是旧会话"的几百毫秒里打字。
- 修法：发送路径 `openConversationOn(..., { skipClick: true })` 一律整页打开；
  点列表只在读消息时用，且要求面板签名（行数+首行 aria-label）真的变了才认。

**坑二：同一个联系人有两条会话（普通 `/messages/t/<id>/` 和加密 `/messages/e2ee/t/<id>/`）**
- 侧栏两种地址交替出现，`encryptedThreads` 又加又删 → 发送在两条会话之间来回跳，
  于是"1 收到了、3 没收到"。线上证据：07:09 的 "1" 让 Joe 预览变成 `你: 1`，
  同一个人 12 秒后的 "3" 却让预览纹丝不动（进了加密那条）。
- 修法：`threadUrls` 记住第一次成功打开的地址并优先使用，且**只钉第一次**；
  `encryptedThreads` 改成只增不减。

**验证方式**：临时建 `qa_probe`（super_admin）登录 UI 手工发消息，
用 FB 侧栏预览 + DB `messages` 双向比对，测完删除账号。
结果：`qa-joe-a`/`qa-joe-c` 只进 Joe，`qa-pro-b`/`qa-final-1` 只进 proscaApp，互不串。

## 聊天记录贴底（2026-12 第十五批）

症状：点开会话后消息停在中间，看不到最新一条（带图会话最明显）。

三个原因，逐个堵住：

1. **自己贴底触发的 scroll 事件被当成"用户上滚"**
   `scroll` 监听里直接 `chatPinnedToBottom = isNearBottom()`。程序设 `scrollTop` 也会触发 scroll；
   图片撑高内容时如果刚好来一次 scroll，就会被判成"用户在看历史"，之后所有贴底逻辑全部失效。
   改法：记下自己设过的 `lastPinnedTop`，偏差 ≤8px 的 scroll 直接忽略。

2. **贴底只做一次，内容还在长**
   原来只在渲染后 `scrollTop = scrollHeight` 一次 + 一帧补一次。图片解码、字体、布局都会继续撑高。
   改法：`settlePin` 每帧补一次，直到 `scrollHeight` 不再变化（最长 1.5 秒）；用户真的滚走就停。

3. **再点同一个会话不动**
   `selectConversation` 命中 `state.activeId === id` 时直接 return，不重绘也不贴底。
   改法：这条分支补一次 `pinChatToBottom()`。

另外加了 `#jumpLatestBtn`（"回到最新 ↓"）：不在底部时浮在消息区右下角，点一下回到最新。
`window.resize` 也会补一次贴底（手机键盘、地址栏伸缩）。

## 输入框草稿 + 测试账号两个坑（2026-12 第十六批）

**草稿**：切换会话时输入框内容按会话暂存（`draftFor` / `storeDraft` / `restoreDraft`）。
`restoreDraft` 必须传上一个会话 id，只存上一个的草稿，不能拿「当前输入框内容」去覆盖新会话。
另外：草稿是纯前端内存态，刷新即丢，不要指望它落库。

**建测试账号的两个坑**：

1. `users` 表**没有** `password_salt` 列，密码是 `crypto.scryptSync` 的单串（`scrypt$N$r$p$salt$hash`，盐在串里）。
   手工插数据要用 `require("./src/auth.js").hashPassword(pw)`，别自己拼列。
2. `role='admin'` 但 `group_id IS NULL` 的账号**什么都看不到**：`scopedGroupId()` 会兜底成 `-1`，
   会话列表和计数全是 0。要在 UI 里看全量数据，测试账号得是 `super_admin`，否则会误判成"列表坏了"。
3. 角色改了要重新登录：会话里缓存的是登录时的用户快照，旧会话还是旧角色。

## 回复权限：会话归谁谁才能回（2026-12 第十七批）

业务规则：**只有会话的 `assignee_id` 那个人能发消息**，组长、超管一律不例外；未分配的会话谁都不能发，
先在右侧「客服」里分配（或「派给最闲的」）再回复。超管要临时接手，就把会话分配给自己。

实现：

- 后端 `src/app.js` 的 `replyBlockedReason(conversation, user)`，在三条出站路由上拦：
  `POST /api/conversations/:id/messages`、`POST /api/conversations/:id/media`、
  `POST /api/messages/:id/retry`（重发待发消息也算发消息）。返回 403 + 中文原因。
  `accessibleConversation()` 只管"能不能看见"，别把两者混在一起：看得见 ≠ 回得了。
- 前端 `public/app.js` 的 `replyLockReason()`：`renderTelegramState()` 里禁用输入框/发送/附件，
  placeholder 直接写明原因（"已分配给 X，只有 TA 可以回复" / "还没有分配给客服"），
  `sendMessage()`、`uploadAttachment()` 各加一道兜底 toast。分配关系一变，
  `renderChatHeader()` 会重跑 `renderTelegramState()`，输入框自动解锁。
- 测试：`test/admin.test.js` 末尾有专门用例；改这条规则时注意各测试里发消息的人必须就是 assignee
  （很多老用例是 admin 往未分配会话里发，要么先分配、要么换成客服身份发）。
- 部署踩坑：`tar -czf` 打包运行中的库会因"file changed as we read it"返回 1，
  脚本里带 `set -e` 会在备份后直接中断（看起来像部署成功，其实没 cp）。

## 接待上限：0 = 不限制（2026-12 第十八批）

老板不要"每个客服最多接几个"的限制，所以 `maxActive` 的语义改成：**0 = 不限，1..50 = 上限**。

- `src/assignment.js` `normalizeMaxActive()`：`<= 0` 直接返回 0（以前 0 会被夹成 1，而分组里存的 0
  又会被当成"永远满"，两种错法都存在）。自动分配的过滤条件同步改成 `!settings.maxActive || active < maxActive`。
- `src/app.js` 派单校验：`if (capacityLimit > 0 && agentCapacity(...) >= capacityLimit)` 才报 409。
- `/api/users` 下发 `capacity`（0 = 不限），前端 `userCapacity()` 优先用它；派单下拉/团队卡片显示
  `接待 3 · 不限`，只有 `capacity > 0` 才会出现"已满"并置灰。
- 「团队 → 派单设置 → 每人接待上限」输入框 `min=0`，标签写明"0 = 不限制"。
- 生产 `assignment_settings.maxActive` 已设为 0（不限制）。要恢复限制就把这个值改回具体数字。

### 派单后"接待 N"要跟着变（同批修复）

`state.users[].activeConversationCount` 只来自 `/api/users`，而派单只刷新 `/api/conversations`，
所以派完单下拉和团队卡片里的"接待 N"一直是旧数字，直到刷新整页。现在加了
`scheduleUsersRefresh()`（400ms 防抖，只有组长/管理员才发请求）：
- `updateConversation()` 成功后调用
- SSE `conversation.created` / `conversation.updated` / `conversation.removed` 时调用（别人派单也能同步）
- 团队弹窗开着时一并 `loadTeamUsers()`

### 版本号与客户端发版（2026-12-11）

版本号现在只有一个来源，别再到处写死：
- 服务端：`/api/health` 的 `version` 来自根 `package.json`（`src/app.js` 里 `require("../package.json").version`），改版本只改这一处。
- 客户端：`desktop/package.json` 的 `version`。`electron-packager` 默认读它，所以 `pack:win` 里不再写 `--app-version`。
- `desktop/build-win.sh` 用 `node -p` 读版本，产出 `public/downloads/ailis-agent-win-x64-<版本>.zip` + `latest.json`（含 size/sha256/releasedAt），并顺手把 `public/download.html` 里 JS 兜底的版本号改掉。
- 打包用 `--ignore` 排掉 `dist/node_modules/build-win.sh/README.txt/.gitignore/*.test.js`，asar 里只剩 `main.js/preload.js/badge.js/update.js/shortcuts.js/assets`。
- 部署 tar 排除 `public/downloads`，安装包必须单独 SFTP 上传；旧版本 zip 留在服务器上做回滚。
- 当前线上：客户端 1.5.0，服务端 `/api/health` version 1.5.0，`/downloads/ailis-agent-win-x64-1.4.0.zip` 仍可下载。

生产目录整理（同日）：
- `/opt/-/` 下只留 `telegram-inbox`；迁移时留的全量快照和零散 db 副本移到 `/var/backups/telegram-inbox/`（`legacy/` 子目录，700 权限）。
- 应用自带定时备份（`AUTO_BACKUP_ENABLED`，默认开），产物在 `data/backups/`，服务器上没有 cron 也照样备份。

### CSP 与下载页脚本（2026-12-11）

`src/app.js` 下发的 CSP 是 `script-src 'self'`，**页面里不能写内联 `<script>`**，会被浏览器直接拦掉、且不报错到页面上（表现为下载页一直停在"正在读取安装包信息…"）。下载页取版本号的逻辑因此移到 `public/download.js`，`test/csp.test.js` 会扫描 `public/*.html` 防止再写回去。

### 安装包下载链路（2026-12-11）

线上 nginx（`/etc/nginx/sites-available/telegram-inbox`）有 `location ^~ /downloads/`，直接 `root /opt/-/telegram-inbox/public` 发文件，`send_timeout 3600s`、`sendfile on`，并开了 HTTP/2。不要删这段：走 node 转发时默认 60s `send_timeout` 会把慢速国际线路的下载掐断（曾出现 Chrome 只收到 2.4 MB 就断）。
分卷兜底：`build-win.sh` 每次发版会重新生成 `public/downloads/parts/`（3 个约 50 MB 的分卷 + `merge-and-unzip.bat`，脚本里带 sha256 校验后自动解压）。下载页折叠区「下载老是中断？用分卷下载」指向它们。

### 弹层关闭（2026-12-11）

所有 `<div id="xxxModal" class="modal">` 的关闭统一走 `bindEvents()` 里的 `closeModalElement()`：点遮罩（`event.target === modal`，即点在 `.modal-card` 外面）或按 Esc 关掉最上面那层，并且是点它的 `.modal-close`，所以各弹层原有的收尾逻辑（停轮询等）照旧执行。
`topVisibleModal()` 按 computed z-index 再按 DOM 顺序取最上层，新增堆叠弹层时给外层加 `modal-stacked`（z-index 60），Esc 才不会关错。
`test/modals.test.js` 会校验每个弹层都有 `.modal-close`、通用关闭逻辑还在、渠道设置 8 个折叠段没被改丢。

### 管理员渠道设置（channelsModal）

内容按 8 个 `<details class="channel-section" data-section="...">` 折叠：appearance / customer-page / jump-image / share-card / telegram / whatsapp / translate / ai。新增配置项请放进对应段落，别再加平铺的 `channel-status` 块。段内的小卡片（`.channel-status`、`.support-image-editor`、`.share-card-panel`、`.channel-help`）会被 CSS 拍平成无边框，避免卡片套卡片。

### 分组与套餐（groupsModal）

每个分组是一张 `.group-card`：头部是分组名 + 状态 + 套餐徽标，下面一行 `group-card-meta` 汇总管理员/成员/客服/接单号数量，再往下是 5 个 `<details class="group-section" data-section="...">`：plan / leader / accounts / assignment / invite，默认收起，标题右侧 `group-section-badge` 直接显示该段现状（如「4 客服 · 5 统计员 · 剩 114 天」「还没绑号」）。
展开状态在重新渲染时按 `分组id:段落名` 还原；生成邀请码会把 invite 段顶开（`state.openInviteGroups`）。顶部有「全部展开/全部收起」，新建分组表单也收进了 `#createGroupBox`。
`handleGroupAction()` 用 `card.querySelector()` 读字段，折叠着也能读到值，不用先展开。

### 管理弹窗折叠头（admin-fold）与复选框行（2026-12-19）

`initAdminFolds()` 把每个 `.admin-panel` 顶层的 `.admin-toolbar` / `.admin-block` / `FORM>h4` 收进 `<details class="admin-fold">`，`buildAdminFold()` 会把 `h4` 和紧跟的那个 `<p>` 提成折叠头标题 + 说明，并从正文里删掉。
**只有纯文字段落才会被提走**（`!descNode.children.length`）：段落里带 `<code>`/`<a>`/按钮时必须另起一段，否则里面的元素连同 id 一起消失。安全页的「当前 IP」就踩过这个坑——`#adminCurrentIp` 被删掉，`renderAdminSecurity()` 每次 `textContent` 都抛 `Cannot set properties of null`，界面只剩一条红色 toast。
折叠头箭头在左侧（`.admin-fold-chevron { order: -1 }`），与 `channel-section` / `group-section` 一致。

`.checkline`（复选框 + 说明文字）统一用 flex 单行布局，和 `.group-checkline` 共用一条规则。`.channel-form` 是 grid 容器，没有这条规则时复选框会被拉伸成整行宽、文字变成独立一行。

### 使用说明（helpModal）

三段改成 `<details class="help-section">`：helpAgent / helpLeader / helpSuper，标题在 `summary.help-section-head`。`renderHelp()` 仍按角色设 `hidden`，同时把当前角色那一段 `open = true`，其余收起。

### 出站附件：任意格式（2026-12-19）

`#fileInput` 不再写 `accept` 白名单，选文件时任何格式都能挑；服务端 `/api/conversations/:id/media` 也不校验 MIME，按 `attachmentMessageType()` 分成 photo / video / audio / document 四类：Telegram Bot 只有 jpeg/png/webp 走 `sendPhoto`，其余一律 `sendDocument`，所以 PDF、zip、apk、mp4 都能发。单文件上限 50MB（`express.raw` 也是 50mb），前端先拦一次再让服务端兜底。
三个入口共用 `uploadAttachment()`：点「附件」、把文件拖进 `#chatPanel`（`bindChatFileDrop()`，拖入时给面板加 `.drag-over` 显示虚线遮罩）、Ctrl+V 粘贴（`handlePastedFile()`，任意文件类型，不再只认图片）。
一次拖多个文件时 `sendDroppedFiles()` 串行发送：必须等 `state.uploading` / `state.sending` 落回 false 再发下一个，否则后一个会覆盖前一个的上传状态。
`test/modals.test.js` 会校验文件选择器没有 accept 白名单、拖拽和粘贴入口都还在；服务端文档发送由 `test/app.test.js` 里的 PDF 用例覆盖。

### 会话列表去掉状态筛选行（2026-12-19）

侧栏原来的两行筛选只留一行：`待处理 / 跟进中 / 已关闭 / 全部 / 重复` 整行删掉了，因为现在状态只有 `open` / `closed` 两态，「已关闭」的会话直接留在列表里、行内 `.status-chip` 标出状态即可，不需要再筛。`重复` 入口一并删掉，重复客户仍在行内显示「重复 ×N」角标，统计弹窗里的重复面板（`loadDuplicatePanel()`）照旧，服务端 `?duplicates=1` 接口也保留。
默认筛选改成 `status: "all"`，注意有两处：`state.filters` 初始值（第 124 行附近）和 `logout()` 里的 `state.filters = {...}` 重置（第 539 行附近）。只改一处的话登录后仍会回到 `status: "open"`，关闭的会话就又看不见了。
`我的 / 未分配 / 全部` 这行保留：客服靠「我的」只看自己的，管理员靠「未分配」找漏派的会话，删了客服会看到全组会话。

### 「跟进中」状态彻底下线（2026-12-19）

界面只留 `open` / `closed`。`src/db.js` 的 `openDatabase()` 末尾加了一句 `UPDATE conversations SET status = 'open', resolved_at = NULL WHERE status = 'pending'`，每次启动都会跑（幂等），把历史 pending 会话归到待处理；线上那 2 个已归位。
`PATCH /api/conversations/:id` 的状态白名单同步收窄成 `["open", "closed"]`，再传 `pending` 直接 400。注意表结构的 CHECK 约束和 `store.js` 的统计查询里仍保留 `pending` 字样：改 CHECK 要重建整张表，收益不大，留着当只读兼容。
`test/db-migration.test.js` 有用例覆盖「pending 会话重新打开库后变成 open」。

### 一键派单（2026-12-19）

侧栏「我的/未分配/全部」下面多了一条 `#bulkAssignBar`：按钮 `一键派单 N` + 一行 `1号 1 · 2号 2 · 3号 3` 的当前接待数（取 `state.users` 里 `activeConversationCount`，按 `state.me.groupId` 过滤 `role === "agent"`）。点开是 `.assign-menu` 弹层，列出每人手上几个，再选「轮流派」或「手上最少优先」。

接口 `POST /api/conversations/bulk-assign`，body `{ strategy: "round_robin" | "least_active" }`，返回 `{ strategy, candidates, assigned: [{conversationId, agentId, agentName}], skipped: [id] }`。权限和单条派单一致：组长只派本组、超管跨组兜底（不限 `group_id`）、`viewer` 拒绝。会话按 `last_message_at` 从旧到新派，先派等得久的。

复用 `src/assignment.js`：`autoAssignConversation(db, id, config, options)` 新增 `options.ignoreEnabled`（手动派单不看「自动派单」开关）和 `options.strategy`（覆盖存库策略）、`options.strictGroup`（无分组会话只派给无分组客服，和 PATCH 单条派单的组规则对齐）；新增 `assignMany()` 只处理 `status='open' AND assignee_id IS NULL`，已派单和已关闭的一律跳过并计入 `skipped`。
注意 `autoAssignConversation` 内部只按 `assignee_id IS NULL` 更新，不校验状态，所以「不能派已关闭会话」这条约束放在 `assignMany` 的前置检查里，别只依赖它。
每人上限走 `readSettings().maxActive`（0 = 不限）。超管登录不会触发 `loadUsers()`（`isGroupLeaderUser()` 不含 super_admin），所以超管视角那条负载行会显示「暂无可派客服」，这是预期行为。

## 智能派单：在线 / 规则 / 积压 / 超时 / 定时（2026-12 第十九批）

派单设置从「开关 + 策略 + 上限」三项扩成六项，存库仍是 `settings.assignment_settings`（全局）和 `groups.assignment_json`（分组覆盖）。

### 设置模型统一走 `mergeSettings`

`src/assignment.js` 新增 `configDefaults(config)` / `mergeSettings(defaults, parsed)`，两个入口都过这一层：`readSettings(db, config, groupId)`、`parseGroupSettings`、`saveSettings`、`groups.js` 的 `parseAssignment` / `saveGroupAssignment`。
分组设置现在是**逐字段覆盖全局**，不再是「分组有 JSON 就完全忽略全局」。以前分组里存了 `{"maxActive":1}`，全局后来加的字段（`onlineOnly` / `rules` / `escalateMinutes`）在分组里根本读不到；现在 `readSettings(db, config, groupId)` 先取全局再合并分组 JSON，只覆盖显式写过的键。
`STRATEGIES = ["least_active", "round_robin", "least_backlog"]`，`normalizeEscalate` 上限 24 小时，`normalizeRules` 最多 50 条。

### 在线优先（`onlineOnly`）

在线判定用 SSE 长连接：`createBroadcaster()` 新增 `onlineUserIds()`，遍历 `clients` 取 `res.__user.id`。关页面 / 断网后心跳（25s）会把连接清掉，所以「在线」约等于「页面开着」。
`/api/users` 每条多返回 `online`，派单弹层里显示 🟢 / ⚪。
`assignMany` / `autoAssignConversation` 通过 `options.onlineIds`（Set）拿到在线名单，`settings.onlineOnly` 为真时离线客服直接从候选里剔除。**剔完没人就真的不派**（宁可不派也不给离线的人堆会话），会话留在未派单里等下一轮。

### 按渠道 / 标签规则

`settings.rules = [{ channel?, tag?, agentId }]`，按数组顺序取第一条命中的。`ruleAgentId()` 用 `conversations.channel` 比 `channel`，用 `conversations.tags_json` 里的标签（大小写不敏感）比 `tag`。
命中的客服**必须在候选列表里**（同组、在职、没超上限、在线）才会被选中，否则回落策略——所以规则不会把会话塞给不该接的人。
后台「派单设置」里可以增删规则：`#dispatchRuleType`（渠道/标签）+ `#dispatchRuleValue` + `#dispatchRuleAgent` + `#dispatchRuleAdd`，列表在 `#dispatchRuleList`。规则先存在 `state.assignment.rules` 里，点「保存自动分配」才落库。

### 未读积压策略（`least_backlog`）

候选查询多带一个 `backlog = SUM(unread_count)`，排序键 `active * 2 + backlog`（会话数算两份，未读算一份）。
**这个排序放在 JS 里做**：`ORDER BY (active * 2 + backlog)` 里的 `active` 会被 SQLite 解析成 `users.active` 列（在职标记，恒为 1），别名不生效，排序看起来完全随机。`ORDER BY active ASC` 这种「整项就是一个别名」才走别名。

### 超时升级 + 定时自动派单（`src/dispatch.js`）

`createDispatchService({ db, config, logger, broadcaster, sendAlert, now })`，`sweep()` 挂在 `ops.tick()` 里（运维巡检间隔，默认 1 分钟），所以不需要另开定时器。
- 定时派单：`settings.enabled` 为真的作用域（全局 `group_id IS NULL` + 每个启用的分组）里，把 `status='open' AND assignee_id IS NULL` 的会话按 `COALESCE(last_message_at, created_at)` 从旧到新派，每轮最多 50 个。不传 `strategy`，让每个会话用自己的分组策略。
- 超时升级：`escalateMinutes > 0` 时，找 `assignee_id IS NOT NULL AND first_response_at IS NULL AND assigned_at <= now - N 分钟` 的会话，**转给组长**（`groups.leader_id`，且不是当前负责人）；没有组长就按「手上最少 + 在线 + 未超上限」找下一个客服，排除当前负责人。都没有就只发提醒。
- 转派会重写 `assigned_at`，所以同一个会话每 N 分钟最多升级一次，不会一秒内连环转；已经 `first_response_at` 的会话永远不会被升级。
- 提醒三路：`audit(db, null, "conversation.escalated", ...)` 留痕、`broadcast({type:"dispatch.escalated"})` 推给新负责人和组长（前端 toast）、`sendAlert` 发运维 Telegram。

### 派单权限收紧

`src/app.js` 新增 `canDispatch(user)`：超管、`role === "admin"`、或 `groups.leader_id` 指到本人都算组长。单条 PATCH 派单和 `POST /api/conversations/bulk-assign` 都换成它，**普通客服（`agent`）和统计员（`viewer`）不能再派单**，原来「组内谁都能转给别人」的口径废掉了。
`/api/auth/me` 和登录响应多返回 `canDispatch`，前端 `canBulkAssign()` 优先读它（读不到才回落到 `role` 判断），单条派单下拉 `canAssign`、列表行派单角标 `canAssignHere` 都改用它。
`test/app.test.js` 里原来断言「客服能把客户转给同事」的用例改成断言 403。

### 测试

`test/bulk-assign.test.js` 新增 `least_backlog` / 规则 / 在线 / 排除四条；新增 `test/dispatch.test.js`（定时派单开/关、超时转组长 + 审计 + 提醒、已回复不升级、`escalateMinutes=0` 不动、站内提醒只推一次）；`test/modals.test.js` 校验新设置项和 `canDispatch` 口径。

## 发送不再干等回执：占位行 + 早回执（2026-12 第二十批）

症状：客户那边已经收到消息，台子上还挂着「发送中」，客服连发几条要排队等。原因不是网络到服务器慢（本机 `/api/health` 2ms），而是 `POST /api/conversations/:id/messages` 一直等到渠道回执才返回：翻译（Google 一次 250-400ms）→ 渠道 ack（WhatsApp 会话建立 / FB 页面确认 / MTProto RPC 几百毫秒到几秒）→ 写库 → 回包，整段都压在「发送中」上。

### 占位行：先落库再回执

`src/outbound.js`（新）：
- `createOutboundPlaceholder(db, conversation, text, user, { targetLanguage })`：插入 `delivery_status='sent'`、`telegram_message_id=NULL`、`meta.pendingAck=true` 的一行，返回 `{ message, conversation, pendingMessageId }`。**故意不改 `conversations` 的摘要**：没真正发出去之前侧栏不该显示这句话（`test/send-latency.test.js` 有用例盯这条）。
- `markOutboundFailed(db, id, reason)`：改判 `failed` + 把错误写进 `meta.error`，前端那颗「!」就是重试入口。
- `serializeSend(conversationId, task)`：同一个会话的发送串成一条 Promise 链。客服连发两条时，第二条必须等第一条进渠道，否则客户收到顺序会乱。

`src/store.js` 新增 `applyPendingOutbound(db, id, patch)`：渠道拿到回执后**更新同一行**（远程 id / 翻译后的正文 / meta），不再插第二行。

五个渠道（`telegram.js` / `telegram-user.js` / `whatsapp.js` / `whatsapp-web.js` / `facebook.js`）的 `sendReply` 都改成：
```js
let rowId = options.pendingMessageId ? Number(options.pendingMessageId) : null;
if (rowId) applyPendingOutbound(db, rowId, {...}); else rowId = insert(...);
```
所以 `sendReply` 的 `options.pendingMessageId` 是「这次发送要落哪一行」。没传就照旧插新行（AI 自动回复、内部调用都走这条）。

### 路由：400ms 内没回执就先回 202

`POST /api/conversations/:id/messages`：
1. 先 `createOutboundPlaceholder`；
2. `Promise.race([settled, delay(SEND_EARLY_ACK_MS)])`，`SEND_EARLY_ACK_MS = 400`；
3. 回执先到 → 走老路返回 201 + 真实消息（错误也照旧映射成 400/502/503）；
4. 400ms 还没回执 → 返回 **202** `{ ...placeholder, pending: true }`，后台 `settled.then(...)` 里失败才 `markOutboundFailed` + 广播 `message.updated`（前端 toast + 气泡变「发送失败」，可点重试）。

为什么保留「快就同步」：400ms 内回来的渠道行为不变，测试和调用方都不用改；只有真的慢才走异步。`test/app.test.js` 里的假渠道都是瞬时返回，所以还是 201。

Facebook 待发队列那条路要小心：`queueOutbound` 自己会写一行，所以排队成功后必须 `dropPlaceholderOutbound()` 把占位行删掉并广播 `message.deleted`，否则客户消息列表里会多一条重复。

重发（`POST /api/messages/:id/retry`）的非账号渠道分支现在传 `pendingMessageId: message.id`，重发成功是把失败那行改回 `sent`，不再多插一条。

### 前端：输入框不再被锁

`public/app.js` 的 `sendMessage` 去掉了 `state.sending` 闸门，按钮也不再变「发送中…」：
- 客服可以在上一条还没回执时继续发（`serializeSend` 保证顺序）；
- 气泡状态：占位/乐观 → `…`，回执回来 → `✓`，失败 → `!`（点击重试）；
- `uploadAttachment` 和拖拽多文件只受 `state.uploading` 约束，文本发送不再挡住附件。

`state.sending` 现在恒为 false，只剩初始化和登出时赋值——别再拿它当锁用，`test/modals.test.js` 有用例禁止 `sendMessage` 里再出现它。

### 日志

回执慢的时候路由会打 `发送 <channel> 消息耗时 <ms>ms`（>800ms 才打），审计里也带 `elapsedMs` / `earlyAck`，下次再有人喊慢直接看这两处。

### 已知仍慢的点

- 翻译在发送前，一条没翻过的中文要 250-400ms（同文本第二次 35ms，已有缓存）；`targetLanguage` 选「自动」且会话有 `detected_language` 时每条都要调 Google。
- WhatsApp 个人号发带链接的消息时，baileys 会先去抓一次链接预览（`getUrlInfo`，超时 3s），慢的是预览不是发送。
- 图片/文件走 `/media`，仍是同步上传，没有占位行。

## 客户端下载不下来：断线续传（2026-12 第二十一批）

症状：客服点「下载 Windows 版」下不动 / 下到一半失败。先别怀疑安装包——服务器这边全是好的：

```bash
sha256sum public/downloads/ailis-agent-win-x64-1.5.0.zip   # 与 latest.json 一致
unzip -t public/downloads/ailis-agent-win-x64-1.5.0.zip     # No errors detected
cat parts/*.part1 parts/*.part2 parts/*.part3 | sha256sum   # 与整包一致
curl -r 0-1048575 -o /dev/null -w '%{http_code}\n' https://ailis.cc.cd/downloads/...zip  # 206
```

真正的问题在链路上。看 nginx access log 就能确认：出问题的那个 IP 在 2 分钟里发了 **150 个 range 请求**，全是 8KB~64KB 的碎片（连接反复断、反复续），单线程速率只有 1 MB/s 上下，而服务器侧 11 MB/s。157 MB 这么断下去，浏览器的下载任务就永远完不成。

### 一键脚本（主要解法）

`desktop/write-install-bat.py` 按 `latest.json` 生成 `public/downloads/install.bat`（1.8KB），下载页第一屏就能点到：

- `curl.exe -L -C -` 断点续传，断了自己接上，最多重试 60 次（`--speed-time 60 --speed-limit 2048` 用来判定"卡死"而不是慢慢爬）；
- 文件大小对上 `%TOTAL%` 才算下完，比安装包还大就删了重下；
- 最后 `Get-FileHash` 校验 SHA256 → `Expand-Archive` 解压 → 启动客户端；
- 需要 Windows 10 1803+（自带 curl.exe），没有就提示改走分卷。

版本号 / 大小 / 哈希全部来自 `latest.json`，`build-win.sh` 每次打包都会重新生成，别手改。

实测：把下好的包 `truncate -s 60MB` 再从 60 MB 处 `curl -C -` 续传，补回 90.4 MB，最终 SHA256 与 `latest.json` 一致。

### 桌面端自动更新也能续传了

`desktop/download.js`（新）：`downloadToFile(url, filePath, { attempts, timeoutMs })`——按已有文件大小发 `Range: bytes=N-`，服务端回 206 就追加写；回 200（不支持 Range）就从 0 重来。**写盘要手动 pump 而不是 `pipeline`**，否则断线时缓冲区里的字节丢了，下次续传的起点就退回 0（这条踩过，测试里专门盯）。

`main.js` 的 `downloadAndApplyUpdate` 改用它，并且 SHA256 对不上时删包整包重下一次。注意：这部分要等**下一次打包**才会到用户手上，1.5.0 的客户端更新仍然是一次性下载。

### 顺手确认的

- `.bat` 由 nginx 以 `application/octet-stream` 下发（`mime.types` 里没有 bat），浏览器可能提示"不常见的下载内容"，页面已写明点「保留」。
- 页面 `/download` 的按钮是普通 `<a href>`，`download.js` 只负责把版本号和大小填进去，JS 挂了也能点。

## 品牌与发版（2026-12 第二十批）

产品对外名称统一为 **ailis**（小写，logo 是渐变圆角块里的小写 `a` + 一个黄点）。改名时这几处要一起动，漏一处就会看到旧名：
`public/index.html`（title / apple-mobile-web-app-title / 登录页与顶栏 brand / 大屏 h1）、`public/app.js`（三处 `document.title`）、`public/manifest.webmanifest`（name / short_name / description）、`public/download.html`、`src/ops.js` 与 `src/watchdog.js` 的 Telegram 告警文案、`src/security.js` 与 `src/app.js` 的 TOTP issuer、`desktop/main.js` 的窗口与托盘标题。

图标不要手改 PNG：`/workspace/tools/make_icons.py` 用 Playwright 渲染同一份 SVG，一次生成 192 / 512 / maskable-512 / apple-touch / `agent-icon.png`；Windows 的 `desktop/assets/icon.ico` 由 512 PNG 用 Pillow 转（`Image.save(..., sizes=[...])`）。

首页广告区在 `#loginView` 里：`.landing` 是两列网格（左广告右登录卡），1080px 以下改成单列且登录卡排前面，颜色全走 `--ui-*` 变量所以五套主题都自动适配。「咨询定制」按钮 `#landingContactBtn` 和 `#loginContactBtn` 一样由 `renderContactEntries()` 控制显隐。

发版：`desktop/build-win.sh` 一条命令完成 打包 → zip → `latest.json` → 三个分卷 → `install.bat` / `merge-and-unzip.bat`，版本号只认 `desktop/package.json`。Linux 上 `electron-packager --icon` 能直接写 Windows 图标（本机没有 wine 也成功）。157 MB 的 zip 和分卷不要提交进 git（`.gitignore` 只放行 `install.bat`、`latest.json`、`merge-and-unzip.bat`），上传用 `tools/put.py` 逐个推，分卷可并发。

## 出口 IP 与按号代理（2026-12 第二十二批）

问题：三个渠道的号以前都从服务器出口（Vultr 新加坡 `139.180.128.136`）出去。香港登的 FB 号挂到后台后突然变新加坡机房 IP 登录，是封号高发点。

做法：`channel_accounts` 加 `proxy_url`（完整地址，含账号密码）+ `egress_ip` / `egress_country` / `egress_checked_at`（最近一次实测出口）。没配代理的号行为完全不变，还是走服务器出口。

- `src/proxy.js`（新）：解析 `socks5/socks4/http/https`，`maskProxyUrl` 打码，`toPlaywrightProxy` / `toTelegramProxy` 做字段映射，`loadAgents` 给 baileys，`testProxy` 用 `https://ipinfo.io/json`（失败退 `api.ipify.org`）实测出口。
- 三渠道接入点：`facebook.js` `launchPersistentContext({ proxy })`、`whatsapp-web.js` `makeWASocket({ agent, fetchAgent })`、`telegram-user.js` `new TelegramClient(..., { proxy })`。三者都从 `account.proxy_url` 读，所以换代理只要改库。
- **Chromium 不支持带账号密码的 SOCKS5**（Playwright 直接报 `Browser does not support socks5 proxy authentication`）。所以 `browserProxyFor()` 遇到带认证的 socks 会在 `127.0.0.1` 起一个不需要认证的 HTTP CONNECT 小桥（`createBridge`，用 `socks` 包连上游），浏览器连本地桥；关浏览器时 `close()` 一起关桥。http(s) 代理直接交给 Playwright。
- Telegram 个人号只支持 socks：填 http 代理会直接报「只支持 socks5 / socks4」；Bot 号不让配代理（`NOT_SUPPORTED`），因为 Bot 没有登录环境问题。
- 接口：`PATCH /api/accounts/:id` body `{ proxyUrl }`（`null` = 清除，改了会自动 `stop()` + `start()` 重连）、`POST /api/accounts/:id/proxy-test`。列表里只回打码地址（`account.proxy.masked`），明文只在库里。
- 后台「账号池」每张号卡下面有代理输入框 + 「保存代理 / 测出口 / 清除」，出口 IP 和地区直接显示在卡片上。
- 看门狗每 30 分钟调 `accounts.checkProxyEgress()`，出口 IP 和上次不一样就发 Telegram 告警——代理被限流换节点时 IP 会悄悄漂移，这是最容易忽略的封号原因。
- 服务器要多装两个包：`socks-proxy-agent`、`https-proxy-agent`（已在 `package.json`）。
- **生产装包会连带删掉 playwright**：`/opt/-/telegram-inbox/node_modules` 里的 `playwright` / `playwright-core` 是用 `--no-save` 装的（extraneous），任何 `npm install`（带不带包名都一样）都会按 package.json 重排依赖树，把它们当多余包清掉，FB 渠道随即起不来。装包前先 `tar czf /root/nm-backup-$(date +%s).tgz node_modules`，装完确认 `node -e 'require("playwright/package.json").version'`，没了就从备份里挑出来放回：
  `tar xzf /root/nm-backup-*.tgz -C /tmp/nmr node_modules/playwright node_modules/playwright-core && cp -a /tmp/nmr/node_modules/playwright* node_modules/ && rm -rf /tmp/nmr`
- 测试：`test/proxy.test.js` 用自带的极简 socks5 服务端跑真握手；`test/telegram-proxy.test.js`、`whatsapp-web.test.js` 里的代理用例靠"本地监听端口有没有被打"证明没走直连。

## 出口代理（xray VLESS+REALITY，2026-12 第二十三批）

生产机 `139.180.128.136` 上跑了一个给"人"用的出口代理，让客服在自己电脑/手机上操作账号时跟服务器同一个 IP（服务器上的号本来就固定走这个 IP）。

- 服务：`systemd` 单元 `xray-egress`，配置 `/usr/local/etc/xray/egress.json`，二进制 `/usr/local/bin/xray`，端口 **8443/TCP**（ufw 已放行）。
- 协议：VLESS + REALITY（`dest`/`sni` = `www.microsoft.com`，flow `xtls-rprx-vision`），无需域名和证书；TCP only，没有 UDP，所以 QUIC/WhatsApp 语音通话走不了。
- 订阅文件：`/opt/-/telegram-inbox/public/downloads/sub-<随机>.txt`（base64 一行 vless 链接），由 nginx 的 `/downloads/` 直出。**文件名就是唯一保护**，泄露等于把服务器带宽送人；要作废就删文件 + `xray uuid` 换 UUID 改配置后 `systemctl restart xray-egress`。
- 路由里挡了内网地址和 bittorrent，别删（公网入口被扫到会被拿来刷流量）。
- 换 UUID 流程：`xray uuid` → 改 `egress.json` 的 `clients[0].id` → `xray run -test -c ...` → `systemctl restart xray-egress` → 重新生成订阅文件。
- 别用 `geoip:`/`geosite:` 规则：机器上没装 `geoip.dat`，启动会直接报 `illegal ip rule` 失败。
- 这台机器**只有一张网卡一个 IPv4**，本机建代理出口 IP 跟直连完全一样（实测都是 139.180.128.136），给"号"配本机代理没有意义。

## 组长手动重置当日统计（2026-12 第二十四批）

统计是**从 messages / conversations 实时算出来的**，所以"重置"不是删数据，而是记一条"今天从这一刻重新计数"的基准点。

- 表 `stats_resets(scope, scope_id, day_key, reset_at, reset_by, created_at)`，主键 `(scope, scope_id, day_key)`：同一天重复重置只更新 `reset_at`，跨天自动失效（按 `day_key` 命中，不需要定时清理）。`scope='all'` 是超管的全站重置（`scope_id=0` 占位），`scope='group'` 是组长重置本组。
- 模块 `src/stats-reset.js`：`currentReset()` / `resetToday()`。
- 统计口径：`store.js` 的 `rangeWindow(column, startIso, resetIso, todayStartIso)` 把时间条件变成
  `((col >= startIso AND col < todayStart) OR col >= resetAt)`——只有"今天"这段被推后，昨天及更早完全不受影响。
  已接上 `getStats`（进人/消息/新分配/每日桶/客服明细）、`getLeadStats`、`getLeadStatsByAccount`、`getTeamDailyStats`。
- 接口：`POST /api/stats/reset`，body 可选 `{ groupId }`。权限：组长（`role=admin`）只能重置本组，传别的组返回 403；超管传 `groupId` 重置该组、不传则重置全站。写审计 `stats.reset` 并广播 `stats.reset`。
- 视角规则：分组视角取「本组重置」和「全站重置」里较新的那条；超管的全站视角只看全站重置。`/api/stats/groups` 里每组用自己组的记录，「未分组」行用全站记录。
- UI：统计弹窗右上角 `#statsReset`「重置今日统计」、数据大屏头部 `#screenReset`「重置今日」，都只在 `isAdminUser()`（组长 + 超管）时显示；重置后弹窗显示"今日统计已重置：HH:MM · 谁"，统计页副标题追加同样提示。
- 测试：`test/stats-reset.test.js`（权限隔离、只影响今天、7 天桶保留昨天、线索统计、跨天失效）。

## Telegram 遥控桥（`ops/telegram-bridge`）

手机上给 bot 发指令就能查状态、看日志、重启服务，不用开电脑。

- 代码在仓库 `ops/telegram-bridge/bridge.js`（纯 Node，无依赖），部署在 `/opt/-/telegram-bridge/bridge.js`，systemd 单元 `telegram-bridge`，以 `inbox` 用户运行。
- 凭证只在 `/etc/telegram-bridge.env`（600 root）：`BRIDGE_BOT_TOKEN`、`BRIDGE_OPS_CODE`、`OPENHANDS_REPO/BRANCH`。**bot 必须是专用新 bot**——客服台的 Telegram 渠道用的是 `getUpdates` 长轮询，同一个 token 再挂一个轮询方会互相抢更新（409 Conflict）。
- 白名单在 `/opt/-/telegram-bridge/allowed.txt`（一行一个 Telegram 数字 user id），每条消息现读，改完不用重启；空文件时只回复对方 id 不放行。
- 指令：`/status`（服务+机器+账号+在聊会话）、`/logs [n]`、`/stats`（今日进人/收/发，含重置提示）、`/ask <任务>`（调 Cloud API 起会话）、`/restart <确认码>`、`/id`。非 `/` 开头的文本等同 `/ask`。
- `/restart` 靠 `/etc/sudoers.d/telegram-bridge` 只放行 `systemctl restart telegram-inbox` 一条；读日志靠把 `inbox` 加进 `systemd-journal` 组。
- `/ask` 需要 `/etc/telegram-bridge.env` 里的 `OPENHANDS_API_KEY`（未配置时只回提示，不会报错）。
- 单元**不能设 `NoNewPrivileges=true`**：那会让 sudo 直接报 "no new privileges flag is set"，`/ask`、`/deploy`、`/restart` 全废（而且错误信息会伪装成「没配模型」）。
- 自检：`sudo -u inbox node /opt/-/telegram-bridge/bridge.js --selftest`，不需要 bot token 就能验证各指令输出。

### 本机 agent 与部署（Plan B）

- `/opt/-/agent/`：`venv`（openhands-sdk 1.71.1 + openhands-tools）、`app/`（生产快照的 git 仓库，baseline 提交，无远端）、`agent.env`（模型配置，640 agent:agent）、`runs/`（每次任务的日志）。
- 权限：agent 用户**读不到** `/opt/-/telegram-inbox/data`（700）和 `.env`（600）；桥接（inbox）通过 `/etc/sudoers.d/telegram-agent` 只能以 agent 身份执行 `run.py`，没有 root。
- `/ask` = `sudo -u agent venv/bin/python /opt/-/agent/run.py --task-file ...`，20 分钟超时；`--check` 验模型连通性+工具调用，`--dry-run` 只装载 SDK 不请求模型。
- `/deploy <确认码>`：先 `cp -a` 备份 `src public server.js package.json` 到 `/opt/-/backups/deploy-<时间戳>`，再 rsync 工作区到生产（`public/` 排除 `downloads`），`package-lock.json` 变了才 `npm ci`，最后重启 + 健康检查，失败自动回滚。
- `run.py` 里 `os.chdir("/opt/-/agent")` 必须在导入 SDK 之前：SDK 的 pydantic settings 会读当前目录的 `.env`，在生产目录下会因权限不足炸掉。
- 当前模型：AMD Radeon 网关（`https://developer.amd.com.cn/radeon/api/v1`，OpenAI 兼容）上的 `DeepSeek-V4-Flash`，litellm 里写成 `openai/DeepSeek-V4-Flash`。实测一次十几步的任务约 $0.002–0.007。
- 模型要求：**必须支持 function calling**。实测 Pollinations 免费端点（`text.pollinations.ai/openai`）带 `tools` 会直接报 `Invalid model or alias`，agent 跑不起来；它还有「每网络 45 秒一次」的免费限流。

### 让 agent 能推 GitHub（部署密钥）

- 服务器 `/home/agent/.ssh/id_ed25519` 是仓库的部署密钥（**写权限**，只对 `chaiminyi111-svg/-` 有效），公钥在 GitHub → Settings → Deploy keys，标题 `ailis-agent`。
- `ssh` 只读 `~/.ssh`，agent 的家目录是 `/home/agent`，配置必须放那儿；`/opt/-/agent/.ssh` 不会被读取。
- 仓库是 monorepo（`telegram-inbox/`、`cloudchat-*`），agent 的工作区是 `/opt/-/agent/app/telegram-inbox`，克隆整体在 `/opt/-/agent/app`。
- agent 流程：开 `agent/<描述>` 分支 → 提交 → `git push -u origin HEAD`；禁止直接推 `feat/snapchat-channel` 或 `main`。
- 单次任务上限 `AGENT_TIMEOUT_MS`（`/etc/telegram-bridge.env`，现在 40 分钟）；超时会被直接掐掉且**不写日志**，大改动要拆小步。
- `/deploy` 部署前会校验工作区：有未提交改动、或有提交没合并到远端就拒绝；只是落后远端会自动快进；`/deploy <码> force` 跳过检查。`public/` 同步不加 `--delete`（里面有人手动放的 qr-*.png），`src/` 才删多余文件。
- 硬拦截：`/opt/-/agent/hooks/pre-push`（root 所有，工作区 `core.hooksPath` 指向它）拒绝推送 `main`/`master`/`feat/snapchat-channel`，只放行 `agent/*`。agent 用户改不了这个文件，但能用 `git -c core.hooksPath=` 绕过——是护栏不是牢笼。
- 自动开 PR 靠根目录的 `.github/workflows/agent-pr.yml`（**必须在仓库根**，放子目录 GitHub 不认）。前提是仓库设置里勾了 "Allow GitHub Actions to create and approve pull requests"，否则工作流会跑但建 PR 失败；失败时工作流会把错误推到 `agent-pr-error` 分支。run.py 另外还会在总结里附 compare 链接兜底。
- 分支保护用规则集（Settings → 规则集）：`main` 已保护，推上去会被 GitHub 拒绝（`GH013: Changes must be made through a pull request`）。`feat/snapchat-channel` 当时**没**加进规则集，测试提交直接推进去了——加保护时两个 pattern 都要配。

## 超管可以聊天 + 会话按管理员折叠（2026-12-18）

- **超管兜底插话**：`replyBlockedReason()` 开头 `if (isSuperAdmin(user)) return null;`，前端 `replyLockReason()` 同步放行。组长（role=admin）不变，仍然要先分配给自己才能回；客服看不到别人的会话（404「会话不存在」）。
- **会话带上管理员**：`CONVERSATION_SELECT` 多 join 一次 `users gl ON gl.id = g.leader_id`，摘要里出 `groupLeaderId / groupLeaderName / groupLeaderUsername`。
- **超管列表按管理员分段**：`conversationTeam()` 对超管用 `leader-<id>` 做 key（一个人带多个组也合成一段），标题就是管理员名字；没组长的组显示「组名（暂无管理员）」，未分组照旧。`renderConversationListNow()` 里超管分支排在最前，不走「按日分组」（`#dayGroupBtn` 对超管隐藏）。折叠状态复用 `collapsedTeams` 的 localStorage。
- 侧栏副标题超管显示「N 个会话 · M 个待处理」，不再说「分配给我的」。

## 超管替小组上号（2026-12-18）

- `createAccount()` 不再一刀切拒绝超管：超管没有自己的分组，按 `groupId` 挂到指定小组（分组不存在→404「分组不存在」），也可以先不挂组；组长/客服/统计员照旧强制归本组。`owner_id` 始终是创建人，所以组长号池里显示成「超管替你上的号」，组长照样能扫码/改名/挪组。
- 「上号」弹窗里 `#accountsNewGroup` 只有超管能选（组长锁死「本组」），批量上 Bot 也带上选中的 `groupId`。

## 部署分支是 feat/snapchat-channel，PR 别开给 main（2026-12-18 踩坑）

- 线上 `/deploy` 的工作区是 `/opt/-/agent/app`，跟踪 **`feat/snapchat-channel`**；`main` 是另一条线（只有根目录 `AGENTS.md`，不含 `telegram-inbox/` 的新代码）。
- 把 PR 开到 `main` 会 merge 成功但线上一点变化都没有（`/deploy` 报「代码已同步（旧 hash）」）。正确做法：`git checkout -B <branch> <feat/snapchat-channel 的 head>` → cherry-pick → PR 的 base 选 `feat/snapchat-channel`。
- 本地 `/workspace/server-src/-` 的 `origin/feat/snapchat-channel` 可能很旧（浅克隆 fetch 不更新），但目标 commit 对象通常在本地，`git cat-file -t <sha>` 能验；直接 `git checkout -B <branch> <sha>` 比等 fetch 快。

## 侧栏「筛选」默认收起（2026-12-18）

- 收件箱标题到第一条会话之间原来是搜索框 / 范围 / 快捷筛选 / 今日统计 / 筛选·批量 五块，共约 300px，列表只剩半屏。现在全部包进 `#sidebarFilters`，默认 `hidden`，由 `#sidebarFiltersBtn`（标题右侧「筛选」）控制，状态存 `localStorage["ailis.sidebarFilters"]`。收起后列表 y 从 368 降到 130，一屏多出 2–3 行。
- `applySidebarFilters()` 管显示/`aria-expanded`；`toggleSidebarFilters(force)` 管存储；选完范围或快捷筛选自动收起（`toggleSidebarFilters(false)`）。
- 收起时用 `#sidebarFilterChip`（「正在筛选：未读 · 3 条」）提示当前筛选条件，否则列表少了东西看不出原因；`#sidebarFiltersDot` 是「筛选」按钮上的小圆点。
- `#bulkSelectFooter` 故意留在面板外：勾选模式下要一直看得见。`#conversationList`、`#listEmpty` 也在外面。
- CSS 关键点：`.sidebar-filters` 必须 `flex: 0 0 auto` + `max-height: 62vh; overflow-y: auto`。写成 `flex: 0 1 auto` 会被压扁，搜索框和底部按钮被裁掉；不给 `overflow` 则展开时内容盖到列表上。

## 派单口径：在线优先，超管也排班（2026-12-18）

- 候选池 = 本组启用中的客服 + 组长（`admin`）+ **超管**。超管没有 `group_id`，分组会话里也把他算进来：`AND (u.group_id = ? OR u.role = 'super_admin')`。
- 超管只在**确认在线**时才进候选：`if (agent.role === "super_admin" && !(online && online.has(agent.id))) return false;`。拿不到在线名单（`onlineAgentIds()` 返回 null）时超管不参与，否则客户的会话会堆在一个不常接待的账号上。测试 `超管在线也排班` / `拿不到在线名单时不把客户塞给超管` 钉住这条。
- 在线判定 = `/api/events` 的 SSE 长连接（`broadcaster.onlineUserIds()`），`/api/users` 会带 `online` 字段给前端。
- 两个以上在线时按策略轮流：`round_robin` 用 settings 里的 `auto_assign_cursor_group_<id>` 游标；`least_active` 按当前接待量排队，量相等时也会交替。实测超管 + 组长同时在线，6 个会话 → 管理员 3 个、华东 3 个。
- 手动派单同步放开：`PATCH /api/conversations/:id` 的 `assigneeId` 允许 `super_admin`，且超管不受「只能分配给本组客服」限制（客服自己仍然只能接本组）。`public/app.js` 的客服下拉、`派给最闲的` 也把超管列进候选，且优先挑在线的。
- 前端 `派给最闲的` 只在在线的人里挑；没人在线才回落到全部候选。

## 顶栏在线人数（2026-12-18）

- 在线 = `/api/events` 上还挂着 SSE 长连接的账号（页面开着就算），同一个人开多个标签页只算一次；**超管自己也算一个**，所以最小值永远是 1。
- `src/realtime.js` 新增 `onlineUsers()`（按用户去重，带 `displayName/role`）和 `broadcastAll(event)`。`broadcastAll` 不做 assignee 过滤——`broadcast` 会把非管理员的事件按 `assigneeId` 拦掉，在线人数这类全局事件必须走 `broadcastAll`，否则客服收不到。
- `GET /api/presence` → `{ count, users: [{ id, displayName, role, groupId }] }`，按 `super_admin → admin → agent → viewer` 排序。
- SSE 上下线时 `broadcastPresence()` 推 `{ type: "presence", count, users }`；前端 `renderOnlineChip()` 更新顶栏绿色胶囊「在线 N」，`title` 里列名字。心跳清僵尸连接不会广播，所以前端另有 45s 的 `refreshPresence()` 兜底。
- 顶栏位置：`#connectionStatus` 右边、`#onlineChip`。手机端顶栏本来就能横向滚动，胶囊不会被挤掉。

## 提示音（2026-12-18）

- 铃声文件在 `public/sounds/{chime,bright,soft}.wav`，`express.static` 直接发，线上 `curl -I /sounds/chime.wav` 是 200。别删这个目录——部署脚本会整目录同步。
- 响的规则在 `alertIncomingMessage()`：**只在「窗口失焦」或「来的不是你正打开的那条会话」时响**。你正看着那条会话在打字时不响（否则每条都响很吵）。排查「没声音」先确认这一点。
- 浏览器要求页面先有用户交互才允许自动播放。刷新后一直没点的话 `audio.play()` 会被 `NotAllowedError` 拦掉——以前 `.catch(() => {})` 静默吞掉，看起来就是「提示音没了」。现在：`unlockNotificationAudio()` 在第一次 `pointerdown/keydown/touchstart` 时静音播一遍解锁；真被拦时弹一次 toast「浏览器拦了提示音：点一下页面任意位置就恢复」。
- 顶栏 `#soundBtn` 铃铛：🔔 正常 / 🔕 静音，点一下切换，状态存 `localStorage["ailis.notificationSoundId"]`，上一次的非静音铃声存 `ailis.notificationSoundLast`，所以 🔕 点回来是上次那个铃声而不是固定 chime。
- 声音是**按设备**存的（localStorage），换浏览器/换电脑/清缓存都要重设；Chrome 还能对单个站点「静音」，那种情况 toast 也弹不出来。

## 快捷回复同步（2026-12-18）

快捷回复是**每人一份**（`canned_replies.created_by`），没有共享池。要把某个人的发给所有人用现成脚本：

```bash
# 只看会改什么，不写库
sudo -u inbox DATABASE_PATH=/opt/-/telegram-inbox/data/inbox.db \
  node scripts/copy-canned-template.js --from <用户名> --all-roles --include-inactive --overwrite --prune --dry-run

# 真跑
sudo -u inbox DATABASE_PATH=... node scripts/copy-canned-template.js --from <用户名> --all-roles --include-inactive --overwrite --prune
```

- 默认只**补缺**（同名跳过），别人改过的正文不动；`--overwrite` 才是真镜像：同名条目改成来源的正文/分类/图片，顺序也照来源排；`--prune` 再删掉来源没有的条目（不加就只提示"多出 N 条没动"）。
- 默认只发给 `active = 1` 且非 viewer 的账号；`--include-inactive` 连停用的发（回来就能用），`--all-roles` 连统计员发。
- 可以重复跑：`--overwrite` 幂等，第二次输出"新增 0 条，更新 0 条"。改数据前先 `cp data/inbox.db data/backups/inbox-before-canned-sync-$(date +%Y%m%d-%H%M%S).db`。
- 跑完不用重启服务，接口每次请求都直接查库；前端要刷新页面才看到。
- `/deploy`（bridge）原来只同步 `src`、`public`、`server.js`、`package.json`，**`scripts/` 不在里面**，改脚本不会自动上生产——2026-12-18 已经补上（`ops/telegram-bridge/bridge.js` 的 syncs 和备份列表都加了 `scripts`），改 bridge 后要手动 sftp + `systemctl restart telegram-bridge`。

## AI 自动回复：默认关，且有三道闸（2026-12-18）

老板明确要求不开启 AI 自动回复。线上 `ai_enabled=0`、所有用户 `ai_enabled=0`，需要时由管理员在「管理 → AI」手动开。

就算有人开了，也有三道闸挡着群发：
1. **只回新鲜消息**：`AI_FRESH_MINUTES`（默认 10 分钟）之前的一律不回，`meta.history` 的更不回。
2. **重启不补发**：`resumeQueued()` 只恢复 10 分钟内的队列，更早的标 `skipped`。
3. **熔断**：`AI_AUTOREPLY_BURST_MAX`（默认 20 条）/ `AI_AUTOREPLY_BURST_WINDOW_MINUTES`（默认 10 分钟）内自动回复超量就停手，日志写「暂停自动回复」。

注意：`ai_enabled` 是服务启动时读进内存的（`let enabled = ...`），**改数据库要重启才生效**；走「管理 → AI」页面保存则会即时生效。手动「AI 草稿」不受总开关影响，只有 `configured()` 要求配好接口。

## 消息突然涌进来（历史回放）怎么防（2026-12-18 事故）

现象：某个时间点突然冒出一堆会话，里面的消息时间戳是几小时前甚至昨天的；紧接着 AI 自动回复挨个给这些老客户发了消息。

根因（两层）：
1. **Baileys 的 `messages.upsert` 有 `type` 字段**：`notify` 是实时新消息，`append` 是重连后 WhatsApp 把离线消息/历史一次性补推过来（`node.attrs.offline ? 'append' : 'notify'`）。我们原来不看 `type`，也不看时间戳，补推的老消息全当新消息：建会话、未读 +1、广播、`hooks.onInbound` 喂给 AI。
2. **AI 自动回复不看消息年龄**：老消息进了队列就回，`resumeQueued()` 启动时还会把历史上所有 `ai_status='queued'` 再跑一遍 —— 等于重启一次就把积压群发一次。

现在的口径：
- `whatsapp-web.js` 按**时间戳**判新旧（比 `type` 可靠）：超过 `WAWEB_HISTORY_GRACE_MINUTES`（默认 30 分钟）算补录，超过 `WAWEB_HISTORY_MAX_AGE_HOURS`（默认 48 小时）直接丢弃。
- 补录消息：照常入库（`meta.history=true`）、**计未读、推到前端、会话建成 `open`**，但**不响铃、不自动派单、不喂 AI、不把 `last_message_at` 顶到当前时间**（列表按真实时间排，不会突然挤到最上面）。一批补录完会推一个 `waweb.backfill` 事件，前端弹提示「补推了 N 条之前漏收的消息」。
  为什么计未读：WhatsApp 有时会把几小时前的客户消息延迟到重连时才吐出来（手机离线/同步延迟），这些是**真客户在等回复**，悄悄吞掉就会漏单（2026-12-19 就漏过两条：08:34、10:28 的消息 13:13 才到，无任何红点）。
- `ai.js` 兜底：`handleInbound` 只接 10 分钟内（`AI_FRESH_MINUTES`）且没打 `history` 标记的消息；`resumeQueued()` 只恢复 10 分钟内的，更早的直接标 `skipped`。
- 前端 `alertIncomingMessage` 见到 `meta.history` 不响铃不弹窗。

排查这类问题看三样：`messages` 里 `id` 连续但 `created_at` 跨度很大（一次性补录）、`conversations.created_at` 同一秒内冒出一批、`journalctl -u telegram-inbox | grep 补录历史消息`。

## 图文一起发时，附件说明也翻译（2026-12-18）

以前只有纯文字走翻译，图文一起发的中文说明会原样发给客户。现在附件说明和文字走同一条 `translate.prepareOutbound()`。

- 前端 `uploadAttachment()` 多了 `x-target-language` 头（取 `#replyLanguage`，没配翻译就是 `auto`）；body 是裸二进制，所以语言只能走请求头，跟 `x-caption`、`x-confirm-duplicate` 一样。
- 服务端 `/api/conversations/:id/media` 先翻 `x-caption` 再 `sendMedia()`，`file.caption` 存的就是译文，各渠道的 `sendMedia` 不用改逻辑；翻译结果放 `meta`（`originalText` / `targetLanguage` / `translated`），气泡下面会自动显示「原文 · 中文（简体）」。
- 失败口径：没配翻译却指定了语言 → 503 直接拦住，不把中文原样发出去；翻译接口报错 → 502，提示「先去掉说明只发图片」；译文超过 1024 字符 → 400。
- 只有 `telegram.js`（Bot）的 `sendMedia` 原来不接 `options`，已补上 `options.meta` 透传；其它渠道（facebook / telegram-user / whatsapp-web / accounts）本来就 spread `options.meta`。

## 快捷回复按人分开，顶部能切换（2026-12-18）

每个客服一份自己的快捷回复（`canned_replies.created_by`），谁写的只有谁用；超管能切到任意客服的列表看/改/替他新增。

- `GET /api/canned-replies?owner=<userId>`：默认返回自己的。`owner` 是别人时校验 —— 超管放行（`all`），组长只能看本组的（`group`），其他人 403。返回体多了 `owner {id, displayName}`、`editable`、`owners[]`（下拉选项，带条数；非超管/组长是空数组，前端据此隐藏下拉）。
- `POST /api/canned-replies` 支持 `ownerId`（只有超管能替别人建），`PUT /api/canned-replies/order` 也认 `ownerId`；`PATCH` / `DELETE` 超管能改别人的，客服只能改自己的。
- 前端 `#cannedOwner`（面板顶部「正在看」下拉）：切过去 `state.cannedOwnerId` 记住，标题变「某某 的快捷回复」，`state.cannedEditable=false` 时表单和编辑/删除按钮全部禁用（组长看组员就是这种只读态）。切回「我的快捷回复」才写自己名下。
- 输入框打 `/` 弹出的列表跟的是**当前正在看的列表**，顶部会标一行「某某 的快捷回复」，免得把别人的话术当成自己的发出去。

## 删除会话只有超管能做（2026-12-18）

- 服务端 `/api/conversations/bulk-delete` 挂的是 `requireSuperAdmin`，三种模式：`{ids:[...]}` 勾选删、`{beforeDate:"YYYY-MM-DD"}` 清理那天之前（`created_at` 早于当天 0 点）、`{all:true}` 清空全部。组长/客服一律 403，删了就找不回来。
- `{all:true}` 是侧栏 🗑（`#wipeAllBtn`）用的，前端连点两次 `window.confirm` 才发；`deleteConversationsBulk()` 里 `else if (!all)` 兜底，没条件又没 `all` 就 `return {deleted: []}`，不会误删全站。消息/备注/AI 建议都靠 `ON DELETE CASCADE` 跟着走。
- 前端 `#cleanOldBtn`（🧹「清理昨日之前」）和 `#bulkSelectDelete`（删除所选）都用 `cleanOldBtn.hidden = !superAdmin` 控制。`cleanOldConversations()` / `deleteBulkSelected()` 里还有一层 `isSuperAdminUser()` 兜底。
- **按钮位置**：🧹 在侧栏标题行（`sidebar-top-actions`，刷新按钮左边），不放在 `#sidebarFilters` 折叠面板里——面板默认收起，放里面等于超管看不见。勾选/按日分组仍在面板里。

## 「同事正在回复」提示（2026-12-18）

避免两个人同时回同一个客户：谁在输入框里打字，别人的列表和聊天标题就闪。

- 服务端 `src/typing.js`（内存，`ttlMs` 12 秒）：`POST /api/conversations/:id/typing {typing:true|false}` 上报/撤销，`GET` 拿当前名单。广播事件 `{type:"conversation.typing", conversationId, userId, displayName, typing, until}` 走 `broadcaster.broadcastAll`（跟 presence 一样不按 assignee 过滤），前端自己过滤 `state.me.id`。
- 每 3 秒 `sweep()` 把过期的广播成 `typing:false`；SSE 断开时如果这个人一条长连接都不剩（`onlineUserIds()` 里没有他），把他所有会话的标记撤掉——多标签页不算掉线。
- 前端 `public/app.js`：`pingTyping()` 4 秒节流 + 输入框有字时每 4 秒续一次心跳；清空输入框、发出去（`sendMessage` 里 `stopTyping`）、切会话都立刻撤。渲染在 `syncTypingIndicators()`：列表行 `.typing-chip`（"华东 正在回复"）+ 聊天顶部 `#typingBanner`（"华东 正在回复这个客户，别重复回"），CSS `@keyframes typingBlink` 闪，`prefers-reduced-motion` 下不闪。
- 列表行是复用节点的（`conversationSignature` 不变就不重建），所以打字状态只能靠 `syncTypingIndicators()` 打补丁，别指望重绘。`updateConversationSelection()` 每次重绘后都会调一次。

## 撞车硬拦截：别人刚回过，发之前先确认（2026-12-18）

闪烁提示是软提醒，这层是硬的：`POST /api/conversations/:id/messages` 在发送前查「这条会话 30 秒内有没有别人发过 out 消息」。

- 有 → 返回 `409 {error, conflict:{userId, senderName, messageId, preview, createdAt}}`，不落库不发渠道。附件/图文一起发走 `POST /api/conversations/:id/media`，同一套检查，确认标记换成请求头 `x-confirm-duplicate: 1`（body 是裸二进制，塞不进 JSON）。前端 `sendMessage` 捕获 409 → `window.confirm`（「华东 3 秒前刚回过这条：「…」，你这条还要发吗？」）→ 用户确认后带 `confirmDuplicate: true` 重发。
- 自己发的、AI 自动回复（`sender_id IS NULL`）、超过 30 秒的都不算，见 `recentOtherReply()` / `RECENT_REPLY_WINDOW_MS`（30 秒）。
- `uploadAttachment(file, caption, options)` 返回 `true/false`；409 且未确认时 `window.confirm` 问一句，确认后自己带 `{confirmDuplicate:true}` 重发一次（放在 finally 之后递归，否则会被 `state.uploading` 挡住）。
- 被拦下时前端把打的字放回输入框（`input.value = text`），确认重发时**不要**先清空输入框——`sendMessage` 自己会读值，清空就变成空消息直接 return，字白丢。
- 另外实时提醒：`message.created` 且 `direction === "out"`、sender 不是我、我又在同一个会话里写了字 → `showToast("X 刚回了这条，你正在写的内容可能重复了")`。
- 由于分配规则（`replyBlockedReason`）本来就只让负责人回话，实际撞车多是超管插话 / 组长改分配，拦截对超管同样生效。

## 未读会话永远置顶（2026-12-18）

侧栏最上面固定一段「未读」，未读会话不会因为消息旧而沉下去。

- 服务端 `src/store.js` 列表 `ORDER BY (c.unread_count > 0) DESC, COALESCE(last_message_at, created_at) DESC`，其它调用方（分页、导出）顺序一致。
- 前端 `splitUnreadFirst()` 把 `visibleConversations()` 拆成未读 / 其余两组，各自按 `lastMessageAt` 倒序；`unreadSectionNodes()` 复用 `daySectionNodes()`（key=`unread`）渲染可折叠的琥珀色头部，计数写 `${未读条数} 条未读`。
- 三个分组分支（超管按管理员、按日、按组）都以 `const nodes = [...unreadNodes];` 开头，不分组的路径是 `syncChildren(list, [...unreadNodes, ...itemNodes(rest)])`；各分组只吃 `rest`，否则未读会在下面重复出现一次。
- 快捷筛选是「未读」时不再套一层未读分组（`pinUnread = quickFilter() !== "unread"`），直接把未读铺开。
- 注意：进收件箱会自动选中列表第一条，现在第一条可能是最老的未读，等于顺手把它标成已读——这是期望行为（确实打开看了）。

## 快捷回复：文字 + 配图一起发（2026-12-18）

以前「插入」只把文字塞进输入框，配图得另外点「发图」立刻发走，客服改不了字。现在：

- 点「插入」（或点整条卡片）→ 文字进输入框，配图挂到输入框上方的 `#composerPending` 条（缩略图 + 文件名 + 移除），可以改完文字再发。
- 按发送 / Enter → `sendMessage()` 一进来先看 `state.pendingMedia`：有图就走 `uploadAttachment(file, 文字)`，文字当 caption，图片和文字一条发出去（caption ≤ 1024 字）。
- `uploadAttachment()` 现在返回 `true/false`；发失败时 `sendMessage` 把文字写回输入框、把图重新挂上，客服不用重打。
- 切会话 `selectConversation()` 会 `clearComposerMedia()`，避免把上一条的图发给别的客户；挂的图不跨刷新保存。
- 「发图」按钮保留，给「不想改、直接发」的场景。
- 样式用 `--ui-card` / `--ui-ink`（别用没定义的 `--ui-surface`，深色主题会白底白字）。

## 内部备注面板白底白字（2026-12-19）

老板反馈「内部备注会话框看不清楚字」。原因是深色主题下这几处还写着浅色背景的硬编码：

- `.comments-panel` 用了 `var(--ui-soft-1, #fafbfc)`，`--ui-soft-1` 根本没定义 → 落到接近白色的兜底值，面板上却是米白色文字，对比度 1.05:1。
- `.comment-item`、`.mention-picker` 硬写 `background: #fff`，同理变成白底白字。
- 顺带 `.asset-item`（素材库）也是 `var(--ui-soft-1, #f7f8fa)` + `.asset-thumb { background: #fff }`，`.asset-name` 用的 `--ui-text` 也不存在。

统一改成主题变量：面板 `--ui-soft`，卡片 `--ui-card`，文字 `--ui-chat-text` / `--ui-chat-muted`，边框 `--ui-line`。改完用无头浏览器量过对比度：备注正文 13.98:1（改前 1.05:1）。

规矩：新增样式只用 `--ui-*` 变量，别写死 `#fff` / `#fafbfc`，也别引用不存在的变量名（CSS 不会报错，只是悄悄用兜底色）。

## 暂时不接待（2026-12-19）

老板要一个「暂时不接待」的开关：按下去之后，客户不会自动派给这个人。

- 数据：`users.accepting`（默认 1），`openDatabase()` 里 `ensureColumn` 补列，老库自动加上。
- 接口：`PATCH /api/users/:id` 收 `accepting`（`toPublicUser` 里回传，前端按钮靠它翻转）。权限沿用这个接口原有的：超管管所有人，管理员管本组客服/统计员。
- 派单：`src/assignment.js` 的候选查询加了 `AND u.accepting = 1`，`least_active` / `round_robin` / `least_backlog` 三种策略、规则指定的人、一键派单全部走这一条 SQL，所以一处改完都生效。
- 边界：**只拦新派单**，手上已经接的会话不回收、不改状态——人可能在聊到一半去吃饭，回来接着回。
- 手动派单不拦：管理员在会话顶部下拉里还能选他，选项后面标「暂不接待」，属于明知故犯，交给人判断。
- 界面：团队弹窗每行多一个「暂停接待 / 恢复接待」按钮，暂停时行里挂琥珀色徽标「暂不接待 · 手上 N」；顶部汇总把暂停的人从「可接待」里剔除，另起一段「暂不接待 N 人」。
- 自助开关：`POST /api/me/accepting {accepting: bool}` 改自己的状态（`requireAuth`，统计员 403），顶栏 `#acceptingBtn` 调它。暂停时按钮点亮成琥珀色「恢复接待」，免得人忘了自己还停着。`applyMe()` 里同步刷新按钮，角色不是 agent/admin/super_admin 就不显示。
- 测试：`test/capacity.test.js` 六条用例——暂停后自动派单跳过、恢复后回到候选、暂停不动手上会话、自助暂停落库并生效、统计员 403、操作日志记 `user.accepting.pause/resume`。

## 客户语言只认第一句（2026-12-19）

问题：客户第一句是西语，后面回个「OK」，检测器判成英语，`conversations.detected_language` 被覆盖，之后整段回复都变英语。

- 新模块 `src/language.js`：
  - `isWeakLanguageSignal(text)` 判「这句话能不能代表母语」——去掉链接/提及/数字/表情/标点后，没字母、字母数 < 3、或者每个词都是通用词（ok/yes/thanks/hi/please…）都算弱信号，不拿来定语言。
  - `recordConversationLanguage(db, id, 检测结果, 原文)`：只在会话还没有 `detected_language` 时写入，写过就再不自动改。五个渠道（`telegram.js` / `telegram-user.js` / `whatsapp.js` / `whatsapp-web.js` / `facebook.js`）的入库逻辑统一走它，别再直接 `UPDATE ... SET detected_language`。
- 客服手动改：`PATCH /api/conversations/:id {replyLanguage}`，写新列 `conversations.reply_language`（自动识别的那列留着不动，方便「跟随客户」时回退）；传空字符串 = 清除。出站 `translate.prepareOutbound` 的顺序是 `reply_language → detected_language`。
- 前端：composer 里的「回复语言」下拉不再只存浏览器内存（原来 `state.replyLanguages` 是本地 map，换台电脑就丢），改成改一次就 PATCH 到会话，别的客服和 AI 都跟着用。文案提示「已把这位客户的语言设为 X，之后默认用它回复」。
- 已知边界：自动识别不会中途改语言，客户真换语言要客服手动选；老会话里已经被带偏的 `detected_language` 不会自动纠正，客服手动选一次即可。
- 测试：`test/language-lock.test.js` 五条——通用词判定、第一句定调后 OK 不改、首句是 OK 不定调、手动改语言落库与清除、出站手动优先。

## 会话列表只按客户最后一条消息排序（2026-12-19）

问题：客服一回复，`last_message_at` 就更新，会话立刻被顶到列表最上面，翻着别的客户就被打乱。

- 新列 `conversations.last_inbound_at`：只在客户来消息时写（`store.markInboundActivity(db, id, at)`，五个渠道的入库处各调一次；WhatsApp 补录历史消息那条分支也算）。客服自己的回复不动它。
- 列表排序键 `COALESCE(c.last_inbound_at, c.last_message_at, c.created_at)`：`src/store.js` 的 `listConversations` 和前端 `conversationSortStamp()` 用同一套，未读永远在最上面那段照旧。
- 前端 `conversationDay()`（今日/昨日/更早分组）也用 `conversationSortStamp()`，否则会出现「排在前面却归到更早」的错位。
- 老库迁移：`ensureColumn` 现在返回是否新增列；新增时调 `backfillLastInboundAt(db)` 用 `MAX(messages.created_at) WHERE direction='in'` 回填，只跑一次。
- 想改回「回复也顶上去」，只需把排序键换回 `last_message_at`。
- 测试：`test/list-order.test.js` 两条——出站不挪位置、客户新消息才顶到最上面；`test/modals.test.js` 里按日分组的断言同步改成新函数。

## 聊天窗口字号（2026-12-19）

老板反馈「聊天窗口显示的稍微大一点」，只调了尺寸，没动布局：

- `.bubble` 13px → 14.5px，行高 1.55 → 1.62，内边距 8/11 → 10/14，圆角 13 → 14
- `.message-stack` 上限 min(72%, 620px) → min(76%, 700px)，字大了不至于一行太挤
- 发送者名 10 → 11.5px，时间戳 9 → 10.5px，头像 28 → 30px，行间距 8 → 10px
- 输入框 13 → 14px，最小高度 42 → 46px
- 主题层只覆盖颜色，不用改；手机断点（`.message-stack` 84%/88%）实测 414px 无横向溢出
- 已知老问题（这次没动）：窄屏下输入框会被右侧按钮和翻译状态条挤到很窄，要修另说

## 翻译语言表（2026-12-19）

老板问「翻译里怎么没有马来语」：线上客户确实有说马来语（`ms`）和罗马尼亚语（`ro`）的，但 `LANGUAGES` 只有 17 种，客服选不了，标题还会显示成裸语言码 `ms`。

- `src/translate.js` 的 `LANGUAGES` 扩到 57 种（Google 翻译都支持），顺序按 中文 → 东南亚 → 南亚 → 中东/中亚 → 欧洲 → 非洲，`ms` 紧挨着 `id`。
- `public/app.js` 的 `FALLBACK_LANGUAGES` 必须同步（接口没回来时用它渲染下拉），`test/language-labels.test.js` 会比对两边是否一致——改一边不改另一边测试会红。
- 顺带影响：`groups.js` 的 `REPLY_LANGUAGE_CODES`、组默认语言校验、`languageLabel()`、前端 `languageName()` 都自动跟着扩展。
- 加语言只要往这两个数组里加一对 code/label，不用改别处。
- 测试：`test/languages.test.js`（马来语标签、会话 PATCH replyLanguage=ms）、`test/language-labels.test.js`（57 条中文名 + 前后端一致）。

## 客户语言显示（2026-12-19 修）

老板反馈「怎么无法显示客户语言的信息了」。两个原因：

1. **WhatsApp Web 补录历史消息的分支没调 `recordConversationLanguage`**（只在实时分支调了）。重连/重新扫码后整批老会话按补录入库，语言全空 —— 线上 28 个会话里 25 个没语言就是这么来的。现在 `if (changed)` 统一在分支外调一次，实时和补录都记。
2. **只有「Hi / Si / OK」这种短句的会话原来干脆不记语言**，界面就空着。现在改成两级：
   - 整句 → 直接定调并**锁住**（`conversations.language_locked = 1`），之后客户回 OK/YES 不会带偏（TASK-1 的规则保留）
   - 短句 → 先记成**临时值**（`language_locked = 0`），界面有东西看；等客户说整句自动换成锁定的语言
   - 客服手动改 `reply_language` 仍优先，不受影响
3. 老库自动回填：`language_locked` 列新增时跑 `backfillConversationLanguage()`，已识别的锁住，没识别的按**最早一条客户消息**补（整句优先，找不到整句就用短句做临时值）。
4. 回归守卫：`test/language-lock.test.js` 里有条源码级断言，补录分支漏调 `recordConversationLanguage` 会直接红。

## 删掉的会话又被导回来（2026-12-20 修）

老板清空会话后，过一会儿全部又回来了。原因：**删除只删本地库，WhatsApp / Facebook 那边的聊天还在**。
WhatsApp 个人号重连（每次部署重启 bridge 都会重连）会走 `messages.upsert` 的 `append` 分支，把历史消息整批重推，
`ingestMessage` 找不到会话就新建 —— 于是删掉的会话原地复活。

修法：**墓碑表 `conversation_tombstones`**
- 删除会话（单个 `DELETE /api/conversations/:id` 和批量 `/api/conversations/bulk-delete`）时写一条 `(channel, chat_id, deleted_at, deleted_by)`
- 五个渠道（telegram / telegram_user / whatsapp / whatsapp_web / facebook）在 `INSERT INTO conversations` 前调 `isChatDeleted(db, channel, chatKey, 消息时间)`
- 消息比删除时间旧 → 直接 `return { skipped: "deleted" }`，不建会话也不存消息
- 消息比删除时间新（含 60 秒缓冲，防秒级时间戳截断把新消息误杀）→ 放行，并清掉墓碑
- 注意各渠道的 channel 常量：telegram.js 里没有 `CHANNEL` 常量，要写死 `"telegram"`（踩过一次，`CHANNEL is not defined` 直接把入库全干掉了）

测试：`test/deleted-conversations.test.js`（老消息拦截、新消息放行、渠道隔离、接口写墓碑、五渠道源码守卫）。

## 语言下拉按使用频率排序（2026-12-20）

老板要求：用过的语言自动排到选择列表靠前。

- 后端 `src/translate.js` 的 `status()` 多返回 `recentLanguages`：出站译文的目标语言（**记在 `messages.meta_json.targetLanguage`，不是 `translation_language` 列，那列只有入站才写**）+ `conversations.reply_language`，按次数降序、次数相同看谁更近，最多 6 个，只保留 `LANGUAGES` 里认识的语言。
- 前端 `public/app.js` 的 `orderedLanguages()` 把 recent 提到最前、其余保持原顺序，用在会话内「回复语言」下拉和分组默认语言下拉；客服手动改语言后 `rememberRecentLanguage()` 本地立即把它提到最前，不用刷新。
- 坑：SQL 别名别叫 `language`，`messages` 表本来就有 `language` 列，`HAVING language ...` 会解析成那个列（出站是 NULL），整段统计直接空掉。用 `lang` 并放到外层 `WHERE`。

## 超管勾选删除客户（2026-12-20）

老板说「超管要能勾选删除聊天客户」，其实功能早就写好了，问题是 `#bulkBar`（含「勾选」按钮）被塞在 `#sidebarFilters` 折叠面板里，
面板默认收起 → 超管根本看不到按钮，只能去点「删除全部」。

- `public/index.html`：`#bulkBar` 挪到筛选面板外面，紧贴列表上方；按钮文案改「勾选删除」
- `public/app.js`：`#toggleSelectBtn` 只给超管（`applyRoleScope`），角色不对自动 `exitBulkSelect()`；新增 `#bulkSelectAll` 全选/取消全选（只选当前 `visibleConversations()`）
- 勾选 → `#bulkSelectFooter`（已选 N 个 / 全选 / 取消 / 删除所选）→ 确认 → `POST /api/conversations/bulk-delete { ids }`（`requireSuperAdmin`）→ 写墓碑
- 组长（admin）只能看到「按日分组」，看不到「勾选删除」
- 测试：`test/bulk-select-delete.test.js`（结构守卫：bulkBar 必须在 sidebarFilters 之外；角色守卫；全选；确认文案）；`test/modals.test.js` 里原来断言 bulkBar 在面板内的用例同步改了

## 自动回复（客服不在线时）（2026-12-21）

需求：客户不在线/客服不在线时，客户发消息自动回一句，内容可设置。

- `src/auto-reply.js`：新服务。设置存 `settings` 表（`auto_reply_enabled/text/trigger/cooldown_minutes`），
  触发条件三选一：`offline`（默认，没有客服在线）/ `after_hours`（复用 AI 的 `ai_work_start/end/timezone`）/ `always`
- 挂载点：`server.js` 的 `hooks.onInbound`（五个渠道共用），`ai.handleInbound` 之后调 `autoReply.handleInbound`
- 发送走各渠道的 `sendReply(conversation, text, {id:null, displayName:"自动回复"}, {meta:{autoReply:true}})`，
  所以会进会话线程、会按客户语言翻译（translate.prepareOutbound）
- 拦截：历史补录（`meta.history` 或超过 `autoReplyFreshMinutes`，默认 10 分钟）不回、群聊不回、已关闭会话不回、
  AI 接管（`ai.handles()`）不回、冷却期内不回（`conversations.auto_replied_at`）
- 自动回复**不算首响**：发送后把 `first_response_at` 还原成 NULL
- API：`GET/POST /api/admin/auto-reply`（`requireAdmin`，写审计 `auto_reply.updated`）
- UI：渠道配置弹窗新增 `<details data-section="autoreply">`（开关 / 触发条件 / 内容 / 冷却分钟），
  `renderAutoReplySettings()` 挂在 `renderChannelSettings()` 末尾
- 测试：`test/auto-reply.test.js`（9 个用例，含假 Telegram API 之外的全部路径 + API 往返 + 前端结构守卫）；
  `test/modals.test.js` 的段落列表要同步加 `autoreply`
- 本地联调技巧：`TELEGRAM_API_BASE=http://127.0.0.1:8099` + 假 `getMe/getUpdates/sendMessage` 就能端到端跑通入站→自动回复

### 自动回复快捷开关（2026-12-21 追加）

老板要求"所有面板明显位置都能开关"，所以开关做成了可复用的小药丸按钮：

- 标记：`<button class="ghost auto-reply-switch" data-auto-reply-toggle>`，里面 `.ar-dot` + `.ar-label` + `.ar-state`（开/关）
- 位置共 8 处：顶栏（`#aiBtn` 后面）+ 管理控制台 / 渠道配置 / 上号 / 团队 / 分组 / 统计看板 / AI 助手 的 `.modal-head`
  （弹窗头部要用 `.modal-head-actions` 包一层，和关闭按钮并排）
- JS：`state.autoReply` 是唯一真源；`loadAutoReplyState()` 进收件箱拉一次，`renderAutoReplyToggles()` 统一渲染，
  `toggleAutoReplyQuick()` 只 POST `{enabled}`（不动内容和冷却），成功后会同步渠道配置里的设置区和 `#autoReplyEnabled`
- 只对 admin / super_admin 显示（接口本身 requireAdmin，客服看不到开关）
- 主题坑：各主题用 `:root[data-theme] .ghost` 覆盖底色，会把 `.auto-reply-switch.on` 压掉；
  所以文件末尾有 `:root[data-theme] .auto-reply-switch.on` 兜底，用 `var(--green)` + `var(--ui-ink)`
- 窄屏（<860px）顶栏只留圆点和开/关，隐藏「自动回复」文字，避免顶栏溢出

### 自动回复的气泡要留着给客服回看（2026-12-21 追加）

老板要求：自动回复发出去的消息气泡必须留在会话里，客服回来能看到。

- 消息本身就落库（`messages`，`sender_name='自动回复'`，`meta.autoReply=true`），只有 180 天保留期会清
- 关键点：`src/auto-reply.js` 发完后把会话的 `last_message_direction` 改回 `'in'`，
  这样会话还留在「未回复」里（统计口径就是 `status != 'closed' AND last_message_direction = 'in'`），
  客服回来第一眼就能看到还没人接手；真人回复后自然变回 `'out'`
- 前端 `buildMessageRow`：出向且 `meta.autoReply` 的气泡加 `auto-reply` class + 上方「自动回复」标签，
  样式是虚线浅色气泡（和客服自己发的实色气泡明显区分），别加 emoji，服务器字体常缺

### 部署踩过的坑：src/app.js 和 public/app.js 同名（2026-12-21）

一次部署把 `src/app.js` 写成了浏览器版的 `public/app.js`，服务起来直接
`ReferenceError: document is not defined` 崩循环，生产停了 2 分钟。

- 传文件时临时名必须带目录前缀（`/tmp/up_src_app.js`、`/tmp/up_public_app.js`），别只用 basename
- 装完先 `node --check`，再 grep 兜底：`src/app.js` 里不该出现 `document.readyState`
- 重启后要轮询 `/api/health` 最多 60 秒再判定成败；5 秒就判定会把正常启动误判成失败
- 判定失败自动回滚（`cp -a 备份/src/. 应用/src/`）要等回滚后的健康检查通过再收工

### 自动回复：跟着在线人数自动开关，内容只有超管能改（2026-12-21 追加）

老板要求：在线员工 0 人自动开始回，有人上线自动停；员工可以自己开关，但**改不了回复内容**。

- `src/auto-reply.js` 的 `resolve()` 是唯一判定入口，优先级：总开关(`enabled`) > 员工开关(`staffSwitch`: `auto|on|off`) > 在线人数
- `followPresence` 只对 `trigger === "offline"` 生效；「每条都回」「非工作时间」按各自规则，别把它也套上去
- `handlePresenceChange()` 在 `broadcastPresence()` 里调用：在线人数 0 ↔ 有人的**bucket 变化**时把 `staffSwitch` 清回 `auto`
  （所以员工手动开的，只要有人上线/下线一次就回到自动模式，符合「有人上线自动取消」）
- 权限：`POST /api/admin/auto-reply`（内容/总开关/跟随开关）只有超管；`POST /api/auto-reply/switch` 是客服/组长/超管都能用的开关；
  `GET /api/auto-reply` 给所有员工读状态（`canEdit` 标记能不能改内容），统计员(viewer) 一律 403
- 前端：顶栏 `.auto-reply-switch` 现在对所有员工可见（`isStaffUser()`），`auto` class = 跟随在线人数（虚线边）；
  渠道设置面板里 `renderAutoReplySettings()` 按 `isSuperAdminUser()` 禁用输入并隐藏保存按钮
- 状态广播走 SSE `{type:"auto-reply", autoReply}`；`presence` 事件也会触发前端重读一次

### 自动回复的编辑框在「快捷回复」里（2026-12-21 追加）

老板嫌渠道设置里翻两层太麻烦，要求把自动回复的编辑搬进快捷回复面板。

- 表单本体（`#autoReplyForm` 及所有字段 id）在 `#cannedModal` 顶部的 `details.canned-autoreply` 里，
  `#channelsModal` 只留一句指路 + `#autoReplyOpenCannedBtn`（点了关掉渠道弹窗、打开快捷回复）
- 不要再把表单复制回渠道设置，id 会撞；`renderAutoReplySettings()` 已经改成逐个元素判空，两处都能调
- 快捷回复弹窗现在没选会话也能打开（`openCannedModal` 不再提前 return），只是插入时会提示先选会话，
  这样超管随时能改话术
- 弹窗里 `#autoReplyQuickBtn` 是给客服的开关（跟顶栏同一个接口），表单字段仍按 `isSuperAdminUser()` 禁用

## 渠道掉线别再静默（2026-12-22）

2026-12-22 16:25 线上 WhatsApp 个人号被踢（`登录已失效`），之后 6 小时没人发现：客户消息进不来、客服发不出去、
自动回复也没触发（没有进线就没有可回的对象）。当时站内告警没报，是因为 `ops.accountProblems()` 有一句
`if (!status.configured) continue;`——号被踢之后 `configured` 立刻变 false，正好被这行跳过了。

- `src/whatsapp-web.js`：`status()` 多给一个 `loggedOut`，别删；`scheduleLoggedOutRetry()` 在登录失效后
  10 分钟（`LOGGED_OUT_RETRY_MS`）自己再拉一次二维码，管理员回来点开就有现成的码，不用等他点按钮
- `src/ops.js`：告警条件改成 `if (!status.configured && !loggedOut) continue;`——掉线待扫码要报，
  「从没登录过的号」不报（否则红条会永久挂着）；顺带在 raise 时打一行 `站内告警：...` 便于事后对日志
- 前端：`alert.raised` 除了弹 toast，`playAlertSound()` 连响两下（固定 `bright.wav`，不受新消息静音影响）；
  告警条多了 `#alertBannerAction`「去重新扫码」，点了直接开账号池（非组长只提示找管理员）
- 告警条 `renderAlerts()` 不再自己拼 `⚠️`，图标由 `.alert-banner-icon` 给，别再重复
- 排查口诀：号「不能回复 + 没有自动回复」先看 `journalctl -u telegram-inbox | grep 登录已失效`，
  再看 `curl -s 127.0.0.1:3000/api/health` 的 `whatsappWebRunning`；扫码入口在「上号 · 账号池 → 该账号」
