const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { withTransaction } = require("./db");
const { getConversationById } = require("./store");
const { autoAssignConversation } = require("./assignment");
const { messagePreview, nowIso, toConversationSummary, toPublicMessage } = require("./util");
const { normalizeStorageState } = require("./session-state");
const { availableMemoryMb } = require("./system");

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
  conversationItem: 'a[href*="/messages/t/"], a[href*="/messaging/t/"]',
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
function stableMessageId(threadId, direction, body, occurrence) {
  return "fb-" + crypto
    .createHash("sha1")
    .update(`${threadId}|${direction}|${body}|${occurrence}`)
    .digest("hex")
    .slice(0, 24);
}

function threadIdFromHref(href) {
  const match = String(href || "").match(/\/messages\/t\/([^/?#]+)/) ||
    String(href || "").match(/\/messaging\/t\/([^/?#]+)/);
  return match ? match[1] : "";
}

function createPlaywrightBrowser({ sessionPath, config, logger }) {
  const selectors = parseSelectors(config?.facebookSelectors);
  const headless = config?.facebookHeadless !== false;
  const executablePath = config?.facebookBrowserExecutable || undefined;
  // 远端浏览器模式：Chrome 跑在别的机器上，本机只通过 CDP 连过去
  const cdpUrl = String(config?.facebookCdpUrl || "").trim();

  let browser = null;
  let context = null;
  let page = null;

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
    if (!state) {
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
            `连不上远端浏览器（${cdpUrl}）：${error?.message || error}。请确认那台机器上的 Chrome 带 --remote-debugging-port 启动，且隧道/端口通`,
            "NOT_CONFIGURED"
          );
        }
      }
    } else browser = await chromium.launch({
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
        "--force-device-scale-factor=1",
        "--renderer-process-limit=1",
        "--js-flags=--max-old-space-size=320"
      ]
    });
    context = await browser.newContext({
      storageState: normalizeSessionState(state),
      viewport: { width: 1280, height: 900 }
    });
    context.setDefaultTimeout(30000);
    // 不授权通知的话 Facebook 会弹横幅，一弹就把整页刷掉
    await context.grantPermissions(["notifications"], { origin: "https://www.facebook.com" }).catch(() => {});
    page = await context.newPage();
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

  async function loggedInAs() {
    if (!page) return null;
    try {
      const name = await page.$eval(selectors.accountName, node => (node.textContent || "").trim());
      return name ? { name } : null;
    } catch {
      return null;
    }
  }

  async function listConversations() {
    if (!page) throw new FacebookError("Facebook 浏览器未启动", "NOT_CONFIGURED");
    if (!/\/messages|\/messaging/.test(currentUrl() || "")) {
      await page.goto(MESSENGER_URL, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(3000);
    }
    await page.waitForSelector(selectors.conversationItem, { timeout: 20000 });
    const items = await page.$$eval(
      selectors.conversationItem,
      (nodes, sels) => nodes.map(node => {
        const href = node.getAttribute("href") || "";
        const text = (node.getAttribute("aria-label") || node.textContent || "").trim();
        return {
          href,
          title: text.split("\n").map(part => part.trim()).filter(Boolean)[0] || "",
          sels
        };
      }),
      selectors
    );
    const seen = new Set();
    const conversations = [];
    for (const item of items) {
      const id = threadIdFromHref(item.href);
      if (!id || seen.has(id)) continue;
      seen.add(id);
      conversations.push({ id, title: item.title || "Facebook 用户", username: "" });
      if (conversations.length >= MAX_THREADS) break;
    }
    return conversations;
  }

  async function openConversation(remoteId) {
    if (!page) throw new FacebookError("Facebook 浏览器未启动", "NOT_CONFIGURED");
    const url = `${MESSENGER_URL}${encodeURIComponent(remoteId)}/`;
    if ((currentUrl() || "") !== url) {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(3000);
    }
    if (/\/login|\/checkpoint/i.test(currentUrl() || "")) return false;
    return Boolean(await page.$(selectors.composer));
  }

  async function fetchMessages(remoteId) {
    const opened = await openConversation(remoteId);
    if (!opened) return [];
    await page.waitForTimeout(1200);
    return page.$$eval(
      selectors.messageRow,
      (nodes, sels) => {
        const pickText = node => {
          const own = node.matches("div[dir='auto']") ? node : node.querySelector("div[dir='auto']");
          return ((own?.textContent || node.textContent || "").trim());
        };
        const isOutgoing = node => {
          const label = `${node.getAttribute("aria-label") || ""}`.toLowerCase();
          if (/you sent|sent by you|已发送|你发送/.test(label)) return true;
          const row = node.closest("[role='row']") || node;
          const wrapper = row.parentElement;
          if (!wrapper) return false;
          try {
            const style = window.getComputedStyle(wrapper);
            return style.justifyContent === "flex-end" || style.justifyContent === "right";
          } catch {
            return false;
          }
        };
        const timeNode = node.querySelector("time[datetime], abbr[data-utime], [data-timestamp]");
        return nodes.map(node => ({
          body: pickText(node),
          direction: isOutgoing(node) ? "out" : "in",
          createdAt: timeNode?.getAttribute("datetime") || ""
        }));
      },
      selectors
    );
  }

  async function sendMessage(remoteId, text) {
    const opened = await openConversation(remoteId);
    if (!opened) throw new FacebookError("找不到该 Facebook 会话，可能已被删除或登录状态失效", "INVALID_INPUT");
    const composer = await page.$(selectors.composer);
    if (!composer) throw new FacebookError("找不到 Facebook 输入框，页面结构可能已变化", "INVALID_INPUT");
    await composer.click();
    await composer.fill(text);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(1000);
    return { id: `fb-out-${Date.now()}`, createdAt: nowIso() };
  }

  async function close() {
    const current = browser;
    const currentContext = context;
    context = null;
    page = null;
    if (currentContext) {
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
  }

  return { open, isLoggedIn, loggedInAs, currentUrl, listConversations, fetchMessages, sendMessage, close };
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
    if (connectFailures >= MAX_RECONNECT_ATTEMPTS) {
      logger?.warn(`${scopeLabel}：连续重连失败已达上限，停止自动重连，请检查登录状态后手动重连`);
      return;
    }
    const delay = RECONNECT_DELAY_MS * 2 ** Math.max(0, connectFailures - 1);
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

  function startPolling() {
    clearPoll();
    pollTimer = setInterval(() => {
      pollOnce().catch(error => {
        lastError = error?.message || String(error);
        logger?.warn("Facebook 账号轮询失败", lastError);
      });
    }, pollIntervalMs);
    pollTimer.unref?.();
    pollOnce().catch(error => {
      lastError = error?.message || String(error);
      logger?.warn("Facebook 账号首次轮询失败", lastError);
    });
  }

  async function pollOnce() {
    if (!running || !browser || polling) return;
    polling = true;
    try {
      const conversations = await browser.listConversations();
      for (const conversation of conversations) {
        const messages = await browser.fetchMessages(conversation.id);
        const seen = new Map();
        for (const message of messages) {
          const direction = message.direction === "out" ? "out" : "in";
          const body = String(message.body || "").trim();
          if (!body) continue;
          const fingerprint = `${direction}|${body}`;
          const occurrence = seen.get(fingerprint) || 0;
          seen.set(fingerprint, occurrence + 1);
          try {
            await ingestMessage(conversation, {
              ...message,
              id: stableMessageId(conversation.id, direction, body, occurrence)
            });
          } catch (error) {
            logger?.warn("Facebook 账号处理消息失败", error?.message || String(error));
          }
        }
      }
    } finally {
      polling = false;
    }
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

    let translation = null;
    if (direction === "in" && translate?.configured?.()) {
      try {
        translation = await translate.translateInbound(body);
      } catch (error) {
        logger?.warn("Facebook 账号入站翻译失败", error.message);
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
        JSON.stringify({ via: "facebook", remoteConversationId: conversation.id }),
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
    const sent = await browser.sendMessage(remoteId, outboundText);
    const messageId = String(sent?.id || `fb-out-${Date.now()}`);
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
          via: "facebook",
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
    sendReply,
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
