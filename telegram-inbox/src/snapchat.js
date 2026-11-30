const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { withTransaction } = require("./db");
const { getConversationById } = require("./store");
const { autoAssignConversation } = require("./assignment");
const { messagePreview, nowIso, toConversationSummary, toPublicMessage } = require("./util");

const CHANNEL = "snapchat";
const SESSION_MARKER = "snapchat-session.json";
const DEFAULT_POLL_MS = 5000;
const RECONNECT_DELAY_MS = 15000;

// Snapchat Web 是 React 单页应用，DOM 结构会随版本变化。这里给出尽量宽松的
// 选择器，并允许用 SNAPCHAT_SELECTORS 覆盖。如果页面改版导致抓不到消息，
// 优先调整这个对象，而不是改下面的业务逻辑。
const DEFAULT_SELECTORS = {
  conversationList: '[data-testid="conversation-list"], [aria-label="Conversations"], [role="list"]',
  conversationItem: '[data-testid="conversation-item"], [data-conversation-id], [role="listitem"]',
  conversationTitle: '[data-testid="conversation-title"], [class*="title"]',
  messageItem: '[data-testid="message-item"], [data-message-id], [data-direction]',
  messageText: '[data-testid="message-text"], [class*="message"]',
  composer: '[contenteditable="true"][role="textbox"], textarea[placeholder], [data-testid="chat-input"]'
};

class SnapchatError extends Error {
  constructor(message, code = "SNAPCHAT_ERROR") {
    super(message);
    this.name = "SnapchatError";
    this.code = code;
  }
}

function loadPlaywright() {
  try {
    return require("playwright");
  } catch {
    throw new SnapchatError(
      "未安装 playwright，无法驱动 Snapchat 网页版；请执行 npm i playwright && npx playwright install chromium",
      "NOT_CONFIGURED"
    );
  }
}

function parseSelectors(raw) {
  if (!raw) return { ...DEFAULT_SELECTORS };
  try {
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") {
      return { ...DEFAULT_SELECTORS, ...parsed };
    }
  } catch {}
  return { ...DEFAULT_SELECTORS };
}

function markerPath(sessionPath) {
  return path.join(sessionPath, SESSION_MARKER);
}

function readSessionMarker(sessionPath) {
  if (!sessionPath) return null;
  try {
    return JSON.parse(fs.readFileSync(markerPath(sessionPath), "utf8"));
  } catch {
    return null;
  }
}

function writeSessionMarker(sessionPath, data) {
  if (!sessionPath) return;
  fs.mkdirSync(sessionPath, { recursive: true, mode: 0o700 });
  fs.writeFileSync(markerPath(sessionPath), JSON.stringify(data, null, 2), { mode: 0o600 });
}

function clearSessionMarker(sessionPath) {
  if (!sessionPath) return;
  try {
    fs.rmSync(markerPath(sessionPath), { force: true });
  } catch {}
}

function stableMessageId(direction, createdAt, body) {
  const hash = crypto
    .createHash("sha1")
    .update(`${direction}|${createdAt || ""}|${body || ""}`)
    .digest("hex")
    .slice(0, 20);
  return `snap-${hash}`;
}

function chatKeyFor(accountId, remoteId) {
  return accountId ? `snapchat:${accountId}:${remoteId}` : `snapchat:${remoteId}`;
}

function remoteIdFromChatKey(chatKey, accountId) {
  const raw = String(chatKey || "");
  const prefix = accountId ? `snapchat:${accountId}:` : "snapchat:";
  return raw.startsWith(prefix) ? raw.slice(prefix.length) : raw.replace(/^snapchat:/, "");
}

function createPlaywrightBrowser({ sessionPath, config, logger, account }) {
  const selectors = parseSelectors(config?.snapchatSelectors);
  const headless = config?.snapchatHeadless !== false;
  const executablePath = config?.snapchatBrowserExecutable || undefined;

  let context = null;
  let page = null;

  async function open() {
    const { chromium } = loadPlaywright();
    fs.mkdirSync(sessionPath, { recursive: true, mode: 0o700 });
    context = await chromium.launchPersistentContext(sessionPath, {
      headless,
      executablePath,
      viewport: { width: 1280, height: 900 },
      args: ["--no-sandbox", "--disable-dev-shm-usage"]
    });
    context.setDefaultTimeout(30000);
    page = context.pages()[0] || await context.newPage();
    await page.goto("https://web.snapchat.com/", { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(3000);
    return page;
  }

  async function isLoggedIn() {
    if (!page) return false;
    if (/\/login|\/accounts\/login/i.test(page.url())) return false;
    for (const selector of [selectors.composer, selectors.conversationItem]) {
      if (await page.$(selector)) return true;
    }
    return false;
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
    await page.waitForSelector(selectors.conversationItem, { timeout: 20000 });
    const items = await page.$$eval(
      selectors.conversationItem,
      (nodes, sels) => nodes.map((node, index) => {
        const titleNode = sels.conversationTitle ? node.querySelector(sels.conversationTitle) : null;
        const title = (
          node.getAttribute("data-title") ||
          titleNode?.textContent ||
          node.textContent ||
          ""
        ).trim().split("\n")[0];
        return {
          id: node.getAttribute("data-conversation-id") || node.getAttribute("data-id") || node.id || `idx-${index}`,
          title: title || "Snapchat 用户",
          username: node.getAttribute("data-username") || ""
        };
      }),
      selectors
    );
    const seen = new Set();
    return items.filter(item => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }

  async function openConversation(remoteId) {
    const escaped = String(remoteId).replace(/"/g, '\\"');
    const candidates = [
      `${selectors.conversationItem}[data-conversation-id="${escaped}"]`,
      `${selectors.conversationItem}[data-id="${escaped}"]`
    ];
    for (const selector of candidates) {
      const handle = await page.$(selector);
      if (handle) {
        await handle.click();
        await page.waitForTimeout(1200);
        return true;
      }
    }
    return false;
  }

  async function fetchMessages(remoteId) {
    if (!page) throw new SnapchatError("Snapchat 浏览器未启动", "NOT_CONFIGURED");
    const opened = await openConversation(remoteId);
    if (!opened) return [];
    await page.waitForSelector(selectors.messageItem, { timeout: 15000 });
    return page.$$eval(
      selectors.messageItem,
      (nodes, sels) => nodes.map((node, index) => {
        const textNode = sels.messageText ? node.querySelector(sels.messageText) : null;
        const body = (
          node.getAttribute("data-text") ||
          textNode?.textContent ||
          node.textContent ||
          ""
        ).trim();
        const direction = node.getAttribute("data-direction") ||
          (String(node.className || "").match(/\b(out|outgoing|sent)\b/i) ? "out" : "in");
        return {
          id: node.getAttribute("data-message-id") || node.getAttribute("data-id") || "",
          direction: direction === "out" ? "out" : "in",
          body,
          createdAt: node.getAttribute("data-timestamp") || "",
          index
        };
      }),
      selectors
    );
  }

  async function sendMessage(remoteId, text) {
    if (!page) throw new SnapchatError("Snapchat 浏览器未启动", "NOT_CONFIGURED");
    const opened = await openConversation(remoteId);
    if (!opened) throw new SnapchatError("找不到该 Snapchat 会话，可能已被删除", "INVALID_INPUT");
    const composer = await page.$(selectors.composer);
    if (!composer) throw new SnapchatError("找不到 Snapchat 输入框，页面结构可能已变化", "INVALID_INPUT");
    await composer.click();
    await composer.fill(text);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(800);
    return { id: `snap-out-${Date.now()}`, createdAt: nowIso() };
  }

  async function close() {
    const current = context;
    context = null;
    page = null;
    if (current) {
      try {
        await current.close();
      } catch {}
    }
  }

  return { open, isLoggedIn, loggedInAs, listConversations, fetchMessages, sendMessage, close };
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
  // 团队共享账号的会话进入共用收件箱，由管理员或自动分配决定归属
  const shared = Boolean(account?.shared);
  const sessionPath = account?.session_path || account?.sessionPath || config?.snapchatSessionPath;
  const scopeLabel = account?.label ? `Snapchat 个人号（${account.label}）` : "Snapchat 个人号";
  const pollIntervalMs = Number(config?.snapchatPollIntervalMs) > 0
    ? Number(config.snapchatPollIntervalMs)
    : DEFAULT_POLL_MS;

  let browser = null;
  let connecting = false;
  let running = false;
  let loginInProgress = false;
  let me = null;
  let lastError = null;
  let loggedOut = false;
  let stopping = false;
  let pollTimer = null;
  let reconnectTimer = null;
  let polling = false;

  function emit(event) {
    if (typeof broadcaster === "function") broadcaster(event);
    else if (broadcaster && typeof broadcaster.broadcast === "function") broadcaster.broadcast(event);
  }

  function configuredNow() {
    return enabled && !loggedOut && Boolean(readSessionMarker(sessionPath));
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
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect().catch(error => {
        lastError = error?.message || String(error);
        logger?.warn("Snapchat 个人号重连失败", lastError);
      });
    }, RECONNECT_DELAY_MS);
    reconnectTimer.unref?.();
  }

  async function connect() {
    if (!enabled) {
      throw new SnapchatError("Snapchat 个人号未启用，请设置 SNAPCHAT_ENABLED=true", "NOT_CONFIGURED");
    }
    if (browser || connecting) return status();
    connecting = true;
    stopping = false;
    clearReconnect();

    try {
      const factory = browserFactory || createPlaywrightBrowser;
      browser = await factory({ sessionPath, config, logger, account });
      await browser.open();
      const loggedIn = await browser.isLoggedIn();
      if (!loggedIn) {
        throw new SnapchatError("Snapchat 网页版未登录或登录已失效，请重新执行登录脚本", "NOT_CONFIGURED");
      }
      running = true;
      loginInProgress = false;
      lastError = null;
      loggedOut = false;
      me = (await browser.loggedInAs?.()) || me;
      writeSessionMarker(sessionPath, { loggedInAt: nowIso(), name: me?.name || "" });
      startPolling();
      logger?.info(`${scopeLabel}：已连接${me?.name ? " " + me.name : ""}`);
      return status();
    } catch (error) {
      lastError = error?.message || String(error);
      running = false;
      loginInProgress = false;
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
        logger?.warn("Snapchat 个人号轮询失败", lastError);
      });
    }, pollIntervalMs);
    pollTimer.unref?.();
    pollOnce().catch(error => {
      lastError = error?.message || String(error);
      logger?.warn("Snapchat 个人号首次轮询失败", lastError);
    });
  }

  async function pollOnce() {
    if (!running || !browser || polling) return;
    polling = true;
    try {
      const conversations = await browser.listConversations();
      for (const conversation of conversations) {
        const messages = await browser.fetchMessages(conversation.id);
        for (const message of messages) {
          try {
            await ingestMessage(conversation, message);
          } catch (error) {
            logger?.warn("Snapchat 个人号处理消息失败", error?.message || String(error));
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
    const messageId = String(message.id || stableMessageId(direction, createdAt, body));
    const chatKey = chatKeyFor(accountId, conversation.id);
    const title = String(conversation.title || conversation.username || "Snapchat 用户").slice(0, 200);
    const senderName = direction === "out" ? (me?.name || "我") : title;

    let translation = null;
    if (direction === "in" && translate?.configured?.()) {
      try {
        translation = await translate.translateInbound(body);
      } catch (error) {
        logger?.warn("Snapchat 个人号入站翻译失败", error.message);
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
           VALUES (?, ?, ?, 'private', ?, ?, 'open', ?, ?, ?, ?, ?, 0, ?, ?)`
        ).run(
          chatKey,
          CHANNEL,
          accountId,
          title,
          conversation.username || null,
          shared ? null : ownerId,
          shared || !ownerId ? null : now,
          createdAt,
          messagePreview(body),
          direction,
          now,
          now
        );
        row = db.prepare("SELECT * FROM conversations WHERE telegram_chat_id = ?").get(chatKey);
        if (shared || !accountId) autoAssignConversation(db, row.id, config);
        created = true;
      } else {
        db.prepare(
          "UPDATE conversations SET channel = ?, title = ?, updated_at = ? WHERE id = ?"
        ).run(CHANNEL, title, nowIso(), row.id);
      }

      // 自己发出去的消息也会出现在 DOM 里，但拿不到和发送时一致的远端 ID。
      // 用「方向 + 内容 + 时间窗」去重，避免同一条回复入库两次。
      if (direction === "out") {
        const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
        const existing = db.prepare(
          `SELECT id FROM messages
           WHERE conversation_id = ? AND direction = 'out' AND body = ? AND created_at >= ?`
        ).get(row.id, body, since);
        if (existing) {
          return { conversationId: row.id, created: false, changed: false };
        }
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
    if (result.created) {
      emit({ type: "conversation.created", conversation: payload.conversation });
    }
    emit(payload);
    if (direction === "in") {
      try {
        await hooks?.onInbound?.({
          conversation: payload.conversation,
          message: payload.message
        });
      } catch (error) {
        logger?.warn("Snapchat 个人号入站后置处理失败", error.message);
      }
    }
    return { ...result, conversation: payload.conversation, message: payload.message };
  }

  async function start() {
    if (!enabled) return;
    if (!configuredNow()) {
      logger?.info("Snapchat 个人号：未登录，等待管理员执行登录脚本");
      return;
    }
    await connect();
  }

  async function beginLogin() {
    if (!enabled) {
      throw new SnapchatError("Snapchat 个人号未启用，请设置 SNAPCHAT_ENABLED=true", "NOT_CONFIGURED");
    }
    throw new SnapchatError(
      `Snapchat 网页版不支持二维码登录。请在服务器上执行 npm run snapchat:login -- --account ${accountId || "<账号ID>"} 完成登录（需要图形界面或 xvfb），完成后点「重连」。`,
      "NOT_CONFIGURED"
    );
  }

  async function logout() {
    stopping = true;
    clearPoll();
    clearReconnect();
    const current = browser;
    browser = null;
    running = false;
    loginInProgress = false;
    me = null;
    lastError = null;
    loggedOut = false;
    if (current?.close) {
      try { await current.close(); } catch {}
    }
    clearSessionMarker(sessionPath);
    try {
      fs.rmSync(sessionPath, { recursive: true, force: true });
    } catch {}
    return status();
  }

  async function stop() {
    stopping = true;
    clearPoll();
    clearReconnect();
    const current = browser;
    browser = null;
    running = false;
    loginInProgress = false;
    if (current?.close) {
      try { await current.close(); } catch {}
    }
  }

  async function sendReply(conversation, text, user, options = {}) {
    if (!running || !browser) {
      throw new SnapchatError(
        "Snapchat 个人号未连接，请管理员先完成登录并点「重连」",
        "NOT_CONFIGURED"
      );
    }

    const remoteId = remoteIdFromChatKey(conversation.telegram_chat_id, accountId);
    if (!remoteId) {
      throw new SnapchatError("该会话缺少 Snapchat 会话标识", "INVALID_INPUT");
    }

    const prepared = translate?.prepareOutbound
      ? await translate.prepareOutbound(text, options.targetLanguage, conversation)
      : { text, language: null, meta: {} };
    const outboundText = prepared.text;
    const sent = await browser.sendMessage(remoteId, outboundText);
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
    throw new SnapchatError("Snapchat 个人号暂不支持撤回消息", "NOT_SUPPORTED");
  }

  function status() {
    return {
      enabled,
      accountId,
      ownerId,
      configured: running || configuredNow(),
      running,
      loginInProgress,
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
    beginLogin,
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
  SnapchatError,
  chatKeyFor,
  clearSessionMarker,
  createPlaywrightBrowser,
  createSnapchatService,
  parseSelectors,
  readSessionMarker,
  remoteIdFromChatKey,
  stableMessageId,
  writeSessionMarker
};
