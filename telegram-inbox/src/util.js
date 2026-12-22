const crypto = require("node:crypto");
const { regionByTz } = require("./regions");

function nowIso() {
  return new Date().toISOString();
}

function randomToken(bytes = 32) {
  return crypto.randomBytes(bytes).toString("base64url");
}

function sha256(value) {
  return crypto.createHash("sha256").update(String(value)).digest("hex");
}

function generatePassword(length = 16) {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789!@#$%";
  let password = "";
  for (let index = 0; index < length; index++) {
    password += alphabet[crypto.randomInt(0, alphabet.length)];
  }
  return password;
}

function parseCookies(header) {
  const cookies = {};
  if (!header) return cookies;
  for (const part of String(header).split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    const name = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();
    if (name) cookies[name] = decodeURIComponent(value);
  }
  return cookies;
}

function clampInt(value, min, max, fallback) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(parsed, min), max);
}

function displayNameFromTelegram(from) {
  if (!from) return "未知联系人";
  const full = [from.first_name, from.last_name].filter(Boolean).join(" ").trim();
  return full || from.username || String(from.id || "未知联系人");
}

function messagePreview(text, max = 140) {
  const value = String(text || "").replace(/\s+/g, " ").trim();
  if (value.length <= max) return value;
  return value.slice(0, max - 1) + "…";
}

function safeJsonParse(value, fallback = null) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function createLogger(level = "info") {
  const levels = { debug: 10, info: 20, warn: 30, error: 40 };
  const threshold = levels[level] || levels.info;
  const history = [];

  function write(kind, message, meta) {
    if ((levels[kind] || 20) < threshold) return;
    const line = `[${new Date().toISOString()}] ${kind.toUpperCase()} ${message}`;
    history.push({
      time: new Date().toISOString(),
      level: kind,
      message: String(message ?? "").slice(0, 1000),
      meta: meta === undefined ? "" : String(meta).slice(0, 500)
    });
    if (history.length > 300) history.splice(0, history.length - 300);
    if (meta !== undefined) {
      console[kind === "debug" ? "log" : kind](line, meta);
    } else {
      console[kind === "debug" ? "log" : kind](line);
    }
  }

  return {
    debug: (message, meta) => write("debug", message, meta),
    info: (message, meta) => write("info", message, meta),
    warn: (message, meta) => write("warn", message, meta),
    error: (message, meta) => write("error", message, meta),
    recent: (limit = 50, level = null) => {
      const max = Math.min(Math.max(Number(limit) || 50, 1), 200);
      const rows = level ? history.filter(item => item.level === level) : history;
      return rows.slice(-max);
    }
  };
}

function isAdminRole(role) {
  return role === "admin" || role === "super_admin";
}

function toPublicUser(row) {
  if (!row) return null;
  return {
    id: row.id,
    username: row.username,
    displayName: row.display_name,
    role: row.role,
    groupId: row.group_id || null,
    groupName: row.group_name || "",
    active: Boolean(row.active),
    accepting: row.accepting === undefined || row.accepting === null ? true : Boolean(row.accepting),
    aiAllowed: Boolean(row.ai_allowed),
    aiEnabled: Boolean(row.ai_enabled),
    aiMode: row.ai_mode || "auto",
    totpEnabled: Boolean(row.totp_enabled),
    accountCount: Number(row.account_count || 0),
    activeConversationCount: Number(row.active_conversation_count || 0),
    createdAt: row.created_at
  };
}

function parseTags(value) {
  const parsed = Array.isArray(value) ? value : safeJsonParse(value, []);
  if (!Array.isArray(parsed)) return [];
  return [...new Set(parsed.map(tag => String(tag || "").trim()).filter(Boolean))].slice(0, 12);
}

function toPublicMessage(row) {
  if (!row) return null;
  return {
    id: row.id,
    conversationId: row.conversation_id,
    telegramMessageId: row.telegram_message_id,
    direction: row.direction,
    senderId: row.sender_id,
    senderName: row.sender_name,
    body: row.body,
    type: row.message_type,
    meta: safeJsonParse(row.meta_json, {}),
    language: row.language || null,
    translatedBody: row.translated_body || null,
    translationLanguage: row.translation_language || null,
    deliveryStatus: row.delivery_status || null,
    deliveryUpdatedAt: row.delivery_updated_at || null,
    deletedAt: row.deleted_at || null,
    deletedBy: row.deleted_by || null,
    deletionScope: row.deletion_scope || null,
    aiStatus: row.ai_status || null,
    aiError: row.ai_error || null,
    createdAt: row.created_at
  };
}

function toConversationSummary(row) {
  if (!row) return null;
  return {
    id: row.id,
    chatId: row.telegram_chat_id,
    channel: row.channel || "telegram",
    accountId: row.account_id || null,
    accountLabel: row.account_label || "",
    accountRegion: regionByTz(row.account_default_region),
    accountName: row.account_display_name || "",
    accountOwnerId: row.account_owner_id || null,
    accountOwnerName: row.account_owner_name || "",
    groupId: row.group_id || null,
    groupName: row.group_name || "",
    groupRegion: regionByTz(row.group_default_region),
    groupLeaderId: row.group_leader_id || null,
    groupLeaderName: row.group_leader_name || "",
    groupLeaderUsername: row.group_leader_username || "",
    chatType: row.chat_type,
    title: row.title,
    username: row.username || "",
    status: row.status,
    assigneeId: row.assignee_id,
    assigneeName: row.assignee_display_name || "",
    assigneeUsername: row.assignee_username || "",
    assignedAt: row.assigned_at || null,
    detectedLanguage: row.detected_language || null,
    replyLanguage: row.reply_language || null,
    lastInboundAt: row.last_inbound_at || null,
    firstResponseAt: row.first_response_at || null,
    resolvedAt: row.resolved_at || null,
    lastMessageAt: row.last_message_at,
    lastMessagePreview: row.last_message_preview || "",
    lastMessageDirection: row.last_message_direction || "",
    unreadCount: Number(row.unread_count || 0),
    tags: parseTags(row.tags_json),
    notes: row.notes || "",
    followUpAt: row.follow_up_at || null,
    followUpNote: row.follow_up_note || "",
    assigneeAiAllowed: Boolean(row.assignee_ai_allowed),
    assigneeAiEnabled: Boolean(row.assignee_ai_enabled),
    assigneeAiMode: row.assignee_ai_mode || "auto",
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function toPublicAiSuggestion(row) {
  if (!row) return null;
  return {
    id: row.id,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    agentId: row.agent_id,
    body: row.body,
    model: row.model || "",
    status: row.status,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function toCannedReply(row) {
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    category: row.category || "",
    assetId: row.asset_id || null,
    asset: row.asset_id
      ? {
        id: row.asset_id,
        name: row.asset_name || "",
        mime: row.asset_mime || "",
        url: `/api/assets/${row.asset_id}/file`
      }
      : null,
    createdBy: row.created_by,
    createdByName: row.created_by_name || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

module.exports = {
  isAdminRole,
  nowIso,
  randomToken,
  sha256,
  generatePassword,
  parseCookies,
  clampInt,
  displayNameFromTelegram,
  messagePreview,
  safeJsonParse,
  sleep,
  createLogger,
  toPublicUser,
  toPublicMessage,
  toConversationSummary,
  toPublicAiSuggestion,
  toCannedReply,
  parseTags
};
