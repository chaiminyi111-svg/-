const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");
const { createWhatsAppWebService, readCreds } = require("./whatsapp-web");
const { createTelegramUserService, sessionExists } = require("./telegram-user");
const { createTelegramService, TelegramClient } = require("./telegram");
const { createFacebookService } = require("./facebook");
const { nowIso } = require("./util");
const { isRegionTz } = require("./regions");
const proxySupport = require("./proxy");

const CHANNELS = new Set(["whatsapp_web", "telegram_user", "telegram_bot", "facebook"]);

// 这些错误重连也没用，只能人工重新扫码 / 输两步验证密码
const NEEDS_HUMAN = /AUTH_KEY_UNREGISTERED|SESSION_REVOKED|2FA is enabled|PHONE_NUMBER_/i;

class AccountError extends Error {
  constructor(message, code = "ACCOUNT_ERROR") {
    super(message);
    this.name = "AccountError";
    this.code = code;
  }
}

function channelLabel(channel) {
  return channel === "whatsapp_web" ? "WhatsApp"
    : channel === "telegram_user" ? "Telegram"
      : channel === "telegram_bot" ? "Telegram Bot"
        : channel === "facebook" ? "Facebook"
          : channel;
}

function readCredentials(row) {
  try {
    return JSON.parse(row?.credentials_json || "{}") || {};
  } catch {
    return {};
  }
}

function createAccountsService({ db, config, logger, broadcaster, translate, hooks = {}, whatsappFactory, telegramFactory, botFactory, botValidator, facebookFactory }) {
  const services = new Map();
  const accountsDir = config.accountsDir || path.join(config.dataDir || config.root, "accounts");

  function enabled() {
    return config.personalAccountsEnabled !== false;
  }

  // 组长级权限：本组管理员、客服、统计员都可以给本组上号；
  // 超级管理员能替任意小组上号（自己在「上号」里选归属分组）
  const LEADER_ROLES = new Set(["admin", "agent", "viewer", "super_admin"]);

  function isLeader(user) {
    return Boolean(user) && LEADER_ROLES.has(user.role);
  }

  function channelAvailable(channel) {
    if (channel === "whatsapp_web") return Boolean(config.whatsappWebEnabled);
    if (channel === "telegram_user") {
      return Boolean(config.telegramUserEnabled && Number(config.telegramUserApiId) > 0 && config.telegramUserApiHash);
    }
    if (channel === "telegram_bot") return true;
    if (channel === "facebook") return Boolean(config.facebookEnabled);
    return false;
  }

  function channelHint(channel) {
    if (channelAvailable(channel)) return "";
    if (channel === "whatsapp_web") {
      return "服务器未启用 WHATSAPP_WEB_ENABLED，暂时无法绑定 WhatsApp 个人号";
    }
    if (channel === "telegram_user") {
      return "服务器未配置 TELEGRAM_USER_ENABLED / TELEGRAM_USER_API_ID / TELEGRAM_USER_API_HASH，暂时无法绑定 Telegram 个人号";
    }
    if (channel === "facebook") {
      return "服务器未启用 FACEBOOK_ENABLED，暂时无法绑定 Facebook 账号";
    }
    return "不支持的渠道";
  }

  function rowById(id) {
    return db.prepare(
      `SELECT a.*, u.display_name AS owner_display_name, u.username AS owner_username,
              g.name AS group_name
       FROM channel_accounts a
       LEFT JOIN users u ON u.id = a.owner_id
       LEFT JOIN groups g ON g.id = a.group_id
       WHERE a.id = ?`
    ).get(id);
  }

  function isSuperAdmin(user) {
    return user?.role === "super_admin";
  }

  function ownGroupId(user) {
    return Number(user?.groupId) || null;
  }

  const ACCOUNT_SELECT = `SELECT a.*, u.display_name AS owner_display_name, u.username AS owner_username,
              g.name AS group_name
       FROM channel_accounts a
       LEFT JOIN users u ON u.id = a.owner_id
       LEFT JOIN groups g ON g.id = a.group_id`;

  function rowsForUser(user) {
    if (!isLeader(user) && !isSuperAdmin(user)) return [];
    const select = ACCOUNT_SELECT;
    if (isSuperAdmin(user)) {
      return db.prepare(`${select} ORDER BY a.channel, a.id`).all();
    }
    return db.prepare(
      `${select} WHERE a.owner_id = ? OR (a.group_id IS NOT NULL AND a.group_id = ?) ORDER BY a.channel, a.id`
    ).all(user.id, ownGroupId(user));
  }

  function canManage(user, row) {
    if (!row || (!isLeader(user) && !isSuperAdmin(user))) return false;
    if (isSuperAdmin(user)) return true;
    const groupId = ownGroupId(user);
    return Number(row.owner_id) === Number(user.id) ||
      Boolean(groupId) && Number(row.group_id) === groupId;
  }

  function assertCanManage(user, row) {
    if (!row) throw new AccountError("账号不存在", "NOT_FOUND");
    if (canManage(user, row)) return row;
    throw new AccountError(
      isLeader(user) ? "这个号不在你的分组" : "需要组长权限才能管理渠道账号",
      "FORBIDDEN"
    );
  }

  function assertLeader(user) {
    if (!isLeader(user)) {
      throw new AccountError("需要组长权限才能管理渠道账号", "FORBIDDEN");
    }
  }

  function fallbackStatus(row) {
    const channelOk = channelAvailable(row.channel);
    const botConfigured = row.channel === "telegram_bot" && Boolean(readCredentials(row).token);
    const needsSession = row.channel === "facebook";
    const hasSession = needsSession && row.session_path &&
      fs.existsSync(path.join(row.session_path, "storage-state.json"));
    return {
      enabled: channelOk,
      accountId: row.id,
      ownerId: row.owner_id,
      configured: row.channel === "telegram_bot" ? botConfigured : false,
      running: false,
      loginInProgress: false,
      loginRequired: needsSession && !hasSession,
      qr: null,
      me: null,
      error: channelOk ? null : channelHint(row.channel),
      passwordRequired: false,
      passwordHint: ""
    };
  }

  function serviceFor(row) {
    if (!row) return null;
    const existing = services.get(row.id);
    if (existing) return existing;

    const common = {
      db,
      config,
      logger,
      broadcaster,
      translate,
      hooks,
      account: row
    };
    let service;
    if (row.channel === "whatsapp_web") {
      service = whatsappFactory ? whatsappFactory(common) : createWhatsAppWebService(common);
    } else if (row.channel === "telegram_bot") {
      service = botFactory
        ? botFactory({ ...common, token: readCredentials(row).token })
        : createTelegramService({
          ...common,
          token: readCredentials(row).token,
          accountId: row.id
        });
    } else if (row.channel === "facebook") {
      service = facebookFactory ? facebookFactory(common) : createFacebookService(common);
    } else {
      service = telegramFactory ? telegramFactory(common) : createTelegramUserService(common);
    }
    services.set(row.id, service);
    return service;
  }

  function rememberIdentity(row, status) {
    if (!row || !status?.me) return;
    const externalId = String(status.me.id || status.me.username || "");
    const displayName = String(
      status.me.name ||
      [status.me.firstName, status.me.lastName].filter(Boolean).join(" ") ||
      status.me.username ||
      ""
    );
    if (!externalId && !displayName) return;
    if (externalId === (row.external_id || "") && displayName === (row.display_name || "")) return;
    const nextLabel = row.channel === "telegram_bot" &&
      (!row.label || row.label === "Telegram Bot") && status.me.username
      ? `@${status.me.username}`
      : row.label;
    db.prepare(
      `UPDATE channel_accounts
       SET label = ?, external_id = ?, display_name = ?, updated_at = ?
       WHERE id = ?`
    ).run(nextLabel, externalId || null, displayName || null, nowIso(), row.id);
  }

  function proxyInfo(row) {
    const raw = String(row?.proxy_url || "").trim();
    if (!raw) return { configured: false, masked: "", ip: "", country: "", checkedAt: "" };
    let masked = "";
    try {
      masked = proxySupport.maskProxyUrl(raw);
    } catch {
      masked = "（格式异常，请重新填写）";
    }
    return {
      configured: true,
      masked,
      ip: row.egress_ip || "",
      country: row.egress_country || "",
      checkedAt: row.egress_checked_at || ""
    };
  }

  function serialize(row, withStatus = true) {
    const service = services.get(row.id);
    const status = withStatus
      ? (service ? service.status() : fallbackStatus(row))
      : null;
    if (status) rememberIdentity(row, status);
    return {
      id: row.id,
      channel: row.channel,
      channelLabel: channelLabel(row.channel),
      ownerId: row.owner_id,
      ownerName: row.owner_display_name || row.owner_username || "",
      groupId: row.group_id || null,
      groupName: row.group_name || "",
      label: row.label,
      defaultRegion: row.default_region || "",
      externalId: row.external_id || "",
      displayName: row.display_name || "",
      available: channelAvailable(row.channel),
      proxy: proxyInfo(row),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      status
    };
  }

  function list(user) {
    return rowsForUser(user).map(row => serialize(row));
  }

  // 统计员（推广）只读：只能看自己分组挂的号，用来对外推广和对账。
  function listForGroup(user) {
    const groupId = ownGroupId(user);
    if (!groupId) return [];
    return db
      .prepare(`${ACCOUNT_SELECT} WHERE a.group_id = ? ORDER BY a.channel, a.id`)
      .all(groupId)
      .map(row => serialize(row));
  }

  function get(user, id) {
    const row = rowById(id);
    if (!canManage(user, row)) return null;
    return serialize(row);
  }

  // FB 抓不到昵称时，组长可以自己把号改成一个认得出来的名字
  function rename(user, id, label) {
    const row = rowById(id);
    if (!row) throw new AccountError("渠道账号不存在", "NOT_FOUND");
    assertCanManage(user, row);
    const next = String(label || "").trim().slice(0, 60);
    if (!next) throw new AccountError("名字不能为空", "INVALID_INPUT");
    db.prepare("UPDATE channel_accounts SET label = ?, updated_at = ? WHERE id = ?").run(next, nowIso(), id);
    return serialize(rowById(id));
  }

  // 这条线接哪个国家：客户没手机号、语言又分不清国家时，按它算时区和国家
  function setRegion(user, id, regionTz) {
    const row = rowById(id);
    if (!row) throw new AccountError("渠道账号不存在", "NOT_FOUND");
    assertCanManage(user, row);
    const next = String(regionTz || "").trim();
    if (next && !isRegionTz(next)) throw new AccountError("地区不正确", "INVALID_INPUT");
    db.prepare("UPDATE channel_accounts SET default_region = ?, updated_at = ? WHERE id = ?")
      .run(next || null, nowIso(), id);
    return serialize(rowById(id));
  }

  function setGroup(user, id, groupId) {
    const row = rowById(id);
    if (!row) throw new AccountError("渠道账号不存在", "NOT_FOUND");
    if (!canManage(user, row)) {
      throw new AccountError(
        isLeader(user) ? "这个号不在你的分组，需要超级管理员调整" : "需要组长权限才能管理渠道账号",
        "FORBIDDEN"
      );
    }
    const nextGroupId = groupId ? Number(groupId) : null;
    if (!isSuperAdmin(user)) {
      const own = ownGroupId(user);
      if (!own) throw new AccountError("你还没有被加入分组，请让超级管理员先把你加入分组", "FORBIDDEN");
      if (!nextGroupId) throw new AccountError("解绑接单号需要超级管理员操作", "FORBIDDEN");
      if (nextGroupId !== own) throw new AccountError("管理员只能把号挂到自己的分组", "FORBIDDEN");
      if (row.group_id && Number(row.group_id) !== own) {
        throw new AccountError("这个号已经在其他分组，需要超级管理员调整", "FORBIDDEN");
      }
    }
    if (nextGroupId && !db.prepare("SELECT id FROM groups WHERE id = ?").get(nextGroupId)) {
      throw new AccountError("分组不存在", "NOT_FOUND");
    }
    const now = nowIso();
    db.prepare("UPDATE channel_accounts SET group_id = ?, updated_at = ? WHERE id = ?")
      .run(nextGroupId, now, id);
    db.prepare("UPDATE conversations SET group_id = ?, updated_at = ? WHERE account_id = ?")
      .run(nextGroupId, now, id);
    return serialize(rowById(id));
  }

  async function validateBotToken(token) {
    if (botValidator) return botValidator(token);
    const probe = new TelegramClient({
      token,
      apiBase: config.telegramApiBase,
      logger
    });
    const info = await probe.getMe({ timeoutMs: 10000 });
    if (!info?.id) throw new AccountError("Telegram 未返回有效的机器人信息", "BAD_RESPONSE");
    return {
      id: String(info.id),
      username: info.username || "",
      name: info.first_name || info.username || ""
    };
  }

  async function createAccount(user, channel, label, options = {}, groupId = null) {
    if (!enabled()) {
      throw new AccountError("渠道账号池未启用", "NOT_CONFIGURED");
    }
    if (!isLeader(user)) {
      throw new AccountError("需要组长权限才能上号", "FORBIDDEN");
    }
    if (!CHANNELS.has(channel)) {
      throw new AccountError("不支持的渠道", "INVALID_INPUT");
    }
    if (!channelAvailable(channel)) {
      throw new AccountError(channelHint(channel), "NOT_CONFIGURED");
    }
    if (isSuperAdmin(user)) {
      // 超管替小组上号：自己没分组，得明确指定挂到哪个组，也可以先不挂组
      const target = groupId ? Number(groupId) : null;
      if (target && !db.prepare("SELECT id FROM groups WHERE id = ?").get(target)) {
        throw new AccountError("分组不存在", "NOT_FOUND");
      }
      groupId = target;
    } else {
      const own = ownGroupId(user);
      if (!own) throw new AccountError("你还没有被加入分组，请让超级管理员先把你加入分组", "FORBIDDEN");
      if (groupId && Number(groupId) !== own) {
        throw new AccountError("只能把号挂到自己的分组", "FORBIDDEN");
      }
      groupId = own;
    }

    let credentials = null;
    let finalLabel = String(label || "").trim();
    if (channel === "telegram_bot") {
      const token = String(options.token || "").trim();
      if (!token) throw new AccountError("请输入 Telegram Bot Token", "INVALID_INPUT");
      if (token.length > 200) throw new AccountError("Telegram Bot Token 过长", "INVALID_INPUT");
      const duplicate = db.prepare(
        "SELECT * FROM channel_accounts WHERE channel = 'telegram_bot'"
      ).all().find(row => readCredentials(row).token === token);
      if (duplicate) throw new AccountError("这个 Telegram Bot 已经添加过了", "CONFLICT");
      let info;
      try {
        info = await validateBotToken(token);
      } catch (error) {
        throw new AccountError(error.message || "Telegram Bot Token 验证失败", "INVALID_INPUT");
      }
      credentials = JSON.stringify({ token });
      if (!finalLabel) finalLabel = info.username ? `@${info.username}` : "Telegram Bot";
    }

    const sessionPath = path.join(
      accountsDir,
      channel,
      `${user.id}-${randomUUID()}`
    );
    fs.mkdirSync(path.dirname(sessionPath), { recursive: true, mode: 0o700 });
    const now = nowIso();
    const result = db.prepare(
      `INSERT INTO channel_accounts
         (channel, owner_id, label, session_path, credentials_json, group_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      channel,
      user.id,
      String(finalLabel || `${channelLabel(channel)} 账号`).slice(0, 60),
      sessionPath,
      credentials,
      groupId ? Number(groupId) : null,
      now,
      now
    );
    return rowById(Number(result.lastInsertRowid));
  }

  async function startAll() {
    if (!enabled()) return;
    const rows = db.prepare("SELECT * FROM channel_accounts").all();
    for (const row of rows) {
      if (!channelAvailable(row.channel)) continue;
      const service = serviceFor(row);
      try {
        await service.start();
        const status = service.status?.();
        if (status) rememberIdentity(row, status);
      } catch (error) {
        logger?.warn(`渠道账号 ${row.id} 启动失败`, error?.message || String(error));
      }
    }
  }

  // 看门狗用：把「该连但没连上」的个人号重新拉起来。
  // 凭据作废、2FA 这类只能人工处理，单独上报，别做无意义的重连。
  async function reviveStalled() {
    if (!enabled()) return { revived: [], stuck: [] };
    const revived = [];
    const stuck = [];
    for (const row of db.prepare("SELECT * FROM channel_accounts").all()) {
      if (row.channel !== "telegram_user" && row.channel !== "whatsapp_web") continue;
      if (!channelAvailable(row.channel)) continue;
      const service = services.get(row.id);
      if (!service) continue;
      const status = service.status?.() || {};
      if (!status.configured || status.running || status.loginInProgress) continue;
      const item = {
        id: row.id,
        channel: row.channel,
        label: row.label || `${channelLabel(row.channel)} 账号 #${row.id}`,
        error: String(status.error || "")
      };
      if (NEEDS_HUMAN.test(item.error)) {
        stuck.push(item);
        continue;
      }
      try {
        await service.start();
        revived.push(item);
      } catch (error) {
        const message = error?.message || String(error);
        logger?.warn(`渠道账号 ${row.id} 自动重连失败`, message);
        stuck.push({ ...item, error: message });
      }
    }
    return { revived, stuck };
  }

  async function beginLogin(user, id) {
    assertLeader(user);
    const row = rowById(id);
    assertCanManage(user, row);
    if (!channelAvailable(row.channel)) throw new AccountError(channelHint(row.channel), "NOT_CONFIGURED");
    const service = serviceFor(row);
    const status = await service.beginLogin();
    rememberIdentity(row, status);
    return serialize(rowById(id));
  }

  async function requestPairingCode(user, id) {
    assertLeader(user);
    const row = rowById(id);
    assertCanManage(user, row);
    if (row.channel !== "whatsapp_web") {
      throw new AccountError("只有 WhatsApp 个人号能用手机号配对", "UNSUPPORTED");
    }
    if (!channelAvailable(row.channel)) throw new AccountError(channelHint(row.channel), "NOT_CONFIGURED");
    const phone = String(row.external_id || row.label || "").replace(/\D/g, "");
    if (phone.length < 8) {
      throw new AccountError("这个号没有手机号，先改名成 +国家码 手机号 再配对", "BAD_PHONE");
    }
    const service = serviceFor(row);
    if (!service?.requestPairingCode) throw new AccountError("当前账号不支持配对码", "UNSUPPORTED");
    const result = await service.requestPairingCode(phone);
    return { ...result, account: serialize(rowById(id)) };
  }

  async function submitPassword(user, id, password) {
    assertLeader(user);
    const row = rowById(id);
    assertCanManage(user, row);
    const service = services.get(row.id);
    if (!service?.submitPassword) throw new AccountError("当前账号不需要两步验证密码", "INVALID_INPUT");
    await service.submitPassword(password);
    return serialize(rowById(id));
  }

  async function logout(user, id) {
    assertLeader(user);
    const row = rowById(id);
    assertCanManage(user, row);
    const service = services.get(row.id);
    if (service) await service.logout();
    else {
      try { fs.rmSync(row.session_path, { recursive: true, force: true }); } catch {}
    }
    if (row.channel !== "telegram_bot") {
      db.prepare("UPDATE channel_accounts SET external_id = NULL, display_name = NULL, updated_at = ? WHERE id = ?")
        .run(nowIso(), row.id);
    }
    return serialize(rowById(id));
  }

  // withConversations：连这个号下面的会话一起删（含聊天记录），删除后统计里的历史也不再有这些会话
  async function remove(user, id, options = {}) {
    assertLeader(user);
    const row = rowById(id);
    assertCanManage(user, row);
    const conversationIds = db.prepare("SELECT id FROM conversations WHERE account_id = ?").all(id).map(item => Number(item.id));
    if (conversationIds.length && !options.withConversations) {
      throw new AccountError(
        `该账号下面还有 ${conversationIds.length} 个会话，不能直接删除；可以选「连会话一起删除」`,
        "CONFLICT"
      );
    }
    const service = services.get(row.id);
    if (service) {
      try { await service.logout(); } catch {}
      services.delete(row.id);
    }
    if (conversationIds.length) {
      db.prepare("DELETE FROM conversations WHERE account_id = ?").run(id);
    }
    try { fs.rmSync(row.session_path, { recursive: true, force: true }); } catch {}
    db.prepare("DELETE FROM channel_accounts WHERE id = ?").run(id);
    return { ok: true, removedConversations: conversationIds.length };
  }

  async function sendReply(conversation, text, user, options = {}) {
    const row = conversation?.account_id ? rowById(conversation.account_id) : null;
    if (!row) throw new AccountError("渠道账号不存在", "NOT_CONFIGURED");
    const service = serviceFor(row);
    if (!service.running) throw new AccountError(`${channelLabel(row.channel)} 未连接`, "NOT_CONFIGURED");
    return service.sendReply(conversation, text, user, options);
  }

  // 发不出去时先存下来，等账号恢复再补发（目前只有 Facebook 需要）
  async function queueOutbound(conversation, text, user, options = {}, reason = "") {
    const row = conversation?.account_id ? rowById(conversation.account_id) : null;
    if (!row) throw new AccountError("渠道账号不存在", "NOT_CONFIGURED");
    const service = serviceFor(row);
    if (typeof service.queueOutbound !== "function") {
      throw new AccountError(`${channelLabel(row.channel)} 不支持待发队列`, "NOT_SUPPORTED");
    }
    return service.queueOutbound(conversation, text, user, options, reason);
  }

  async function retryOutbound(conversation, messageId) {
    const row = conversation?.account_id ? rowById(conversation.account_id) : null;
    if (!row) throw new AccountError("渠道账号不存在", "NOT_CONFIGURED");
    const service = serviceFor(row);
    if (typeof service.retryOutbound !== "function") {
      throw new AccountError(`${channelLabel(row.channel)} 不支持重发`, "NOT_SUPPORTED");
    }
    return service.retryOutbound(messageId);
  }

  // 用户点开会话时提前把它在浏览器里加载好，真正发送时就不用等整页加载
  function warm(conversation) {
    const row = conversation?.account_id ? rowById(conversation.account_id) : null;
    if (!row) return;
    try {
      const service = serviceFor(row);
      service.warm?.(conversation);
    } catch {}
  }

  async function sendMedia(conversation, file, user, options = {}) {
    const row = conversation?.account_id ? rowById(conversation.account_id) : null;
    if (!row) throw new AccountError("渠道账号不存在", "NOT_CONFIGURED");
    const service = serviceFor(row);
    if (!service.running) throw new AccountError(`${channelLabel(row.channel)} 未连接`, "NOT_CONFIGURED");
    if (typeof service.sendMedia !== "function") {
      throw new AccountError("当前渠道账号不支持发送附件", "NOT_SUPPORTED");
    }
    return service.sendMedia(conversation, file, user, options);
  }

  async function deleteMessage(conversation, message) {
    const row = conversation?.account_id ? rowById(conversation.account_id) : null;
    if (!row) throw new AccountError("渠道账号不存在", "NOT_CONFIGURED");
    const service = serviceFor(row);
    if (typeof service.deleteMessage !== "function") {
      throw new AccountError("当前渠道账号不支持撤回消息", "NOT_SUPPORTED");
    }
    return service.deleteMessage(conversation, message);
  }

  async function importSession(user, id, state) {
    assertLeader(user);
    const row = rowById(id);
    assertCanManage(user, row);
    if (row.channel !== "facebook") {
      throw new AccountError("只有 Facebook 账号需要上传登录状态", "INVALID_INPUT");
    }
    if (!channelAvailable(row.channel)) throw new AccountError(channelHint(row.channel), "NOT_CONFIGURED");
    const service = serviceFor(row);
    if (typeof service.importSession !== "function") {
      throw new AccountError("当前渠道不支持上传登录状态", "NOT_SUPPORTED");
    }
    await service.importSession(state);
    return serialize(rowById(id));
  }

  async function reconnect(user, id) {
    assertLeader(user);
    const row = rowById(id);
    assertCanManage(user, row);
    if (!channelAvailable(row.channel)) throw new AccountError(channelHint(row.channel), "NOT_CONFIGURED");
    const service = serviceFor(row);
    await service.stop();
    await service.start();
    return serialize(rowById(id));
  }

  // 给号绑代理：香港登的号走香港 IP，别让所有号共用服务器那个机房 IP
  async function setProxy(user, id, proxyUrl) {
    assertLeader(user);
    const row = rowById(id);
    assertCanManage(user, row);
    if (row.channel === "telegram_bot") {
      throw new AccountError("Bot 号不用挂代理（Bot 由 Telegram 官方通道收发，不存在登录环境问题）", "NOT_SUPPORTED");
    }
    const raw = String(proxyUrl ?? "").trim();
    let parsed = null;
    if (raw) {
      try {
        parsed = proxySupport.parseProxyUrl(raw);
      } catch (error) {
        throw new AccountError(error.message, "INVALID_INPUT");
      }
      if (!parsed) throw new AccountError("代理地址不能为空", "INVALID_INPUT");
    }
    const host = parsed?.host.includes(":") ? `[${parsed.host}]` : parsed?.host;
    const auth = parsed?.auth
      ? `${encodeURIComponent(parsed.username)}:${encodeURIComponent(parsed.password)}@`
      : "";
    const next = parsed ? `${parsed.protocol}://${auth}${host}:${parsed.port}` : null;
    if ((row.proxy_url || null) === next) return serialize(rowById(id));
    db.prepare(
      "UPDATE channel_accounts SET proxy_url = ?, egress_ip = NULL, egress_country = NULL, egress_checked_at = NULL, updated_at = ? WHERE id = ?"
    ).run(next, nowIso(), id);
    // 正在跑的号得断开重连才走新出口，不然用户会以为代理没生效
    const service = services.get(id);
    if (service && channelAvailable(row.channel)) {
      service.stop()
        .then(() => service.start())
        .catch(error => logger?.warn?.(`渠道账号 ${id} 切换代理后重连失败`, error?.message || String(error)));
    }
    return serialize(rowById(id));
  }

  // 测代理并记下出口 IP：后台「测出口」和看门狗漂移告警都用它
  async function testProxy(user, id, proxyUrl) {
    assertLeader(user);
    const row = rowById(id);
    assertCanManage(user, row);
    const raw = String(proxyUrl ?? "").trim() || String(row.proxy_url || "").trim();
    if (!raw) throw new AccountError("这个号还没有配置代理", "INVALID_INPUT");
    let parsed;
    try {
      parsed = proxySupport.parseProxyUrl(raw);
    } catch (error) {
      throw new AccountError(error.message, "INVALID_INPUT");
    }
    const result = await proxySupport.testProxy(parsed);
    if (result.ok) {
      db.prepare(
        "UPDATE channel_accounts SET egress_ip = ?, egress_country = ?, egress_checked_at = ?, updated_at = ? WHERE id = ?"
      ).run(result.ip, result.country || null, nowIso(), nowIso(), id);
    }
    return { ...result, proxy: proxyInfo(rowById(id)) };
  }

  // 看门狗用：绑了代理的号定期查一次真实出口 IP。
  // 代理被限流/换出口时 IP 会悄悄漂移，而同一个号 IP 跳变是最常见的封号触发点。
  async function checkProxyEgress() {
    const rows = db.prepare(
      "SELECT * FROM channel_accounts WHERE proxy_url IS NOT NULL AND proxy_url <> ''"
    ).all();
    const changed = [];
    for (const row of rows) {
      let parsed;
      try {
        parsed = proxySupport.parseProxyUrl(row.proxy_url);
      } catch {
        continue;
      }
      if (!parsed) continue;
      const result = await proxySupport.testProxy(parsed, { timeoutMs: 8000 });
      if (!result.ok) continue;
      const previous = String(row.egress_ip || "");
      db.prepare(
        "UPDATE channel_accounts SET egress_ip = ?, egress_country = ?, egress_checked_at = ? WHERE id = ?"
      ).run(result.ip, result.country || null, nowIso(), row.id);
      if (previous && previous !== result.ip) {
        changed.push({
          id: row.id,
          label: row.label || `${channelLabel(row.channel)} #${row.id}`,
          channel: row.channel,
          from: previous,
          to: result.ip,
          country: result.country || ""
        });
      }
    }
    return changed;
  }

  async function getMedia(conversation, message) {
    const row = conversation?.account_id ? rowById(conversation.account_id) : null;
    if (!row) throw new AccountError("渠道账号不存在", "NOT_CONFIGURED");
    const service = serviceFor(row);
    if (typeof service.getMedia !== "function") {
      throw new AccountError("当前渠道账号不支持媒体下载", "NOT_SUPPORTED");
    }
    return service.getMedia(message);
  }

  async function stopAll() {
    const list = [...services.values()];
    services.clear();
    await Promise.allSettled(list.map(service => service.stop()));
  }

  return {
    get enabled() {
      return enabled();
    },
    channelAvailable,
    channelHint,
    list,
    listForGroup,
    setGroup,
    setRegion,
    rename,
    setProxy,
    testProxy,
    checkProxyEgress,
    get,
    createAccount,
    ensureAccount: createAccount,
    startAll,
    reviveStalled,
    beginLogin,
    requestPairingCode,
    submitPassword,
    logout,
    remove,
    importSession,
    reconnect,
    sendReply,
    queueOutbound,
    retryOutbound,
    warm,
    sendMedia,
    deleteMessage,
    getMedia,
    stopAll
  };
}

module.exports = {
  AccountError,
  CHANNELS,
  channelLabel,
  createAccountsService
};
