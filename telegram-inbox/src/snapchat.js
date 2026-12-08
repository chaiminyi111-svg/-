const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { withTransaction } = require("./db");
const { getConversationById } = require("./store");
const { autoAssignConversation } = require("./assignment");
const { messagePreview, nowIso, toConversationSummary, toPublicMessage } = require("./util");
const { normalizeStorageState } = require("./session-state");
const { availableMemoryMb } = require("./system");

const CHANNEL = "snapchat";
const STATE_FILE = "storage-state.json";
const DEFAULT_POLL_MS = 5000;
const DEFAULT_CHROME_MAJOR = "158";
// Snapchat 网页版会拒绝 HeadlessChrome 的 UA（返回 "Browser not supported"），
// 必须伪装成真实 Chrome，否则登录状态有效也进不去聊天界面。
const UA_TEMPLATE = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/%s.0.0.0 Safari/537.36";
// 隧道半开时 Playwright 有时还认为浏览器活着，只能靠报错文本判断
const BROWSER_GONE_PATTERN = /has been closed|Target closed|ECONNRESET|socket hang up|ECONNREFUSED|Protocol error|WebSocket is already in CLOSING/i;

function isBrowserGoneError(message) {
  return BROWSER_GONE_PATTERN.test(String(message || ""));
}

const RECONNECT_DELAY_MS = 15000;
const REMOTE_RECONNECT_DELAY_MS = 30000;
const MAX_RECONNECT_ATTEMPTS = 3;
// 小机器上 Snapchat 冷启动渲染会话列表能到一分钟以上，检查窗口给足，别把慢当成没登录
const LOGIN_CHECK_MS = Number(process.env.SNAPCHAT_LOGIN_CHECK_MS || 120000);

// Snapchat Web 是 React 单页应用，DOM 会随版本变化。默认选择器尽量宽松，
// 页面改版时用 SNAPCHAT_SELECTORS 覆盖这个对象即可，不用改下面的业务逻辑。
const DEFAULT_SELECTORS = {
  conversationList: '[role="list"]',
  conversationItem: '[role="listitem"]',
  conversationTitle: '[role="button"]',
  messageItem: 'li:has(> header time)',
  messageText: 'span[dir="auto"]',
  composer: '[contenteditable="true"][role="textbox"]'
};

class SnapchatError extends Error {
  constructor(message, code = "SNAPCHAT_ERROR") {
    super(message);
    this.name = "SnapchatError";
    this.code = code;
  }
}

let cachedChromeMajor = null;

function chromeMajor(executablePath) {
  if (cachedChromeMajor) return cachedChromeMajor;
  try {
    const out = require("node:child_process")
      .execFileSync(executablePath || "google-chrome", ["--version"], { timeout: 5000 })
      .toString();
    const match = out.match(/(\d+)\./);
    if (match) cachedChromeMajor = match[1];
  } catch {}
  return cachedChromeMajor || DEFAULT_CHROME_MAJOR;
}

function resolveUserAgent(config, executablePath, versionHint) {
  const custom = (config?.snapchatUserAgent || "").trim();
  if (custom) return custom;
  const hinted = String(versionHint || "").match(/^(\d+)\./);
  return UA_TEMPLATE.replace("%s", hinted ? hinted[1] : chromeMajor(executablePath));
}

function loadPlaywright() {
  try {
    return require("playwright");
  } catch {
    throw new SnapchatError(
      "服务器未安装 playwright，无法驱动 Snapchat 网页版；请在服务器执行 npm i --no-save playwright 并准备 chromium",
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
    throw new SnapchatError(message, code);
  });
}

function chatKeyFor(accountId, remoteId) {
  return `snapchat:${accountId}:${remoteId}`;
}

function remoteIdFromChatKey(chatKey, accountId) {
  const raw = String(chatKey || "");
  const prefix = accountId ? `snapchat:${accountId}:` : "snapchat:";
  return raw.startsWith(prefix) ? raw.slice(prefix.length) : raw.replace(/^snapchat:/, "");
}

function stableMessageId(direction, createdAt, body) {
  return "snap-" + crypto
    .createHash("sha1")
    .update(`${direction}|${createdAt}|${body}`)
    .digest("hex")
    .slice(0, 24);
}

function createPlaywrightBrowser({ sessionPath, config, logger }) {
  const selectors = parseSelectors(config?.snapchatSelectors);
  const headless = config?.snapchatHeadless !== false;
  const executablePath = config?.snapchatBrowserExecutable || undefined;
  const cdpUrl = String(config?.snapchatCdpUrl || process.env.SNAPCHAT_CDP_URL || "").trim();

  let browser = null;
  let context = null;
  let page = null;

  async function open() {
    // 远端浏览器（CDP）模式下浏览器跑在别的机器上，本机内存门槛不适用
    const minFreeMb = Number(config?.snapchatMinAvailableMb || process.env.SNAPCHAT_MIN_AVAILABLE_MB || 600);
    const freeMb = availableMemoryMb();
    if (!cdpUrl && freeMb < minFreeMb) {
      throw new SnapchatError(
        `服务器可用内存不足（${freeMb}MB，启动浏览器至少需要 ${minFreeMb}MB），已跳过启动。请先升级服务器内存再挂 Snapchat`,
        "NOT_CONFIGURED"
      );
    }
    const { chromium } = loadPlaywright();
    const state = readSessionState(sessionPath);
    if (!state) {
      throw new SnapchatError("还没有上传 Snapchat 登录状态，请先在本机登录并上传 storage-state.json", "NOT_CONFIGURED");
    }
    if (cdpUrl) {
      // 复用已有连接：每轮重连都新开一条 CDP 连接的话，旧连接不会马上释放，
      // 这台小机器攒一小时就被吃光（表现为 sshd/nginx 一起卡死）
      if (!(browser && browser.isConnected?.())) {
        try {
          browser = await chromium.connectOverCDP(cdpUrl, { timeout: 30000 });
        } catch (error) {
          browser = null;
          throw new SnapchatError(
            `连不上远端浏览器（${cdpUrl}）：${error?.message || error}。请确认那台机器上的 Chrome 带 --remote-debugging-port 启动，且隧道/端口通`,
            "NOT_CONFIGURED"
          );
        }
      }
    } else {
      browser = await chromium.launch({
        headless,
        executablePath,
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
          // 后台标签页被降频会让轮询计时器停摆，低内存机器上照样要跑
          "--disable-backgrounding-occluded-windows",
          "--disable-renderer-backgrounding",
          "--disable-background-timer-throttling",
          "--disable-accelerated-2d-canvas",
          "--disable-software-rasterizer",
          // 只处理文字消息，图片解码是这台小机器的主要内存开销
          "--blink-settings=imagesEnabled=false",
          "--force-device-scale-factor=1",
          "--renderer-process-limit=1",
          "--disk-cache-size=4194304",
          "--js-flags=--max-old-space-size=320 --max-semi-space-size=2"
        ]
      });
    }
    if (cdpUrl) {
      const leftovers = browser.contexts().length;
      if (leftovers > 1) {
        logger?.warn(`${scopeLabel}：远端浏览器里还有 ${leftovers} 个上下文，可能是之前失败的残留，会一直吃对方内存`);
      }
    }
    try {
      context = await browser.newContext({
        storageState: normalizeSessionState(state),
        userAgent: resolveUserAgent(config, executablePath, cdpUrl ? browser.version?.() : null),
        locale: "en-US",
        viewport: { width: 900, height: 640 }
      });
      // 图片/视频/字体对文字客服没用，直接掐掉请求，省内存也省带宽
      await context.route("**/*", route => {
        const type = route.request().resourceType();
        if (type === "image" || type === "media" || type === "font") return route.abort();
        return route.continue();
      });
      await context.addInitScript(() => {
        Object.defineProperty(navigator, "webdriver", { get: () => undefined });
      });
      await context
        .grantPermissions(["notifications"], { origin: "https://www.snapchat.com" })
        .catch(() => {});
      context.setDefaultTimeout(30000);
      // 小机器上磁盘/CPU 抢得厉害时，30s 导航超时会把正常连接判成失败
      context.setDefaultNavigationTimeout(60000);
      page = await context.newPage();
      await page.goto("https://web.snapchat.com/", { waitUntil: "domcontentloaded", timeout: 90000 });
      await page.waitForTimeout(3000);
      await dismissOverlays();
      return page;
    } catch (error) {
      // 半开的 context 留在远端浏览器里会越积越多，最终把对方的 Chrome 撑爆
      try {
        await context?.close();
      } catch {}
      context = null;
      page = null;
      if (!cdpUrl) {
        try {
          await browser?.close();
        } catch {}
        browser = null;
      } else if (!browser?.isConnected?.()) {
        browser = null;
      }
      throw error;
    }
  }

  // Snapchat 会轮换登录 cookie（__Host-sc-a-auth-session 等），
  // 不把轮换后的状态写回文件的话，重启后旧 cookie 已失效，会被踢回登录页。
  async function persistSession() {
    if (!context) return false;
    try {
      const state = await context.storageState();
      if (!state?.cookies?.length) return false;
      writeSessionState(sessionPath, state);
      return true;
    } catch {
      return false;
    }
  }

  let lastShotAt = 0;

  async function captureDebugShot(tag) {
    if (!page || Date.now() - lastShotAt < 180000) return;
    lastShotAt = Date.now();
    try {
      const dir = path.join(sessionPath, "..", "..", "..", "debug");
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, `snapchat-${tag}-${Date.now()}.png`);
      await page.screenshot({ path: file, timeout: 10000 });
      logger?.warn(`Snapchat 调试截图：${file}（页面：${page.url()}）`);
    } catch {}
  }

  async function dismissOverlays() {
    if (!page) return;
    for (const label of ["Not now", "Not Now"]) {
      try {
        const button = page.getByRole("button", { name: label, exact: true });
        if (await button.count()) {
          await button.first().click({ timeout: 3000 });
          await page.waitForTimeout(800);
          break;
        }
      } catch {}
    }
    // 左侧「开启通知」横幅会盖住会话列表并拦截点击，直接关掉
    try {
      const close = page.locator('[aria-label="close"]:visible').first();
      if (await close.count()) {
        await close.click({ timeout: 3000 });
        await page.waitForTimeout(500);
      }
    } catch {}
  }

  async function isLoggedIn() {
    if (!page) return false;
    const deadline = Date.now() + LOGIN_CHECK_MS;
    do {
      if (/\/login|\/accounts\/login/i.test(page.url())) return false;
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

  async function loggedInAs() {
    if (!page) return null;
    try {
      const name = await page.$eval(
        '[data-testid="profile-name"], [aria-label="Profile"], [class*="displayName"]',
        node => (node.textContent || "").trim()
      );
      return name ? { name } : null;
    } catch {
      return null;
    }
  }

  async function listConversations() {
    if (!page) throw new SnapchatError("Snapchat 浏览器未启动", "NOT_CONFIGURED");
    await page.waitForSelector(selectors.conversationItem, { timeout: 30000 }).catch(async () => {
      await page.goto("https://web.snapchat.com/web/", { waitUntil: "domcontentloaded" }).catch(() => {});
      await page.waitForTimeout(2000);
      await dismissOverlays();
      await page.waitForSelector(selectors.conversationItem, { timeout: 30000 });
    });
    const items = await page.$$eval(
      selectors.conversationItem,
      (nodes, sels) => nodes.map((node, index) => {
        const button = sels.conversationTitle ? node.querySelector(sels.conversationTitle) : null;
        const labelIds = (button?.getAttribute("aria-labelledby") || "").split(/\s+/).filter(Boolean);
        const titleId = labelIds.find((token) => token.startsWith("title-")) || "";
        const titleNode = titleId ? document.getElementById(titleId) : null;
        const lines = (button?.innerText || "").split("\n").map((line) => line.trim()).filter(Boolean);
        const title = (titleNode?.textContent || lines[0] || "").trim() || "Snapchat 用户";
        // 当前打开的会话会把预览换成「Close Chat」，相对时间（· 35m）也一直在变，
        // 这两样都得剔掉，否则预览缓存永远命中不了，每轮都会把会话重新点开一遍。
        const preview = (node.innerText || "")
          .replace(title, "")
          .replace(/Close Chat/i, "")
          .replace(/[·•]\s*[^·•]*$/, "")
          .replace(/\s+/g, " ")
          .trim()
          .slice(0, 80);
        return {
          id: titleId.replace(/^title-/, "") || `idx-${index}`,
          title,
          username: "",
          preview
        };
      }),
      selectors
    );
    const seen = new Set();
    return items.filter(item => {
      if (!item.id || seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }

  let openChatId = null;

  function currentChatId() {
    return openChatId;
  }

  async function openConversation(remoteId) {
    if (!page) return false;
    const id = String(remoteId);
    if (openChatId === id && new RegExp(`/web/${id}`).test(page.url())) return true;
    const selector = `${selectors.conversationItem}:has([aria-labelledby*="title-${id}"])`;
    const item = await page.$(selector).catch(() => null);
    if (item) {
      const button = await item.$('[role="button"]');
      try {
        const target = button || item;
        const clicked = await target
          .evaluate(node => {
            node.click?.();
            return true;
          })
          .catch(() => false);
        if (clicked) {
          await page
            .waitForSelector(`${selectors.messageItem}, ${selectors.composer}`, { timeout: 6000 })
            .catch(() => {});
          openChatId = id;
          return true;
        }
      } catch {
        await dismissOverlays();
      }
    }
    if (/^[0-9a-f-]{36}$/i.test(id)) {
      await page.goto(`https://www.snapchat.com/web/${id}`, { waitUntil: "domcontentloaded" }).catch(() => {});
      await page.waitForSelector(`${selectors.messageItem}, ${selectors.composer}`, { timeout: 8000 }).catch(() => {});
      openChatId = id;
      return true;
    }
    return false;
  }

  async function fetchMessages(remoteId) {
    if (!page) throw new SnapchatError("Snapchat 浏览器未启动", "NOT_CONFIGURED");
    const opened = await openConversation(remoteId);
    if (!opened) return [];
    await page.waitForSelector(selectors.messageItem, { timeout: 4000 }).catch(() => {});
    const rows = await page.$$eval(
      selectors.messageItem,
      (nodes, sels) => {
        const hash = (value) => {
          let h = 0;
          for (let i = 0; i < value.length; i++) h = (h * 31 + value.charCodeAt(i)) | 0;
          return Math.abs(h).toString(36);
        };
        return nodes.map((node, index) => {
          const sender = (node.querySelector("header span")?.textContent || "").trim();
          const createdAt = node.querySelector("header time")?.getAttribute("datetime") || "";
          const textNode = sels.messageText ? node.querySelector(sels.messageText) : null;
          const body = (textNode?.textContent || "").trim();
          return {
            id: hash(`${sender}|${createdAt}|${body}`) || `idx-${index}`,
            direction: /^me$/i.test(sender) ? "out" : "in",
            body,
            createdAt,
            sender,
            index
          };
        });
      },
      selectors
    );
    return rows.filter((row) => row.body);
  }

  // 网页版改版过几次，输入框不一定还带 role=textbox，多给几个候选
  function composerCandidates() {
    return [selectors.composer, '[role="textbox"]', '[contenteditable="true"]', "textarea"]
      .filter((sel, index, list) => sel && list.indexOf(sel) === index);
  }

  async function waitForComposer(timeout = 15000) {
    const deadline = Date.now() + timeout;
    do {
      for (const selector of composerCandidates()) {
        const found = await page.$(selector).catch(() => null);
        if (found) return found;
      }
      await page.waitForTimeout(500);
    } while (Date.now() < deadline);
    return null;
  }

  // 找不到输入框时把页面状态写进报错，省得每次都靠远程连进去看
  async function describePage() {
    if (!page) return "page=null";
    try {
      const info = await page.evaluate(() => ({
        url: location.href,
        editable: document.querySelectorAll("[contenteditable]").length,
        editableTrue: document.querySelectorAll('[contenteditable="true"]').length,
        textbox: document.querySelectorAll('[role="textbox"]').length,
        textarea: document.querySelectorAll("textarea").length,
        items: document.querySelectorAll('[role="listitem"]').length,
        text: (document.body?.innerText || "").slice(0, 100).replace(/\s+/g, " ")
      }));
      return JSON.stringify(info);
    } catch (error) {
      return `describe failed: ${error?.message || error}`;
    }
  }

  async function sendMessage(remoteId, text) {
    if (!page) throw new SnapchatError("Snapchat 浏览器未启动", "NOT_CONFIGURED");
    const opened = await openConversation(remoteId);
    if (!opened) throw new SnapchatError("找不到该 Snapchat 会话，可能已被删除", "INVALID_INPUT");
    // 网页版点开会话后输入框要过一会儿才挂载，第一次点击也常被通知横幅吃掉
    let composer = await waitForComposer(8000);
    if (!composer) {
      await dismissOverlays();
      await openConversation(remoteId);
      composer = await waitForComposer(15000);
    }
    if (!composer) {
      throw new SnapchatError(`找不到 Snapchat 输入框，页面结构可能已变化（${await describePage()}）`, "INVALID_INPUT");
    }
    await composer.click();
    await composer.fill(text);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(800);
    return { id: `snap-out-${Date.now()}`, createdAt: nowIso() };
  }

  async function close() {
    const current = browser;
    const currentContext = context;
    context = null;
    page = null;
    openChatId = null;
    if (currentContext) {
      try {
        await currentContext.close();
      } catch {}
    }
    // CDP 连的是别人机器上的 Chrome：只关自己的上下文，连接本身留着复用。
    // browser.close() 会把对方整个浏览器关掉，绝不能调。
    if (current && !cdpUrl) {
      browser = null;
      try {
        await current.close();
      } catch {}
    }
  }

  function isConnected() {
    try {
      return Boolean(browser?.isConnected?.());
    } catch {
      return false;
    }
  }

  return { open, isLoggedIn, loggedInAs, currentUrl, listConversations, fetchMessages, sendMessage, persistSession, close, isConnected, currentChatId, captureDebugShot };
}

function createSnapchatService({
  db,
  config,
  logger,
  broadcaster,
  translate,
  hooks = {},
  account = null,
  browserFactory
}) {
  const enabled = Boolean(config?.snapchatEnabled);
  const accountId = account?.id || null;
  const ownerId = account?.owner_id ?? account?.ownerId ?? null;
  const sessionPath = account?.session_path || account?.sessionPath || config?.snapchatSessionPath;
  const scopeLabel = account?.label ? `Snapchat 账号（${account.label}）` : "Snapchat 账号";
  const pollIntervalMs = Number(config?.snapchatPollIntervalMs) > 0
    ? Number(config.snapchatPollIntervalMs)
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
  let sending = false;
  let pollCount = 0;
  let connectedAt = 0;
  let recycling = false;
  const previewCache = new Map();
  // Snapchat 网页版是 SPA，会话开得越久渲染进程越胖；低内存机器上必须定期重开浏览器。
  const recycleMinutes = Number(config?.snapchatRecycleMinutes || process.env.SNAPCHAT_RECYCLE_MINUTES || 45);
  const recycleMinFreeMb = Number(config?.snapchatRecycleMinFreeMb || process.env.SNAPCHAT_RECYCLE_MIN_FREE_MB || 150);
  const usingRemoteBrowser = Boolean(String(config?.snapchatCdpUrl || process.env.SNAPCHAT_CDP_URL || "").trim());

  function emit(event) {
    if (typeof broadcaster === "function") broadcaster(event);
    else if (broadcaster && typeof broadcaster.broadcast === "function") broadcaster.broadcast(event);
  }

  function hasState() {
    return Boolean(sessionPath && readSessionState(sessionPath));
  }

  function configuredNow() {
    return enabled && !loggedOut && hasState();
  }

  function clearPoll() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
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
    // 远端浏览器最常见的失败原因是隧道/Chrome 还没起来，这种情况一直等下去比放弃更有用
    if (!usingRemoteBrowser && connectFailures >= MAX_RECONNECT_ATTEMPTS) {
      logger?.warn(`${scopeLabel}：连续重连失败已达上限，停止自动重连，请检查登录状态后手动重连`);
      return;
    }
    const delay = usingRemoteBrowser
      ? REMOTE_RECONNECT_DELAY_MS
      : RECONNECT_DELAY_MS * 2 ** Math.max(0, connectFailures - 1);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      // 远端浏览器慢的时候一轮连接要跑两三分钟，上一轮没结束时直接放弃会把重连循环掐死
      if (connecting) {
        scheduleReconnect();
        return;
      }
      connect()
        .catch(error => {
          lastError = error?.message || String(error);
          connectFailures += 1;
          logger?.warn("Snapchat 账号重连失败", lastError);
        })
        .finally(() => {
          if (!running && !stopping && configuredNow() && !reconnectTimer) scheduleReconnect();
        });
    }, delay);
    reconnectTimer.unref?.();
  }

  async function connect() {
    if (!enabled) {
      throw new SnapchatError("Snapchat 渠道未启用，请设置 SNAPCHAT_ENABLED=true", "NOT_CONFIGURED");
    }
    if (browser && !dropIfBrowserGone()) return status();
    if (connecting) return status();
    if (!hasState()) {
      throw new SnapchatError("还没有上传 Snapchat 登录状态，请先在本机登录后上传 storage-state.json", "NOT_CONFIGURED");
    }
    connecting = true;
    stopping = false;
    clearReconnect();

    try {
      const factory = browserFactory || createPlaywrightBrowser;
      const session = await factory({ sessionPath, config, logger, account });
      if (!session) {
        throw new SnapchatError("Snapchat 浏览器启动失败，请检查服务器上的浏览器是否可用", "NOT_CONFIGURED");
      }
      browser = session;
      await session.open();
      const loggedIn = await session.isLoggedIn();
      if (browser !== session) {
        throw new SnapchatError("Snapchat 浏览器在连接过程中被关闭", "NOT_CONFIGURED");
      }
      if (loggedIn) {
        await session.persistSession?.();
      }
      if (!loggedIn) {
        const where = session.currentUrl?.();
        throw new SnapchatError(
          `Snapchat 网页版没有进入聊天界面${where ? `（当前页面：${where}）` : ""}。` +
            "请确认本机登录状态仍然有效，并确认服务器能正常访问 Snapchat 网页版",
          "NOT_CONFIGURED"
        );
      }
      running = true;
      connectedAt = Date.now();
      lastError = null;
      connectFailures = 0;
      loggedOut = false;
      me = (await session.loggedInAs?.()) || me;
      startPolling();
      logger?.info(`${scopeLabel}：已连接${me?.name ? " " + me.name : ""}${usingRemoteBrowser ? "（远端浏览器 CDP）" : ""}`);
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

  function recycleDue() {
    if (!connectedAt) return false;
    if (recycleMinutes > 0 && Date.now() - connectedAt > recycleMinutes * 60000) return true;
    // 远端浏览器吃的是别人机器的内存，本机剩余内存与它无关
    return usingRemoteBrowser ? false : availableMemoryMb() < recycleMinFreeMb;
  }

  async function recycle(reason) {
    if (recycling || connecting) return;
    recycling = true;
    try {
      logger?.info(`${scopeLabel}：${reason}，重开浏览器释放内存`);
      clearPoll();
      running = false;
      const current = browser;
      browser = null;
      connectedAt = 0;
      previewCache.clear();
      if (current?.close) {
        try { await current.close(); } catch {}
      }
      await connect();
    } catch (error) {
      lastError = error?.message || String(error);
      logger?.warn(`${scopeLabel}：重开浏览器失败`, lastError);
      scheduleReconnect();
    } finally {
      recycling = false;
    }
  }

  // 远端浏览器（隧道掉线、对面 Chrome 被关）会让 page 直接失效，轮询只会一直报错，
  // 必须把失效的会话丢掉再重连，否则服务会永远卡在僵尸状态。
  function dropIfBrowserGone(force = false) {
    if (!browser) return false;
    let alive = true;
    try {
      alive = typeof browser.isConnected === "function" ? browser.isConnected() : true;
    } catch {
      alive = false;
    }
    if (alive && !force) return false;
    const stale = browser;
    browser = null;
    running = false;
    connectedAt = 0;
    clearPoll();
    // CDP 模式下 stale 是对方机器上的浏览器，调 close 会把人家整个 Chrome 关掉
    if (!cdpUrl) {
      try {
        Promise.resolve(stale.close?.()).catch(() => {});
      } catch {}
    }
    return true;
  }

  function startPolling() {
    clearPoll();
    pollTimer = setInterval(() => {
      if (recycleDue()) {
        const reason = connectedAt && recycleMinutes > 0 && Date.now() - connectedAt > recycleMinutes * 60000
          ? `已连续运行 ${recycleMinutes} 分钟`
          : `可用内存只剩 ${availableMemoryMb()}MB`;
        recycle(reason).catch(() => {});
        return;
      }
      pollOnce().catch(error => {
        lastError = error?.message || String(error);
        logger?.warn("Snapchat 账号轮询失败", lastError);
        if (dropIfBrowserGone(isBrowserGoneError(lastError))) scheduleReconnect();
      });
    }, pollIntervalMs);
    pollTimer.unref?.();
    pollOnce().catch(error => {
      lastError = error?.message || String(error);
      logger?.warn("Snapchat 账号首次轮询失败", lastError);
      if (dropIfBrowserGone(isBrowserGoneError(lastError))) scheduleReconnect();
    });
  }

  async function pollOnce() {
    if (!running || !browser || polling || sending) return;
    polling = true;
    const startedAt = Date.now();
    try {
      pollCount += 1;
      if (pollCount % 12 === 0) await browser.persistSession?.();
      // Snapchat 网页版打开过的会话会一直留在内存里，逐个点开会把内存撑爆。
      // 平时只看列表预览，有新消息才点进去；每隔几轮做一次全量扫描兜底。
      const fullScan = pollCount % 20 === 0;
      const conversations = await browser.listConversations();
      for (const conversation of conversations) {
        if (!browser) break;
        const preview = String(conversation.preview || "");
        // 正开着的会话没有预览（被换成「Close Chat」），别因为它「没变化」又重开一遍
        if (!fullScan && (conversation.id === browser.currentChatId?.() || previewCache.get(conversation.id) === preview)) continue;
        previewCache.set(conversation.id, preview);
        try {
          const readStartedAt = Date.now();
          const messages = await browser.fetchMessages(conversation.id);
          const readCost = Date.now() - readStartedAt;
          if (readCost > 2000) logger?.info(`${scopeLabel}：读取会话「${conversation.title || conversation.id}」耗时 ${readCost}ms`);
          for (const message of messages) {
            try {
              await ingestMessage(conversation, message);
            } catch (error) {
              logger?.warn("Snapchat 账号处理消息失败", error?.message || String(error));
            }
          }
        } catch (error) {
          logger?.warn(`Snapchat 账号读取会话失败（${conversation.title || conversation.id}）`, error?.message || String(error));
          try { await browser?.captureDebugShot?.("read-fail"); } catch {}
        }
      }
    } finally {
      polling = false;
      const cost = Date.now() - startedAt;
      if (cost > 2500) logger?.info(`${scopeLabel}：本轮轮询耗时 ${cost}ms`);
    }
  }

  async function ingestMessage(conversation, message) {
    const body = String(message?.body || "").trim();
    if (!body) return null;
    const direction = message.direction === "out" ? "out" : "in";
    const createdAt = message.createdAt && !Number.isNaN(Date.parse(message.createdAt))
      ? new Date(message.createdAt).toISOString()
      : nowIso();
    const messageId = String(message.id || stableMessageId(direction, createdAt, body));
    const chatKey = chatKeyFor(accountId, conversation.id);
    const title = String(conversation.title || conversation.username || "Snapchat 用户").slice(0, 200);
    const senderName = direction === "out" ? (me?.name || "我") : title;

    let translation = null;
    if (direction === "in" && translate?.configured?.()) {
      try {
        translation = await translate.translateInbound(body);
      } catch (error) {
        logger?.warn("Snapchat 账号入站翻译失败", error.message);
      }
    }

    const result = withTransaction(db, () => {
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
        autoAssignConversation(db, row.id, config);
        created = true;
      } else {
        db.prepare(
          "UPDATE conversations SET channel = ?, title = ?, updated_at = ? WHERE id = ?"
        ).run(CHANNEL, title, nowIso(), row.id);
      }

      // 自己发出去的回复也会出现在页面里，但拿不到和发送时一致的远端 ID，
      // 用「方向 + 内容 + 5 分钟窗口」去重，避免同一条回复入库两次。
      if (direction === "out") {
        const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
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
         VALUES (?, ?, ?, NULL, ?, ?, 'text', ?, ?, ?, ?, ?)`
      ).run(
        row.id,
        messageId,
        direction,
        senderName,
        body,
        JSON.stringify({ via: "snapchat", remoteConversationId: conversation.id }),
        translation?.language || null,
        translation?.translatedBody || null,
        translation?.translationLanguage || null,
        createdAt
      );

      const changed = Number(insert.changes) > 0;
      if (changed) {
        if (translation?.language) {
          db.prepare("UPDATE conversations SET detected_language = ? WHERE id = ?")
            .run(translation.language, row.id);
        }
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
        logger?.warn("Snapchat 账号入站后置处理失败", error.message);
      }
    }
    return { ...result, conversation: payload.conversation, message: payload.message };
  }

  async function start() {
    if (!enabled) return;
    if (!configuredNow()) {
      logger?.info("Snapchat 账号：未上传登录状态，等待管理员上传 storage-state.json");
      return;
    }
    try {
      await connect();
    } catch (error) {
      lastError = error?.message || String(error);
      connectFailures += 1;
      logger?.warn(`Snapchat 账号启动失败（第 ${connectFailures} 次）`, lastError);
      scheduleReconnect();
    }
  }

  // Snapchat 网页版是账号密码登录，没有二维码；登录只能在有界面的机器上做，
  // 所以这里不做浏览器交互，只提示上传登录状态。
  async function beginLogin() {
    if (!enabled) {
      throw new SnapchatError("Snapchat 渠道未启用，请设置 SNAPCHAT_ENABLED=true", "NOT_CONFIGURED");
    }
    throw new SnapchatError(
      "Snapchat 网页版不支持二维码登录：请在本机执行 npm run snapchat:login 完成登录，再回到这里上传生成的 storage-state.json",
      "LOGIN_REQUIRED"
    );
  }

  async function importSession(state) {
    if (!enabled) {
      throw new SnapchatError("Snapchat 渠道未启用，请设置 SNAPCHAT_ENABLED=true", "NOT_CONFIGURED");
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
    connectedAt = 0;
    if (current?.close) {
      try { await current.close(); } catch {}
    }
  }

  async function sendReply(conversation, text, user, options = {}) {
    if (!running || !browser) {
      throw new SnapchatError("Snapchat 账号未连接，请管理员先上传登录状态并点「重连」", "NOT_CONFIGURED");
    }

    const remoteId = remoteIdFromChatKey(conversation.telegram_chat_id, accountId);
    if (!remoteId) throw new SnapchatError("该会话缺少 Snapchat 会话标识", "INVALID_INPUT");

    const prepared = translate?.prepareOutbound
      ? await translate.prepareOutbound(text, options.targetLanguage, conversation)
      : { text, language: null, meta: {} };
    const outboundText = prepared.text;
    let sent;
    const sendStartedAt = Date.now();
    sending = true;
    try {
      sent = await browser.sendMessage(remoteId, outboundText);
    } finally {
      sending = false;
      logger?.info(`${scopeLabel}：发送耗时 ${Date.now() - sendStartedAt}ms`);
    }
    const messageId = String(sent?.id || `snap-out-${Date.now()}`);
    const createdAt = sent?.createdAt || nowIso();
    const now = nowIso();

    const rowId = withTransaction(db, () => {
      const insert = db.prepare(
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
        JSON.stringify({
          via: "snapchat",
          remoteConversationId: remoteId,
          ...(options.meta || {}),
          ...prepared.meta
        }),
        prepared.language || null,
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
      ).run(createdAt, messagePreview(outboundText), now, now, conversation.id);

      return Number(insert.lastInsertRowid);
    });

    const conversationRow = getConversationById(db, conversation.id);
    const messageRow = db.prepare("SELECT * FROM messages WHERE id = ?").get(rowId);
    const message = toPublicMessage(messageRow);
    const summary = toConversationSummary(conversationRow);
    emit({ type: "message.created", conversation: summary, message });
    return { message, conversation: summary };
  }

  async function deleteMessage() {
    throw new SnapchatError("Snapchat 账号暂不支持撤回消息", "NOT_SUPPORTED");
  }

  function status() {
    return {
      enabled,
      accountId,
      ownerId,
      configured: running || configuredNow(),
      running,
      loginInProgress: false,
      loginRequired: enabled && !hasState(),
      qr: null,
      me,
      error: lastError,
      passwordRequired: false,
      passwordHint: ""
    };
  }

  return {
    get configured() {
      return running || configuredNow();
    },
    get running() {
      return running;
    },
    start,
    stop,
    connect,
    beginLogin,
    importSession,
    logout,
    sendReply,
    deleteMessage,
    ingestMessage,
    pollOnce,
    status
  };
}

module.exports = {
  CHANNEL,
  DEFAULT_SELECTORS,
  STATE_FILE,
  SnapchatError,
  chatKeyFor,
  clearSessionState,
  createPlaywrightBrowser,
  createSnapchatService,
  normalizeSessionState,
  parseSelectors,
  readSessionState,
  remoteIdFromChatKey,
  stableMessageId,
  statePath,
  writeSessionState
};
