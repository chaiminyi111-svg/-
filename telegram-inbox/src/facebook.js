const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { withTransaction } = require("./db");
const { applyPendingOutbound, getConversationById, isChatDeleted, markInboundActivity } = require("./store");
const { autoAssignConversation, onlineAgentIds } = require("./assignment");
const { recordConversationLanguage } = require("./language");
const { messagePreview, nowIso, toConversationSummary, toPublicMessage } = require("./util");
const { normalizeStorageState } = require("./session-state");
const { availableMemoryMb } = require("./system");
const proxySupport = require("./proxy");

const MEDIA_EXTENSION_BY_MIME = {
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/heic": ".heic",
  "image/avif": ".avif"
};

function mediaExtension(mimeType) {
  return MEDIA_EXTENSION_BY_MIME[String(mimeType || "").split(";")[0].trim().toLowerCase()] || ".jpg";
}

function inboundMediaDir(dataDir) {
  const dir = path.join(dataDir, "inbound-media");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function outboundMediaDir(dataDir) {
  const dir = path.join(dataDir, "outbound-media");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

const CHANNEL = "facebook";
const STATE_FILE = "storage-state.json";
const MESSENGER_URL = "https://www.facebook.com/messages/t/";
const DEFAULT_POLL_MS = 8000;
const RECONNECT_DELAY_MS = 15000;
const MAX_RECONNECT_ATTEMPTS = 3;
const LOGIN_CHECK_MS = 45000;
const MAX_THREADS = 30;

// Facebook 网页版（messenger.com / facebook.com/messages）同样是混淆过的 React DOM，
// 默认选择器尽量宽松，页面改版时用 FACEBOOK_SELECTORS 覆盖这个对象即可。
const DEFAULT_SELECTORS = {
  conversationItem: 'a[href*="/messages/t/"], a[href*="/messages/e2ee/t/"], a[href*="/messaging/t/"]',
  messageRow: '[role="main"] [role="row"], [role="main"] div[dir="auto"]',
  composer: '[role="main"] div[role="textbox"][contenteditable="true"], div[contenteditable="true"][role="textbox"]',
  accountName: '[aria-label="Your profile"], [aria-label="你的个人主页"], [aria-label="个人主页"]'
};

class FacebookError extends Error {
  constructor(message, code = "FACEBOOK_ERROR") {
    super(message);
    this.name = "FacebookError";
    this.code = code;
  }
}

function loadPlaywright() {
  try {
    return require("playwright");
  } catch {
    throw new FacebookError(
      "服务器未安装 playwright，无法驱动 Facebook 网页版；请在服务器执行 npm i --no-save playwright 并准备 chromium",
      "NOT_CONFIGURED"
    );
  }
}

function parseSelectors(raw) {
  if (!raw) return { ...DEFAULT_SELECTORS };
  try {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (parsed && typeof parsed === "object") return { ...DEFAULT_SELECTORS, ...parsed };
  } catch {}
  return { ...DEFAULT_SELECTORS };
}

function statePath(sessionPath) {
  return path.join(sessionPath, STATE_FILE);
}

function readSessionState(sessionPath) {
  try {
    const raw = fs.readFileSync(statePath(sessionPath), "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return null;
    return parsed;
  } catch {
    return null;
  }
}

function writeSessionState(sessionPath, state) {
  fs.mkdirSync(sessionPath, { recursive: true, mode: 0o700 });
  fs.writeFileSync(statePath(sessionPath), JSON.stringify(state, null, 2), { mode: 0o600 });
}

function clearSessionState(sessionPath) {
  try {
    fs.rmSync(statePath(sessionPath), { force: true });
  } catch {}
}

// 上传的 Playwright storageState 至少要有 cookies，否则一定是空文件或抓错了内容
function normalizeSessionState(input) {
  return normalizeStorageState(input, (message, code) => {
    throw new FacebookError(message, code);
  });
}

function chatKeyFor(accountId, remoteId) {
  return `facebook:${accountId}:${remoteId}`;
}

function remoteIdFromChatKey(chatKey, accountId) {
  const raw = String(chatKey || "");
  const prefix = accountId ? `facebook:${accountId}:` : "facebook:";
  return raw.startsWith(prefix) ? raw.slice(prefix.length) : raw.replace(/^facebook:/, "");
}

// 网页版拿不到稳定的远端消息 ID，用「会话 + 方向 + 内容 + 该内容在本会话里的第几次出现」
// 生成稳定 ID：新消息追加在末尾时，已有消息的 ID 不会变，重复入库能被唯一索引挡住。
// 列表预览 = 这个会话最后一条消息的截断文本。读回来的消息里找不到它，说明页面还没渲染完，
// 这时候绝不能把预览记成"已读"，否则那条消息就永久丢了
function previewMatchesRows(activity, rows) {
  const text = String(activity || "").trim();
  if (!text) return true;
  // 占位预览不是真实消息（老会话解不出来 / 列表还没刷出预览），不能当成"没读全"去死循环重试
  if (/^(\?|消息和通话将通过端到端加密)/.test(text)) return true;
  // 图片/文件消息的预览是"发送了附件"这类文案，不是消息正文
  if (/(发送了附件|发送了图片|发送了照片|发送了文件|附加了.*附件|无法查看附件|sent an attachment|sent a photo|sent a file|sent a video)/i.test(text)) {
    return true;
  }
  if (!Array.isArray(rows) || !rows.length) return false;
  const ours = /^(你|You)\s*[:：]/.test(text);
  const preview = text
    .split(" · ")[0]
    .replace(/^(你|You)\s*[:：]\s*/, "")
    .replace(/^未读消息\s*[:：]\s*/, "")
    .trim();
  if (!preview) return true;
  const norm = value => String(value || "").replace(/\s+/g, " ").toLowerCase();
  const head = norm(preview).slice(0, 16);
  if (!head) return true;
  // 只比最后一条：同一句话历史上发过多次，比任意一条会把"还没渲染出最新那条"误判成读完
  const last = rows[rows.length - 1];
  if (!last) return false;
  const lastDirection = last.direction === "out" ? "out" : "in";
  if (ours !== (lastDirection === "out")) return false;
  return norm(last.body).includes(head);
}

// 列表里的时间只有"刚刚/3秒/1分钟/34分钟/12小时"，只有 ≤1 分钟的才算"刚发生"
function isFreshActivity(activity) {
  const time = String(activity || "").split("·").pop().trim();
  return /刚刚|秒前|几秒|^1\s*分|^1\s*min|just now|^\d{1,2}\s*sec/i.test(time);
}

function stableMessageId(threadId, direction, body, occurrence) {
  return "fb-" + crypto
    .createHash("sha1")
    .update(`${threadId}|${direction}|${body}|${occurrence}`)
    .digest("hex")
    .slice(0, 24);
}

function threadIdFromHref(href) {
  const match = String(href || "").match(/\/messages\/(?:e2ee\/)?t\/([^/?#]+)/) ||
    String(href || "").match(/\/messaging\/t\/([^/?#]+)/);
  return match ? match[1] : "";
}

function createPlaywrightBrowser({ sessionPath, config, logger, account = null }) {
  const selectors = parseSelectors(config?.facebookSelectors);
  const headless = config?.facebookHeadless !== false;
  const executablePath = config?.facebookBrowserExecutable || undefined;
  // 远端浏览器模式：Chrome 跑在别的机器上，本机只通过 CDP 连过去
  const cdpUrl = String(config?.facebookCdpUrl || "").trim();

  let browser = null;
  let context = null;
  let page = null;
  let encryptedReported = false;
  let restoreWarned = false;
  let workPage = null;
  let proxyBridge = null;
  let workQueue = Promise.resolve();
  let listReady = false;
  let lastScrollAt = 0;
  // 记住哪些会话是加密的：直接命中正确地址，省掉先试错的那 12 秒
  const encryptedThreads = new Set();
  // remoteId -> 上次成功打开/读取的会话地址。同一个联系人可能同时存在
  // /messages/t/<id>/ 和 /messages/e2ee/t/<id>/ 两个不同的会话，来回跳会导致
  // 一部分消息进了加密会话、一部分进了普通会话，客户只能看到一半。
  const threadUrls = new Map();
  let ownsContext = true;

  async function open() {
    if (!cdpUrl) {
      const minFreeMb = Number(config?.facebookMinAvailableMb || process.env.FACEBOOK_MIN_AVAILABLE_MB || 600);
      const freeMb = availableMemoryMb();
      if (freeMb < minFreeMb) {
        throw new FacebookError(
          `服务器可用内存不足（${freeMb}MB，启动浏览器至少需要 ${minFreeMb}MB），已跳过启动。请先升级服务器内存再挂 Facebook`,
          "NOT_CONFIGURED"
        );
      }
    }
    const { chromium } = loadPlaywright();
    const state = readSessionState(sessionPath);
    if (!state && !cdpUrl) {
      throw new FacebookError("还没有上传 Facebook 登录状态，请先在本机登录并上传 storage-state.json", "NOT_CONFIGURED");
    }
    if (cdpUrl) {
      // 复用已有连接：每轮重连都新开一条 CDP 连接的话，旧连接不会马上释放
      if (!(browser && browser.isConnected?.())) {
        try {
          browser = await chromium.connectOverCDP(cdpUrl, { timeout: 30000 });
        } catch (error) {
          browser = null;
          throw new FacebookError(
            `连不上远端浏览器（${cdpUrl}）：${error?.message || error}。请确认指纹浏览器已启动该环境，且隧道/端口通`,
            "NOT_CONFIGURED"
          );
        }
      }
      // 必须复用浏览器默认上下文：登录态和端到端加密密钥都在里面，
      // 另开新上下文等于换了台新设备，加密会话照样解不开
      context = browser.contexts()[0] || (await browser.newContext());
      ownsContext = false;
    } else {
      // 端到端加密的密钥存在浏览器 profile 的 IndexedDB 里，storageState 带不走，
      // 所以用固定 profile 目录：还原聊天记录验证一次，重启后依然有效
      const profileDir = path.join(sessionPath, "profile");
      fs.mkdirSync(profileDir, { recursive: true, mode: 0o700 });
      browser = null;
      const normalized = normalizeSessionState(state);
      // 这个号绑了代理就走代理，否则和以前一样直接用服务器出口 IP
      const proxyRaw = String(account?.proxy_url || config?.facebookProxyUrl || "").trim();
      let browserProxy;
      try {
        const built = await proxySupport.browserProxyFor(proxyRaw);
        browserProxy = built.proxy;
        proxyBridge = built.bridge;
        if (browserProxy) {
          logger?.info?.(`[fb] 账号 ${account?.id || "-"} 走代理 ${proxySupport.maskProxyUrl(proxyRaw)}`);
        }
      } catch (error) {
        throw new FacebookError(`代理不可用：${error.message}`, "NOT_CONFIGURED");
      }
      try {
        context = await chromium.launchPersistentContext(profileDir, {
          headless,
          executablePath,
          proxy: browserProxy,
          viewport: { width: 900, height: 620 },
          args: [
            "--no-sandbox",
            "--disable-dev-shm-usage",
            "--disable-gpu",
            "--disable-extensions",
            "--disable-sync",
            "--no-first-run",
            "--disable-default-apps",
            "--mute-audio",
            "--disable-background-networking",
            "--disable-features=IsolateOrigins,site-per-process,Translate,BackForwardCache,MediaRouter",
            "--enable-low-end-device-mode",
            "--force-device-scale-factor=1",
            "--disable-blink-features=AutomationControlled",
            "--js-flags=--max-old-space-size=320"
          ]
        });
      } catch (error) {
        const bridge = proxyBridge;
        proxyBridge = null;
        if (bridge) await bridge.close().catch(() => {});
        throw error;
      }
      // launchPersistentContext 不认 storageState，登录 cookie 得手动塞进去。
      // 先清空 profile 里的旧 cookie：每次重新导入后旧的 xs/c_user 还留在 profile 里，
      // 和新的一混，FB 会看到互相矛盾的会话，几分钟就把号踢下线（今天反复掉线的主因之一）
      if (normalized.cookies?.length) {
        await context.clearCookies().catch(() => {});
        await context.addCookies(normalized.cookies);
        const names = normalized.cookies.map(cookie => cookie.name);
        logger?.info?.(
          `[fb] 已载入登录状态：${names.length} 条 cookie（c_user=${names.includes("c_user")}，xs=${names.includes("xs")}）`
        );
      }
      // 抹掉 navigator.webdriver 等自动化特征，降低被 Facebook 判定为机器人而踢下线的概率
      await context.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => undefined });
        Object.defineProperty(navigator, "languages", { get: () => ["zh-CN", "zh", "en"] });
        Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3] });
      }).catch(() => {});
      ownsContext = true;
    }
    context.setDefaultTimeout(30000);
    // 图片/字体/视频对读消息毫无用处，拦掉能省一大块 CPU（2 核机器扛不住完整 FB 页面）
    await context.route("**/*", route => {
      const type = route.request().resourceType();
      if (type === "image") {
        // 头像是最大的一块，照旧拦掉；消息里的图片要放行，否则端到端加密的图片
        // 连解密后的 blob 都拿不到，客户发的图就永远是"无法查看附件"
        const url = route.request().url();
        if (/static\.xx\.fbcdn\.net|\/t39\.30808-1\/|\/rsrc\.php\//.test(url)) {
          return route.abort().catch(() => {});
        }
        return route.continue().catch(() => {});
      }
      if (type === "media" || type === "font") {
        return route.abort().catch(() => {});
      }
      return route.continue().catch(() => {});
    }).catch(() => {});
    // 不授权通知的话 Facebook 会弹横幅，一弹就把整页刷掉
    await context.grantPermissions(["notifications"], { origin: "https://www.facebook.com" }).catch(() => {});
    // 远端浏览器里用户自己开着标签页，我们只用自己新开的那个
    page = ownsContext ? context.pages()[0] || (await context.newPage()) : await context.newPage();
    await keepPageActive(page);
    await page.goto(MESSENGER_URL, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(4000);
    return page;
  }

  async function isLoggedIn() {
    if (!page) return false;
    const deadline = Date.now() + LOGIN_CHECK_MS;
    do {
      if (/\/login|\/checkpoint|\/recover/i.test(page.url())) return false;
      for (const selector of [selectors.composer, selectors.conversationItem]) {
        if (await page.$(selector)) return true;
      }
      await page.waitForTimeout(2000);
    } while (Date.now() < deadline);
    return false;
  }

  function currentUrl() {
    try {
      return page?.url() || null;
    } catch {
      return null;
    }
  }

  // 主页标题是 "昵称 | Facebook"，拿不到 og:title 时会只剩站名，这种当没抓到
  function cleanProfileName(raw) {
    const name = String(raw || "").replace(/\s*\|\s*Facebook.*$/i, "").trim();
    if (/^(facebook|messenger|meta|log ?in|sign ?up|登录|注册|chats?|messages?|profile|首页|通知|通知中心|动态|好友|朋友|groups?|watch|marketplace|notifications?|home|feed)$/i.test(name)) {
      return "";
    }
    return name;
  }

  // messenger 页面标题只有 "Messenger"，昵称得开个临时标签页去主页拿一次
  async function fetchProfileName(profileId) {
    let tab;
    try {
      tab = await context.newPage();
      await tab.goto(`https://www.facebook.com/profile.php?id=${profileId}`, {
        waitUntil: "domcontentloaded",
        timeout: 20000
      });
      // 跳去通知/首页时不认标题，那上面的「通知」不是昵称
      const landed = String(tab.url() || "");
      if (!/(profile\.php\?id=|\/me\/|\/\d{6,})/.test(landed)) return "";
      const og = await tab
        .evaluate(() => document.querySelector('meta[property="og:title"]')?.getAttribute("content") || "")
        .catch(() => "");
      const title = await tab.title();
      return cleanProfileName(og || title);
    } catch {
      return "";
    } finally {
      await tab?.close().catch(() => {});
    }
  }

  // 侧栏头像的 aria-label 改版很勤，选不中就退回 c_user cookie + 页面标题，
  // 至少能拿到主页 id，二维码和「复制账号」才做得出来。
  async function loggedInAs() {
    if (!page) return null;
    let name = "";
    let href = "";
    try {
      const info = await page.evaluate(selector => {
        const node = document.querySelector(selector);
        if (!node) return null;
        const anchor = node.closest("a") || node.querySelector("a");
        return {
          name: (node.textContent || "").trim(),
          href: anchor?.getAttribute("href") || ""
        };
      }, selectors.accountName);
      if (info) {
        name = info.name || "";
        href = info.href || "";
      }
    } catch {
      /* 选不中就往下走 */
    }
    if (!href || !name) {
      try {
        const found = await page.evaluate(() => {
          const anchor = document.querySelector('a[href$="/me/"], a[href*="profile.php?id="]');
          if (!anchor) return null;
          return {
            href: anchor.getAttribute("href") || "",
            name: (anchor.getAttribute("aria-label") || anchor.querySelector("img")?.getAttribute("alt") || "").trim()
          };
        });
        if (found) {
          href = href || found.href;
          name = name || found.name;
        }
      } catch {
        /* ignore */
      }
    }
    let cUser = "";
    try {
      const cookies = await context.cookies();
      cUser = cookies.find(cookie => cookie.name === "c_user" && cookie.value)?.value || "";
    } catch {
      /* ignore */
    }
    if (!name) {
      try {
        name = await page.evaluate(() => {
          const og = document.querySelector('meta[property="og:title"]')?.getAttribute("content") || "";
          const heading = document.querySelector("h1")?.textContent || "";
          return (og || heading).trim();
        });
      } catch {
        /* ignore */
      }
      name = cleanProfileName(String(name || "").replace(/\s*[|·-]\s*(Messenger|Facebook).*$/i, ""));
    }
    if (!href && cUser) href = `/profile.php?id=${cUser}`;
    if (!href && !name) return null;
    if (!name) {
      const profileId = String(href || "").match(/profile\.php\?id=(\d+)/)?.[1] || cUser;
      if (profileId) name = await fetchProfileName(profileId);
    }
    const path = String(href || "").replace(/^https?:\/\/[^/]+/, "");
    const idMatch = path.match(/profile\.php\?id=(\d+)/) || path.match(/^\/(\d{5,})\/?$/) ||
      (cUser ? [null, cUser] : null);
    const userMatch = path.match(/^\/([A-Za-z0-9.]{3,50})\/?$/);
    const username = !idMatch && userMatch ? userMatch[1] : "";
    const id = idMatch ? idMatch[1] : "";
    return {
      name,
      id,
      username,
      url: id ? `https://www.facebook.com/profile.php?id=${id}`
        : username ? `https://www.facebook.com/${username}`
        : ""
    };
  }

  // 后台标签页会被 Chrome 冻结，JS 定时器和渲染几乎停摆（实测读一次列表要 17 秒）。
  // 用 CDP 让页面以为自己是前台页面，不需要真的切换激活标签。
  async function keepPageActive(target) {
    if (!target || !context) return;
    try {
      const session = await context.newCDPSession(target);
      await session.send("Emulation.setFocusEmulationEnabled", { enabled: true });
      await session.detach().catch(() => {});
      // 动画/过渡在 2 核机器上是纯浪费，关掉能省一截 CPU
      await target
        .addStyleTag({ content: "*,*::before,*::after{animation:none!important;transition:none!important;}" })
        .catch(() => {});
    } catch {}
  }

  async function ensureListPage() {
    if (!page || page.isClosed()) throw new FacebookError("Facebook 浏览器未启动", "NOT_CONFIGURED");
    const url = page.url() || "";
    // 列表页常驻：Messenger 的会话列表是实时推送的，只有不在列表页时才重新加载
    let pathname = "";
    try {
      pathname = new URL(url).pathname.replace(/\/+$/, "");
    } catch {}
    if (pathname !== "/messages/t" && pathname !== "/messages") {
      await page.goto(MESSENGER_URL, { waitUntil: "domcontentloaded" }).catch(() => {});
      listReady = false;
    }
    return page;
  }

  async function listConversations() {
    const t0 = Date.now();
    const target = await ensureListPage();

    const collect = () => target.$$eval(
      selectors.conversationItem,
      (nodes, sels) => nodes.map(node => {
        const href = node.getAttribute("href") || "";
        const label = node.getAttribute("aria-label") || "";
        // innerText 才有换行：首行是名字，后面是"你: 预览"和时间
        const text = node.innerText || node.textContent || "";
        const lines = text.split("\n").map(part => part.trim()).filter(Boolean);
        return {
          href,
          title: lines[0] || label.slice(0, 60),
          activity: lines.slice(1).join(" "),
          unread: /未读|Unread/i.test(`${label} ${text}`),
          sels
        };
      }),
      selectors
    );

    // 常驻列表页已经渲染好了，直接读 DOM；只有首轮/页面丢了才需要等它渲染
    let items = [];
    const attempts = listReady ? 3 : 15;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      items = await collect().catch(() => []);
      if (items.length) break;
      await target.waitForTimeout(listReady ? 800 : 1500);
    }
    listReady = true;
    const t1 = Date.now();
    if (!items.length) {
      const currentUrl = target.url() || "";
      // 被 FB 踢回登录页时列表永远是 0 个，不报错就会一直"假装在线"（既收不到也发不出）
      if (/\/login|\/checkpoint/i.test(currentUrl)) {
        throw new FacebookError(
          "Facebook 登录状态已失效（页面跳到了登录页），请重新导入 cookie",
          "NOT_CONFIGURED"
        );
      }
      // 页面被 FB 刷掉或渲染失败：下一轮重新加载
      listReady = false;
      await target.goto(MESSENGER_URL, { waitUntil: "domcontentloaded" }).catch(() => {});
    }

    // 懒加载的旧会话要滚动才出现；新消息永远在最上面，没必要每轮都滚，几分钟补一次即可
    if (Date.now() - lastScrollAt > 240000) {
      lastScrollAt = Date.now();
      let previousCount = -1;
      for (let round = 0; round < 6 && items.length !== previousCount; round += 1) {
        previousCount = items.length;
        await target.evaluate(() => {
          const link = document.querySelector('a[href*="/messages/e2ee/t/"], a[href*="/messages/t/"]');
          let el = link;
          while (el && el !== document.body) {
            const style = window.getComputedStyle(el);
            if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 40) {
              el.scrollTop = el.scrollHeight;
              return;
            }
            el = el.parentElement;
          }
          window.scrollTo(0, document.body.scrollHeight);
        }).catch(() => {});
        await target.waitForTimeout(1200);
        items = await collect().catch(() => items);
      }
    }

    const seen = new Set();
    const conversations = [];
    for (const item of items) {
      const id = threadIdFromHref(item.href);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      // 只增不减：列表里两种地址交替出现时，删掉会让发送在加密/普通会话之间来回跳
      if (/\/messages\/e2ee\//.test(item.href)) encryptedThreads.add(id);
      conversations.push({
        id,
        title: item.title || "Facebook 用户",
        username: "",
        activity: item.activity || "",
        unread: Boolean(item.unread)
      });
      if (conversations.length >= MAX_THREADS) break;
    }
    if (config?.facebookDebug) logger?.info(`[fb] 列表耗时 ${Date.now() - t0}ms（加载 ${t1 - t0}ms，条目 ${items.length}）`);
    const encrypted = await target
      .$$eval('a[href*="/messages/e2ee/t/"]', nodes => nodes.length)
      .catch(() => 0);
    if (encrypted && !encryptedReported) {
      encryptedReported = true;
      logger?.info(`Facebook 有 ${encrypted} 个端到端加密会话（使用当前浏览器设备的密钥）`);
    }
    return conversations;
  }

  // 在会话列表里点开某个会话：FB 是前端路由，切换只要 100-300ms；
  // 直接 goto 会话地址是整页加载，要 4-6 秒（实测）。差 20 倍。
  async function clickThreadRow(target, remoteId) {
    const selectors = [
      `a[href*="/t/${remoteId}/"]`,
      `a[href$="/t/${remoteId}"]`
    ];
    for (const selector of selectors) {
      const link = await target.$(selector).catch(() => null);
      if (!link) continue;
      await link.click({ force: true }).catch(() => {});
      return true;
    }
    return false;
  }

  async function waitForComposer(target, timeout = 15000) {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (/\/login|\/checkpoint/i.test(target.url() || "")) return "login";
      if (await target.$(selectors.composer).catch(() => null)) return "ok";
      await target.waitForTimeout(150);
    }
    return "timeout";
  }

  function threadUrlPattern(remoteId) {
    return new RegExp(`/messages/(e2ee/)?t/${encodeURIComponent(remoteId)}/?`);
  }

  // 输入框在旧会话里也存在，只看"有没有输入框"会把上一个会话当成目标会话，
  // 消息就发给了上一个人。地址必须真的切过去。
  async function ensureThreadOpen(target, remoteId, timeout = 8000) {
    const pattern = threadUrlPattern(remoteId);
    if (pattern.test(target.url() || "")) return true;
    await target.waitForURL(pattern, { timeout, waitUntil: "commit" }).catch(() => {});
    return pattern.test(target.url() || "");
  }

  // 点列表切换是前端路由：地址先变、消息面板后换。只看地址会在面板还没换过来的
  // 那几百毫秒里把字打进上一个会话。这里额外要求面板内容真的变了。
  function threadPaneSignature(target) {
    return target
      .evaluate(() => {
        const main = document.querySelector('[role="main"]');
        if (!main) return "";
        const rows = main.querySelectorAll('[role="row"]');
        // 切换途中会先清空再填充，0 行不算"换好了"，否则会误判成功
        if (!rows.length) return "";
        const first = rows[0];
        const label = first.getAttribute("aria-label") || first.innerText || "";
        return `${rows.length}::${label.replace(/\s+/g, " ").slice(0, 120)}`;
      })
      .catch(() => "");
  }

  async function waitThreadSwapped(target, remoteId, beforeSignature, timeout = 6000) {
    const pattern = threadUrlPattern(remoteId);
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const signature = await threadPaneSignature(target);
      if (pattern.test(target.url() || "") && signature && signature !== beforeSignature) return true;
      await target.waitForTimeout(150);
    }
    return false;
  }

  // skipClick：发送前必须用整页打开。点列表是前端路由，地址先变、消息面板后换，
  // 中间那几百毫秒里输入框还连着上一个会话，字就打给了上一个人。
  async function openConversationOn(target, remoteId, { skipClick = false } = {}) {
    if (!target) throw new FacebookError("Facebook 浏览器未启动", "NOT_CONFIGURED");
    const id = encodeURIComponent(remoteId);
    // 加密会话的地址是 /messages/e2ee/t/<id>/，普通会话是 /messages/t/<id>/
    const plainUrl = `${MESSENGER_URL}${id}/`;
    const e2eeUrl = `https://www.facebook.com/messages/e2ee/t/${id}/`;
    const candidates = [];
    const remembered = threadUrls.get(remoteId);
    if (remembered) candidates.push(remembered);
    for (const url of encryptedThreads.has(remoteId) ? [e2eeUrl, plainUrl] : [plainUrl, e2eeUrl]) {
      if (!candidates.includes(url)) candidates.push(url);
    }

    // 已经在目标会话上
    if (new RegExp(`/messages/(e2ee/)?t/${id}/?$`).test(target.url() || "")) {
      threadUrls.set(remoteId, target.url());
      return true;
    }
    // 先停在 Messenger 里（列表或任意会话页），之后切换都是前端路由
    if (!/\/messages\/(e2ee\/)?t\//.test(target.url() || "")) {
      await target.goto(MESSENGER_URL, { waitUntil: "commit" }).catch(() => {});
      await target.waitForSelector('a[href*="/t/"]', { timeout: 15000 }).catch(() => {});
    }
    if (!skipClick && await clickThreadRow(target, remoteId)) {
      // 地址变了不代表面板换好了，两个都要满足，否则后面按回车会发给上一个人
      const beforeSignature = await threadPaneSignature(target);
      const switched = await waitThreadSwapped(target, remoteId, beforeSignature, 6000);
      const state = await waitForComposer(target, 8000);
      if (state === "login") return false;
      if (state === "ok" && switched) {
        // 只钉住第一次打开的地址：读消息走点列表，侧栏里同一个联系人的
        // 加密/普通两种地址交替出现时，跟着变会让发送在两边来回跳
        if (!threadUrls.has(remoteId)) threadUrls.set(remoteId, target.url());
        return true;
      }
      logger?.warn(`[fb] 点列表没切到 ${remoteId}（面板未更新），改走整页打开：${target.url()}`);
    }

    for (const url of candidates) {
      if ((target.url() || "") !== url) {
        // commit 比 domcontentloaded 早得多：FB 的脚本要加载好几秒，等 DOM 就绪太亏
        await target.goto(url, { waitUntil: "commit" }).catch(() => {});
      }
      const state = await waitForComposer(target, 15000);
      if (state === "login") return false;
      // 整页打开后 DOM 一定是目标会话的，只要地址对就可以发
      if (state === "ok" && await ensureThreadOpen(target, remoteId, 3000)) {
        threadUrls.set(remoteId, target.url());
        return true;
      }
    }
    if (config?.facebookDebug) {
      const body = await target
        .evaluate(() => (document.body.innerText || "").slice(0, 160).replace(/\n+/g, " "))
        .catch(() => "");
      logger?.warn(`[fb] 打不开会话 ${remoteId}：${target.url()} | ${body}`);
    }
    return false;
  }

  let warmTargetId = "";
  let sendQueued = 0;
  let sendPage = null;
  let sendQueue = Promise.resolve();

  let warmedKey = "";

  // 有未读就提前把那个会话在发送页打开：回复时省掉整页加载
  function warmNewest(conversations) {
    const newest = conversations.find(item => item.unread);
    if (!newest) return;
    const key = `${newest.id}|${newest.activity || ""}`;
    if (key === warmedKey) return;
    warmedKey = key;
    warmThread(newest.id).catch(() => {});
  }

  async function warmThread(remoteId) {
    if (!page || !context || !remoteId || sendQueued > 0) return;
    warmTargetId = remoteId;
    if (sendPage && !sendPage.isClosed() && (sendPage.url() || "").includes(`/t/${remoteId}`)) return;
    try {
      await withSendPage(async target => {
        if (warmTargetId !== remoteId) return;
        await openConversationOn(target, remoteId);
      });
    } catch {}
  }

  async function ensureSendPage() {
    if (sendPage && !sendPage.isClosed()) return sendPage;
    if (!context) throw new FacebookError("Facebook 浏览器未启动", "NOT_CONFIGURED");
    sendPage = await context.newPage();
    await keepPageActive(sendPage);
    return sendPage;
  }

  // 发送单独一张页面：不跟抓取抢，用户点了发送就立刻走
  function withSendPage(fn) {
    const run = sendQueue.then(async () => fn(await ensureSendPage()));
    sendQueue = run.then(() => {}, () => {});
    return run;
  }

  async function ensureWorkPage() {
    if (workPage && !workPage.isClosed()) return workPage;
    if (!context) throw new FacebookError("Facebook 浏览器未启动", "NOT_CONFIGURED");
    workPage = await context.newPage();
    await keepPageActive(workPage);
    return workPage;
  }

  // 抓消息和发消息共用工作页，但必须串行：同时导航会互相打断（上下文被销毁）
  function withWorkPage(fn) {
    const run = workQueue.then(async () => fn(await ensureWorkPage()));
    workQueue = run.then(() => {}, () => {});
    return run;
  }

  function readMessageRows(target) {
    return target.$$eval(
      selectors.messageRow,
      (nodes, sels) => {
        const main = document.querySelector('[role="main"]') || document.body;
        const mainRect = main.getBoundingClientRect();
        const pickText = node => {
          const own = node.matches("div[dir='auto']") ? node : node.querySelector("div[dir='auto']");
          return ((own?.textContent || node.textContent || "").trim());
        };
        // 气泡靠右=我方发出：FB 的消息行没有 aria 标记，只能看位置
        const isOutgoing = node => {
          const label = `${node.getAttribute("aria-label") || ""}`.toLowerCase();
          if (/you sent|sent by you|已发送|你发送/.test(label)) return true;
          const bubble = node.closest("span.html-span") || node.parentElement || node;
          const rect = bubble.getBoundingClientRect();
          if (!rect.width) return false;
          return mainRect.right - rect.right < rect.left - mainRect.left;
        };
        // 头像、表情、图标：按域名和尺寸滤掉。收到的图片 FB 会画成 data:image/...;base64
        const isMessageImage = img => {
          const src = String(img.getAttribute("src") || "");
          if (!src) return false;
          if (/static\.xx\.fbcdn\.net|\/rsrc\.php\/|\/t39\.30808-1\//.test(src)) return false;
          const w = img.naturalWidth || 0;
          const h = img.naturalHeight || 0;
          if (/^data:/.test(src)) return w > 140 || h > 140;
          if (w && h && w <= 140 && h <= 140) return false;
          return true;
        };
        // 选择器同时命中消息行和内层 div[dir=auto]，同一条消息会算两次（入库变重复）
        const leafNodes = nodes.filter(node => !nodes.some(other => other !== node && node.contains(other)));
        const entries = leafNodes.map(node => ({
          node,
          images: [...new Set(Array.from(node.querySelectorAll("img")).filter(isMessageImage).map(img => img.getAttribute("src")))]
        }));
        // 纯图片消息没有 div[dir=auto]，上面那批节点里根本没有它，得单独按 DOM 顺序补进来
        for (const img of Array.from(main.querySelectorAll("img")).filter(isMessageImage)) {
          if (leafNodes.some(node => node.contains(img))) continue;
          const bubble = img.closest('[role="presentation"]') || img.parentElement?.parentElement || img.parentElement;
          if (!bubble) continue;
          // 方向看图片自己的位置：外层容器是整行宽，拿它判断永远是"收"
          const existing = entries.find(entry => entry.node === bubble);
          if (existing) {
            existing.images.push(img.getAttribute("src"));
            continue;
          }
          entries.push({ node: bubble, images: [img.getAttribute("src")], direction: isOutgoing(img) ? "out" : "in" });
        }
        entries.sort((a, b) => {
          if (a.node === b.node) return 0;
          return a.node.compareDocumentPosition(b.node) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
        });
        // 每条消息外层都有 aria-label，例如「Enter，消息由Joe Robert发送于15:56：附加了一张图片」。
        // 这是同一条消息唯一稳定的标识：图片换分辨率、文字重发都靠它区分/去重
        const labelledEls = Array.from(main.querySelectorAll("[aria-label]")).filter(el =>
          /发送于|sent by/i.test(String(el.getAttribute("aria-label") || ""))
        );
        const findLabel = node => {
          // 直接命中：label 所在的容器包着这条消息（文档顺序靠后的更内层，取最后一个）
          let hit = "";
          for (const el of labelledEls) if (el.contains(node)) hit = String(el.getAttribute("aria-label") || "") || hit;
          if (hit) return hit;
          // 兜底：往上找一层只框住这一条消息的容器，再看它里面有没有 label
          let el = node;
          for (let k = 0; k < 10 && el && el !== main; k += 1) {
            const inside = labelledEls.filter(item => el.contains(item));
            if (inside.length === 1) return String(inside[0].getAttribute("aria-label") || "");
            if (inside.length > 1) return "";
            el = el.parentElement;
          }
          return "";
        };
        return entries.map(({ node, images, direction }) => {
          const timeNode = node.querySelector("time[datetime], abbr[data-utime], [data-timestamp]");
          const text = pickText(node);
          const label = findLabel(node);
          const labelDirection = /消息由你发送于|you sent|Sent by you/i.test(label)
            ? "out"
            : /消息由.+?发送于|sent by/i.test(label) ? "in" : "";
          return {
            // 图片消息正文是空的，别把 alt 之类的噪音当正文
            body: images.length && !text.replace(/\s/g, "") ? "" : text,
            direction: labelDirection || direction || (isOutgoing(node) ? "out" : "in"),
            images,
            label,
            createdAt: timeNode?.getAttribute("datetime") || ""
          };
        });
      },
      selectors
    );
  }

  function hotThreadId() {
    if (!sendPage || sendPage.isClosed() || sendQueued > 0) return "";
    const url = sendPage.url() || "";
    const match = url.match(/\/messages\/(?:e2ee\/)?t\/([^/?#]+)/);
    return match ? match[1] : "";
  }

  // 消息列表是虚拟滚动的：页面上看不到最新那条，就读不到。读之前先滚到底
  async function scrollMessagesToBottom(target) {
    await target.evaluate(() => {
      const row = document.querySelector('[role="main"] [role="row"], [role="main"] div[dir="auto"]');
      let el = row;
      while (el && el !== document.body) {
        const style = window.getComputedStyle(el);
        if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 20) {
          el.scrollTop = el.scrollHeight;
          return;
        }
        el = el.parentElement;
      }
    }).catch(() => {});
    await target.waitForTimeout(250);
  }

  async function fetchMessages(remoteId, options = {}) {
    // 发送页正停在这个会话上（用户刚点开/刚回复过）：直接读，省掉整页加载
    if (sendPage && !sendPage.isClosed() && sendQueued === 0) {
      const onThread = new RegExp(`/messages/(e2ee/)?t/${remoteId}/?$`).test(sendPage.url() || "");
      if (onThread) {
        if (options.refresh) await scrollMessagesToBottom(sendPage);
        const rows = await readMessageRows(sendPage).catch(() => []);
        if (rows.length) return rows;
      }
    }
    return withWorkPage(async target => {
      const opened = await openConversationOn(target, remoteId);
      if (!opened) return [];
      // 输入框出现 ≠ 消息渲染完：端到端加密的会话要 2-3 秒才把消息解出来，
      // 之前固定等 600ms 就读，经常读到 0 条（新消息就这样被漏掉了）
      await target.waitForTimeout(400);
      await scrollMessagesToBottom(target);
      const needsRestore = await target
        .evaluate(() => /立即还原|发送验证码/.test(document.body.innerText || ""))
        .catch(() => false);
      if (needsRestore && !restoreWarned) {
        restoreWarned = true;
        logger?.warn("Facebook 有会话显示「还原消息」：这台浏览器还没拿到加密密钥，请在它上面用 PIN 还原一次");
      }
      // 端到端加密的图片要先解密成 blob 才画出来，等它加载完再读
      await target
        .evaluate(() =>
          Promise.all(
            Array.from(document.querySelectorAll('[role="main"] img'))
              .filter(img => !img.complete)
              .map(
                img =>
                  new Promise(resolve => {
                    img.addEventListener("load", resolve, { once: true });
                    img.addEventListener("error", resolve, { once: true });
                    setTimeout(resolve, 1500);
                  })
              )
          )
        )
        .catch(() => {});
      let rows = await readMessageRows(target).catch(() => []);
      const deadline = Date.now() + 4500;
      while (!rows.length && Date.now() < deadline) {
        await target.waitForTimeout(400);
        await scrollMessagesToBottom(target);
        rows = await readMessageRows(target).catch(() => []);
      }
      return rows;
    });
  }

  async function sendMessage(remoteId, text) {
    sendQueued += 1;
    try {
      return await sendMessageQueued(remoteId, text);
    } finally {
      sendQueued -= 1;
    }
  }

  async function sendMessageQueued(remoteId, text) {
    // 掉登录时发送页会停在登录页，报错是"找不到会话"，这里顺手把状态标成掉线
    const url = sendPage && !sendPage.isClosed() ? sendPage.url() || "" : "";
    if (/\/login|\/checkpoint/i.test(url)) {
      const error = new FacebookError("Facebook 登录状态已失效（页面跳到了登录页），请重新导入 cookie", "NOT_CONFIGURED");
      handleLoginLost(error.message).catch(() => {});
      throw error;
    }
    let sent = false;
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await withSendPage(target => sendMessageOnce(target, remoteId, text, () => { sent = true; }));
      } catch (error) {
        lastError = error;
        const retryable = /Cannot find context|Execution context was destroyed|context with specified id|Target closed|detached/i.test(
          error?.message || ""
        );
        if (sent || !retryable) throw error;
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    }
    throw lastError;
  }

  // 优先用会话区里的输入框，避免误命中左侧搜索框
  const COMPOSER_CANDIDATES = [
    '[role="main"] div[role="textbox"][contenteditable="true"]',
    '[role="main"] div[contenteditable="true"][data-lexical-editor="true"]',
    'div[contenteditable="true"][role="textbox"][aria-label*="消息"]',
    'div[contenteditable="true"][role="textbox"][aria-label*="essage"]',
    'div[contenteditable="true"][role="textbox"]'
  ];

  async function waitComposer(target, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      for (const selector of COMPOSER_CANDIDATES) {
        const el = await target.$(selector).catch(() => null);
        if (el) return el;
      }
      await target.waitForTimeout(200);
    }
    return null;
  }

  // 输入框不见了要能说清是什么页面：登录失效 / 需要还原加密消息 / 消息请求
  async function describeSendFailure(target) {
    try {
      const info = await target.evaluate(() => ({
        url: location.href,
        text: (document.body.innerText || "").replace(/\s+/g, " ").slice(0, 300),
        editables: [...document.querySelectorAll("[contenteditable]")]
          .slice(0, 4)
          .map(el => `${el.getAttribute("role") || "-"}|${(el.getAttribute("aria-label") || "-").slice(0, 20)}`)
          .join(" ; ")
      }));
      await target.screenshot({ path: "/tmp/fb-send-fail.png" }).catch(() => {});
      logger?.warn(`[fb] 发送页异常 ${info.url} | ${info.text} | ${info.editables}`);
      return info;
    } catch {
      return null;
    }
  }

  async function sendMessageOnce(target, remoteId, text, markSent) {
    const startedAt = Date.now();
    // 发送页已经停在同一个会话上就直接用，省掉整页重新加载
    const alreadyOpen = new RegExp(`/messages/(e2ee/)?t/${remoteId}/?$`).test(target.url() || "");
    logger?.info(`[fb] 发送 conv=${remoteId} 页面=${target.url()} ${alreadyOpen ? "沿用当前会话" : "需要切换"}`);
    if (!alreadyOpen) {
      // 点列表走前端路由，1-2 秒；整页打开要重新加载 FB 的脚本，10 秒起步。
      // openConversationOn 内部会校验"地址变了且面板真的换了"，换不过去才退回整页打开
      const opened = await openConversationOn(target, remoteId);
      if (!opened) throw new FacebookError("找不到该 Facebook 会话，可能已被删除或登录状态失效", "INVALID_INPUT");
    }
    // 已在会话里也要等一下：页面可能还在渲染，或者输入框被弹窗挡着
    let composer = await waitComposer(target, alreadyOpen ? 4000 : 15000);
    if (!composer) {
      // 页面卡住（FB 偶发白屏/回退）：重新导航一次再等
      const reopened = await openConversationOn(target, remoteId);
      if (reopened) composer = await waitComposer(target, 15000);
    }
    if (!composer) {
      const info = await describeSendFailure(target);
      const reason = /登录|log ?in/i.test(info?.url || "")
        ? "Facebook 登录已失效，请管理员重新导入 cookie"
        : /还原|PIN|restore/i.test(info?.text || "")
          ? "这个会话的加密消息还没在这台浏览器上还原，需要先用 PIN 还原一次"
          : "Facebook 页面没有加载出输入框，请稍后重试";
      throw new FacebookError(reason, "INVALID_INPUT");
    }
    // 兜底：万一上面判断成功但页面又跳走了，这里宁可失败也不能发错人
    if (!(await ensureThreadOpen(target, remoteId, 2000))) {
      throw new FacebookError("Facebook 没有切换到目标会话，已中止发送（避免把消息发错人）", "SEND_FAILED");
    }
    await composer.focus().catch(() => composer.click());
    // 逐字键入对长消息很慢（25ms/字），insertText 走输入事件，快一个数量级
    await target.keyboard.insertText(text);
    await target.keyboard.press("Enter");
    markSent();

    let remaining = "";
    let usedButton = false;
    const deadline = Date.now() + 4000;
    while (Date.now() < deadline) {
      remaining = await composer.evaluate(el => (el.innerText || "").trim()).catch(() => "");
      if (!remaining) break;
      if (!usedButton && Date.now() > deadline - 3200) {
        // 回车没生效（账号设置成 Ctrl+Enter 发送）时改点按钮
        usedButton = true;
        const sendButton = await target.$(
          '[aria-label="发送"], [aria-label="Send"], [aria-label="按 Enter 键发送"], [aria-label="Send message"]'
        );
        if (sendButton) await sendButton.click({ timeout: 5000 }).catch(() => {});
      }
      await target.waitForTimeout(100);
    }
    if (config?.facebookDebug) logger?.info(`[fb] 发送耗时 ${Date.now() - startedAt}ms`);
    if (remaining) {
      await composer.evaluate(el => { el.innerText = ""; }).catch(() => {});
      throw new FacebookError("Facebook 没有接受这条消息（输入框仍留有内容），请稍后重试", "SEND_FAILED");
    }
    return { id: `fb-out-${Date.now()}`, createdAt: nowIso() };
  }

  // 发图片：Messenger 的图片入口是隐藏的 input[type=file]，塞完文件必须点"按 Enter 键发送"
  // 按钮——直接按回车只会把图挂在输入框里不发出。发成功的标志是"移除附件"按钮消失。
  const ATTACH_PENDING = '[aria-label="移除附件"], [aria-label="Remove attachment"]';
  const ATTACH_SEND = '[aria-label="按 Enter 键发送"], [aria-label="发送"], [aria-label="Send"]';

  async function sendAttachment(remoteId, file) {
    return withSendPage(async target => {
      const alreadyOpen = new RegExp(`/messages/(e2ee/)?t/${remoteId}/?$`).test(target.url() || "");
      if (!alreadyOpen) {
        const opened = await openConversationOn(target, remoteId, { skipClick: true });
        if (!opened) throw new FacebookError("找不到该 Facebook 会话，可能已被删除或登录状态失效", "INVALID_INPUT");
      }
      const composer = await waitComposer(target, alreadyOpen ? 5000 : 15000);
      if (!composer) {
        const info = await describeSendFailure(target);
        throw new FacebookError(
          /登录|log ?in/i.test(info?.url || "")
            ? "Facebook 登录已失效，请管理员重新导入 cookie"
            : "Facebook 页面没有加载出输入框，请稍后重试",
          "INVALID_INPUT"
        );
      }
      if (!(await ensureThreadOpen(target, remoteId, 2000))) {
        throw new FacebookError("Facebook 没有切换到目标会话，已中止发送（避免把图片发错人）", "SEND_FAILED");
      }
      const input = (await target.$('[role="main"] input[type="file"]')) || (await target.$('input[type="file"]'));
      if (!input) throw new FacebookError("Facebook 页面里找不到上传图片的入口，请稍后重试", "SEND_FAILED");

      await input.setInputFiles({ name: file.fileName, mimeType: file.mimeType, buffer: file.buffer });
      const preview = await target
        .waitForSelector(ATTACH_PENDING, { state: "attached", timeout: 15000 })
        .catch(() => null);
      if (!preview) throw new FacebookError("图片上传没成功（Facebook 没显示附件预览），请重试", "SEND_FAILED");

      const sendButton = await target.$(ATTACH_SEND);
      if (sendButton) await sendButton.click({ timeout: 5000 }).catch(() => {});
      else await target.keyboard.press("Enter");

      const deadline = Date.now() + 30000;
      while (Date.now() < deadline) {
        const pending = await target.$(ATTACH_PENDING).catch(() => null);
        if (!pending) {
          // 记下刚发出去的图在页面上的地址，读线程时靠它认出回声
          const imageSrc = await target
            .evaluate(() => {
              const imgs = Array.from(document.querySelectorAll('[role="main"] img')).filter(img =>
                /^(data:|blob:)/.test(String(img.getAttribute("src") || ""))
              );
              return imgs.length ? String(imgs[imgs.length - 1].getAttribute("src") || "") : "";
            })
            .catch(() => "");
          return { id: `fb-out-${Date.now()}`, createdAt: nowIso(), imageSrc };
        }
        await target.waitForTimeout(200);
      }
      throw new FacebookError("Facebook 没有接受这张图片，请稍后重试", "SEND_FAILED");
    });
  }

  async function close() {
    const current = browser;
    const currentContext = context;
    const currentPage = page;
    const currentWorkPage = workPage;
    const currentSendPage = sendPage;
    const own = ownsContext;
    workPage = null;
    sendPage = null;
    for (const extra of [currentWorkPage, currentSendPage]) {
      if (extra) {
        try { await extra.close(); } catch {}
      }
    }
    context = null;
    page = null;
    if (!own && currentPage) {
      // 远端浏览器：只关我们自己开的标签页，别动用户的上下文
      try {
        await currentPage.close();
      } catch {}
    } else if (currentContext) {
      try {
        await currentContext.close();
      } catch {}
    }
    // CDP 连的是别人机器上的 Chrome：只关自己的上下文，browser.close() 会把对方浏览器关掉
    if (current && !cdpUrl) {
      browser = null;
      try {
        await current.close();
      } catch {}
    }
    const bridge = proxyBridge;
    proxyBridge = null;
    if (bridge) {
      try {
        await bridge.close();
      } catch {}
    }
  }

  // 取图片字节：blob: 是页面解密后的内存地址，只能在页面里 fetch；
  // https 的 fbcdn 地址用 context.request 直接下（不受页面 route 拦截影响）
  const imageCache = new Map();
  async function fetchImageBytes(src) {
    if (!context || !src) return null;
    const cached = imageCache.get(src);
    if (cached) return cached;
    try {
      let result = null;
      if (/^data:/.test(src)) {
        const match = src.match(/^data:([^;,]+)?(;base64)?,([\s\S]*)$/);
        if (match) {
          const mimeType = String(match[1] || "image/jpeg").toLowerCase();
          const buffer = match[2] ? Buffer.from(match[3], "base64") : Buffer.from(decodeURIComponent(match[3]), "binary");
          if (/^image\//.test(mimeType) && buffer.length && buffer.length <= 12 * 1024 * 1024) result = { buffer, mimeType };
        }
      } else if (/^blob:/.test(src)) {
        const page = workPage && !workPage.isClosed() ? workPage : sendPage;
        if (!page) return null;
        const base64 = await page.evaluate(async url => {
          const response = await fetch(url);
          const buffer = await response.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = "";
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
          }
          return btoa(binary);
        }, src);
        if (base64) result = { buffer: Buffer.from(base64, "base64"), mimeType: "image/jpeg" };
      } else {
        const response = await context.request.get(src, {
          headers: { referer: "https://www.facebook.com/" },
          timeout: 20000
        });
        if (response.ok()) {
          const mimeType = String(response.headers()["content-type"] || "image/jpeg").split(";")[0].trim().toLowerCase();
          if (/^image\//.test(mimeType)) {
            const buffer = Buffer.from(await response.body());
            if (buffer.length && buffer.length <= 12 * 1024 * 1024) result = { buffer, mimeType };
          }
        }
      }
      if (result && !/^data:/.test(src)) {
        if (imageCache.size > 200) imageCache.clear();
        imageCache.set(src, result);
      }
      return result;
    } catch {
      return null;
    }
  }

  // 掉线时把 cookie 现状记下来：能区分"FB 把 cookie 删了"和"cookie 还在但被判定无效"
  async function cookieFingerprint() {
    if (!context) return null;
    const cookies = await context.cookies("https://www.facebook.com").catch(() => []);
    const get = name => cookies.find(cookie => cookie.name === name);
    return {
      count: cookies.length,
      cUser: get("c_user")?.value || "-",
      xsLen: String(get("xs")?.value || "").length,
      datr: Boolean(get("datr"))
    };
  }

  // 把浏览器里最新的 cookie 写回 storage-state.json。FB 会不停轮换 xs/datr，
  // 文件长期不更新的话，重启一次就得让管理员重新导入
  async function snapshotCookies() {
    if (!context) return false;
    const cookies = await context.cookies("https://www.facebook.com").catch(() => []);
    if (!cookies.some(cookie => cookie.name === "c_user" && cookie.value)) return false;
    writeSessionState(sessionPath, normalizeSessionState({ cookies, origins: [] }));
    return true;
  }

  return { open, isLoggedIn, loggedInAs, currentUrl, listConversations, fetchMessages, hotThreadId, warmThread, warmNewest, sendMessage, sendAttachment, snapshotCookies, cookieFingerprint, fetchImageBytes, close };
}

function createFacebookService({
  db,
  config,
  logger,
  broadcaster,
  translate,
  hooks = {},
  account = null,
  browserFactory
}) {
  const enabled = Boolean(config?.facebookEnabled);
  const accountId = account?.id || null;
  const ownerId = account?.owner_id ?? account?.ownerId ?? null;
  const sessionPath = account?.session_path || account?.sessionPath || config?.facebookSessionPath;
  const scopeLabel = account?.label ? `Facebook 账号（${account.label}）` : "Facebook 账号";
  const pollIntervalMs = Number(config?.facebookPollIntervalMs) > 0
    ? Number(config.facebookPollIntervalMs)
    : DEFAULT_POLL_MS;

  let browser = null;
  let connecting = false;
  let running = false;
  let me = null;
  let lastError = null;
  let loggedOut = false;
  let stopping = false;
  let pollTimer = null;
  let reconnectTimer = null;
  let connectFailures = 0;
  let polling = false;
  let sending = 0;
  // 每轮只翻有限几个会话：全量翻页会把指纹浏览器拖崩
  const recentOutbound = new Map();
// 自己发出去的图片，读线程时会原样回来，按字节哈希认出来别再存一遍。
// 必须落盘：进程重启后内存里的哈希就没了，图片会被当成新消息再收一遍。
const recentOutboundImages = new Map();
const SENT_IMAGES_TTL_MS = 24 * 60 * 60 * 1000;
  // 开会话的频率上限：一分钟最多 15 次，超了下一轮再来
  let openWindowAt = 0;
  let openCount = 0;
  const threadState = new Map();
  const threadStateFile = path.join(sessionPath, "thread-state.json");
  try {
    const saved = JSON.parse(fs.readFileSync(threadStateFile, "utf8"));
    for (const [key, value] of Object.entries(saved || {})) {
      if (value && typeof value === "object") threadState.set(key, value);
    }
  } catch {}
  let threadStateSaveTimer = null;
  function persistThreadState() {
    if (threadStateSaveTimer) return;
    threadStateSaveTimer = setTimeout(() => {
      threadStateSaveTimer = null;
      try {
        fs.mkdirSync(sessionPath, { recursive: true, mode: 0o700 });
        fs.writeFileSync(threadStateFile, JSON.stringify(Object.fromEntries(threadState)), { mode: 0o600 });
      } catch {}
    }, 2000);
    threadStateSaveTimer.unref?.();
  }
  const maxFetchPerCycle = Number(config?.facebookMaxFetchPerCycle) > 0
    ? Number(config.facebookMaxFetchPerCycle)
    : 1;
  const threadCooldownMs = Number(config?.facebookThreadCooldownMs) > 0
    ? Number(config.facebookThreadCooldownMs)
    : 60000;

  function emit(event) {
    if (typeof broadcaster === "function") broadcaster(event);
    else if (broadcaster && typeof broadcaster.broadcast === "function") broadcaster.broadcast(event);
  }

  function hasState() {
    // CDP 模式登录态在远端浏览器（指纹浏览器）里，不需要本地 storage-state
    if (String(config?.facebookCdpUrl || "").trim()) return true;
    return Boolean(sessionPath && readSessionState(sessionPath));
  }

  function configuredNow() {
    return enabled && !loggedOut && hasState();
  }

  function clearPoll() {
    if (pollTimer) {
      clearTimeout(pollTimer);
      pollTimer = null;
    }
    if (retryTimer) {
      clearInterval(retryTimer);
      retryTimer = null;
    }
    if (snapshotTimer) {
      clearInterval(snapshotTimer);
      snapshotTimer = null;
    }
  }

  function clearReconnect() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
  }

  function scheduleReconnect() {
    clearReconnect();
    if (stopping || !configuredNow()) return;
    // 远端（指纹浏览器）随时会重启，CDP 模式下不设上限，靠退避控制频率
    const logoutError = /没有进入聊天界面|登录状态|login|未连接/i.test(String(lastError || ""));
    const reconnectLimit = String(config?.facebookCdpUrl || "").trim() ? Infinity : MAX_RECONNECT_ATTEMPTS;
    if (!logoutError && connectFailures >= reconnectLimit) {
      logger?.warn(`${scopeLabel}：连续重连失败已达上限，停止自动重连，请检查登录状态后手动重连`);
      return;
    }
    // 掉登录是外部状态（等管理员导入新 cookie），不能放弃，10 分钟探一次
    const delay = logoutError
      ? 10 * 60 * 1000
      : Math.min(120000, RECONNECT_DELAY_MS * 2 ** Math.max(0, connectFailures - 1));
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect().catch(error => {
        lastError = error?.message || String(error);
        connectFailures += 1;
        logger?.warn("Facebook 账号重连失败", lastError);
        scheduleReconnect();
      });
    }, delay);
    reconnectTimer.unref?.();
  }

  function isBrowserGone(message) {
    return /has been closed|Target closed|Target page, context or browser|ECONNREFUSED|socket hang up|browser has disconnected/i.test(
      String(message || "")
    );
  }

  function isLoginLostMessage(message) {
    return /登录状态|没有进入聊天界面|\/login|checkpoint|未连接/i.test(String(message || ""));
  }

  // 掉登录：停轮询、标记未运行，等管理员换 cookie；10 分钟后自己再探一次
  async function handleLoginLost(message) {
    if (!running && !browser) return;
    const fingerprint = await browser?.cookieFingerprint?.().catch(() => null);
    running = false;
    lastError = message;
    if (fingerprint) {
      logger?.warn(
        `${scopeLabel}：掉线时的 cookie 状态 c_user=${fingerprint.cUser} xs长度=${fingerprint.xsLen} datr=${fingerprint.datr} 共${fingerprint.count}条`
      );
    }
    clearPoll();
    const current = browser;
    browser = null;
    if (current?.close) {
      try { await current.close(); } catch {}
    }
    logger?.warn(`${scopeLabel}：登录状态失效，已停止收发，请重新导入 cookie`);
    scheduleReconnect();
  }

  // 指纹浏览器/远端浏览器随时可能被关掉：轮询发现连接死了就丢掉旧会话重连，
  // 否则会一直对着一个已关闭的 page 报错
  async function recoverDeadBrowser(message) {
    if (!isBrowserGone(message)) return;
    clearPoll();
    const current = browser;
    browser = null;
    running = false;
    if (current?.close) {
      try { await current.close(); } catch {}
    }
    connectFailures = 0;
    logger?.info(`${scopeLabel}：浏览器连接已断开，准备重连`);
    scheduleReconnect();
  }

  async function connect() {
    if (!enabled) {
      throw new FacebookError("Facebook 渠道未启用，请设置 FACEBOOK_ENABLED=true", "NOT_CONFIGURED");
    }
    if (browser || connecting) return status();
    if (!hasState()) {
      throw new FacebookError("还没有上传 Facebook 登录状态，请先在本机登录后上传 storage-state.json", "NOT_CONFIGURED");
    }
    connecting = true;
    stopping = false;
    clearReconnect();
    loadSentImages();

    try {
      const factory = browserFactory || createPlaywrightBrowser;
      const session = await factory({ sessionPath, config, logger, account });
      if (!session) {
        throw new FacebookError("Facebook 浏览器启动失败，请检查服务器上的浏览器是否可用", "NOT_CONFIGURED");
      }
      browser = session;
      await session.open();
      const loggedIn = await session.isLoggedIn();
      if (browser !== session) {
        throw new FacebookError("Facebook 浏览器在连接过程中被关闭", "NOT_CONFIGURED");
      }
      if (!loggedIn) {
        const where = session.currentUrl?.();
        throw new FacebookError(
          `Facebook 网页版没有进入聊天界面${where ? `（当前页面：${where}）` : ""}。` +
            "请确认本机登录状态仍然有效（有时会触发安全验证），并确认服务器能正常访问 Facebook",
          "NOT_CONFIGURED"
        );
      }
      running = true;
      lastError = null;
      connectFailures = 0;
      loggedOut = false;
      me = (await session.loggedInAs?.()) || me;
      startPolling();
      logger?.info(`${scopeLabel}：已连接${me?.name ? " " + me.name : ""}`);
      return status();
    } catch (error) {
      lastError = error?.message || String(error);
      running = false;
      const failed = browser;
      browser = null;
      if (failed?.close) {
        try { await failed.close(); } catch {}
      }
      throw error;
    } finally {
      connecting = false;
    }
  }

  // 有人正在聊就快轮询，闲置久了降频：省 CPU，也少给 Facebook 送自动化特征
  let lastActivityAt = Date.now();
  function noteActivity() {
    lastActivityAt = Date.now();
  }
  function nextPollDelay(workMs = 0) {
    // 这一轮干了活（抓了会话）就少歇一会儿，别让有效轮询间隔被拖到 2-3 秒
    const idle = Date.now() - lastActivityAt > 10 * 60 * 1000;
    const base = idle ? Math.max(pollIntervalMs, 3000) : pollIntervalMs;
    // 加一点抖动：固定 1.2 秒一次的节拍是明显的机器人特征
    return Math.max(300, base - workMs + Math.floor(Math.random() * 350));
  }

  function startPolling() {
    clearPoll();
    const scheduleNext = (workMs = 0) => {
      if (!running) return;
      pollTimer = setTimeout(() => {
        const cycleStart = Date.now();
        pollOnce()
          .catch(async error => {
            lastError = error?.message || String(error);
            logger?.warn("Facebook 账号轮询失败", lastError);
            if (isLoginLostMessage(lastError)) {
              await handleLoginLost(lastError);
              return;
            }
            await recoverDeadBrowser(lastError);
          })
          .finally(() => scheduleNext(Date.now() - cycleStart));
      }, nextPollDelay(workMs));
      pollTimer.unref?.();
    };
    scheduleNext();
    retryTimer = setInterval(() => {
      flushFailed().catch(() => {});
    }, 30000);
    retryTimer.unref?.();
    // FB 会不断轮换 xs/datr 这类 cookie，把浏览器里的最新状态定期写回文件，
    // 重启时就不用再找管理员重新导入（只要 c_user 还在）
    snapshotTimer = setInterval(() => {
      browser?.snapshotCookies?.().catch(() => {});
    }, 5 * 60 * 1000);
    snapshotTimer.unref?.();
    pollOnce().catch(async error => {
      lastError = error?.message || String(error);
      logger?.warn("Facebook 账号首次轮询失败", lastError);
      if (isLoginLostMessage(lastError)) {
        await handleLoginLost(lastError);
        return;
      }
      await recoverDeadBrowser(lastError);
    });
  }

  async function pollOnce() {
    if (!running || !browser || polling || sending > 0) return;
    polling = true;
    const startedAt = Date.now();
    try {
      const conversations = await browser.listConversations();
      browser.warmNewest?.(conversations);
      if (config?.facebookDebug) {
        logger?.info(
          `[fb] 列表 ${conversations.length} 个：` +
            conversations.slice(0, 6).map(c => `${c.id}|${String(c.title).slice(0, 10)}|${c.activity}|${c.unread ? "U" : "-"}`).join(" ; ")
        );
      }
      // 正在看的会话：直接读它的消息区（几十毫秒），不用等列表刷新
      const hotId = browser.hotThreadId?.() || "";
      const hotConversation = hotId ? conversations.find(c => c.id === hotId) : null;
      let hotSettled = false;
      if (hotConversation) {
        const hotState = threadState.get(hotId) || {};
        const hotKey = String(hotConversation.activity || "").replace(/\d+/g, "#");
        const hotPreviewChanged = Boolean(hotKey && hotKey !== hotState.activityKey);
        const hotMessages = await browser.fetchMessages(hotId, { refresh: hotPreviewChanged }).catch(() => []);
        let hotInserted = 0;
        if (hotMessages.length) {
          hotInserted = await ingestThreadMessages(hotConversation, hotMessages);
        }
        // 预览变了但热读一条新消息都没读到（发送页停在上面的老位置）：别把预览记成"已看"，
        // 否则这条消息会被彻底漏掉，交给工作页打开兜底
        const hotPreviewOurs = /^(你|You)\s*[:：]/.test(String(hotConversation.activity || ""));
        const hotComplete = previewMatchesRows(hotConversation.activity, hotMessages);
        if (hotMessages.length && hotComplete && (!hotPreviewChanged || hotInserted > 0 || hotPreviewOurs)) {
          threadState.set(hotId, { fetchedAt: Date.now(), activityKey: hotKey, attempts: 0, nextTryAt: 0 });
          hotSettled = true;
        } else if (hotPreviewChanged || !hotComplete) {
          logger?.info(`[fb] 热会话 ${hotId} 没读全（${hotMessages.length} 条），改由工作页打开`);
        }
      }

      let fetched = 0;
      for (const conversation of conversations) {
        if (fetched >= maxFetchPerCycle) break;
        if (sending > 0) break;
        if (conversation.id === hotId && hotSettled) continue;
        const state = threadState.get(conversation.id) || {};
        // 列表里的"5分钟前"每分钟都变，不能当成新消息，去掉数字再比
        const activityText = String(conversation.activity || "");
        const activityKey = activityText.replace(/\d+/g, "#");
        // 预览文本变了 = 真来了新消息，优先抓；没变但"未读/刚发过"的，一分钟看一次就够。
        // 之前 /分钟/ 也当新鲜，导致每个会话每 45 秒重开一次，开得太勤既费机器又像机器人。
        const contentChanged = Boolean(activityKey && activityKey !== state.activityKey);
        const justNow = isFreshActivity(activityText);
        const changed = !state.fetchedAt || contentChanged || conversation.unread || justNow;
        if (!changed) continue;
        // 预览最后一条是我们自己发的（服务里刚回完也会这样）：没有新东西，不用再开一次会话
        if (contentChanged && !conversation.unread && /^(你|You)\s*[:：]/.test(activityText)) {
          threadState.set(conversation.id, { ...state, activityKey });
          persistThreadState();
          continue;
        }
        if (state.nextTryAt && Date.now() < state.nextTryAt) continue;
        const sinceFetch = Date.now() - (state.fetchedAt || 0);
        const minGap = contentChanged ? 2000 : Math.max(threadCooldownMs, 60000);
        if (state.fetchedAt && sinceFetch < minGap) continue;
        // 全局限流：一分钟最多开 15 个会话，超过就下一轮再说
        if (Date.now() - openWindowAt > 60000) {
          openWindowAt = Date.now();
          openCount = 0;
        }
        if (openCount >= 15) continue;
        openCount += 1;
        const messages = await browser.fetchMessages(conversation.id);
        if (config?.facebookDebug) logger?.info(`[fb] ${conversation.id} 取到 ${messages.length} 条`);
        // 列表里有预览却一条都没读到：多半是页面还没渲染好，别记成"已抓过"，下一轮重试
        const incomplete = !previewMatchesRows(conversation.activity, messages);
        const attempts = Number(state.attempts || 0) + 1;
        if (incomplete && attempts > 6) {
          // 重试 6 次（约 8 分钟）还是读不全：认了，记成已读并告警，否则会一直重开这个会话
          logger?.warn(`[fb] ${conversation.id} 连续 ${attempts - 1} 次读不全，先跳过，可在界面里手动打开该会话`);
          threadState.set(conversation.id, { fetchedAt: Date.now(), activityKey, attempts: 0, nextTryAt: 0 });
          persistThreadState();
          fetched += 1;
          continue;
        }
        if (incomplete) {
          // 列表里有预览但一条都没读到（加密会话还没解出来 / 页面没渲染完）：
          // 绝不能把预览记成"已看"，否则这条消息就永久丢了。退避重试，最长 5 分钟。
          const backoff = Math.min(8 * 1000 * 2 ** Math.min(attempts - 1, 5), 300 * 1000);
          threadState.set(conversation.id, { ...state, attempts, activityKey: state.activityKey, nextTryAt: Date.now() + backoff });
          persistThreadState();
          const lastRow = messages[messages.length - 1];
          logger?.info(
            `[fb] ${conversation.id} 没读全（读到 ${messages.length} 条，最后一条 ${lastRow ? `${lastRow.direction}:${String(lastRow.body).slice(0, 18)}` : "无"}，预览 ${activityText.slice(0, 24)}），${Math.round(backoff / 1000)} 秒后重试`
          );
          fetched += 1;
          continue;
        }
        threadState.set(conversation.id, {
          fetchedAt: Date.now(),
          activityKey,
          attempts: 0,
          nextTryAt: 0
        });
        persistThreadState();
        fetched += 1;
        await ingestThreadMessages(conversation, messages);
      }
    } finally {
      if (config?.facebookDebug) logger?.info(`[fb] 本轮耗时 ${Date.now() - startedAt}ms`);
      polling = false;
    }
  }

  function writeInboundImage(media, contentHash) {
  const extension = mediaExtension(media.mimeType);
  const localFile = `${Date.now()}-${crypto.randomUUID()}${extension}`;
  try {
    fs.writeFileSync(path.join(inboundMediaDir(config.dataDir), localFile), media.buffer, { mode: 0o600 });
  } catch (error) {
    logger?.warn("Facebook 保存图片失败", error?.message || String(error));
    return null;
  }
  return {
    localFile,
    mimeType: media.mimeType,
    fileName: `facebook-${contentHash.slice(0, 8)}${extension}`,
    fileSize: media.buffer.length,
    contentHash
  };
}

// 「消息由Joe Robert发送于15:56」→ 今天的 15:56。解析不出来就返回空，交给调用方兜底
function sentAtFromLabel(label) {
  const match = String(label || "").match(/(\d{1,2}):(\d{2})/);
  if (!match) return "";
  const date = new Date();
  date.setHours(Number(match[1]), Number(match[2]), 0, 0);
  // 标签里没有日期，跨零点时会出现"未来时间"，往前挪一天
  if (date.getTime() - Date.now() > 2 * 60 * 60 * 1000) date.setDate(date.getDate() - 1);
  return date.toISOString();
}

function messageKeyFromLabel(conversation, label, direction) {
  const text = String(label || "").trim();
  if (!text) return "";
  return crypto.createHash("sha1").update(`${conversation.id}|${direction}|${text}`).digest("hex").slice(0, 24);
}

// 去重靠消息自己的 aria-label（发送人 + 时间），不看位置：
// 同一张图 FB 换分辨率给不同地址、同一句话重发，都能正确区分成一条/两条。
// 拿不到 label 时才退回按内容去重。
async function ingestThreadMessages(conversation, messages) {
  noteActivity();
  const dbConversation = db
    .prepare("SELECT id FROM conversations WHERE telegram_chat_id = ?")
    .get(chatKeyFor(accountId, conversation.id));
  const dbConversationId = dbConversation?.id ?? null;
  const existsText = db.prepare(
    "SELECT 1 FROM messages WHERE conversation_id = ? AND direction = ? AND body = ? LIMIT 1"
  );
  const existsMedia = db.prepare("SELECT 1 FROM messages WHERE conversation_id = ? AND telegram_message_id = ? LIMIT 1");
  // 同一条消息在 DOM 里可能出现两份（FB 会同时渲染缩略图和原图），label 不同、字节也不同，
  // 只有内容哈希能认出是同一张，所以两个维度都要查
  const existsMediaHash = db.prepare(
    "SELECT 1 FROM messages WHERE conversation_id = ? AND meta_json LIKE ? LIMIT 1"
  );
  // 自己从台子发出去的图，FB 会重新编码后再读回来，字节哈希对不上；
  // 用"同一时间窗口内已有一条我方图片"来认，避免自己发的图再存一遍
  const existsOwnPhotoNear = db.prepare(
    `SELECT 1 FROM messages
     WHERE conversation_id = ? AND direction = 'out' AND message_type = 'photo'
       AND created_at BETWEEN ? AND ? LIMIT 1`
  );
  let inserted = 0;
  const seen = new Set();
  for (const message of messages) {
    const direction = message.direction === "out" ? "out" : "in";
    const images = Array.isArray(message.images) ? message.images.filter(Boolean) : [];
    const body = String(message.body || "").trim();
    // "?" 是列表没刷出预览时的占位符，不是真消息
    if (body === "?" || body === "？") continue;
    if (!body && !images.length) continue;
    // 自己刚发的消息会被列表变化带回来，发送时已经入库，别再存一遍
    if (direction === "out" && body) {
      const sentAt = recentOutbound.get(body);
      if (sentAt && Date.now() - sentAt < 10 * 60 * 1000) continue;
    }

    const label = String(message.label || "").trim();
    const labelKey = messageKeyFromLabel(conversation, label, direction);
    const createdAtFromLabel = sentAtFromLabel(label);

    if (images.length) {
      const media = await browser?.fetchImageBytes?.(images[0]).catch(() => null);
      if (!media?.buffer?.length) continue;
      const contentHash = crypto.createHash("sha1").update(media.buffer).digest("hex");
      const srcHash = crypto.createHash("sha1").update(String(images[0])).digest("hex");
      const isOwn = [contentHash, srcHash].some(hash => {
        const at = recentOutboundImages.get(hash);
        return Boolean(at) && Date.now() - at < SENT_IMAGES_TTL_MS;
      });
      if (isOwn) continue;
      // 优先用 aria-label 做 ID：同一张图 FB 会按视口给不同分辨率的地址，
      // 用字节哈希会把同一张图存成两条（旧图看起来像刚发来的新消息）
      const id = labelKey ? `fb-img-${direction}-${labelKey}` : `fb-img-${direction}-${contentHash.slice(0, 24)}`;
      const hashKey = `hash:${contentHash}`;
      if (seen.has(id) || seen.has(hashKey)) continue;
      seen.add(id);
      seen.add(hashKey);
      if (dbConversationId && existsMedia.get(dbConversationId, id)) continue;
      if (dbConversationId && existsMediaHash.get(dbConversationId, `%"contentHash":"${contentHash}"%`)) continue;
      if (dbConversationId && direction === "out" && createdAtFromLabel) {
        const at = Date.parse(createdAtFromLabel);
        if (Number.isFinite(at)) {
          const from = new Date(at - 3 * 60 * 1000).toISOString();
          const to = new Date(at + 3 * 60 * 1000).toISOString();
          if (existsOwnPhotoNear.get(dbConversationId, from, to)) continue;
        }
      }
      const stored = writeInboundImage(media, contentHash);
      if (!stored) continue;
      try {
        const result = await ingestMessage(conversation, {
          ...message,
          body: body || "图片",
          messageType: "photo",
          meta: stored,
          createdAt: createdAtFromLabel || message.createdAt,
          id
        });
        if (result?.changed) inserted += 1;
      } catch (error) {
        logger?.warn("Facebook 账号处理消息失败", error?.message || String(error));
      }
      continue;
    }

    // 有 label 就按 label 去重：客户在不同时间重发同一句话是两条消息，不能合并；
    // 没有 label 时退回按内容去重
    const key = labelKey || `${direction}|${body}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (!labelKey && dbConversationId && existsText.get(dbConversationId, direction, body)) continue;
    try {
      const result = await ingestMessage(conversation, {
        ...message,
        body,
        messageType: "text",
        createdAt: createdAtFromLabel || message.createdAt,
        id: labelKey ? `fb-${labelKey}` : stableMessageId(conversation.id, direction, body, 0)
      });
      if (result?.changed) inserted += 1;
    } catch (error) {
      logger?.warn("Facebook 账号处理消息失败", error?.message || String(error));
    }
  }
  return inserted;
}

async function ingestMessage(conversation, message) {
    const body = String(message?.body || "").trim();
    if (!body) return null;
    const direction = message.direction === "out" ? "out" : "in";
    const createdAt = message.createdAt && !Number.isNaN(Date.parse(message.createdAt))
      ? new Date(message.createdAt).toISOString()
      : nowIso();
    const messageId = String(message.id || stableMessageId(conversation.id, direction, body, 0));
    const chatKey = chatKeyFor(accountId, conversation.id);
    const title = String(conversation.title || conversation.username || "Facebook 用户").slice(0, 200);
    const senderName = direction === "out" ? (me?.name || "我") : title;

    const messageType = message.messageType === "photo" ? "photo" : "text";
    let translation = null;
    if (direction === "in" && messageType === "text" && translate?.configured?.()) {
      try {
        translation = await translate.translateInbound(body);
      } catch (error) {
        logger?.warn("Facebook 账号入站翻译失败", error.message);
      }
    }

    const result = withTransaction(db, () => {
      if (isChatDeleted(db, CHANNEL, chatKey, createdAt)) return { skipped: "deleted" };

      let row = db.prepare("SELECT * FROM conversations WHERE telegram_chat_id = ?").get(chatKey);
      let created = false;

      if (!row) {
        const now = nowIso();
        db.prepare(
          `INSERT INTO conversations
             (telegram_chat_id, channel, account_id, chat_type, title, username, status,
              assignee_id, assigned_at, last_message_at, last_message_preview, last_message_direction,
              unread_count, created_at, updated_at)
           VALUES (?, ?, ?, 'private', ?, ?, 'open', NULL, NULL, ?, ?, ?, 0, ?, ?)`
        ).run(
          chatKey,
          CHANNEL,
          accountId,
          title,
          conversation.username || null,
          createdAt,
          messagePreview(body),
          direction,
          now,
          now
        );
        row = db.prepare("SELECT * FROM conversations WHERE telegram_chat_id = ?").get(chatKey);
        autoAssignConversation(db, row.id, config, { onlineIds: onlineAgentIds(broadcaster) });
        created = true;
      } else {
        db.prepare(
          "UPDATE conversations SET channel = ?, title = ?, updated_at = ? WHERE id = ?"
        ).run(CHANNEL, title, nowIso(), row.id);
      }

      // 自己发出去的回复也会出现在页面里，但拿不到和发送时一致的远端 ID，
      // 用「方向 + 内容 + 时间窗口」去重。窗口原来是 5 分钟，10 分钟后重抓同一会话
      // 就会把旧回复再存一遍，所以放宽到 1 小时。
      if (direction === "out") {
        const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
        const existing = db.prepare(
          `SELECT id FROM messages
           WHERE conversation_id = ? AND direction = 'out' AND body = ? AND created_at >= ?`
        ).get(row.id, body, since);
        if (existing) return { conversationId: row.id, created: false, changed: false };
      }

      const insert = db.prepare(
        `INSERT OR IGNORE INTO messages
           (conversation_id, telegram_message_id, direction, sender_id, sender_name,
            body, message_type, meta_json, language, translated_body, translation_language, created_at)
         VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        row.id,
        messageId,
        direction,
        senderName,
        body,
        messageType,
        JSON.stringify({ via: "facebook", remoteConversationId: conversation.id, ...(message.meta || {}) }),
        translation?.language || null,
        translation?.translatedBody || null,
        translation?.translationLanguage || null,
        createdAt
      );

      const changed = Number(insert.changes) > 0;
      if (changed) {
        markInboundActivity(db, row.id, createdAt);
        recordConversationLanguage(db, row.id, translation?.language, body);
        db.prepare(
          `UPDATE conversations
           SET last_message_at = ?,
               last_message_preview = ?,
               last_message_direction = ?,
               unread_count = unread_count + ?,
               status = CASE WHEN ? = 'in' AND status = 'closed' THEN 'open' ELSE status END,
               updated_at = ?
           WHERE id = ?`
        ).run(
          createdAt,
          messagePreview(body),
          direction,
          direction === "in" ? 1 : 0,
          direction,
          nowIso(),
          row.id
        );
      }

      return { conversationId: row.id, created, changed };
    });

    if (result.skipped) return result;
    if (!result.changed) return { ...result, duplicate: true };

    const conversationRow = getConversationById(db, result.conversationId);
    const messageRow = db.prepare(
      `SELECT * FROM messages
       WHERE conversation_id = ? AND telegram_message_id = ? AND direction = ?`
    ).get(result.conversationId, messageId, direction);
    const payload = {
      type: "message.created",
      conversation: toConversationSummary(conversationRow),
      message: toPublicMessage(messageRow)
    };
    if (result.created) emit({ type: "conversation.created", conversation: payload.conversation });
    emit(payload);
    if (direction === "in") {
      try {
        await hooks?.onInbound?.({ conversation: payload.conversation, message: payload.message });
      } catch (error) {
        logger?.warn("Facebook 账号入站后置处理失败", error.message);
      }
    }
    return { ...result, conversation: payload.conversation, message: payload.message };
  }

  async function start() {
    if (!enabled) return;
    if (!configuredNow()) {
      logger?.info("Facebook 账号：未上传登录状态，等待管理员上传 storage-state.json");
      return;
    }
    try {
      await connect();
    } catch (error) {
      lastError = error?.message || String(error);
      connectFailures += 1;
      logger?.warn(`Facebook 账号启动失败（第 ${connectFailures} 次）`, lastError);
      scheduleReconnect();
    }
  }

  // Facebook 网页版没有二维码登录，登录只能在有界面的机器上做，
  // 所以这里不做浏览器交互，只提示上传登录状态。
  async function beginLogin() {
    if (!enabled) {
      throw new FacebookError("Facebook 渠道未启用，请设置 FACEBOOK_ENABLED=true", "NOT_CONFIGURED");
    }
    throw new FacebookError(
      "Facebook 网页版不支持二维码登录：请在本机执行 npm run facebook:login 完成登录，再回到这里上传生成的 storage-state.json",
      "LOGIN_REQUIRED"
    );
  }

  async function importSession(state) {
    if (!enabled) {
      throw new FacebookError("Facebook 渠道未启用，请设置 FACEBOOK_ENABLED=true", "NOT_CONFIGURED");
    }
    const normalized = normalizeSessionState(state);
    writeSessionState(sessionPath, normalized);
    loggedOut = false;
    lastError = null;
    await stop();
    // 浏览器启动可能要十几秒，别让上传接口一直挂着：先返回，连接在后台继续
    start().catch(error => {
      lastError = error?.message || String(error);
    });
    return status();
  }

  async function logout() {
    stopping = true;
    clearPoll();
    clearReconnect();
    const current = browser;
    browser = null;
    running = false;
    me = null;
    lastError = null;
    loggedOut = true;
    if (current?.close) {
      try { await current.close(); } catch {}
    }
    clearSessionState(sessionPath);
    return status();
  }

  async function stop() {
    stopping = true;
    clearPoll();
    clearReconnect();
    const current = browser;
    browser = null;
    running = false;
    if (current?.close) {
      try { await current.close(); } catch {}
    }
  }

  async function warm(conversation) {
    if (!running || !browser) return;
    noteActivity();
    const remoteId = remoteIdFromChatKey(conversation.telegram_chat_id, accountId);
    if (!remoteId) return;
    browser.warmThread?.(remoteId).catch(() => {});
  }

  async function sendReply(conversation, text, user, options = {}) {
    if (!running || !browser) {
      throw new FacebookError("Facebook 账号未连接，请管理员先上传登录状态并点「重连」", "NOT_CONFIGURED");
    }

    const remoteId = remoteIdFromChatKey(conversation.telegram_chat_id, accountId);
    if (!remoteId) throw new FacebookError("该会话缺少 Facebook 会话标识", "INVALID_INPUT");

    const prepared = translate?.prepareOutbound
      ? await translate.prepareOutbound(text, options.targetLanguage, conversation)
      : { text, language: null, meta: {} };
    const outboundText = prepared.text;
    let sent;
    sending += 1;
    try {
      sent = await browser.sendMessage(remoteId, outboundText);
    } finally {
      sending -= 1;
    }
    recentOutbound.set(outboundText.trim(), Date.now());
    if (recentOutbound.size > 200) {
      const cutoff = Date.now() - 30 * 60 * 1000;
      for (const [key, at] of recentOutbound) if (at < cutoff) recentOutbound.delete(key);
    }
    const messageId = String(sent?.id || `fb-out-${Date.now()}`);
    const createdAt = sent?.createdAt || nowIso();
    const now = nowIso();

    const rowId = withTransaction(db, () => {
      const meta = {
        via: "facebook",
        remoteConversationId: remoteId,
        ...(options.meta || {}),
        ...prepared.meta
      };
      let pendingRowId = options.pendingMessageId ? Number(options.pendingMessageId) : null;
      if (pendingRowId) {
        applyPendingOutbound(db, pendingRowId, {
          telegramMessageId: messageId,
          body: outboundText,
          meta,
          language: prepared.language,
          createdAt,
          now
        });
      } else {
        pendingRowId = Number(db.prepare(
          `INSERT INTO messages
             (conversation_id, telegram_message_id, direction, sender_id, sender_name,
              body, message_type, meta_json, language, delivery_status, delivery_updated_at, created_at)
           VALUES (?, ?, 'out', ?, ?, ?, 'text', ?, ?, 'sent', ?, ?)`
        ).run(
          conversation.id,
          messageId,
          user.id,
          user.displayName || user.display_name || user.username || "客服",
          outboundText,
          JSON.stringify(meta),
          prepared.language || null,
          now,
          createdAt
        ).lastInsertRowid);
      }

      db.prepare(
        `UPDATE conversations
         SET last_message_at = ?,
             last_message_preview = ?,
             last_message_direction = 'out',
             first_response_at = COALESCE(first_response_at, ?),
             updated_at = ?
         WHERE id = ?`
      ).run(createdAt, messagePreview(outboundText), now, now, conversation.id);

      return pendingRowId;
    });

    noteActivity();
    const conversationRow = getConversationById(db, conversation.id);
    const messageRow = db.prepare("SELECT * FROM messages WHERE id = ?").get(rowId);
    const message = toPublicMessage(messageRow);
    const summary = toConversationSummary(conversationRow);
    emit({ type: "message.created", conversation: summary, message });
    return { message, conversation: summary };
  }

  function sentImagesFile() {
    return path.join(config.dataDir, "facebook-sent-images.json");
  }

  function loadSentImages() {
    try {
      const raw = JSON.parse(fs.readFileSync(sentImagesFile(), "utf8"));
      const cutoff = Date.now() - SENT_IMAGES_TTL_MS;
      for (const [hash, at] of Object.entries(raw)) {
        if (typeof at === "number" && at > cutoff) recentOutboundImages.set(hash, at);
      }
    } catch {}
  }

  function rememberSentImage(hash) {
    recentOutboundImages.set(hash, Date.now());
    const cutoff = Date.now() - SENT_IMAGES_TTL_MS;
    for (const [key, at] of recentOutboundImages) if (at < cutoff) recentOutboundImages.delete(key);
    try {
      fs.writeFileSync(sentImagesFile(), JSON.stringify(Object.fromEntries(recentOutboundImages)), { mode: 0o600 });
    } catch {}
  }

  // 发图片：先把文件落到 outbound-media，再用隐藏的 file input 塞给 Messenger
  async function sendMedia(conversation, file, user, options = {}) {
    if (!running || !browser) {
      throw new FacebookError("Facebook 账号未连接，请管理员先上传登录状态并点「重连」", "NOT_CONFIGURED");
    }
    const remoteId = remoteIdFromChatKey(conversation.telegram_chat_id, accountId);
    if (!remoteId) throw new FacebookError("该会话缺少 Facebook 会话标识", "INVALID_INPUT");
    const mimeType = String(file?.mimeType || "").toLowerCase();
    if (!/^image\//.test(mimeType)) {
      throw new FacebookError("Facebook 目前只支持发送图片（jpg/png/webp/gif）", "INVALID_INPUT");
    }
    if (!Buffer.isBuffer(file?.buffer) || !file.buffer.length) {
      throw new FacebookError("文件内容为空", "INVALID_INPUT");
    }
    if (file.buffer.length > 25 * 1024 * 1024) {
      throw new FacebookError("图片不能超过 25MB", "INVALID_INPUT");
    }

    const extension = mediaExtension(mimeType);
    const localFile = `${Date.now()}-${crypto.randomUUID()}${extension}`;
    try {
      fs.writeFileSync(path.join(outboundMediaDir(config.dataDir), localFile), file.buffer, { mode: 0o600 });
    } catch (error) {
      throw new FacebookError(`保存图片失败：${error.message}`, "SEND_FAILED");
    }
    const fileName = String(file.fileName || `image${extension}`).slice(0, 120);

    let sent;
    sending += 1;
    try {
      sent = await browser.sendAttachment(remoteId, { fileName, mimeType, buffer: file.buffer });
    } finally {
      sending -= 1;
    }
    rememberSentImage(crypto.createHash("sha1").update(file.buffer).digest("hex"));
    if (sent?.imageSrc) rememberSentImage(crypto.createHash("sha1").update(String(sent.imageSrc)).digest("hex"));

    const caption = String(file.caption || "").trim();
    const body = caption || "图片";
    const messageId = String(sent?.id || `fb-out-${Date.now()}`);
    const createdAt = sent?.createdAt || nowIso();
    const now = nowIso();

    const rowId = withTransaction(db, () => {
      const insert = db.prepare(
        `INSERT INTO messages
           (conversation_id, telegram_message_id, direction, sender_id, sender_name,
            body, message_type, meta_json, language, delivery_status, delivery_updated_at, created_at)
         VALUES (?, ?, 'out', ?, ?, ?, 'photo', ?, NULL, 'sent', ?, ?)`
      ).run(
        conversation.id,
        messageId,
        user?.id ?? null,
        user?.displayName || user?.display_name || user?.username || "客服",
        body,
        JSON.stringify({
          via: "facebook",
          remoteConversationId: remoteId,
          localFile,
          mimeType,
          fileName,
          fileSize: file.buffer.length,
          ...(options.meta || {})
        }),
        now,
        createdAt
      );

      db.prepare(
        `UPDATE conversations
         SET last_message_at = ?,
             last_message_preview = ?,
             last_message_direction = 'out',
             first_response_at = COALESCE(first_response_at, ?),
             updated_at = ?
         WHERE id = ?`
      ).run(createdAt, messagePreview(body), now, now, conversation.id);

      return Number(insert.lastInsertRowid);
    });

    noteActivity();
    const conversationRow = getConversationById(db, conversation.id);
    const messageRow = db.prepare("SELECT * FROM messages WHERE id = ?").get(rowId);
    const message = toPublicMessage(messageRow);
    const summary = toConversationSummary(conversationRow);
    emit({ type: "message.created", conversation: summary, message });
    return { message, conversation: summary };
  }

  // 发不出去时先把消息存下来（delivery_status=failed），恢复后自动补发
  async function queueOutbound(conversation, text, user, options = {}, reason = "") {
    const remoteId = remoteIdFromChatKey(conversation.telegram_chat_id, accountId);
    const body = String(text || "").trim();
    if (!body) throw new FacebookError("消息不能为空", "INVALID_INPUT");
    const now = nowIso();
    const rowId = withTransaction(db, () => {
      const insert = db.prepare(
        `INSERT INTO messages
           (conversation_id, telegram_message_id, direction, sender_id, sender_name,
            body, message_type, meta_json, language, delivery_status, delivery_updated_at, created_at)
         VALUES (?, ?, 'out', ?, ?, ?, 'text', ?, NULL, 'failed', ?, ?)`
      ).run(
        conversation.id,
        `fb-queued-${Date.now()}`,
        user?.id ?? null,
        user?.displayName || user?.display_name || user?.username || "客服",
        body,
        JSON.stringify({
          via: "facebook",
          remoteConversationId: remoteId,
          queued: true,
          error: reason || null,
          ...(options.meta || {})
        }),
        now,
        now
      );
      db.prepare(
        `UPDATE conversations
         SET last_message_at = ?, last_message_preview = ?, last_message_direction = 'out', updated_at = ?
         WHERE id = ?`
      ).run(now, messagePreview(body), now, conversation.id);
      return Number(insert.lastInsertRowid);
    });
    const message = toPublicMessage(db.prepare("SELECT * FROM messages WHERE id = ?").get(rowId));
    const summary = toConversationSummary(getConversationById(db, conversation.id));
    emit({ type: "message.created", conversation: summary, message });
    return { message, conversation: summary, queued: true };
  }

  async function retryOutbound(messageId) {
    const row = db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId);
    if (!row) throw new FacebookError("消息不存在", "INVALID_INPUT");
    if (row.direction !== "out") throw new FacebookError("只能重发自己发出的消息", "INVALID_INPUT");
    if (!running || !browser) {
      throw new FacebookError("Facebook 账号未连接，请在「渠道账号」里重新导入 cookie 后重试", "NOT_CONFIGURED");
    }
    const conversation = db.prepare("SELECT * FROM conversations WHERE id = ?").get(row.conversation_id);
    const remoteId = remoteIdFromChatKey(conversation?.telegram_chat_id, accountId);
    if (!remoteId) throw new FacebookError("该会话缺少 Facebook 会话标识", "INVALID_INPUT");
    sending += 1;
    try {
      await browser.sendMessage(remoteId, row.body);
    } finally {
      sending -= 1;
    }
    noteActivity();
    let meta = {};
    try { meta = JSON.parse(row.meta_json || "{}"); } catch {}
    db.prepare(
      "UPDATE messages SET delivery_status = 'sent', delivery_updated_at = ?, meta_json = ? WHERE id = ?"
    ).run(nowIso(), JSON.stringify({ ...meta, queued: false, error: null }), messageId);
    const message = toPublicMessage(db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId));
    emit({ type: "message.updated", conversationId: conversation.id, message });
    return { message };
  }

  let retryTimer = null;
  let snapshotTimer = null;
  let retryBusy = false;

  async function flushFailed() {
    if (retryBusy || !running || !browser || sending > 0) return;
    retryBusy = true;
    try {
      const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
      const rows = db.prepare(
        `SELECT m.id FROM messages m JOIN conversations c ON c.id = m.conversation_id
          WHERE c.channel = ? AND c.account_id = ? AND m.direction = 'out'
            AND m.delivery_status = 'failed' AND m.deleted_at IS NULL AND m.created_at >= ?
          ORDER BY m.id LIMIT 3`
      ).all(CHANNEL, accountId, cutoff);
      for (const row of rows) {
        try {
          await retryOutbound(row.id);
          logger?.info(`[fb] 已补发消息 #${row.id}`);
        } catch (error) {
          logger?.warn(`[fb] 补发消息 #${row.id} 失败`, error?.message || String(error));
          break;
        }
      }
    } finally {
      retryBusy = false;
    }
  }

  async function deleteMessage() {
    throw new FacebookError("Facebook 账号暂不支持撤回消息", "NOT_SUPPORTED");
  }

  function status() {
    return {
      enabled,
      accountId,
      ownerId,
      configured: configuredNow(),
      running,
      loginInProgress: false,
      loginRequired: !hasState(),
      qr: null,
      me,
      error: lastError,
      passwordRequired: false,
      passwordHint: "",
      url: browser?.currentUrl?.() || null
    };
  }

  return {
    channel: CHANNEL,
    accountId,
    get running() {
      return running;
    },
    enabled,
    start,
    stop,
    connect,
    pollOnce,
    ingestMessage,
    warm,
    sendReply,
    sendMedia,
    queueOutbound,
    retryOutbound,
    flushFailed,
    deleteMessage,
    beginLogin,
    importSession,
    logout,
    status
  };
}

module.exports = {
  CHANNEL,
  DEFAULT_SELECTORS,
  FacebookError,
  chatKeyFor,
  createFacebookService,
  createPlaywrightBrowser,
  normalizeSessionState,
  readSessionState,
  remoteIdFromChatKey,
  stableMessageId,
  statePath,
  threadIdFromHref,
  writeSessionState
};
