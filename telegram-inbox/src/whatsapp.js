const crypto = require("node:crypto");
const { withTransaction, getSetting, setSetting } = require("./db");
const { applyPendingOutbound, getConversationById, isChatDeleted, markInboundActivity } = require("./store");
const { autoAssignConversation, onlineAgentIds } = require("./assignment");
const { recordConversationLanguage } = require("./language");
const { messagePreview, nowIso, toConversationSummary, toPublicMessage } = require("./util");

class WhatsAppError extends Error {
  constructor(message, code = "WHATSAPP_ERROR") {
    super(message);
    this.name = "WhatsAppError";
    this.code = code;
  }
}

class WhatsAppClient {
  constructor({ token, phoneNumberId, apiBase }) {
    this.token = token;
    this.phoneNumberId = phoneNumberId;
    this.apiBase = apiBase;
  }

  get configured() {
    return Boolean(this.token && this.phoneNumberId);
  }

  async getPhoneInfo() {
    if (!this.configured) {
      throw new WhatsAppError("未配置 WhatsApp Cloud API 凭据", "NOT_CONFIGURED");
    }

    let response;
    try {
      response = await fetch(
        `${this.apiBase}/${encodeURIComponent(this.phoneNumberId)}?fields=id,display_phone_number,verified_name`,
        {
          headers: { authorization: `Bearer ${this.token}` },
          signal: AbortSignal.timeout(15000)
        }
      );
    } catch (error) {
      if (error.name === "AbortError") throw error;
      throw new WhatsAppError("无法连接 WhatsApp Cloud API，请检查服务器网络", "NETWORK_ERROR");
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new WhatsAppError(`WhatsApp API 返回异常（HTTP ${response.status}）`, "BAD_RESPONSE");
    }
    if (!response.ok) {
      const detail = data?.error?.message || `HTTP ${response.status}`;
      throw new WhatsAppError(`WhatsApp API 错误：${String(detail).slice(0, 300)}`, "API_ERROR");
    }
    return {
      id: String(data.id || this.phoneNumberId),
      displayPhoneNumber: data.display_phone_number ? String(data.display_phone_number) : "",
      verifiedName: data.verified_name ? String(data.verified_name) : ""
    };
  }

  async sendText(to, text) {
    if (!this.configured) {
      throw new WhatsAppError("未配置 WhatsApp Cloud API 凭据", "NOT_CONFIGURED");
    }

    let response;
    try {
      response = await fetch(`${this.apiBase}/${this.phoneNumberId}/messages`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.token}`,
          "content-type": "application/json"
        },
        body: JSON.stringify({
          messaging_product: "whatsapp",
          recipient_type: "individual",
          to,
          type: "text",
          text: { preview_url: false, body: text }
        }),
        signal: AbortSignal.timeout(30000)
      });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      throw new WhatsAppError("无法连接 WhatsApp Cloud API，请检查服务器网络", "NETWORK_ERROR");
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new WhatsAppError(`WhatsApp API 返回异常（HTTP ${response.status}）`, "BAD_RESPONSE");
    }
    if (!response.ok) {
      const detail = data?.error?.message || `HTTP ${response.status}`;
      throw new WhatsAppError(`WhatsApp API 错误：${String(detail).slice(0, 300)}`, "API_ERROR");
    }
    return data.messages?.[0] || null;
  }
}

function extractWhatsAppContent(message) {
  const type = message.type || "unknown";
  const payload = message[type] || {};

  if (type === "text") {
    return { type: "text", body: payload.body || "", meta: { via: "whatsapp" } };
  }
  if (type === "image") {
    return {
      type: "photo",
      body: payload.caption || "[图片]",
      meta: { via: "whatsapp", waMediaId: payload.id || null, mimeType: payload.mime_type || "image/jpeg", caption: payload.caption || "" }
    };
  }
  if (type === "document") {
    const fileName = payload.filename || "whatsapp-file";
    return {
      type: "document",
      body: payload.caption || `[文件] ${fileName}`,
      meta: {
        via: "whatsapp",
        waMediaId: payload.id || null,
        fileName,
        mimeType: payload.mime_type || "application/octet-stream",
        caption: payload.caption || ""
      }
    };
  }
  if (type === "audio") {
    return {
      type: "audio",
      body: "[语音]",
      meta: { via: "whatsapp", waMediaId: payload.id || null, mimeType: payload.mime_type || "audio/ogg" }
    };
  }
  if (type === "video") {
    return {
      type: "video",
      body: payload.caption || "[视频]",
      meta: { via: "whatsapp", waMediaId: payload.id || null, mimeType: payload.mime_type || "video/mp4" }
    };
  }
  if (type === "sticker") {
    return {
      type: "sticker",
      body: "[贴纸]",
      meta: { via: "whatsapp", waMediaId: payload.id || null, mimeType: payload.mime_type || "image/webp" }
    };
  }
  if (type === "location") {
    return {
      type: "location",
      body: `[位置] ${payload.latitude}, ${payload.longitude}`,
      meta: { via: "whatsapp", latitude: payload.latitude, longitude: payload.longitude }
    };
  }
  if (type === "contacts") {
    const contact = Array.isArray(payload) ? payload[0] : null;
    const name = contact?.name?.formatted_name || contact?.name?.first_name || "联系人";
    return { type: "contact", body: `[联系人] ${name}`, meta: { via: "whatsapp" } };
  }
  if (type === "button") {
    return { type: "text", body: payload.text || "[按钮回复]", meta: { via: "whatsapp" } };
  }
  if (type === "interactive") {
    const reply = payload.button_reply || payload.list_reply;
    return { type: "text", body: reply?.title || "[互动回复]", meta: { via: "whatsapp" } };
  }

  return { type: "unknown", body: "[WhatsApp 消息]", meta: { via: "whatsapp" } };
}

function createWhatsAppService({ db, config, logger, broadcaster, translate, hooks = {} }) {
  const readStored = key => getSetting(db, "whatsapp_" + key, null);
  const storedKeys = ["token", "phone_number_id", "verify_token", "app_secret"];
  const hasStored = storedKeys.some(key => readStored(key) !== null);
  const credentials = {
    token: readStored("token") !== null ? readStored("token") : config.whatsappToken,
    phoneNumberId: readStored("phone_number_id") !== null
      ? readStored("phone_number_id")
      : config.whatsappPhoneNumberId,
    verifyToken: readStored("verify_token") !== null ? readStored("verify_token") : config.whatsappVerifyToken,
    appSecret: readStored("app_secret") !== null ? readStored("app_secret") : config.whatsappAppSecret
  };
  let source = hasStored
    ? "database"
    : (config.whatsappToken || config.whatsappPhoneNumberId || config.whatsappVerifyToken || config.whatsappAppSecret
      ? "environment"
      : "none");
  const client = new WhatsAppClient({
    token: credentials.token,
    phoneNumberId: credentials.phoneNumberId,
    apiBase: config.whatsappApiBase
  });

  function applyCredentials(next) {
    credentials.token = next.token;
    credentials.phoneNumberId = next.phoneNumberId;
    credentials.verifyToken = next.verifyToken;
    credentials.appSecret = next.appSecret;
    client.token = next.token;
    client.phoneNumberId = next.phoneNumberId;
  }

  function saveCredentials() {
    setSetting(db, "whatsapp_token", credentials.token);
    setSetting(db, "whatsapp_phone_number_id", credentials.phoneNumberId);
    setSetting(db, "whatsapp_verify_token", credentials.verifyToken);
    setSetting(db, "whatsapp_app_secret", credentials.appSecret);
    source = "database";
  }

  function normalizePhoneInfo(info) {
    if (!info) return null;
    return {
      id: info.id ? String(info.id) : "",
      displayPhoneNumber: info.displayPhoneNumber ? String(info.displayPhoneNumber) : "",
      verifiedName: info.verifiedName ? String(info.verifiedName) : ""
    };
  }

  async function getInfo() {
    if (!client.configured) return null;
    return normalizePhoneInfo(await client.getPhoneInfo());
  }

  async function updateCredentials(input = {}) {
    const token = input.token ? String(input.token).trim() : credentials.token;
    const phoneNumberId = input.phoneNumberId !== undefined
      ? String(input.phoneNumberId).trim()
      : credentials.phoneNumberId;
    const verifyToken = input.verifyToken ? String(input.verifyToken).trim() : credentials.verifyToken;
    const appSecret = input.appSecret ? String(input.appSecret).trim() : credentials.appSecret;

    if (!token || !phoneNumberId) {
      throw new WhatsAppError("请填写 WhatsApp 访问 Token 和 Phone Number ID", "NOT_CONFIGURED");
    }
    if (token.length > 1000) throw new WhatsAppError("WhatsApp 访问 Token 过长", "INVALID_CREDENTIALS");
    if (phoneNumberId.length > 100) throw new WhatsAppError("Phone Number ID 过长", "INVALID_CREDENTIALS");
    if (verifyToken.length > 200) throw new WhatsAppError("Verify Token 过长", "INVALID_CREDENTIALS");
    if (appSecret.length > 200) throw new WhatsAppError("App Secret 过长", "INVALID_CREDENTIALS");

    const probe = new WhatsAppClient({
      token,
      phoneNumberId,
      apiBase: config.whatsappApiBase
    });
    const info = normalizePhoneInfo(await probe.getPhoneInfo());

    applyCredentials({ token, phoneNumberId, verifyToken, appSecret });
    saveCredentials();
    return info;
  }

  function clearCredentials() {
    applyCredentials({ token: "", phoneNumberId: "", verifyToken: "", appSecret: "" });
    saveCredentials();
    source = "none";
  }

  function emit(event) {
    if (typeof broadcaster === "function") broadcaster(event);
    else if (broadcaster && typeof broadcaster.broadcast === "function") broadcaster.broadcast(event);
  }

  async function ingestMessage(message, contact) {
    if (!message?.from || !message?.id) return null;

    const from = String(message.from);
    const externalId = "wa:" + from;
    const contactName = String(contact?.profile?.name || "").trim() || "+" + from;
    const content = extractWhatsAppContent(message);
    let translation = null;
    if (translate?.configured?.() && (content.type === "text" || content.meta?.caption)) {
      try {
        translation = await translate.translateInbound(content.body);
      } catch (error) {
        logger?.warn("WhatsApp 入站消息翻译失败", error.message);
      }
    }
    const createdAt = new Date(
      Number(message.timestamp || Math.floor(Date.now() / 1000)) * 1000
    ).toISOString();
    const waMessageId = "wa:" + String(message.id);

    const result = withTransaction(db, () => {
      if (isChatDeleted(db, "whatsapp", externalId, createdAt)) return { skipped: "deleted" };

      let conversation = db.prepare(
        "SELECT * FROM conversations WHERE telegram_chat_id = ?"
      ).get(externalId);
      let created = false;

      if (!conversation) {
        const now = nowIso();
        db.prepare(
          `INSERT INTO conversations
             (telegram_chat_id, channel, chat_type, title, username, status, assignee_id,
              last_message_at, last_message_preview, last_message_direction,
              unread_count, created_at, updated_at)
           VALUES (?, 'whatsapp', 'private', ?, NULL, 'open', NULL, ?, ?, 'in', 0, ?, ?)`
        ).run(externalId, contactName, createdAt, messagePreview(content.body), now, now);
        conversation = db.prepare(
          "SELECT * FROM conversations WHERE telegram_chat_id = ?"
        ).get(externalId);
        autoAssignConversation(db, conversation.id, config, { onlineIds: onlineAgentIds(broadcaster) });
        created = true;
      } else {
        db.prepare(
          `UPDATE conversations
           SET channel = 'whatsapp', title = ?, updated_at = ?
           WHERE id = ?`
        ).run(contactName, nowIso(), conversation.id);
      }

      const insert = db.prepare(
        `INSERT OR IGNORE INTO messages
           (conversation_id, telegram_message_id, direction, sender_id, sender_name,
            body, message_type, meta_json, language, translated_body, translation_language, created_at)
         VALUES (?, ?, 'in', NULL, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        conversation.id,
        waMessageId,
        contactName,
        content.body,
        content.type,
        JSON.stringify(content.meta),
        translation?.language || null,
        translation?.translatedBody || null,
        translation?.translationLanguage || null,
        createdAt
      );
      const changed = Number(insert.changes) > 0;

      if (changed) {
        markInboundActivity(db, conversation.id, createdAt);
        recordConversationLanguage(db, conversation.id, translation?.language, content.body);
        db.prepare(
          `UPDATE conversations
           SET last_message_at = ?,
               last_message_preview = ?,
               last_message_direction = 'in',
               unread_count = unread_count + 1,
               status = CASE WHEN status = 'closed' THEN 'open' ELSE status END,
               updated_at = ?
           WHERE id = ?`
        ).run(createdAt, messagePreview(content.body), nowIso(), conversation.id);
      }

      return { conversationId: conversation.id, created, changed };
    });

    if (result.skipped) return result;
    if (!result.changed) return { ...result, duplicate: true };

    const conversationRow = getConversationById(db, result.conversationId);
    const messageRow = db.prepare(
      "SELECT * FROM messages WHERE conversation_id = ? AND telegram_message_id = ? AND direction = 'in'"
    ).get(result.conversationId, waMessageId);
    const conversation = toConversationSummary(conversationRow);
    const publicMessage = toPublicMessage(messageRow);

    if (result.created) emit({ type: "conversation.created", conversation });
    emit({ type: "message.created", conversation, message: publicMessage });
    try {
      await hooks?.onInbound?.({
        conversation,
        message: publicMessage,
        isEdited: false
      });
    } catch (error) {
      logger?.warn("WhatsApp 入站后置处理失败", error.message);
    }
    return { ...result, conversation, message: publicMessage };
  }

  function updateDeliveryStatus(status) {
    const externalId = "wa:" + String(status?.id || "");
    const next = String(status?.status || "").toLowerCase();
    const rank = { sent: 1, delivered: 2, failed: 3, read: 4 };
    if (!status?.id || !rank[next]) return false;

    const row = db.prepare(
      "SELECT * FROM messages WHERE telegram_message_id = ? AND direction = 'out'"
    ).get(externalId);
    if (!row) return false;
    if ((rank[row.delivery_status] || 0) >= rank[next]) return false;

    const timestamp = Number(status.timestamp)
      ? new Date(Number(status.timestamp) * 1000).toISOString()
      : nowIso();
    db.prepare(
      "UPDATE messages SET delivery_status = ?, delivery_updated_at = ? WHERE id = ?"
    ).run(next, timestamp, row.id);

    const updated = db.prepare("SELECT * FROM messages WHERE id = ?").get(row.id);
    const conversationRow = getConversationById(db, row.conversation_id);
    emit({
      type: "message.status",
      conversation: toConversationSummary(conversationRow),
      message: toPublicMessage(updated)
    });
    return true;
  }

  async function ingestWebhook(payload) {
    let count = 0;
    for (const entry of Array.isArray(payload?.entry) ? payload.entry : []) {
      for (const change of Array.isArray(entry.changes) ? entry.changes : []) {
        const value = change?.value;
        if (!value) continue;
        if (
          credentials.phoneNumberId &&
          value.metadata?.phone_number_id &&
          String(value.metadata.phone_number_id) !== credentials.phoneNumberId
        ) {
          continue;
        }
        const contacts = new Map(
          (Array.isArray(value.contacts) ? value.contacts : []).map(item => [String(item.wa_id), item])
        );
        for (const message of Array.isArray(value.messages) ? value.messages : []) {
          try {
            await ingestMessage(message, contacts.get(String(message.from)));
            count += 1;
          } catch (error) {
            logger?.error("处理 WhatsApp 消息失败", error.message);
          }
        }
        for (const status of Array.isArray(value.statuses) ? value.statuses : []) {
          try {
            if (updateDeliveryStatus(status)) count += 1;
          } catch (error) {
            logger?.error("更新 WhatsApp 消息状态失败", error.message);
          }
        }
      }
    }
    return count;
  }

  async function sendReply(conversation, text, user, options = {}) {
    if (!client.configured) {
      throw new WhatsAppError("未配置 WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID，暂时无法发送消息", "NOT_CONFIGURED");
    }
    const prepared = translate?.prepareOutbound
      ? await translate.prepareOutbound(text, options.targetLanguage, conversation)
      : { text, language: null, meta: {} };
    const outboundText = prepared.text;
    const to = String(conversation.telegram_chat_id).replace(/^wa:/, "");
    const sent = await client.sendText(to, outboundText);
    const waMessageId = "wa:" + String(sent?.id || crypto.randomUUID());
    const createdAt = nowIso();
    const now = nowIso();

    const messageId = withTransaction(db, () => {
      const meta = { via: options.via || "whatsapp", ...(options.meta || {}), ...prepared.meta };
      let rowId = options.pendingMessageId ? Number(options.pendingMessageId) : null;
      if (rowId) {
        applyPendingOutbound(db, rowId, {
          telegramMessageId: waMessageId,
          body: outboundText,
          meta,
          language: prepared.language,
          createdAt,
          now
        });
      } else {
        rowId = Number(db.prepare(
          `INSERT INTO messages
             (conversation_id, telegram_message_id, direction, sender_id, sender_name,
              body, message_type, meta_json, language, delivery_status, delivery_updated_at, created_at)
           VALUES (?, ?, 'out', ?, ?, ?, 'text', ?, ?, 'sent', ?, ?)`
        ).run(
          conversation.id,
          waMessageId,
          user.id,
          user.displayName,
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

      return rowId;
    });

    const conversationRow = getConversationById(db, conversation.id);
    const messageRow = db.prepare("SELECT * FROM messages WHERE id = ?").get(messageId);
    const message = toPublicMessage(messageRow);
    const summary = toConversationSummary(conversationRow);
    emit({ type: "message.created", conversation: summary, message });
    return { message, conversation: summary };
  }

  async function deleteMessage() {
    throw new WhatsAppError(
      "WhatsApp Cloud API 不支持撤回消息，已仅从本系统删除",
      "NOT_SUPPORTED"
    );
  }

  function verifyWebhook(mode, token, challenge) {
    if (mode !== "subscribe" || !credentials.verifyToken) return null;
    if (String(token || "") !== credentials.verifyToken) return null;
    return String(challenge || "");
  }

  function verifySignature(rawBody, signature) {
    if (!credentials.appSecret) return false;
    if (!rawBody || !signature) return false;
    const expected = "sha256=" + crypto
      .createHmac("sha256", credentials.appSecret)
      .update(rawBody)
      .digest("hex");
    const left = Buffer.from(expected);
    const right = Buffer.from(String(signature));
    return left.length === right.length && crypto.timingSafeEqual(left, right);
  }

  return {
    client,
    get configured() { return client.configured; },
    get source() { return source; },
    get phoneNumberId() { return credentials.phoneNumberId; },
    get hasVerifyToken() { return Boolean(credentials.verifyToken); },
    get hasAppSecret() { return Boolean(credentials.appSecret); },
    getInfo,
    updateCredentials,
    clearCredentials,
    ingestWebhook,
    ingestMessage,
    sendReply,
    deleteMessage,
    verifyWebhook,
    verifySignature
  };
}

module.exports = {
  WhatsAppClient,
  WhatsAppError,
  createWhatsAppService,
  extractWhatsAppContent
};
