const fs = require("node:fs");
const path = require("node:path");
const { Readable } = require("node:stream");
const express = require("express");
const compression = require("compression");

const {
  attachUser,
  requireAuth,
  requireAdmin,
  requireGroupLeader,
  requireLeaderOrAdmin,
  isGroupLeader,
  requireStaff,
  requireSuperAdmin,
  isSuperAdmin,
  createSession,
  destroySession,
  destroyUserSessions,
  setSessionCookie,
  clearSessionCookie,
  getSessionToken,
  verifyPassword,
  hashPassword
} = require("./auth");
const { audit, withTransaction } = require("./db");
const { channelLabel } = require("./accounts");
const { REGIONS } = require("./regions");
const landing = require("./landing");
const { createOutboundPlaceholder, markOutboundFailed, serializeSend } = require("./outbound");
const { createTypingTracker } = require("./typing");

// 渠道回执超过这个时间就先给前端一个"已发出"，后台补真实 id
const SEND_EARLY_ACK_MS = 400;
const { readSupportLinks, buildSupportLinks, saveSupportLinks } = require("./support-links");
const {
  MAX_BYTES: MAX_SUPPORT_IMAGE_BYTES,
  clearSupportImage,
  imagePath: supportImagePath,
  readSupportImage,
  saveSupportImage
} = require("./support-image");
const {
  MAX_BYTES: MAX_SHARE_CARD_BYTES,
  createShareCard,
  deleteShareCard,
  getShareCardByCode,
  getShareCardById,
  listShareCards,
  publicCard,
  shareCardImagePath,
  shareCardQrDataUrl
} = require("./share-cards");
const { createAdminService } = require("./admin");
const {
  generateTotpSecret,
  verifyTotp,
  otpauthUrl,
  getAdminIpAllowlist,
  setAdminIpAllowlist,
  parseAllowlist,
  isIpAllowed
} = require("./security");
const {
  getConversationById,
  listConversations,
  getConversationCounts,
  listMessages,
  getMessageById,
  softDeleteMessage,
  deleteConversationsBulk,
  markChatDeleted,
  listCannedReplies,
  getCannedReplyById,
  getStats,
  getLeadStats,
  getLeadTotals,
  getLeadStatsByAccount,
  getTeamDailyStats,
  getLatestAiSuggestion,
  getAiSuggestionById,
  updateAiSuggestionStatus
} = require("./store");
const statsResets = require("./stats-reset");
const {
  nowIso,
  safeJsonParse,
  toPublicUser,
  isAdminRole,
  toConversationSummary,
  toPublicMessage,
  toCannedReply
} = require("./util");
const {
  agentCapacity,
  assignMany,
  capacityLimitFor,
  readSettings,
  saveSettings
} = require("./assignment");
const {
  listGroups,
  getGroup,
  createGroup,
  updateGroup,
  readGroupAssignment,
  saveGroupAssignment,
  createInvite,
  deleteGroup,
  setGroupLeader,
  setGroupReplyLanguage,
  setGroupRegion,
  setGroupPlan,
  listInvites,
  revokeInvite,
  registerWithInvite
} = require("./groups");
const { getGroupPlan, agentLimitFor, viewerLimitFor, describePlan } = require("./plans");
const { duplicateReport, relatedConversations } = require("./duplicates");
const { createSiteService } = require("./site");

const VERSION = require("../package.json").version;

function isGroupAdminUser(user) {
  return Boolean(user) && user.role === "admin";
}

// 各渠道的「加好友/加号」链接：统计页点用户名出二维码用
function accountAddTarget(account, overrideHandle = "") {
  if (!account) return "";
  const channel = String(account.channel || "");
  const me = account.status?.me || {};
  const strip = value => String(value || "").trim().replace(/^@/, "");
  const labelHandle = strip(account.label).includes(" ") ? "" : strip(account.label);
  const candidates = [strip(overrideHandle), strip(me.username), strip(account.externalId), labelHandle]
    .filter(Boolean);

  if (channel === "whatsapp_web" || channel === "whatsapp") {
    const digits = candidates
      .map(value => value.replace(/\D/g, ""))
      .find(value => value.length >= 7 && value.length <= 15);
    return digits ? `https://wa.me/${digits}` : "";
  }

  // Telegram 用户名不能全是数字（external_id 存的是数字 id，不能拿来拼链接）
  const telegramHandle = candidates.find(value => /^[A-Za-z][A-Za-z0-9_]{4,31}$/.test(value));
  const plainHandle = candidates.find(value => /^[A-Za-z0-9._-]{2,40}$/.test(value));

  if (channel === "telegram_bot" || channel === "telegram_user" || channel === "telegram") {
    return telegramHandle ? `https://t.me/${telegramHandle}` : "";
  }
  if (channel === "facebook") {
    if (me.url) {
      const url = String(me.url);
      return /^https?:/i.test(url) ? url : `https://www.facebook.com${url.startsWith("/") ? "" : "/"}${url}`;
    }
    // Facebook 抓不到用户名时，用数字主页 id 也能生成链接：profile.php?id=…
    const numericId = candidates.find(value => /^\d{5,}$/.test(value));
    if (numericId) return `https://www.facebook.com/profile.php?id=${numericId}`;
    return plainHandle ? `https://www.facebook.com/${plainHandle}` : "";
  }
  return "";
}

function scopedGroupId(user) {
  if (isSuperAdmin(user)) return null;
  // 没有分组的组长不能因为 groupId 为空就看到全站数据，用不存在的分组号兜底；
  // 客服和统计员本来就按本人 / 只读范围取数，保持原样。
  if (user?.role === "admin") return user.groupId || -1;
  return user.groupId || null;
}

function asyncRoute(handler) {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

function parseId(value) {
  const id = Number.parseInt(value, 10);
  return Number.isFinite(id) && id > 0 ? id : null;
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, char => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[char]);
}

const MEDIA_MIME_BY_EXTENSION = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".webp": "image/webp",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".ogg": "audio/ogg",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".m4a": "audio/mp4",
  ".pdf": "application/pdf"
};

function normalizeMediaMimeType(value, fileName) {
  const supplied = String(value || "").replace(/[\r\n]/g, "").split(";")[0].trim().toLowerCase().slice(0, 120);
  const extensionMime = MEDIA_MIME_BY_EXTENSION[path.extname(String(fileName || "")).toLowerCase()] || "";
  if (!supplied || supplied === "application/octet-stream" || supplied === "binary/octet-stream") {
    return extensionMime || supplied || "application/octet-stream";
  }
  if (extensionMime && /^text\/plain$/.test(supplied)) return extensionMime;
  return supplied;
}

function renderSupportPosterSvg({ whatsappUrl, telegramUrl }) {
  const panels = [];
  let panelY = 520;
  if (whatsappUrl) {
    const y = panelY;
    panels.push(`
      <g>
        <rect x="84" y="${y}" width="912" height="340" rx="52" fill="#17131f" stroke="#2e2737"/>
        <circle cx="196" cy="${y + 170}" r="64" fill="#123328"/>
        <text x="196" y="${y + 182}" fill="#25d366" font-size="38" font-weight="800" text-anchor="middle" font-family="Arial, sans-serif">WA</text>
        <text x="300" y="${y + 132}" fill="#f7f2ea" font-size="42" font-weight="800" font-family="Arial, sans-serif">WhatsApp</text>
        <text x="300" y="${y + 184}" fill="#a79eaa" font-size="28" font-family="Arial, sans-serif">Open WhatsApp and tap Send</text>
        <text x="300" y="${y + 232}" fill="#25d366" font-size="24" font-family="Arial, sans-serif">点击加好友</text>
        <text x="884" y="${y + 188}" fill="#a79eaa" font-size="54" text-anchor="middle" font-family="Arial, sans-serif">→</text>
        <a href="${escapeHtml(whatsappUrl)}" aria-label="WhatsApp">
          <rect x="84" y="${y}" width="912" height="340" rx="52" fill="transparent"/>
        </a>
      </g>`);
    panelY += 390;
  }
  if (telegramUrl) {
    const y = panelY;
    panels.push(`
      <g>
        <rect x="84" y="${y}" width="912" height="340" rx="52" fill="#17131f" stroke="#2e2737"/>
        <circle cx="196" cy="${y + 170}" r="64" fill="#102c3d"/>
        <text x="196" y="${y + 182}" fill="#2aabee" font-size="38" font-weight="800" text-anchor="middle" font-family="Arial, sans-serif">TG</text>
        <text x="300" y="${y + 132}" fill="#f7f2ea" font-size="42" font-weight="800" font-family="Arial, sans-serif">Telegram</text>
        <text x="300" y="${y + 184}" fill="#a79eaa" font-size="28" font-family="Arial, sans-serif">Open Telegram and tap Start</text>
        <text x="300" y="${y + 232}" fill="#2aabee" font-size="24" font-family="Arial, sans-serif">点击加好友</text>
        <text x="884" y="${y + 188}" fill="#a79eaa" font-size="54" text-anchor="middle" font-family="Arial, sans-serif">→</text>
        <a href="${escapeHtml(telegramUrl)}" aria-label="Telegram">
          <rect x="84" y="${y}" width="912" height="340" rx="52" fill="transparent"/>
        </a>
      </g>`);
  }

  const empty = !panels.length
    ? `<text x="540" y="850" fill="#a79eaa" font-size="28" text-anchor="middle" font-family="Arial, sans-serif">Channels are being set up. Please try again later.</text>`
    : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Want to video chat with me?</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin:0; min-height:100%; background:#0d0b10; }
  body { display:grid; place-items:center; padding:18px; }
  img, svg { display:block; width:min(100%, 640px); height:auto; border-radius:24px; box-shadow:0 24px 80px rgba(0,0,0,.45); }
</style>
</head>
<body>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1080 1600" role="img" aria-label="WhatsApp and Telegram contact poster">
  <defs>
    <radialGradient id="glow" cx="50%" cy="0%" r="78%">
      <stop offset="0" stop-color="#2a1f0b"/>
      <stop offset="1" stop-color="#0d0b10"/>
    </radialGradient>
    <linearGradient id="card" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#211a29"/>
      <stop offset="1" stop-color="#18131e"/>
    </linearGradient>
  </defs>
  <rect width="1080" height="1600" fill="url(#glow)"/>
  <rect x="36" y="36" width="1008" height="1528" rx="64" fill="url(#card)" stroke="#2c2533"/>
  <rect x="92" y="96" width="196" height="48" rx="24" fill="#fffc00" fill-opacity=".12"/>
  <circle cx="122" cy="120" r="8" fill="#fffc00"/>
  <text x="146" y="130" fill="#fffc00" font-size="22" font-weight="800" letter-spacing="3" font-family="Arial, sans-serif">LET'S CHAT</text>
  <text x="92" y="246" fill="#f7f2ea" font-size="68" font-weight="800" font-family="Arial, sans-serif">Want to video chat</text>
  <text x="92" y="322" fill="#f7f2ea" font-size="68" font-weight="800" font-family="Arial, sans-serif">with me?</text>
  <text x="92" y="388" fill="#a79eaa" font-size="28" font-family="Arial, sans-serif">点击下方对应区域，直接打开聊天工具加好友</text>
  ${panels.join("")}
  ${empty}
  <text x="540" y="1492" fill="#7f7585" font-size="24" text-anchor="middle" font-family="Arial, sans-serif">如果无法跳转，请确认手机上已安装对应应用</text>
</svg>
</body>
</html>`;
}

function renderSupportImagePage({ image, whatsappUrl, telegramUrl }) {
  const hotspots = (image.hotspots || []).map(hotspot => {
    const url = hotspot.channel === "whatsapp" ? whatsappUrl : telegramUrl;
    if (!url) return "";
    const label = hotspot.channel === "whatsapp" ? "WhatsApp" : "Telegram";
    return `<a class="hotspot ${hotspot.channel}" href="${escapeHtml(url)}" aria-label="${label}" title="${label}"
      style="left:${hotspot.x}%;top:${hotspot.y}%;width:${hotspot.width}%;height:${hotspot.height}%"></a>`;
  }).join("");

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Want to video chat with me?</title>
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin:0; min-height:100%; background:#0d0b10; }
  body { display:grid; place-items:center; padding:18px; }
  main { width:min(100%, 640px); }
  .poster { position:relative; display:block; border-radius:24px; overflow:hidden; box-shadow:0 24px 80px rgba(0,0,0,.45); }
  .poster img { display:block; width:100%; height:auto; }
  .hotspot { position:absolute; display:block; border-radius:18px; outline:none; transition:background .15s ease, box-shadow .15s ease; }
  .hotspot:hover, .hotspot:focus-visible { background:rgba(255,255,255,.10); box-shadow:inset 0 0 0 2px rgba(255,255,255,.55); }
  .note { margin:14px 0 0; color:#7f7585; text-align:center; font:13px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; }
</style>
</head>
<body>
<main>
  <div class="poster">
    <img src="${escapeHtml(image.imageUrl)}" alt="WhatsApp / Telegram 联系海报">
    ${hotspots}
  </div>
  <p class="note">点击图片中的渠道区域，直接打开对应聊天工具加好友。</p>
</main>
</body>
</html>`;
}

function renderSupportGoPage({ whatsappUrl, telegramUrl, image }) {
  if (image?.imageUrl && image.hotspots?.length) {
    return renderSupportImagePage({ image, whatsappUrl, telegramUrl });
  }
  return renderSupportPosterSvg({ whatsappUrl, telegramUrl });
}

function requestOrigin(req, config) {
  const configured = String(config.publicOrigin || "").trim().replace(/\/+$/, "");
  if (configured) return configured;
  return `${req.protocol}://${req.get("host") || "localhost"}`;
}

function isSharePreviewCrawler(userAgent) {
  const ua = String(userAgent || "");
  if (/facebookexternalhit|telegrambot|twitterbot|slackbot|discordbot|linkedinbot|pinterestbot|vkshare|skypeuripreview/i.test(ua)) {
    return true;
  }
  // WhatsApp's preview fetcher does not include a full browser engine UA.
  return /whatsapp/i.test(ua) && !/mozilla|applewebkit|chrome|safari/i.test(ua);
}

function renderShareCardPage({ card, targetUrl, imageUrl, shareUrl }) {
  const isWhatsApp = card.channel === "whatsapp";
  const label = isWhatsApp ? "WhatsApp" : "Telegram";
  const title = card.title || `${label} 加好友`;
  const description = `点击卡片，打开 ${label} 加好友`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${escapeHtml(title)}</title>
<meta property="og:type" content="website">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(shareUrl)}">
<meta property="og:image" content="${escapeHtml(imageUrl)}">
<meta property="og:image:secure_url" content="${escapeHtml(imageUrl)}">
<meta property="og:image:type" content="${escapeHtml(card.image_mime || "image/png")}">
<meta property="og:image:width" content="1080">
<meta property="og:image:height" content="1350">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${escapeHtml(title)}">
<meta name="twitter:description" content="${escapeHtml(description)}">
<meta name="twitter:image" content="${escapeHtml(imageUrl)}">
<style>
  :root { color-scheme: dark; }
  * { box-sizing: border-box; }
  html, body { margin:0; min-height:100%; background:#0d0b10; }
  body { display:grid; place-items:center; padding:18px; }
  main { width:min(100%, 640px); text-align:center; }
  a { display:block; color:inherit; text-decoration:none; }
  img { display:block; width:100%; height:auto; border-radius:24px; box-shadow:0 24px 80px rgba(0,0,0,.45); }
  .note { color:#c9c0cf; font:15px/1.6 -apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif; }
</style>
</head>
<body>
<main>
  <a href="${escapeHtml(targetUrl)}" aria-label="${escapeHtml(title)}">
    <img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(title)}">
  </a>
  <p class="note">点击上方卡片，直接打开 ${escapeHtml(label)} 加好友</p>
</main>
</body>
</html>`;
}

function createApp({ db, config, telegram, whatsapp, whatsappWeb, accounts, broadcaster, logger, translate, ai, autoReply }) {
  const site = createSiteService({ db });
  // 「谁正在回复这个客户」：内存里存 12 秒，前端每 4 秒续一次
  const typing = createTypingTracker({ ttlMs: 12000 });
  // 落地页地址按号缓存：屏幕接口每 30 秒调一次，只在第一次生成 slug
  const landingUrlFor = (req, accountId, target) => {
    const slug = landing.ensureSlug(db, accountId);
    if (!slug) return "";
    if (target) {
      db.prepare("UPDATE channel_accounts SET landing_target = ? WHERE id = ? AND COALESCE(landing_target, '') <> ?")
        .run(target, accountId, target);
    }
    return landing.landingUrl(requestOrigin(req, config), slug);
  };
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy ? 1 : false);
  app.use(compression({
    threshold: 1024,
    level: 5,
    filter: (req, res) => {
      if (String(res.getHeader("Content-Type") || "").includes("text/event-stream")) return false;
      return compression.filter(req, res);
    }
  }));

  const loginAttempts = new Map();
  const admin = createAdminService({ db, config, logger, telegram, whatsapp, whatsappWeb, accounts });

  function legacyWhatsAppMigrated() {
    return Boolean(db.prepare(
      "SELECT 1 AS migrated FROM channel_accounts WHERE channel = 'whatsapp_web' AND session_path = ?"
    ).get(config.whatsappWebSessionPath));
  }

  function legacyTelegramBotMigrated() {
    return Boolean(config.legacyTelegramBotAccountId);
  }

  function loginAllowed(ip) {
    const now = Date.now();
    const windowMs = 5 * 60 * 1000;
    const list = (loginAttempts.get(ip) || []).filter(time => now - time < windowMs);
    if (list.length >= 10) return false;
    list.push(now);
    loginAttempts.set(ip, list);
    return true;
  }

  function getUserById(id) {
    return db.prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.active, u.accepting, u.group_id,
              g.name AS group_name,
              u.ai_allowed, u.ai_enabled, u.ai_mode, u.totp_enabled, u.created_at,
              (SELECT COUNT(*) FROM channel_accounts a WHERE a.owner_id = u.id) AS account_count,
              (SELECT COUNT(*) FROM conversations c
                WHERE c.assignee_id = u.id AND c.status != 'closed') AS active_conversation_count
       FROM users u
       LEFT JOIN groups g ON g.id = u.group_id
       WHERE u.id = ?`
    ).get(id);
  }

  function jsonError(res, status, message) {
    return res.status(status).json({ error: message });
  }

  function accessibleConversation(req, id) {
    const conversation = id ? getConversationById(db, id) : null;
    if (!conversation) return null;
    if (isSuperAdmin(req.user)) return conversation;
    if (req.user.role === "admin") {
      return req.user.groupId && conversation.group_id === req.user.groupId ? conversation : null;
    }
    if (req.user.role === "agent" && conversation.assignee_id === req.user.id) {
      return conversation;
    }
    return null;
  }

  // 会话归谁谁才能回话：组长不例外，要回话先分配给自己或对应客服；
  // 超管是兜底角色，任何会话都能直接插话，不用先改分配
  function replyBlockedReason(conversation, user) {
    if (!conversation) return "会话不存在";
    if (isSuperAdmin(user)) return null;
    if (conversation.assignee_id === user?.id) return null;
    if (!conversation.assignee_id) return "该会话还没有分配给客服，请先分配再回复";
    const who = conversation.assignee_display_name || conversation.assignee_username || "其他客服";
    return `该会话已分配给 ${who}，只有对方可以回复`;
  }

  function channelServiceFor(conversation) {
    const channel = conversation.channel || "telegram";
    if (conversation.account_id) return accounts;
    if (channel === "whatsapp") return whatsapp;
    if (channel === "whatsapp_web") return whatsappWeb;
    if (channel === "telegram_user") return accounts;
    return telegram;
  }

  function channelNotConfiguredMessage(channel) {
    if (channel === "whatsapp") return "未配置 WhatsApp Cloud API 凭据，暂时无法发送消息";
    if (channel === "whatsapp_web") return "渠道账号未登录，请管理员在「管理 → 渠道账号」中检查";
    if (channel === "facebook") return "Facebook 账号未连接，请管理员在「管理 → 渠道账号」中上传登录状态";
    return "未配置 TELEGRAM_BOT_TOKEN，暂时无法发送消息";
  }

  function delay(ms) {
    return new Promise(resolve => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    });
  }

  function dropPlaceholderOutbound(messageId, conversationId) {
    try {
      db.prepare("DELETE FROM messages WHERE id = ?").run(messageId);
      broadcaster?.broadcast({ type: "message.deleted", conversationId, messageId });
    } catch (error) {
      logger?.warn("清理占位消息失败", error.message);
    }
  }

  // 后台发送失败：把占位行标成失败并推给前端（前端显示"发送失败"+重试按钮）
  function finishFailedOutbound(messageId, conversationId, error) {
    try {
      const failed = markOutboundFailed(db, messageId, error?.message);
      if (failed) {
        broadcaster?.broadcast({ type: "message.updated", conversationId, message: failed });
      }
      logger?.warn("发送消息失败（后台）", error?.message);
    } catch (patchError) {
      logger?.warn("标记发送失败状态出错", patchError.message);
    }
  }

  async function sendConversationReply(conversation, text, user, options = {}) {
    const channel = conversation.channel || "telegram";
    const service = channelServiceFor(conversation);
    if (!service) {
      throw Object.assign(new Error("渠道账号服务未启动，暂时无法发送消息"), { code: "NOT_CONFIGURED" });
    }
    if (!conversation.account_id && !service.configured) {
      throw Object.assign(new Error(channelNotConfiguredMessage(channel)), { code: "NOT_CONFIGURED" });
    }
    return service.sendReply(conversation, text, user, options);
  }

  app.locals.admin = admin;

  app.use((req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; " +
      "style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; " +
      "font-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'"
    );
    if (req.secure) {
      res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    }
    next();
  });

  app.use(express.json({
    limit: "1mb",
    verify: (req, res, buffer) => {
      if (req.originalUrl.startsWith("/webhook/whatsapp")) req.rawBody = buffer;
    }
  }));
  app.use(attachUser(db));

  app.use((req, res, next) => {
    if (!req.user || isSuperAdmin(req.user) || !req.user.groupId) return next();
    if (!req.path.startsWith("/api/")) return next();
    if (["/api/auth/me", "/api/auth/logout"].includes(req.path)) return next();
    const plan = getGroupPlan(db, req.user.groupId);
    if (!plan.expired) return next();
    return res.status(403).json({
      error: `本组服务已于 ${String(plan.expiresAt).slice(0, 10)} 到期，请联系超级管理员续期`,
      planExpired: true
    });
  });

  app.use((req, res, next) => {
    if (!isAdminRole(req.user?.role)) return next();
    if (!req.path.startsWith("/api/")) return next();
    if (["/api/health", "/api/auth/me", "/api/auth/logout", "/api/auth/password"].includes(req.path)) {
      return next();
    }
    const allowlist = getAdminIpAllowlist(db);
    if (!allowlist.length) return next();
    let entries;
    try {
      entries = parseAllowlist(allowlist.join(","));
    } catch {
      return jsonError(res, 500, "管理员 IP 白名单配置无效");
    }
    if (entries.length && !isIpAllowed(req.ip, entries)) {
      return jsonError(res, 403, "当前 IP 不在管理员白名单中");
    }
    next();
  });

  const groupAdminAllowed = new Set(["/api/admin/diagnostics", "/api/admin/system"]);
  app.use((req, res, next) => {
    if (!isGroupAdminUser(req.user)) return next();
    if (!req.path.startsWith("/api/")) return next();
    if (groupAdminAllowed.has(req.path)) return next();
    const blocked = ["/api/admin/", "/api/channels"];
    if (blocked.some(prefix => req.path.startsWith(prefix))) {
      return jsonError(res, 403, "只有超级管理员可以操作渠道和系统设置");
    }
    next();
  });

  const viewerAllowedPaths = new Set([
    "/api/health",
    "/api/auth/me",
    "/api/auth/logout",
    "/api/auth/password",
    "/api/alerts",
    "/api/stats",
    "/api/stats/team-daily",
    "/api/stats/leads",
    "/api/stats/screen",
    "/api/stats/export.csv",
    "/api/duplicates"
  ]);
  app.use((req, res, next) => {
    if (req.user?.role !== "viewer") return next();
    if (!req.path.startsWith("/api/")) return next();
    if (viewerAllowedPaths.has(req.path)) return next();
    // 身份接口和站点联系方式跟数据无关；统计员带着旧 cookie 重新登录不能被拦
    if (req.path.startsWith("/api/auth/")) return next();
    if (req.path === "/api/site/contact") return next();
    if (req.path.startsWith("/api/accounts")) return next();
    if (req.path === "/api/groups") return next();
    return jsonError(res, 403, "统计员账号只能查看统计数据");
  });

  app.use((req, res, next) => {
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
    if (req.path.startsWith("/webhook/")) return next();
    const origin = req.get("origin");
    if (!origin) return next();

    let allowed = false;
    try {
      if (config.publicOrigin) {
        allowed = origin === config.publicOrigin;
      } else {
        allowed = new URL(origin).host === req.get("host");
      }
    } catch {}
    if (!allowed) return jsonError(res, 403, "跨站请求被拒绝");
    next();
  });

  app.get("/api/site/contact", (req, res) => {
    res.json({ contact: site.contact() });
  });

  // 联系方式里填的是链接（如 t.me）时现生成二维码；登录页要能直接取，所以不鉴权
  app.get("/api/site/contact/qr.png", asyncRoute(async (req, res) => {
    const png = await site.qrPng();
    if (!png) return res.status(404).end();
    res.setHeader("content-type", "image/png");
    res.setHeader("cache-control", "public, max-age=3600");
    res.end(png);
  }));

  app.get("/api/health", (req, res) => {
    const telegramBotAccounts = Number(
      db.prepare("SELECT COUNT(*) AS c FROM channel_accounts WHERE channel = 'telegram_bot'").get().c
    );
    res.json({
      ok: true,
      service: "telegram-support-inbox",
      version: VERSION,
      telegramConfigured: Boolean(telegram?.configured) || telegramBotAccounts > 0,
      telegramRunning: Boolean(telegram?.running),
      telegramBotAccounts,
      whatsappConfigured: Boolean(whatsapp?.configured),
      whatsappWebEnabled: Boolean(whatsappWeb?.status?.().enabled),
      whatsappWebConfigured: Boolean(whatsappWeb?.configured),
      whatsappWebRunning: Boolean(whatsappWeb?.running),
      personalAccountsEnabled: Boolean(accounts?.enabled),
      telegramUserEnabled: Boolean(config.telegramUserEnabled),
      translationConfigured: Boolean(translate?.configured?.()),
      aiConfigured: Boolean(ai?.configured?.()),
      aiEnabled: Boolean(ai?.status?.().enabled),
      now: nowIso()
    });
  });

  app.get("/webhook/whatsapp", (req, res) => {
    if (!whatsapp?.configured) return jsonError(res, 503, "WhatsApp 渠道未配置");
    const challenge = whatsapp.verifyWebhook(
      req.query["hub.mode"],
      req.query["hub.verify_token"],
      req.query["hub.challenge"]
    );
    if (!challenge) return jsonError(res, 403, "Webhook 校验失败");
    res.type("text/plain").send(challenge);
  });

  app.post("/webhook/whatsapp", asyncRoute(async (req, res) => {
    if (!whatsapp?.configured) return jsonError(res, 503, "WhatsApp 渠道未配置");
    if (!whatsapp.verifySignature(req.rawBody, req.get("x-hub-signature-256"))) {
      return jsonError(res, 403, "Webhook 签名校验失败");
    }
    const count = await whatsapp.ingestWebhook(req.body);
    logger?.debug(`收到 WhatsApp webhook，处理 ${count} 条消息`);
    res.json({ received: true });
  }));

  app.post("/api/auth/login", (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    if (!loginAllowed(ip)) return jsonError(res, 429, "尝试次数过多，请稍后再试");

    const username = String(req.body?.username || "").trim().slice(0, 64);
    const password = String(req.body?.password || "").slice(0, 256);
    const totpCode = String(req.body?.totpCode || "").replace(/\s/g, "").slice(0, 6);
    if (!username || !password) return jsonError(res, 400, "请输入用户名和密码");

    const user = db.prepare("SELECT * FROM users WHERE username = ?").get(username);
    if (!user || !user.active || !verifyPassword(password, user.password_hash)) {
      return jsonError(res, 401, "用户名或密码错误");
    }

    if (user.totp_enabled) {
      if (!totpCode) {
        return res.status(401).json({ error: "请输入两步验证码", totpRequired: true });
      }
      if (!verifyTotp(user.totp_secret, totpCode)) {
        return res.status(401).json({ error: "两步验证码错误", totpRequired: true });
      }
    }

    if (user.group_id && user.role !== "super_admin") {
      const plan = getGroupPlan(db, user.group_id);
      if (plan.expired) {
        return jsonError(res, 403, `本组服务已于 ${String(plan.expiresAt).slice(0, 10)} 到期，请联系超级管理员续期`);
      }
    }

    loginAttempts.delete(ip);
    const session = createSession(db, user.id, config.sessionDays);
    setSessionCookie(req, res, session.token, config.sessionDays, config);
    audit(db, user.id, "auth.login", "user", user.id, totpCode ? JSON.stringify({ totp: true }) : null);
    res.json({
      user: { ...toPublicUser(user), canDispatch: canDispatch(user), groupReplyLanguage: groupReplyLanguageOf(user) }
    });
  });

  app.post("/api/auth/register", (req, res) => {
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    if (!loginAllowed(ip)) return jsonError(res, 429, "尝试次数过多，请稍后再试");
    try {
      const user = registerWithInvite(db, req.body || {});
      const session = createSession(db, user.id, config.sessionDays);
      setSessionCookie(req, res, session.token, config.sessionDays, config);
      loginAttempts.delete(ip);
      audit(db, user.id, "auth.registered", "user", user.id, JSON.stringify({ groupId: user.group_id }));
      res.status(201).json({
        user: { ...toPublicUser(user), groupReplyLanguage: groupReplyLanguageOf(user) }
      });
    } catch (error) {
      if (error.code === "INVALID") return jsonError(res, 400, error.message);
      if (error.code === "DUPLICATE") return jsonError(res, 409, error.message);
      throw error;
    }
  });

  app.post("/api/auth/logout", (req, res) => {
    const token = getSessionToken(req);
    if (token) destroySession(db, token);
    if (req.user) audit(db, req.user.id, "auth.logout", "user", req.user.id);
    clearSessionCookie(req, res, config);
    res.json({ ok: true });
  });

  app.get("/api/duplicates", requireAuth, (req, res) => {
    const groupId = scopedGroupId(req.user);
    const { duplicates } = duplicateReport(db, groupId);
    const limit = Math.min(Math.max(Number(req.query.limit) || 100, 1), 300);
    res.json({
      total: duplicates.length,
      conversationCount: duplicates.reduce((sum, entry) => sum + entry.conversationCount, 0),
      duplicates: duplicates.slice(0, limit)
    });
  });

  app.get("/api/alerts", requireAuth, (req, res) => {
    res.json({ alerts: app.locals.ops ? app.locals.ops.currentAlerts() : [] });
  });

  app.get("/api/admin/contact", requireSuperAdmin, (req, res) => {
    res.json({ contact: site.contact() });
  });

  app.put("/api/admin/contact", requireSuperAdmin, (req, res) => {
    const contact = site.saveContact(req.body || {});
    audit(db, req.user.id, "site.contact_saved", "settings", "contact", JSON.stringify({
      enabled: contact.enabled,
      telegram: contact.telegram,
      wechat: contact.wechat
    }));
    res.json({ contact });
  });

  app.post("/api/admin/ops/test-notify", requireAdmin, async (req, res) => {
    if (!app.locals.ops) return jsonError(res, 503, "运维服务未启动");
    const result = await app.locals.ops.sendTest();
    audit(db, req.user.id, "ops.test_notify", "ops", "telegram");
    if (!result.sent) return jsonError(res, 400, result.reason || "发送失败");
    res.json({ ok: true });
  });

  app.get("/api/auth/me", requireAuth, (req, res) => {
    const fallbackLimit = Number(config.groupAgentLimit) || 5;
    const plan = req.user.groupId ? getGroupPlan(db, req.user.groupId) : describePlan(null);
    res.json({
      user: { ...req.user, canDispatch: canDispatch(req.user), groupReplyLanguage: groupReplyLanguageOf(req.user) },
      agentLimit: plan.tier ? plan.agentLimit : fallbackLimit,
      plan
    });
  });

  // 自己开关「暂时不接待」：客服去吃饭不用等管理员来点
  app.post("/api/me/accepting", requireAuth, (req, res) => {
    if (!["agent", "admin", "super_admin"].includes(req.user.role)) {
      return jsonError(res, 403, "统计员不接客户，不用设置接待状态");
    }
    const accepting = [true, 1, "1", "true"].includes(req.body?.accepting);
    db.prepare("UPDATE users SET accepting = ?, updated_at = ? WHERE id = ?")
      .run(accepting ? 1 : 0, nowIso(), req.user.id);
    audit(db, req.user.id, accepting ? "user.accepting.resume" : "user.accepting.pause", "user", req.user.id, "{}");
    broadcastPresence();
    res.json({ user: toPublicUser(getUserById(req.user.id)) });
  });

  app.get("/api/translate/config", requireAuth, (req, res) => {
    res.json({ translate: translate?.status?.() || {
      configured: false,
      source: "none",
      provider: "google",
      defaultTarget: "zh-CN",
      languages: []
    } });
  });

  app.post("/api/auth/password", requireAuth, (req, res) => {
    const currentPassword = String(req.body?.currentPassword || "");
    const newPassword = String(req.body?.newPassword || "");
    if (newPassword.length < 8) return jsonError(res, 400, "新密码至少 8 位");

    const row = db.prepare("SELECT password_hash FROM users WHERE id = ?").get(req.user.id);
    if (!row || !verifyPassword(currentPassword, row.password_hash)) {
      return jsonError(res, 400, "当前密码不正确");
    }

    db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(
      hashPassword(newPassword),
      nowIso(),
      req.user.id
    );
    destroyUserSessions(db, req.user.id, req.session?.tokenHash || null);
    audit(db, req.user.id, "auth.password_changed", "user", req.user.id);
    res.json({ ok: true });
  });

  function groupError(res, error) {
    if (error.code === "INVALID") return jsonError(res, 400, error.message);
    if (error.code === "NOT_FOUND") return jsonError(res, 404, error.message);
    if (error.code === "DUPLICATE") return jsonError(res, 409, error.message);
    throw error;
  }

  function groupReplyLanguageOf(user) {
    if (!user?.groupId) return "auto";
    const row = db.prepare("SELECT default_reply_language FROM groups WHERE id = ?").get(user.groupId);
    return row?.default_reply_language || "auto";
  }

  function groupAccessible(req, id) {
    if (isSuperAdmin(req.user)) return true;
    return Boolean(req.user.groupId) && Number(req.user.groupId) === Number(id);
  }

  app.get("/api/groups", requireLeaderOrAdmin, (req, res) => {
    const groups = listGroups(db);
    res.json({
      groups: isSuperAdmin(req.user) ? groups : groups.filter(group => group.id === req.user.groupId)
    });
  });

  app.post("/api/groups", requireSuperAdmin, (req, res) => {
    try {
      res.status(201).json({ group: createGroup(db, req.user, req.body || {}) });
    } catch (error) {
      groupError(res, error);
    }
  });

  app.patch("/api/groups/:id", requireSuperAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分组 ID 不合法");
    try {
      res.json({ group: updateGroup(db, req.user, id, req.body || {}) });
    } catch (error) {
      groupError(res, error);
    }
  });

  app.put("/api/groups/:id/plan", requireSuperAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分组 ID 不合法");
    try {
      res.json({ group: setGroupPlan(db, req.user, id, req.body || {}) });
    } catch (error) {
      groupError(res, error);
    }
  });

  app.post("/api/groups/:id/leader", requireSuperAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分组 ID 不合法");
    const raw = req.body?.userId;
    if (raw !== null && raw !== undefined && raw !== "" && !parseId(raw)) {
      return jsonError(res, 400, "账号 ID 不合法");
    }
    try {
      res.json({ group: setGroupLeader(db, req.user, id, raw === undefined ? null : raw) });
    } catch (error) {
      groupError(res, error);
    }
  });

  app.delete("/api/groups/:id", requireSuperAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分组 ID 不合法");
    try {
      res.json({ result: deleteGroup(db, req.user, id, req.body || {}) });
    } catch (error) {
      groupError(res, error);
    }
  });

  app.get("/api/groups/:id/assignment", requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分组 ID 不合法");
    if (!groupAccessible(req, id)) return jsonError(res, 403, "只能查看本组的分配规则");
    res.json({ assignment: readGroupAssignment(db, id, config) });
  });

  app.put("/api/groups/:id/assignment", requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分组 ID 不合法");
    if (isSuperAdmin(req.user)) {
      return jsonError(res, 403, "组内接待规则由本组组长设置");
    }
    if (!groupAccessible(req, id)) return jsonError(res, 403, "只能设置本组的分配规则");
    try {
      res.json({ assignment: saveGroupAssignment(db, req.user, id, req.body || {}) });
    } catch (error) {
      groupError(res, error);
    }
  });

  app.put("/api/groups/:id/reply-language", requireLeaderOrAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分组 ID 不合法");
    if (!groupAccessible(req, id)) return jsonError(res, 403, "只能设置本组的默认回复语言");
    try {
      res.json({ group: setGroupReplyLanguage(db, req.user, id, req.body?.language) });
    } catch (error) {
      groupError(res, error);
    }
  });

  // 本组地区由组长自己设：客户没手机号时按它算客户当地时间
  app.put("/api/groups/:id/region", requireLeaderOrAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分组 ID 不合法");
    if (!groupAccessible(req, id)) return jsonError(res, 403, "只能设置本组的地区");
    try {
      res.json({ group: setGroupRegion(db, req.user, id, req.body?.region) });
    } catch (error) {
      groupError(res, error);
    }
  });

  app.get("/api/groups/:id/invites", requireSuperAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分组 ID 不合法");
    if (!getGroup(db, id)) return jsonError(res, 404, "分组不存在");
    res.json({ invites: listInvites(db, id) });
  });

  app.post("/api/groups/:id/invites", requireSuperAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分组 ID 不合法");
    try {
      res.status(201).json({
        invite: createInvite(db, req.user, id, { asLeader: Boolean(req.body?.asLeader) })
      });
    } catch (error) {
      groupError(res, error);
    }
  });

  app.delete("/api/invites/:id", requireSuperAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "邀请码 ID 不合法");
    try {
      res.json(revokeInvite(db, req.user, id));
    } catch (error) {
      groupError(res, error);
    }
  });

  app.get("/api/users", requireLeaderOrAdmin, (req, res) => {
    const includeInactive = req.query.includeInactive === "1";
    const groupId = scopedGroupId(req.user);
    const where = [];
    const params = [];
    if (!includeInactive) where.push("u.active = 1");
    if (groupId) {
      where.push("u.group_id = ?");
      params.push(groupId);
    } else if (!isSuperAdmin(req.user) && !req.user.groupId) {
      // 没被加入分组的组长级用户只能看到自己
      where.push("u.id = ?");
      params.push(req.user.id);
    }
    const rows = db.prepare(
      `SELECT u.id, u.username, u.display_name, u.role, u.active, u.accepting, u.group_id,
              g.name AS group_name,
              u.ai_allowed, u.ai_enabled, u.ai_mode, u.totp_enabled, u.created_at,
              (SELECT COUNT(*) FROM channel_accounts a WHERE a.owner_id = u.id) AS account_count,
              (SELECT COUNT(*) FROM conversations c
                WHERE c.assignee_id = u.id AND c.status != 'closed') AS active_conversation_count
       FROM users u
       LEFT JOIN groups g ON g.id = u.group_id
       ${where.length ? "WHERE " + where.join(" AND ") : ""}
       ORDER BY u.active DESC, u.role DESC, u.display_name ASC`
    ).all(...params);
    // capacity：这个客服按当前规则还能同时接待几个，前端派单下拉用它判断"已满"
    const onlineIds = broadcaster?.onlineUserIds?.() || new Set();
    res.json({
      users: rows.map(row => ({
        ...toPublicUser(row),
        capacity: capacityLimitFor(db, config, row),
        online: onlineIds.has(Number(row.id))
      }))
    });
  });

  app.post("/api/users", requireAdmin, (req, res) => {
    const username = String(req.body?.username || "").trim();
    const displayName = String(req.body?.displayName || "").trim();
    const password = String(req.body?.password || "");
    const superAdmin = isSuperAdmin(req.user);
    const requestedRole = String(req.body?.role || "agent");
    const role = superAdmin
      ? requestedRole
      : (["agent", "viewer"].includes(requestedRole) ? requestedRole : "agent");
    const groupId = superAdmin
      ? (req.body?.groupId ? parseId(req.body.groupId) : null)
      : req.user.groupId;
    const aiAllowed = [true, 1, "1", "true"].includes(req.body?.aiAllowed);
    const effectiveAiAllowed = ["admin", "super_admin"].includes(role) ? true : role === "viewer" ? false : aiAllowed;

    if (!/^[A-Za-z0-9_.-]{3,32}$/.test(username)) {
      return jsonError(res, 400, "用户名需为 3-32 位字母、数字、下划线、点或短横线");
    }
    if (!displayName || displayName.length > 40) {
      return jsonError(res, 400, "显示名称需为 1-40 个字符");
    }
    if (password.length < 8) return jsonError(res, 400, "密码至少 8 位");
    if (!["super_admin", "admin", "agent", "viewer"].includes(role)) return jsonError(res, 400, "角色不合法");
    if (role === "super_admin" && !superAdmin) return jsonError(res, 403, "只有超级管理员可以创建超级管理员");
    if (groupId && !db.prepare("SELECT id FROM groups WHERE id = ?").get(groupId)) {
      return jsonError(res, 400, "分组不存在");
    }
    if (!superAdmin) {
      const plan = getGroupPlan(db, groupId);
      if (role === "agent") {
        const limit = agentLimitFor(db, groupId, Number(config.groupAgentLimit) || 5);
        const count = Number(
          db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'agent' AND active = 1 AND group_id = ?").get(groupId).c
        );
        if (count >= limit) {
          const scope = plan.tier
            ? `本组套餐为 ${plan.tier} 个客服席位（含管理员 1 席，可建 ${limit} 个客服）`
            : `本组客服上限 ${limit} 个`;
          return jsonError(res, 409, `本组客服已有 ${count} 个，${scope}；要加人请让超级管理员升级套餐`);
        }
      }
      if (role === "viewer") {
        const viewerLimit = viewerLimitFor(db, groupId);
        const viewerCount = Number(
          db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'viewer' AND active = 1 AND group_id = ?").get(groupId).c
        );
        if (viewerCount >= viewerLimit) {
          return jsonError(res, 409, `本组统计员上限 ${viewerLimit} 个，已有 ${viewerCount} 个；要加请让超级管理员调整套餐`);
        }
      }
    }

    const now = nowIso();
    try {
      const result = db.prepare(
        `INSERT INTO users
           (username, display_name, password_hash, role, active, ai_allowed, ai_enabled, ai_mode, group_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, 0, 'auto', ?, ?, ?)`
      ).run(username, displayName, hashPassword(password), role, effectiveAiAllowed ? 1 : 0, groupId, now, now);
      const user = getUserById(Number(result.lastInsertRowid));
      // 直接建组长时一并设为本组组长，否则分组卡片上没有管理员、组长也管不了本组。
      if (superAdmin && role === "admin" && groupId) setGroupLeader(db, req.user, groupId, user.id);
      audit(db, req.user.id, "user.created", "user", user.id, JSON.stringify({ username, role, groupId, aiAllowed: effectiveAiAllowed }));
      res.status(201).json({ user: toPublicUser(user) });
    } catch (error) {
      if (String(error.message).includes("UNIQUE")) {
        return jsonError(res, 409, "用户名已存在");
      }
      throw error;
    }
  });

  app.patch("/api/users/:id", requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    const target = id ? getUserById(id) : null;
    if (!target) return jsonError(res, 404, "用户不存在");
    if (!isSuperAdmin(req.user)) {
      if (target.group_id !== req.user.groupId) return jsonError(res, 403, "只能管理本组成员");
      if (!["agent", "viewer"].includes(target.role)) return jsonError(res, 403, "只能管理本组的客服和统计员");
      if (req.body?.role !== undefined && !["agent", "viewer"].includes(String(req.body.role))) {
        return jsonError(res, 403, "管理员只能把成员设为客服或统计员");
      }
      if (req.body?.groupId !== undefined) return jsonError(res, 403, "管理员不能修改成员分组");
    }

    const nextDisplayName = req.body?.displayName !== undefined
      ? String(req.body.displayName).trim()
      : target.display_name;
    const nextRole = req.body?.role !== undefined ? String(req.body.role) : target.role;
    const nextActive = req.body?.active !== undefined
      ? [true, 1, "1", "true"].includes(req.body.active)
      : Boolean(target.active);
    // 暂时不接待：只影响自动派单，手上已经接的会话不回收
    const nextAccepting = req.body?.accepting !== undefined
      ? [true, 1, "1", "true"].includes(req.body.accepting)
      : target.accepting !== 0;
    const requestedAiAllowed = req.body?.aiAllowed !== undefined
      ? [true, 1, "1", "true"].includes(req.body.aiAllowed)
      : Boolean(target.ai_allowed);
    const nextAiAllowed = nextRole === "admin" ? true : nextRole === "viewer" ? false : requestedAiAllowed;
    const nextAiEnabled = nextAiAllowed && nextActive && nextRole !== "viewer"
      ? Boolean(target.ai_enabled)
      : false;

    if (!nextDisplayName || nextDisplayName.length > 40) {
      return jsonError(res, 400, "显示名称需为 1-40 个字符");
    }
    if (!["super_admin", "admin", "agent", "viewer"].includes(nextRole)) return jsonError(res, 400, "角色不合法");
    if (nextRole === "super_admin" && !isSuperAdmin(req.user)) {
      return jsonError(res, 403, "只有超级管理员可以授予超级管理员");
    }
    if (target.id === req.user.id && !nextActive) {
      return jsonError(res, 400, "不能停用当前登录账号");
    }
    if (!isSuperAdmin(req.user) && nextActive) {
      const becomingAgent = nextRole === "agent" && !(target.role === "agent" && target.active);
      const becomingViewer = nextRole === "viewer" && !(target.role === "viewer" && target.active);
      if (becomingAgent) {
        const limit = agentLimitFor(db, target.group_id, Number(config.groupAgentLimit) || 5);
        const count = Number(
          db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'agent' AND active = 1 AND group_id = ?")
            .get(target.group_id).c
        );
        if (count >= limit) {
          return jsonError(res, 409, `本组客服已有 ${count} 个，本组套餐可建 ${limit} 个客服；要加人请让超级管理员升级套餐`);
        }
      }
      if (becomingViewer) {
        const viewerLimit = viewerLimitFor(db, target.group_id);
        const viewerCount = Number(
          db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'viewer' AND active = 1 AND group_id = ?")
            .get(target.group_id).c
        );
        if (viewerCount >= viewerLimit) {
          return jsonError(res, 409, `本组统计员上限 ${viewerLimit} 个，已有 ${viewerCount} 个；要加请让超级管理员调整套餐`);
        }
      }
    }

    if (isAdminRole(target.role) && target.active && (!isAdminRole(nextRole) || !nextActive)) {
      const activeAdmins = Number(
        db.prepare("SELECT COUNT(*) AS c FROM users WHERE role IN ('admin', 'super_admin') AND active = 1").get().c
      );
      if (activeAdmins <= 1) return jsonError(res, 400, "至少保留一个启用的管理员");
    }

    db.prepare(
      `UPDATE users
       SET display_name = ?, role = ?, active = ?, accepting = ?, ai_allowed = ?, ai_enabled = ?, updated_at = ?
       WHERE id = ?`
    ).run(
      nextDisplayName,
      nextRole,
      nextActive ? 1 : 0,
      nextAccepting ? 1 : 0,
      nextAiAllowed ? 1 : 0,
      nextAiEnabled ? 1 : 0,
      nowIso(),
      id
    );

    if (!nextActive || nextRole === "viewer") {
      if (!nextActive) destroyUserSessions(db, id);
      db.prepare(
        "UPDATE conversations SET assignee_id = NULL, assigned_at = NULL, updated_at = ? WHERE assignee_id = ?"
      ).run(nowIso(), id);
    }
    audit(db, req.user.id, "user.updated", "user", id, JSON.stringify({
      displayName: nextDisplayName,
      role: nextRole,
      active: nextActive,
      accepting: nextAccepting,
      aiAllowed: nextAiAllowed
    }));
    broadcastPresence();
    res.json({ user: toPublicUser(getUserById(id)) });
  });

  app.post("/api/users/:id/password", requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    const target = id ? getUserById(id) : null;
    if (!target) return jsonError(res, 404, "用户不存在");
    if (!isSuperAdmin(req.user)) {
      if (target.group_id !== req.user.groupId) return jsonError(res, 403, "只能管理本组成员");
      if (!["agent", "viewer"].includes(target.role)) return jsonError(res, 403, "只能重置本组客服和统计员的密码");
    }

    const password = String(req.body?.password || "");
    if (password.length < 8) return jsonError(res, 400, "密码至少 8 位");

    db.prepare("UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?").run(
      hashPassword(password),
      nowIso(),
      id
    );
    destroyUserSessions(db, id, target.id === req.user.id ? req.session?.tokenHash || null : null);
    audit(db, req.user.id, "user.password_reset", "user", id);
    res.json({ ok: true });
  });

  app.delete("/api/users/:id", requireSuperAdmin, (req, res) => {
    const id = parseId(req.params.id);
    const target = id ? getUserById(id) : null;
    if (!target) return jsonError(res, 404, "用户不存在");
    if (target.id === req.user.id) return jsonError(res, 400, "不能删除当前登录账号");
    if (["admin", "super_admin"].includes(target.role) && target.active) {
      const activeAdmins = Number(
        db.prepare("SELECT COUNT(*) AS c FROM users WHERE role IN ('admin', 'super_admin') AND active = 1").get().c
      );
      if (activeAdmins <= 1) return jsonError(res, 400, "至少保留一个启用的管理员");
    }
    const accountCount = Number(
      db.prepare("SELECT COUNT(*) AS c FROM channel_accounts WHERE owner_id = ?").get(id).c
    );
    if (accountCount > 0) {
      return jsonError(res, 409, "该员工名下还有渠道账号，请先在「管理 → 渠道账号」删除或迁移账号");
    }

    const now = nowIso();
    let unassignedConversations = 0;
    withTransaction(db, () => {
      unassignedConversations = Number(
        db.prepare("UPDATE conversations SET assignee_id = NULL, assigned_at = NULL, updated_at = ? WHERE assignee_id = ?")
          .run(now, id).changes
      );
      destroyUserSessions(db, id);
      db.prepare("DELETE FROM users WHERE id = ?").run(id);
    });
    audit(db, req.user.id, "user.deleted", "user", id, JSON.stringify({
      username: target.username,
      displayName: target.display_name,
      unassignedConversations
    }));
    res.json({ ok: true, id, unassignedConversations });
  });

  app.post("/api/users/:id/logout", requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    const target = id ? getUserById(id) : null;
    if (!target) return jsonError(res, 404, "用户不存在");
    if (target.id === req.user.id) {
      return jsonError(res, 400, "不能强制下线当前登录账号");
    }
    destroyUserSessions(db, id);
    audit(db, req.user.id, "user.force_logout", "user", id);
    res.json({ ok: true });
  });

  app.get("/api/admin/assignment", requireAdmin, (req, res) => {
    res.json({ assignment: readSettings(db, config) });
  });

  app.post("/api/admin/assignment", requireAdmin, (req, res) => {
    const body = req.body || {};
    const settings = saveSettings(db, {
      enabled: Boolean(body.enabled),
      strategy: String(body.strategy || "least_active"),
      maxActive: body.maxActive === undefined || body.maxActive === "" ? 1 : Number(body.maxActive),
      onlineOnly: Boolean(body.onlineOnly),
      rules: body.rules,
      escalateMinutes: body.escalateMinutes
    });
    audit(db, req.user.id, "assignment.settings_updated", "settings", "assignment", JSON.stringify(settings));
    res.json({ assignment: settings });
  });

  app.get("/api/admin/support-links", requireAdmin, (req, res) => {
    res.json({ support: buildSupportLinks(readSupportLinks(db, config)) });
  });

  app.post("/api/admin/support-links", requireAdmin, (req, res) => {
    try {
      const support = saveSupportLinks(db, req.body || {});
      audit(db, req.user.id, "support.links_updated", "settings", "support", JSON.stringify({
        whatsappNumber: support.whatsappNumber,
        telegramTarget: support.telegramTarget
      }));
      res.json({ support });
    } catch (error) {
      if (error.code === "VALIDATION") return jsonError(res, 400, error.message);
      throw error;
    }
  });

  app.get("/api/admin/support-image", requireAdmin, (req, res) => {
    const support = buildSupportLinks(readSupportLinks(db, config));
    const image = readSupportImage(db, config);
    const stale = Boolean(image.imageUrl) && (
      image.links.whatsappUrl !== support.whatsappUrl ||
      image.links.telegramUrl !== support.telegramUrl
    );
    res.json({ support, image: { ...image, stale } });
  });

  app.post(
    "/api/admin/support-image",
    requireAdmin,
    express.raw({
      type: ["image/png", "image/jpeg", "image/jpg", "image/webp"],
      limit: MAX_SUPPORT_IMAGE_BYTES
    }),
    (req, res) => {
      try {
        let hotspots = [];
        const rawHotspots = req.get("x-hotspots") || "";
        if (rawHotspots) {
          let decoded = rawHotspots;
          try { decoded = decodeURIComponent(rawHotspots); } catch {}
          hotspots = JSON.parse(decoded);
        }
        const support = buildSupportLinks(readSupportLinks(db, config));
        const image = saveSupportImage(db, config, {
          buffer: req.body,
          hotspots,
          links: support
        });
        audit(db, req.user.id, "support.image_updated", "settings", "support", JSON.stringify({
          mimeType: image.mimeType,
          hotspots: image.hotspots.length
        }));
        res.json({ support, image: { ...image, stale: false } });
      } catch (error) {
        if (error.code === "VALIDATION" || error instanceof SyntaxError) {
          return jsonError(res, 400, error.message || "图片数据无效");
        }
        throw error;
      }
    }
  );

  app.delete("/api/admin/support-image", requireAdmin, (req, res) => {
    const image = clearSupportImage(db, config);
    audit(db, req.user.id, "support.image_cleared", "settings", "support");
    res.json({ support: buildSupportLinks(readSupportLinks(db, config)), image });
  });

  app.get("/api/admin/share-cards", requireAdmin, (req, res) => {
    res.json({ cards: listShareCards(db) });
  });

  app.get("/api/share-cards", requireStaff, (req, res) => {
    res.json({ cards: listShareCards(db) });
  });

  app.get("/api/share-cards/:id/qr", requireStaff, asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? getShareCardById(db, id) : null;
    if (!row) return jsonError(res, 404, "分享卡不存在");
    const card = publicCard(row);
    const shareUrl = `${requestOrigin(req, config)}${card.sharePath}`;
    const qrDataUrl = await shareCardQrDataUrl(shareUrl);
    res.json({ shareUrl, qrDataUrl });
  }));

  app.post(
    "/api/admin/share-cards",
    requireAdmin,
    express.raw({
      type: ["image/png", "image/jpeg", "image/jpg", "image/webp"],
      limit: MAX_SHARE_CARD_BYTES
    }),
    (req, res) => {
      const rawChannel = String(req.get("x-channel") || "").toLowerCase();
      const channel = rawChannel === "whatsapp" || rawChannel === "wa"
        ? "whatsapp"
        : rawChannel === "telegram" || rawChannel === "tg"
          ? "telegram"
          : "";
      if (!channel) return jsonError(res, 400, "请选择分享卡渠道");
      const support = buildSupportLinks(readSupportLinks(db, config));
      const targetUrl = channel === "whatsapp" ? support.whatsappUrl : support.telegramUrl;
      try {
        const card = createShareCard(db, config, {
          buffer: req.body,
          channel,
          targetUrl,
          createdBy: req.user.id
        });
        audit(db, req.user.id, "share_card.created", "share_card", String(card.id), JSON.stringify({
          code: card.code,
          channel: card.channel
        }));
        res.status(201).json({ card });
      } catch (error) {
        if (error.code === "VALIDATION") return jsonError(res, 400, error.message);
        throw error;
      }
    }
  );

  app.get("/api/admin/share-cards/:id/qr", requireAdmin, asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? getShareCardById(db, id) : null;
    if (!row) return jsonError(res, 404, "分享卡不存在");
    const card = publicCard(row);
    const shareUrl = `${requestOrigin(req, config)}${card.sharePath}`;
    const qrDataUrl = await shareCardQrDataUrl(shareUrl);
    res.json({ shareUrl, qrDataUrl });
  }));

  app.delete("/api/admin/share-cards/:id", requireAdmin, (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "分享卡编号不正确");
    const removed = deleteShareCard(db, config, id);
    if (!removed) return jsonError(res, 404, "分享卡不存在");
    audit(db, req.user.id, "share_card.deleted", "share_card", String(id));
    res.json({ ok: true });
  });

  // 自动回复：客户不在线时（默认）自动回一句。内容只有超管能改，员工只能开/关
  app.get("/api/admin/auto-reply", requireAdmin, (req, res) => {
    if (!autoReply) return jsonError(res, 503, "自动回复服务不可用");
    res.json({ autoReply: autoReply.status() });
  });

  // 员工（客服/组长/超管）都能读状态：开关按钮要显示「现在会不会自动回」
  app.get("/api/auto-reply", requireStaff, (req, res) => {
    if (!autoReply) return jsonError(res, 503, "自动回复服务不可用");
    res.json({ autoReply: autoReply.status(), canEdit: isSuperAdmin(req.user) });
  });

  app.post("/api/admin/auto-reply", requireSuperAdmin, (req, res) => {
    if (!autoReply) return jsonError(res, 503, "自动回复服务不可用");
    try {
      const saved = autoReply.save({
        enabled: req.body?.enabled,
        text: req.body?.text,
        trigger: req.body?.trigger,
        cooldownMinutes: req.body?.cooldownMinutes,
        followPresence: req.body?.followPresence
      });
      audit(db, req.user.id, "auto_reply.updated", "setting", "auto_reply",
        JSON.stringify({
          enabled: saved.enabled,
          trigger: saved.trigger,
          cooldownMinutes: saved.cooldownMinutes,
          followPresence: saved.followPresence
        }));
      broadcastAutoReplyState();
      res.json({ autoReply: saved });
    } catch (error) {
      if (error instanceof Error && error.code) return jsonError(res, 400, error.message);
      throw error;
    }
  });

  // 员工自己开/关自动回复：on / off / auto（跟着在线人数走）
  app.post("/api/auto-reply/switch", requireStaff, (req, res) => {
    if (!autoReply) return jsonError(res, 503, "自动回复服务不可用");
    try {
      const saved = autoReply.setStaffSwitch(req.body?.state, req.user);
      audit(db, req.user.id, "auto_reply.switched", "setting", "auto_reply", String(saved.staffSwitch || ""));
      broadcastAutoReplyState();
      res.json({ autoReply: saved, canEdit: isSuperAdmin(req.user) });
    } catch (error) {
      if (error instanceof Error && error.code) return jsonError(res, 400, error.message);
      throw error;
    }
  });

  app.get("/api/admin/translate", requireAdmin, (req, res) => {
    res.json({ translate: translate?.status?.() || { configured: false, source: "none", provider: "google", languages: [] } });
  });

  app.post("/api/admin/translate", requireAdmin, asyncRoute(async (req, res) => {
    const provider = String(req.body?.provider || "").trim();
    const apiKey = String(req.body?.apiKey || "").trim();
    if (!provider && !apiKey) return jsonError(res, 400, "请输入 Google 翻译 API Key 或选择翻译通道");
    if (!translate) return jsonError(res, 503, "翻译服务不可用");
    if (provider) {
      try {
        translate.saveProvider(provider);
      } catch (error) {
        return jsonError(res, 400, error.message || "不支持的翻译通道");
      }
      audit(db, req.user.id, "translate.provider_updated", "channel", "google_translate", provider);
    }
    if (apiKey) {
      if (!translate.verifyKey) return jsonError(res, 503, "翻译服务不可用");
      try {
        await translate.verifyKey(apiKey);
      } catch (error) {
        const status = error.code === "TRANSLATION_NETWORK" ? 502 : 400;
        return jsonError(res, status, error.message || "Google 翻译 API Key 验证失败");
      }
      translate.saveApiKey(apiKey);
      audit(db, req.user.id, "translate.credentials_updated", "channel", "google_translate");
    }
    res.json({ translate: translate.status() });
  }));

  app.delete("/api/admin/translate", requireAdmin, (req, res) => {
    translate?.clearApiKey?.();
    audit(db, req.user.id, "translate.credentials_cleared", "channel", "google_translate");
    res.json({ translate: translate?.status?.() || { configured: false, source: "none", provider: "google", languages: [] } });
  });

  app.get("/api/admin/ai", requireAdmin, (req, res) => {
    if (!ai) return jsonError(res, 503, "AI 服务不可用");
    res.json({ ai: ai.status() });
  });

  app.post("/api/admin/ai", requireAdmin, (req, res) => {
    if (!ai) return jsonError(res, 503, "AI 服务不可用");
    try {
      const settings = ai.saveSettings(req.body || {});
      audit(db, req.user.id, "ai.settings_updated", "settings", "ai", JSON.stringify({
        enabled: settings.enabled,
        baseUrl: settings.baseUrl,
        model: settings.model,
        defaultMode: settings.defaultMode
      }));
      res.json({ ai: settings });
    } catch (error) {
      return jsonError(res, error.code === "INVALID_INPUT" ? 400 : 400, error.message || "AI 配置保存失败");
    }
  });

  app.post("/api/admin/ai/test", requireAdmin, asyncRoute(async (req, res) => {
    if (!ai) return jsonError(res, 503, "AI 服务不可用");
    try {
      const result = await ai.testConnection();
      audit(db, req.user.id, "ai.connection_tested", "settings", "ai");
      res.json({ test: result });
    } catch (error) {
      const status = error.code === "NOT_CONFIGURED" ? 400 : 502;
      return jsonError(res, status, error.message || "AI 连接测试失败");
    }
  }));

  app.delete("/api/admin/ai", requireAdmin, (req, res) => {
    if (!ai) return jsonError(res, 503, "AI 服务不可用");
    const settings = ai.clearApiKey();
    audit(db, req.user.id, "ai.credentials_cleared", "settings", "ai");
    res.json({ ai: settings });
  });

  app.get("/api/ai/preferences", requireAuth, (req, res) => {
    res.json({
      ai: ai?.preferencesFor?.(req.user.id) || {
        configured: false,
        globalEnabled: false,
        allowed: false,
        enabled: false,
        mode: "auto",
        reason: "not_configured",
        modes: []
      }
    });
  });

  app.patch("/api/ai/preferences", requireAuth, (req, res) => {
    if (!ai) return jsonError(res, 503, "AI 服务不可用");
    try {
      const preferences = ai.savePreferences(req.user.id, req.body || {});
      audit(db, req.user.id, "ai.preferences_updated", "user", req.user.id, JSON.stringify({
        enabled: preferences.enabled,
        mode: preferences.mode
      }));
      broadcaster?.broadcast?.({
        type: "ai.preferences_updated",
        user: toPublicUser(getUserById(req.user.id))
      });
      res.json({ ai: preferences });
    } catch (error) {
      const status = error.code === "FORBIDDEN" ? 403 : 400;
      return jsonError(res, status, error.message || "AI 设置保存失败");
    }
  });

  app.get("/api/admin/telegram", requireAdmin, asyncRoute(async (req, res) => {
    let bot = null;
    let warning = null;
    if (telegram?.configured) {
      try {
        bot = await telegram.getBotInfo();
      } catch (error) {
        warning = error.message;
      }
    }
    res.json({
      telegram: {
        configured: Boolean(telegram?.configured),
        running: Boolean(telegram?.running),
        source: telegram?.tokenSource || "none",
        bot,
        warning
      }
    });
  }));

  app.post("/api/admin/telegram", requireAdmin, asyncRoute(async (req, res) => {
    if (legacyTelegramBotMigrated()) return jsonError(res, 409, "Telegram Bot 已迁移到渠道账号池，请在「管理 → 渠道账号」中操作");
    const token = String(req.body?.token || "").trim();
    if (!token) return jsonError(res, 400, "请输入 Telegram Bot Token");
    if (token.length > 200) return jsonError(res, 400, "Telegram Bot Token 过长");

    let bot;
    try {
      bot = await telegram.validateToken(token);
    } catch (error) {
      const status = error.code === "NETWORK_ERROR" ? 502 : 400;
      return jsonError(res, status, error.message);
    }

    try {
      await telegram.updateToken(token);
    } catch (error) {
      logger?.error("保存 Telegram Token 失败", error.message);
      return jsonError(res, 500, "Token 已验证，但启动接收消息失败，请检查服务日志");
    }

    audit(db, req.user.id, "telegram.token_updated", "channel", "telegram", JSON.stringify({
      botUsername: bot.username || null,
      botId: bot.id
    }));
    res.json({
      ok: true,
      telegram: {
        configured: Boolean(telegram.configured),
        running: Boolean(telegram.running),
        source: telegram.tokenSource || "none",
        bot
      }
    });
  }));

  app.delete("/api/admin/telegram", requireAdmin, asyncRoute(async (req, res) => {
    if (legacyTelegramBotMigrated()) return jsonError(res, 409, "Telegram Bot 已迁移到渠道账号池，请在「管理 → 渠道账号」中操作");
    try {
      await telegram.updateToken("");
    } catch (error) {
      logger?.error("清除 Telegram Token 失败", error.message);
      return jsonError(res, 500, "清除 Telegram Token 失败，请检查服务日志");
    }

    audit(db, req.user.id, "telegram.token_cleared", "channel", "telegram");
    res.json({
      ok: true,
      telegram: {
        configured: false,
        running: false,
        source: "none",
        bot: null
      }
    });
  }));

  app.get("/api/admin/whatsapp", requireAdmin, asyncRoute(async (req, res) => {
    let info = null;
    let warning = null;
    if (whatsapp?.configured) {
      try {
        info = await whatsapp.getInfo();
      } catch (error) {
        warning = error.message;
      }
    }
    res.json({
      whatsapp: {
        configured: Boolean(whatsapp?.configured),
        source: whatsapp?.source || "none",
        phoneNumberId: whatsapp?.phoneNumberId || "",
        hasVerifyToken: Boolean(whatsapp?.hasVerifyToken),
        hasAppSecret: Boolean(whatsapp?.hasAppSecret),
        info,
        warning
      }
    });
  }));

  app.post("/api/admin/whatsapp", requireAdmin, asyncRoute(async (req, res) => {
    const token = String(req.body?.token || "").trim();
    const phoneNumberId = String(req.body?.phoneNumberId || "").trim();
    const verifyToken = String(req.body?.verifyToken || "").trim();
    const appSecret = String(req.body?.appSecret || "").trim();

    if (!phoneNumberId) return jsonError(res, 400, "请填写 WhatsApp Phone Number ID");

    let info;
    try {
      info = await whatsapp.updateCredentials({ token, phoneNumberId, verifyToken, appSecret });
    } catch (error) {
      const status = error.code === "NETWORK_ERROR" ? 502 : 400;
      return jsonError(res, status, error.message);
    }

    audit(db, req.user.id, "whatsapp.credentials_updated", "channel", "whatsapp", JSON.stringify({
      phoneNumberId: whatsapp.phoneNumberId,
      hasVerifyToken: Boolean(whatsapp.hasVerifyToken),
      hasAppSecret: Boolean(whatsapp.hasAppSecret)
    }));
    res.json({
      ok: true,
      whatsapp: {
        configured: Boolean(whatsapp.configured),
        source: whatsapp.source || "none",
        phoneNumberId: whatsapp.phoneNumberId || "",
        hasVerifyToken: Boolean(whatsapp.hasVerifyToken),
        hasAppSecret: Boolean(whatsapp.hasAppSecret),
        info
      }
    });
  }));

  app.delete("/api/admin/whatsapp", requireAdmin, asyncRoute(async (req, res) => {
    whatsapp.clearCredentials();
    audit(db, req.user.id, "whatsapp.credentials_cleared", "channel", "whatsapp");
    res.json({
      ok: true,
      whatsapp: {
        configured: false,
        source: "none",
        phoneNumberId: "",
        hasVerifyToken: false,
        hasAppSecret: false,
        info: null
      }
    });
  }));

  app.get("/api/admin/whatsapp-web", requireAdmin, (req, res) => {
    if (!whatsappWeb) return jsonError(res, 503, "WhatsApp 渠道账号服务未启动");
    res.json({ whatsappWeb: whatsappWeb.status() });
  });

  app.post("/api/admin/whatsapp-web/login", requireAdmin, asyncRoute(async (req, res) => {
    if (legacyWhatsAppMigrated()) return jsonError(res, 409, "WhatsApp 个人号已迁移到渠道账号池，请在「管理 → 渠道账号」中操作");
    if (!whatsappWeb) return jsonError(res, 503, "WhatsApp 渠道账号服务未启动");
    try {
      const result = await whatsappWeb.beginLogin();
      audit(db, req.user.id, "whatsapp_web.login_started", "channel", "whatsapp_web");
      res.json({ ok: true, whatsappWeb: result });
    } catch (error) {
      const status = error.code === "NOT_CONFIGURED" ? 400 : 502;
      return jsonError(res, status, error.message || "启动 WhatsApp 个人号登录失败");
    }
  }));

  app.post("/api/admin/whatsapp-web/logout", requireAdmin, asyncRoute(async (req, res) => {
    if (legacyWhatsAppMigrated()) return jsonError(res, 409, "WhatsApp 个人号已迁移到渠道账号池，请在「管理 → 渠道账号」中操作");
    if (!whatsappWeb) return jsonError(res, 503, "WhatsApp 渠道账号服务未启动");
    try {
      const result = await whatsappWeb.logout();
      audit(db, req.user.id, "whatsapp_web.logged_out", "channel", "whatsapp_web");
      res.json({ ok: true, whatsappWeb: result });
    } catch (error) {
      return jsonError(res, 502, error.message || "退出 WhatsApp 个人号失败");
    }
  }));

  app.post("/api/admin/whatsapp-web/reconnect", requireAdmin, asyncRoute(async (req, res) => {
    if (legacyWhatsAppMigrated()) return jsonError(res, 409, "WhatsApp 个人号已迁移到渠道账号池，请在「管理 → 渠道账号」中操作");
    if (!whatsappWeb) return jsonError(res, 503, "WhatsApp 渠道账号服务未启动");
    try {
      await whatsappWeb.stop();
      await whatsappWeb.start();
      audit(db, req.user.id, "whatsapp_web.reconnected", "channel", "whatsapp_web");
      res.json({ ok: true, whatsappWeb: whatsappWeb.status() });
    } catch (error) {
      return jsonError(res, 502, error.message || "重连 WhatsApp 个人号失败");
    }
  }));

  app.get("/api/admin/system", requireAdmin, (req, res) => {
    res.json({ system: admin.systemStatus(req.user) });
  });

  app.get("/api/admin/audit", requireAdmin, (req, res) => {
    res.json({ audit: admin.listAudit({
      limit: req.query.limit,
      offset: req.query.offset,
      action: req.query.action,
      userId: req.query.userId
    }) });
  });

  app.get("/api/admin/backups", requireAdmin, (req, res) => {
    res.json({ backups: admin.listBackups() });
  });

  app.post("/api/admin/backups", requireAdmin, (req, res) => {
    try {
      const backup = admin.createBackup();
      audit(db, req.user.id, "data.backup_created", "backup", backup.name, JSON.stringify({ size: backup.size }));
      res.status(201).json({ backup });
    } catch (error) {
      logger?.error("创建备份失败", error.message);
      return jsonError(res, 500, "创建备份失败：" + (error.message || "未知错误"));
    }
  });

  app.get("/api/admin/backups/:name/download", requireAdmin, (req, res) => {
    const file = admin.backupPath(req.params.name);
    if (!file) return jsonError(res, 404, "备份不存在");
    audit(db, req.user.id, "data.backup_downloaded", "backup", req.params.name);
    res.download(file, req.params.name);
  });

  app.get("/api/admin/export/conversations.csv", requireAdmin, (req, res) => {
    const csv = admin.exportConversationsCsv();
    audit(db, req.user.id, "data.conversations_exported", "data", "conversations.csv");
    res.setHeader("content-type", "text/csv; charset=utf-8");
    res.setHeader("content-disposition", 'attachment; filename="conversations.csv"');
    res.send(csv);
  });

  app.post("/api/admin/data/cleanup", requireAdmin, (req, res) => {
    const dryRun = req.body?.dryRun !== false;
    if (!dryRun && String(req.body?.confirm || "") !== "CLEANUP") {
      return jsonError(res, 400, "实际清理需要确认码 CLEANUP");
    }
    const result = admin.cleanupOldMessages({
      days: req.body?.days,
      dryRun
    });
    if (!dryRun) {
      audit(db, req.user.id, "data.messages_cleaned", "data", "messages", JSON.stringify({
        days: result.days,
        deleted: result.deleted
      }));
    }
    res.json({ cleanup: result });
  });

  app.get("/api/admin/diagnostics", requireAdmin, asyncRoute(async (req, res) => {
    res.json({ diagnostics: await admin.diagnostics(req.user) });
  }));

  app.post("/api/admin/diagnostics/telegram/test", requireAdmin, asyncRoute(async (req, res) => {
    const token = String(req.body?.token || "").trim();
    if (!token) return jsonError(res, 400, "请输入要测试的 Telegram Bot Token");
    try {
      const bot = await telegram.validateToken(token);
      audit(db, req.user.id, "telegram.token_tested", "channel", "telegram", JSON.stringify({
        botUsername: bot.username || null
      }));
      res.json({ ok: true, bot });
    } catch (error) {
      const status = error.code === "NETWORK_ERROR" ? 502 : 400;
      return jsonError(res, status, error.message);
    }
  }));

  app.get("/api/admin/security", requireAdmin, (req, res) => {
    const row = db.prepare("SELECT totp_enabled, totp_secret FROM users WHERE id = ?").get(req.user.id);
    res.json({
      security: {
        ipAllowlist: getAdminIpAllowlist(db),
        currentIp: req.ip || "",
        totpEnabled: Boolean(row?.totp_enabled),
        totpPending: Boolean(row?.totp_secret && !row?.totp_enabled)
      }
    });
  });

  app.post("/api/admin/security/ip-allowlist", requireAdmin, (req, res) => {
    let entries;
    try {
      entries = parseAllowlist(req.body?.allowlist);
    } catch (error) {
      return jsonError(res, 400, error.message);
    }
    if (entries.length && !isIpAllowed(req.ip, entries)) {
      return jsonError(res, 400, "当前 IP 不在新白名单中，保存后会把你自己锁在外面");
    }
    const saved = setAdminIpAllowlist(db, req.body?.allowlist);
    audit(db, req.user.id, "security.ip_allowlist_updated", "security", "admin_ip_allowlist", JSON.stringify({ entries: saved }));
    res.json({ ok: true, ipAllowlist: saved, currentIp: req.ip || "" });
  });

  app.post("/api/admin/security/totp/setup", requireAdmin, (req, res) => {
    const row = db.prepare("SELECT totp_enabled FROM users WHERE id = ?").get(req.user.id);
    if (row?.totp_enabled) return jsonError(res, 400, "两步验证已开启，请先关闭再重新设置");
    const secret = generateTotpSecret();
    db.prepare("UPDATE users SET totp_secret = ?, totp_enabled = 0, updated_at = ? WHERE id = ?")
      .run(secret, nowIso(), req.user.id);
    audit(db, req.user.id, "security.totp_setup_started", "security", "totp");
    res.json({
      secret,
      otpauth: otpauthUrl({ account: req.user.username, secret }),
      issuer: "ailis",
      account: req.user.username
    });
  });

  app.post("/api/admin/security/totp/enable", requireAdmin, (req, res) => {
    const row = db.prepare("SELECT totp_secret, totp_enabled FROM users WHERE id = ?").get(req.user.id);
    if (!row?.totp_secret) return jsonError(res, 400, "请先生成两步验证密钥");
    if (row.totp_enabled) return jsonError(res, 400, "两步验证已经开启");
    if (!verifyTotp(row.totp_secret, req.body?.code)) {
      return jsonError(res, 400, "验证码错误，请用验证器重新输入");
    }
    db.prepare("UPDATE users SET totp_enabled = 1, updated_at = ? WHERE id = ?").run(nowIso(), req.user.id);
    audit(db, req.user.id, "security.totp_enabled", "security", "totp");
    res.json({ ok: true });
  });

  app.post("/api/admin/security/totp/disable", requireAdmin, (req, res) => {
    const row = db.prepare("SELECT password_hash, totp_secret, totp_enabled FROM users WHERE id = ?").get(req.user.id);
    if (!row?.totp_enabled) return jsonError(res, 400, "两步验证未开启");
    if (!verifyPassword(String(req.body?.password || ""), row.password_hash)) {
      return jsonError(res, 400, "当前密码不正确");
    }
    if (!verifyTotp(row.totp_secret, req.body?.code)) {
      return jsonError(res, 400, "验证码错误");
    }
    db.prepare("UPDATE users SET totp_secret = NULL, totp_enabled = 0, updated_at = ? WHERE id = ?")
      .run(nowIso(), req.user.id);
    audit(db, req.user.id, "security.totp_disabled", "security", "totp");
    res.json({ ok: true });
  });

  // 派单（单条 / 批量）只给超级管理员和组长：组长 = 分组里 leader_id 指到的人
  function canDispatch(user) {
    if (!user) return false;
    if (isSuperAdmin(user) || user.role === "admin") return true;
    return Boolean(db.prepare("SELECT 1 FROM groups WHERE leader_id = ?").get(user.id));
  }

  function capacityError(res, agent, limit) {
    return jsonError(
      res,
      409,
      `${agent.display_name || agent.username || "该客服"}手上还有未结束的客户（同时最多 ${limit} 个），请先结束当前会话或转给别人`
    );
  }

  function accountErrorResponse(res, error) {
    const status = error?.code === "NOT_FOUND" ? 404
      : error?.code === "FORBIDDEN" ? 403
        : error?.code === "NOT_CONFIGURED" ? 503
          : error?.code === "INVALID_INPUT" ? 400
            : error?.code === "LOGIN_REQUIRED" ? 400
              : error?.code === "NOT_SUPPORTED" ? 400
                : error?.code === "CONFLICT" ? 409
                  : 502;
    return jsonError(res, status, error?.message || "渠道账号操作失败");
  }

  app.get("/api/accounts", requireLeaderOrAdmin, (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    res.json({
      enabled: accounts.enabled,
      channels: [
        {
          channel: "whatsapp_web",
          label: "WhatsApp",
          available: accounts.channelAvailable("whatsapp_web"),
          hint: accounts.channelHint("whatsapp_web")
        },
        {
          channel: "telegram_user",
          label: "Telegram 个人号",
          available: accounts.channelAvailable("telegram_user"),
          hint: accounts.channelHint("telegram_user")
        },
        {
          channel: "telegram_bot",
          label: "Telegram Bot",
          available: accounts.channelAvailable("telegram_bot"),
          hint: accounts.channelHint("telegram_bot")
        },
        {
          channel: "facebook",
          label: "Facebook",
          available: accounts.channelAvailable("facebook"),
          hint: accounts.channelHint("facebook")
        }
      ],
      accounts: accounts.list(req.user)
    });
  });

  // 设置账号默认地区时的下拉选项（国家 + IANA 时区）
  app.get("/api/regions", requireLeaderOrAdmin, (req, res) => {
    res.json({ regions: REGIONS });
  });

  app.get("/api/accounts/:id", requireLeaderOrAdmin, (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    const account = id ? accounts.get(req.user, id) : null;
    if (!account) return jsonError(res, 404, "渠道账号不存在");
    res.json({ account });
  });

  app.get("/api/accounts/:id/add-link", requireAuth, asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "账号编号不正确");
    const visible = req.user.role === "viewer"
      ? accounts.listForGroup(req.user)
      : accounts.list(req.user);
    const account = visible.find(item => Number(item.id) === Number(id));
    if (!account) return jsonError(res, 404, "账号不存在或不在你的分组里");
    const url = accountAddTarget(account, req.query.handle);
    if (!url) {
      return res.status(400).json({
        error: "这个号还没拿到可用的用户名，先手动填一个",
        needHandle: true,
        channel: account.channel,
        channelLabel: account.channelLabel
      });
    }
    // 手动填过的用户名记下来，下次不用再填（统计员只读，不落库）
    const handle = String(req.query.handle || "").trim().replace(/^@/, "");
    if (handle && !account.externalId && (req.user.role === "admin" || req.user.role === "super_admin")) {
      db.prepare("UPDATE channel_accounts SET external_id = ?, updated_at = ? WHERE id = ?")
        .run(handle, new Date().toISOString(), account.id);
    }
    const qrDataUrl = await shareCardQrDataUrl(url);
    res.json({
      url,
      qrDataUrl,
      channel: account.channel,
      channelLabel: account.channelLabel,
      label: account.label || "",
      displayName: account.displayName || ""
    });
  }));

  // 统计员拿到的是落地页地址，不是号本身的链接：客户点开先看二维码，再加好友
  app.get("/api/accounts/:id/landing", requireAuth, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 400, "账号编号不正确");
    const visible = req.user.role === "viewer" ? accounts.listForGroup(req.user) : accounts.list(req.user);
    const account = visible.find(item => Number(item.id) === Number(id));
    if (!account) return jsonError(res, 404, "账号不存在或不在你的分组里");
    const target = accountAddTarget(account);
    if (!target) {
      return res.status(400).json({
        error: "这个号还没拿到可用的用户名，先补上再生成落地页",
        needHandle: true,
        channel: account.channel,
        channelLabel: account.channelLabel
      });
    }
    const slug = landing.ensureSlug(db, account.id);
    db.prepare("UPDATE channel_accounts SET landing_target = ? WHERE id = ?").run(target, account.id);
    res.json({
      url: landing.landingUrl(requestOrigin(req, config), slug),
      slug,
      target,
      channel: account.channel,
      channelLabel: account.channelLabel,
      label: account.label || "",
      displayName: account.displayName || "",
      online: Boolean(account.status?.running)
    });
  }));

  // 客户看到的落地页：二维码 + 一键打开对应 App
  app.get("/a/:slug", asyncRoute(async (req, res) => {
    const account = landing.findBySlug(db, req.params.slug);
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    if (!account) return res.status(404).type("html").send(landing.renderMissingPage());
    const target = account.landing_target || "";
    if (!target) return res.status(404).type("html").send(landing.renderMissingPage());
    let qrDataUrl = "";
    try {
      qrDataUrl = await shareCardQrDataUrl(target);
    } catch {
      qrDataUrl = "";
    }
    res.type("html").send(landing.renderLandingPage({
      name: account.display_name || account.label || "",
      channelLabel: channelLabel(account.channel),
      target,
      qrDataUrl
    }));
  }));

  app.post("/api/accounts", requireLeaderOrAdmin, requireStaff, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    try {
      const row = await accounts.createAccount(
        req.user,
        String(req.body?.channel || ""),
        String(req.body?.label || ""),
        { token: String(req.body?.token || "") },
        parseId(req.body?.groupId)
      );
      const account = accounts.get(req.user, row.id);
      audit(db, req.user.id, "account.created", "channel_account", row.id, row.channel);
      res.status(201).json({ account });
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  app.patch("/api/accounts/:id", requireLeaderOrAdmin, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 404, "渠道账号不存在");
    try {
      if (Object.prototype.hasOwnProperty.call(req.body || {}, "proxyUrl")) {
        const account = await accounts.setProxy(req.user, id, req.body.proxyUrl);
        audit(db, req.user.id, "account.proxy", "channel_account", id, account.proxy?.configured ? "set" : "cleared");
        return res.json({ account });
      }
      if (Object.prototype.hasOwnProperty.call(req.body || {}, "defaultRegion")) {
        const account = await accounts.setRegion(req.user, id, req.body.defaultRegion);
        audit(db, req.user.id, "account.region", "channel_account", id, account.defaultRegion || "cleared");
        return res.json({ account });
      }
      if (typeof req.body?.label === "string") {
        const renamed = await accounts.rename(req.user, id, req.body.label);
        audit(db, req.user.id, "account.rename", "channel_account", id, renamed.label);
        return res.json({ account: renamed });
      }
      const account = await accounts.setGroup(req.user, id, req.body?.groupId);
      audit(db, req.user.id, "account.group", "channel_account", id, String(account.groupId || ""));
      res.json({ account });
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  // 测这个号的代理能不能用、出口落在哪
  app.post("/api/accounts/:id/proxy-test", requireLeaderOrAdmin, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 404, "渠道账号不存在");
    try {
      const result = await accounts.testProxy(req.user, id, req.body?.proxyUrl);
      res.json(result);
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  app.post("/api/accounts/:id/login", requireLeaderOrAdmin, requireStaff, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 404, "渠道账号不存在");
    try {
      const account = await accounts.beginLogin(req.user, id);
      audit(db, req.user.id, "account.login_started", "channel_account", id, account.channel);
      res.json({ account });
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  app.post("/api/accounts/:id/pairing-code", requireLeaderOrAdmin, requireStaff, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 404, "渠道账号不存在");
    try {
      const result = await accounts.requestPairingCode(req.user, id);
      audit(db, req.user.id, "account.pairing_code", "channel_account", id, result.phone);
      res.json(result);
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  app.post("/api/accounts/:id/password", requireLeaderOrAdmin, requireStaff, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 404, "渠道账号不存在");
    try {
      const account = await accounts.submitPassword(req.user, id, req.body?.password);
      audit(db, req.user.id, "account.password_submitted", "channel_account", id);
      res.json({ account });
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  app.post("/api/accounts/:id/logout", requireLeaderOrAdmin, requireStaff, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 404, "渠道账号不存在");
    try {
      const account = await accounts.logout(req.user, id);
      audit(db, req.user.id, "account.logged_out", "channel_account", id);
      res.json({ account });
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  // Facebook 没有二维码登录：管理员在本机登录后把 Playwright storageState 传上来
  app.post("/api/accounts/:id/session", requireLeaderOrAdmin, requireStaff, express.json({ limit: "1mb" }), asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 404, "渠道账号不存在");
    try {
      const account = await accounts.importSession(req.user, id, req.body?.storageState ?? req.body);
      audit(db, req.user.id, "account.session_uploaded", "channel_account", id, account.channel);
      res.json({ account });
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  app.post("/api/accounts/:id/relogin", requireLeaderOrAdmin, requireStaff, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 404, "渠道账号不存在");
    try {
      await accounts.logout(req.user, id);
      const account = await accounts.beginLogin(req.user, id);
      audit(db, req.user.id, "account.relogin_started", "channel_account", id, account.channel);
      res.json({ account });
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  app.post("/api/accounts/:id/reconnect", requireLeaderOrAdmin, requireStaff, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 404, "渠道账号不存在");
    try {
      const account = await accounts.reconnect(req.user, id);
      audit(db, req.user.id, "account.reconnected", "channel_account", id, account.channel);
      res.json({ account });
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  app.delete("/api/accounts/:id", requireLeaderOrAdmin, requireStaff, asyncRoute(async (req, res) => {
    if (!accounts) return jsonError(res, 503, "渠道账号服务未启动");
    const id = parseId(req.params.id);
    if (!id) return jsonError(res, 404, "渠道账号不存在");
    try {
      const withConversations = ["1", "true", "yes"].includes(String(req.query.withConversations || ""));
      const result = await accounts.remove(req.user, id, { withConversations });
      audit(db, req.user.id, "account.removed", "channel_account", id, JSON.stringify({
        withConversations,
        removedConversations: result?.removedConversations || 0
      }));
      res.json({ ok: true, removedConversations: result?.removedConversations || 0 });
    } catch (error) {
      return accountErrorResponse(res, error);
    }
  }));

  app.get("/api/conversations", requireAuth, (req, res) => {
    const mode = req.query.mode === "personal" ? "personal" : "shared";
    const groupId = scopedGroupId(req.user);
    const onlyDuplicates = ["1", "true", "yes"].includes(String(req.query.duplicates || ""));
    const result = listConversations(db, {
      scope: req.query.scope,
      status: req.query.status,
      q: req.query.q,
      mode,
      userId: req.user.id,
      isAdmin: isAdminRole(req.user.role),
      groupId,
      onlyDuplicates,
      limit: req.query.limit,
      offset: req.query.offset
    });
    const { byConversationId, duplicates } = duplicateReport(db, groupId);
    result.items = result.items.map(item => {
      const entry = byConversationId.get(item.id);
      return entry
        ? { ...item, duplicate: true, duplicateCount: entry.conversationCount, duplicateAccounts: entry.accountCount }
        : item;
    });
    const counts = getConversationCounts(db, {
      mode,
      userId: req.user.id,
      isAdmin: isAdminRole(req.user.role),
      groupId: scopedGroupId(req.user),
      slaMinutes: config.slaFirstResponseMinutes
    });
    const mineWhere = ["assignee_id = ?"];
    const mineParams = [req.user.id];
    if (mode === "personal") {
      mineWhere.push("account_id IS NOT NULL");
    }
    counts.mine = Number(
      db.prepare(`SELECT COUNT(*) AS c FROM conversations WHERE ${mineWhere.join(" AND ")}`)
        .get(...mineParams).c
    );
    counts.duplicates = duplicates.reduce((sum, entry) => sum + entry.conversationCount, 0);
    counts.duplicateContacts = duplicates.length;
    res.json({ ...result, counts, mode, slaMinutes: config.slaFirstResponseMinutes || 0 });
  });

  app.get("/api/conversations/:id", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const conversation = accessibleConversation(req, id);
    if (!conversation) return jsonError(res, 404, "会话不存在");
    res.json({ conversation: toConversationSummary(conversation) });
  });

  // 会话是物理删除，消息级联清空且统计按明细实时计算，删了历史就改不回来，只留给超管。
  app.delete("/api/conversations/:id", requireSuperAdmin, (req, res) => {
    const id = parseId(req.params.id);
    const conversation = id ? getConversationById(db, id) : null;
    if (!conversation) return jsonError(res, 404, "会话不存在");

    const summary = toConversationSummary(conversation);
    db.prepare("DELETE FROM conversations WHERE id = ?").run(id);
    markChatDeleted(db, {
      channel: conversation.channel,
      chatId: conversation.telegram_chat_id,
      deletedBy: req.user.id
    });
    audit(db, req.user.id, "conversation.deleted", "conversation", id, JSON.stringify({
      title: conversation.title,
      channel: conversation.channel,
      chatId: conversation.telegram_chat_id
    }));
    broadcaster?.broadcast({
      type: "conversation.removed",
      conversationId: id,
      conversation: summary
    });
    res.json({ ok: true, conversation: summary });
  });

  // 批量删除：只有超级管理员能删，组长没有删除权限（删了消息就找不回来）。
  // 两种模式二选一：① body.ids 勾选指定会话；② body.beforeDate 清理"这一批之前"（created_at 早于当天 0 点）。
  app.post("/api/conversations/bulk-delete", requireSuperAdmin, (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : [];
    const beforeDate = typeof req.body?.beforeDate === "string" ? req.body.beforeDate.trim() : "";
    const all = req.body?.all === true;
    if (!ids.length && !beforeDate && !all) {
      return jsonError(res, 400, "请选择要删除的会话，或指定日期");
    }
    const { deleted } = deleteConversationsBulk(db, {
      groupId: null,
      ids: all || !ids.length ? undefined : ids,
      beforeDate: all ? undefined : beforeDate || undefined,
      all,
      deletedBy: req.user.id
    });
    for (const conversation of deleted) {
      audit(db, req.user.id, "conversation.deleted", "conversation", conversation.id, JSON.stringify({
        title: conversation.title,
        channel: conversation.channel,
        chatId: conversation.telegram_chat_id,
        bulk: true,
        all
      }));
      broadcaster?.broadcast({
        type: "conversation.removed",
        conversationId: conversation.id,
        conversation: toConversationSummary(conversation)
      });
    }
    res.json({ ok: true, deleted: deleted.length });
  });

  app.get("/api/conversations/:id/ai-suggestion", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const conversation = accessibleConversation(req, id);
    if (!conversation) return jsonError(res, 404, "会话不存在");
    res.json({ suggestion: getLatestAiSuggestion(db, id) });
  });

  app.patch("/api/conversations/:id/ai-suggestion/:suggestionId", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const conversation = accessibleConversation(req, id);
    if (!conversation) return jsonError(res, 404, "会话不存在");
    const suggestionId = parseId(req.params.suggestionId);
    const suggestion = suggestionId ? getAiSuggestionById(db, suggestionId) : null;
    if (!suggestion || suggestion.conversation_id !== id) {
      return jsonError(res, 404, "AI 建议不存在");
    }
    const status = String(req.body?.status || "");
    if (!["used", "dismissed"].includes(status)) {
      return jsonError(res, 400, "AI 建议状态不合法");
    }
    updateAiSuggestionStatus(db, suggestionId, status);
    audit(db, req.user.id, "ai.suggestion_" + status, "conversation", id, String(suggestionId));
    res.json({ ok: true });
  });

  // 手动要一份 AI 草稿：客服自己点，不用等自动回复
  app.post("/api/conversations/:id/ai-draft", requireAuth, asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const conversation = accessibleConversation(req, id);
    if (!conversation) return jsonError(res, 404, "会话不存在");
    if (req.user.role === "viewer") return jsonError(res, 403, "统计员只能查看，不能生成草稿");
    if (!["admin", "super_admin"].includes(req.user.role) && !req.user.aiAllowed) {
      return jsonError(res, 403, "还没有 AI 权限，让管理员在「团队」里给你打开");
    }
    if (!ai?.draftFor) return jsonError(res, 503, "AI 服务未启用");
    try {
      const suggestion = await ai.draftFor(id, { user: req.user });
      audit(db, req.user.id, "ai.draft_requested", "conversation", id, String(suggestion?.id || ""));
      res.json({ suggestion });
    } catch (error) {
      const status = {
        AI_NOT_CONFIGURED: 409,
        AI_TOO_FAST: 429,
        AI_NO_CONTEXT: 400,
        AI_NOT_FOUND: 404
      }[error.code] || 502;
      jsonError(res, status, error.message || "AI 生成草稿失败");
    }
  }));

  app.get("/api/conversations/:id/messages", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const conversation = accessibleConversation(req, id);
    if (!conversation) return jsonError(res, 404, "会话不存在");

    const result = listMessages(db, id, {
      before: req.query.before,
      limit: req.query.limit
    });
    res.json(result);
  });

  // 客服自己发的不算；AI 自动回复（sender_id 为空）也不算，不然客服每次都被自己机器人的回执拦住
  const RECENT_REPLY_WINDOW_MS = 30 * 1000;
  const recentReplyStmt = db.prepare(`
    SELECT id, sender_id AS senderId, sender_name AS senderName, body, created_at AS createdAt
      FROM messages
     WHERE conversation_id = ?
       AND direction = 'out'
       AND sender_id IS NOT NULL
       AND sender_id <> ?
       AND created_at >= ?
     ORDER BY created_at DESC, id DESC
     LIMIT 1
  `);

  function recentOtherReply(conversationId, userId, windowMs) {
    const since = new Date(Date.now() - windowMs).toISOString();
    return recentReplyStmt.get(conversationId, userId, since) || null;
  }

  app.post("/api/conversations/:id/messages", requireAuth, asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const conversation = accessibleConversation(req, id);
    if (!conversation) return jsonError(res, 404, "会话不存在");
    const blocked = replyBlockedReason(conversation, req.user);
    if (blocked) return jsonError(res, 403, blocked);

    const text = String(req.body?.text || "").trim();
    if (!text) return jsonError(res, 400, "消息不能为空");
    if (text.length > config.maxMessageLength) {
      return jsonError(res, 400, `消息不能超过 ${config.maxMessageLength} 个字符`);
    }
    const channel = conversation.channel || "telegram";
    const targetLanguage = String(req.body?.targetLanguage || "auto").slice(0, 20);

    // 撞车拦截：别人刚回过这条，先让客服确认一句再发（不带 confirmDuplicate 就返回 409）
    if (!req.body?.confirmDuplicate) {
      const recent = recentOtherReply(conversation.id, req.user.id, RECENT_REPLY_WINDOW_MS);
      if (recent) {
        return res.status(409).json({
          error: `${recent.senderName} ${Math.max(1, Math.round((Date.now() - Date.parse(recent.createdAt)) / 1000))} 秒前刚回过这条`,
          conflict: {
            userId: recent.senderId,
            senderName: recent.senderName,
            messageId: recent.id,
            preview: String(recent.body || "").slice(0, 60),
            createdAt: recent.createdAt
          }
        });
      }
    }

    const startedAt = Date.now();
    // 先落一条"已发出"的占位行：渠道回执（WhatsApp 会话建立、FB 页面确认、MTProto RPC）
    // 慢的时候客服不用盯着"发送中"干等，回执回来再把远程 id 补进同一行
    let placeholder = null;
    try {
      placeholder = createOutboundPlaceholder(db, conversation, text, req.user, { targetLanguage });
    } catch (error) {
      logger?.warn("创建出站占位消息失败", error.message);
    }

    const deliver = () => sendConversationReply(conversation, text, req.user, {
      targetLanguage,
      pendingMessageId: placeholder?.pendingMessageId
    });
    const sendPromise = serializeSend(conversation.id, deliver);
    const settled = sendPromise.then(
      result => ({ ok: true, result }),
      error => ({ ok: false, error })
    );

    try {
      const outcome = placeholder
        ? await Promise.race([settled, delay(SEND_EARLY_ACK_MS).then(() => null)])
        : await settled;
      if (outcome === null) {
        // 回执还没回来：先把占位行返回，后台补真实 id / 失败状态
        settled.then(result => {
          if (result.ok) return;
          finishFailedOutbound(placeholder.pendingMessageId, conversation.id, result.error);
        });
        audit(db, req.user.id, "message.sent", "conversation", id, JSON.stringify({
          channel,
          length: text.length,
          targetLanguage,
          earlyAck: true
        }));
        return res.status(202).json({ ...placeholder, pending: true });
      }
      if (!outcome.ok) {
        if (placeholder) {
          const failed = markOutboundFailed(db, placeholder.pendingMessageId, outcome.error?.message);
          if (failed) {
            broadcaster?.broadcast({
              type: "message.updated",
              conversationId: conversation.id,
              message: failed
            });
          }
        }
        throw outcome.error;
      }
      const result = outcome.result;
      audit(db, req.user.id, "message.sent", "conversation", id, JSON.stringify({
        channel,
        length: text.length,
        targetLanguage,
        elapsedMs: Date.now() - startedAt
      }));
      if (Date.now() - startedAt > 800) {
        logger?.info(`发送 ${channel} 消息耗时 ${Date.now() - startedAt}ms`);
      }
      res.status(201).json(result);
    } catch (error) {
      logger?.warn(`发送 ${channel} 消息失败`, error.message);
      // Facebook 掉线/页面没加载出来：先把消息存下来，账号恢复后自动补发，别让客服白打
      const queueable = channel === "facebook" && conversation.account_id
        && ["NOT_CONFIGURED", "SEND_FAILED", "INVALID_INPUT"].includes(error.code || "");
      if (queueable) {
        try {
          const queued = await accounts.queueOutbound(conversation, text, req.user, { targetLanguage }, error.message);
          // 待发队列自己会写一条，占位行留着就成了重复消息
          if (placeholder) dropPlaceholderOutbound(placeholder.pendingMessageId, conversation.id);
          return res.status(202).json({ ...queued, queued: true, error: error.message });
        } catch (queueError) {
          logger?.warn("保存待发消息失败", queueError.message);
        }
      }
      const status = error.code === "NOT_CONFIGURED" ? 503
        : error.code === "TRANSLATION_NOT_CONFIGURED" ? 400
          : error.code === "INVALID_LANGUAGE" ? 400
            : error.code === "INVALID_INPUT" ? 400
              : 502;
      return jsonError(res, status, error.message || "发送消息失败");
    }
  }));

  app.post("/api/messages/:id/retry", requireAuth, asyncRoute(async (req, res) => {
    const messageId = parseId(req.params.id);
    const message = messageId ? getMessageById(db, messageId) : null;
    if (!message) return jsonError(res, 404, "消息不存在");
    const conversation = accessibleConversation(req, message.conversation_id);
    if (!conversation) return jsonError(res, 404, "消息不存在");
    if (message.deleted_at) return jsonError(res, 409, "消息已经删除");
    if (message.delivery_status === "sent") return res.json({ message: toPublicMessage(message) });
    const blocked = replyBlockedReason(conversation, req.user);
    if (blocked) return jsonError(res, 403, blocked);
    try {
      const result = conversation.account_id
        ? await accounts.retryOutbound(conversation, messageId)
        : await sendConversationReply(conversation, message.body, req.user, { pendingMessageId: message.id });
      res.json(result);
    } catch (error) {
      logger?.warn("重发消息失败", error.message);
      const status = error.code === "NOT_CONFIGURED" ? 503 : error.code === "INVALID_INPUT" ? 400 : 502;
      return jsonError(res, status, error.message || "重发失败");
    }
  }));

  app.delete("/api/messages/:id", requireAuth, asyncRoute(async (req, res) => {
    const messageId = parseId(req.params.id);
    const message = messageId ? getMessageById(db, messageId) : null;
    if (!message) return jsonError(res, 404, "消息不存在");
    const conversation = accessibleConversation(req, message.conversation_id);
    if (!conversation) return jsonError(res, 404, "消息不存在");
    if (message.deleted_at) return jsonError(res, 409, "消息已经删除");

    if (message.direction === "out" && !isAdminRole(req.user.role) && message.sender_id !== req.user.id) {
      return jsonError(res, 403, "只能撤回自己发送的消息");
    }

    const remoteRequested = req.body?.remote !== false;
    let remote = false;
    let warning = "";
    if (remoteRequested) {
      const channel = conversation.channel || "telegram";
      const service = conversation.account_id
        ? accounts
        : channel === "whatsapp" ? whatsapp
          : channel === "whatsapp_web" ? whatsappWeb
            : channel === "telegram_user" ? accounts
              : telegram;
      try {
        if (!service?.deleteMessage) throw Object.assign(new Error("当前渠道不支持远程撤回"), { code: "NOT_SUPPORTED" });
        const result = conversation.account_id
          ? await accounts.deleteMessage(conversation, message)
          : await service.deleteMessage(conversation, message);
        remote = Boolean(result?.remote);
      } catch (error) {
        warning = error?.message || "远程撤回失败";
        logger?.warn("远程撤回消息失败", warning);
      }
    }

    const updated = softDeleteMessage(db, message.id, {
      deletedBy: req.user.id,
      scope: remote ? "remote" : "local",
      reason: warning || null
    });
    const conversationRow = getConversationById(db, conversation.id);
    const payload = {
      type: "message.deleted",
      conversationId: conversation.id,
      conversation: toConversationSummary(conversationRow),
      messageId: message.id,
      direction: message.direction,
      remote
    };
    if (broadcaster) {
      if (typeof broadcaster === "function") broadcaster(payload);
      else if (typeof broadcaster.broadcast === "function") broadcaster.broadcast(payload);
    }
    audit(
      db,
      req.user.id,
      message.direction === "out" ? "message.recalled" : "message.deleted",
      "message",
      message.id,
      JSON.stringify({ conversationId: conversation.id, remote, warning: warning || undefined })
    );
    res.json({
      ok: true,
      remote,
      warning,
      messageId: message.id,
      message: toPublicMessage(updated),
      conversation: payload.conversation
    });
  }));

  app.post("/api/conversations/:id/media", requireAuth, express.raw({
    type: "application/octet-stream",
    limit: "50mb"
  }), asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const conversation = accessibleConversation(req, id);
    if (!conversation) return jsonError(res, 404, "会话不存在");
    const blocked = replyBlockedReason(conversation, req.user);
    if (blocked) return jsonError(res, 403, blocked);

    // 和纯文字一样：别人刚回过这条，附件也先让确认（带 x-confirm-duplicate: 1 才放行）
    if (req.get("x-confirm-duplicate") !== "1") {
      const recent = recentOtherReply(conversation.id, req.user.id, RECENT_REPLY_WINDOW_MS);
      if (recent) {
        return res.status(409).json({
          error: `${recent.senderName} ${Math.max(1, Math.round((Date.now() - Date.parse(recent.createdAt)) / 1000))} 秒前刚回过这条`,
          conflict: {
            userId: recent.senderId,
            senderName: recent.senderName,
            messageId: recent.id,
            preview: String(recent.body || "").slice(0, 60),
            createdAt: recent.createdAt
          }
        });
      }
    }

    const channel = conversation.channel || "telegram";
    if (!conversation.account_id && !["telegram", "telegram_user", "whatsapp_web"].includes(channel)) {
      return jsonError(res, 400, "当前渠道暂不支持出站附件");
    }
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      return jsonError(res, 400, "请选择要发送的文件");
    }
    if (req.body.length > 50 * 1024 * 1024) {
      return jsonError(res, 413, "文件不能超过 50MB");
    }
    if (channel === "telegram" && !conversation.account_id && !telegram?.configured) {
      return jsonError(res, 503, "未配置 TELEGRAM_BOT_TOKEN，暂时无法发送附件");
    }

    const decode = value => {
      try {
        return decodeURIComponent(String(value || ""));
      } catch {
        return String(value || "");
      }
    };
    const fileName = (decode(req.get("x-file-name")).trim() || "file").slice(0, 180);
    const mimeType = (String(req.get("x-file-type") || "application/octet-stream").trim() || "application/octet-stream").slice(0, 120);
    const caption = decode(req.get("x-caption")).trim();
    if (caption.length > 1024) return jsonError(res, 400, "附件说明不能超过 1024 个字符");
    const targetLanguage = decode(req.get("x-target-language")).trim().slice(0, 20) || "auto";

    // 图文一起发时，说明文字和纯文字走同一条翻译路径，按「回复语言」翻
    let preparedCaption = { text: caption, language: null, meta: {} };
    if (caption && translate?.prepareOutbound) {
      try {
        preparedCaption = await translate.prepareOutbound(caption, targetLanguage, conversation);
      } catch (error) {
        if (error.code === "TRANSLATION_NOT_CONFIGURED") {
          return jsonError(res, 503, error.message);
        }
        logger?.warn(`附件说明翻译失败：${error.message}`);
        return jsonError(res, 502, "附件说明没翻成，可以先去掉说明只发图片，或稍后再试");
      }
      if (preparedCaption.text.length > 1024) {
        return jsonError(res, 400, "翻译后的附件说明超过 1024 个字符，请精简一下再发");
      }
    }

    const file = {
      buffer: req.body,
      fileName,
      mimeType,
      caption: preparedCaption.text
    };
    const mediaService = conversation.account_id
      ? accounts
      : channel === "telegram" ? telegram : whatsappWeb;
    if (!mediaService || typeof mediaService.sendMedia !== "function") {
      return jsonError(res, 503, `${channel === "whatsapp_web" ? "WhatsApp 个人号" : "当前渠道"}暂不支持发送附件`);
    }

    try {
      const result = await mediaService.sendMedia(conversation, file, req.user, { meta: preparedCaption.meta });
      audit(db, req.user.id, "message.media_sent", "conversation", id, JSON.stringify({
        channel,
        fileName,
        mimeType,
        size: req.body.length,
        ...(preparedCaption.meta?.translated ? { targetLanguage: preparedCaption.meta.targetLanguage } : {})
      }));
      res.status(201).json(result);
    } catch (error) {
      logger?.warn(`发送 ${channel} 附件失败`, error.message);
      const status = error.code === "NOT_CONFIGURED" ? 503
        : error.code === "NOT_SUPPORTED" ? 501
          : error.code === "INVALID_INPUT" ? 400 : 502;
      return jsonError(res, status, error.message || "发送附件失败");
    }
  }));

  app.patch("/api/conversations/:id", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const conversation = accessibleConversation(req, id);
    if (!conversation) return jsonError(res, 404, "会话不存在");
    const previousAssigneeId = conversation.assignee_id;

    const body = req.body || {};
    const hasAssignee = Object.prototype.hasOwnProperty.call(body, "assigneeId");
    const hasStatus = Object.prototype.hasOwnProperty.call(body, "status");
    const hasNotes = Object.prototype.hasOwnProperty.call(body, "notes");
    const hasTags = Object.prototype.hasOwnProperty.call(body, "tags");
    const hasFollowUp = Object.prototype.hasOwnProperty.call(body, "followUpAt")
      || Object.prototype.hasOwnProperty.call(body, "followUpNote");
    const hasReplyLanguage = Object.prototype.hasOwnProperty.call(body, "replyLanguage");
    if (!hasAssignee && !hasStatus && !hasNotes && !hasTags && !hasFollowUp && !hasReplyLanguage) {
      return jsonError(res, 400, "没有需要更新的字段");
    }

    const sets = [];
    const params = [];
    let assigneeId = null;
    let nextNotes = null;
    let nextTags = null;

    if (hasAssignee) {
      if (!canDispatch(req.user)) {
        return jsonError(res, 403, "只有超级管理员和组长可以派单");
      }
      if (body.assigneeId !== null && body.assigneeId !== "") {
        assigneeId = parseId(body.assigneeId);
        if (!assigneeId) return jsonError(res, 400, "客服 ID 不合法");
        const assignee = db.prepare(
          "SELECT id, active, role, group_id, username, display_name FROM users WHERE id = ?"
        ).get(assigneeId);
        if (!assignee || !assignee.active || !["admin", "agent", "super_admin"].includes(assignee.role)) {
          return jsonError(res, 400, "客服不存在、已停用或不是客服账号");
        }
        const capacityLimit = capacityLimitFor(db, config, assignee);
        if (capacityLimit > 0 && agentCapacity(db, assignee.id, [id]) >= capacityLimit) {
          return capacityError(res, assignee, capacityLimit);
        }
        // 组内安排归组长：客服只能接本组的会话，指派不再顺带改会话归属组。
        // 超管没有分组，任何组的会话都能接
        const conversationGroup = conversation.group_id ? Number(conversation.group_id) : null;
        const assigneeGroup = assignee.group_id ? Number(assignee.group_id) : null;
        if (assignee.role !== "super_admin" && conversationGroup !== assigneeGroup) {
          return jsonError(res, 400, "只能分配给本组的客服");
        }
      }

      sets.push("assignee_id = ?");
      params.push(assigneeId);
      if (assigneeId === null) {
        sets.push("assigned_at = NULL");
      } else if (assigneeId !== previousAssigneeId) {
        sets.push("assigned_at = ?");
        params.push(nowIso());
      }
    }

    let nextStatus = null;
    if (hasStatus) {
      nextStatus = String(body.status);
      if (!["open", "closed"].includes(nextStatus)) {
        return jsonError(res, 400, "会话状态不合法");
      }
      sets.push("status = ?");
      params.push(nextStatus);
      if (nextStatus === "closed") {
        sets.push("resolved_at = COALESCE(resolved_at, ?)");
        params.push(nowIso());
      } else {
        sets.push("resolved_at = NULL");
      }
    }

    if (hasNotes) {
      if (typeof body.notes !== "string") return jsonError(res, 400, "备注必须是文本");
      nextNotes = body.notes.trim();
      if (nextNotes.length > 2000) return jsonError(res, 400, "备注不能超过 2000 个字符");
      sets.push("notes = ?");
      params.push(nextNotes);
    }

    if (hasTags) {
      if (!Array.isArray(body.tags)) return jsonError(res, 400, "标签必须是数组");
      nextTags = [...new Set(body.tags.map(tag => String(tag ?? "").trim()).filter(Boolean))];
      if (nextTags.length > 8) return jsonError(res, 400, "标签最多 8 个");
      if (nextTags.some(tag => tag.length > 20 || /[\r\n]/.test(tag))) {
        return jsonError(res, 400, "每个标签需为 1-20 个字符且不能换行");
      }
      sets.push("tags_json = ?");
      params.push(JSON.stringify(nextTags));
    }

    if (hasFollowUp) {
      let nextFollowUpAt = null;
      if (Object.prototype.hasOwnProperty.call(body, "followUpAt")) {
        const raw = body.followUpAt;
        if (raw === null || raw === "") {
          nextFollowUpAt = null;
        } else {
          const at = new Date(String(raw));
          if (Number.isNaN(at.getTime())) return jsonError(res, 400, "跟进时间格式不正确");
          const maxAhead = Date.now() + 365 * 24 * 3600 * 1000;
          if (at.getTime() > maxAhead) return jsonError(res, 400, "跟进时间最多只能排一年后");
          nextFollowUpAt = at.toISOString();
        }
        sets.push("follow_up_at = ?");
        params.push(nextFollowUpAt);
      }
      if (Object.prototype.hasOwnProperty.call(body, "followUpNote")) {
        const note = String(body.followUpNote ?? "").trim();
        if (note.length > 200) return jsonError(res, 400, "跟进备注不能超过 200 个字符");
        sets.push("follow_up_note = ?");
        params.push(note);
      }
      if (!nextFollowUpAt) {
        sets.push("follow_up_note = NULL");
      }
    }

    // 客服手动指定回复语言：写 reply_language，之后自动识别不再覆盖它；传空则回到「跟随客户」
    let nextReplyLanguage = null;
    if (hasReplyLanguage) {
      const raw = String(body.replyLanguage ?? "").trim();
      if (raw && !/^[a-z]{2,3}(-[a-z]{2,4})?$/i.test(raw)) {
        return jsonError(res, 400, "语言代码不合法");
      }
      nextReplyLanguage = raw ? raw.toLowerCase() : null;
      sets.push("reply_language = ?");
      params.push(nextReplyLanguage);
    }

    sets.push("updated_at = ?");
    params.push(nowIso(), id);
    db.prepare(`UPDATE conversations SET ${sets.join(", ")} WHERE id = ?`).run(...params);

    if (hasAssignee) {
      audit(db, req.user.id, "conversation.assigned", "conversation", id, JSON.stringify({ assigneeId }));
    }
    if (hasStatus) {
      audit(db, req.user.id, "conversation.status", "conversation", id, JSON.stringify({ status: nextStatus }));
    }
    if (hasNotes) {
      audit(db, req.user.id, "conversation.notes", "conversation", id, JSON.stringify({ length: nextNotes.length }));
    }
    if (hasTags) {
      audit(db, req.user.id, "conversation.tags", "conversation", id, JSON.stringify({ tags: nextTags }));
    }
    if (hasReplyLanguage) {
      audit(db, req.user.id, "conversation.replyLanguage", "conversation", id, JSON.stringify({ replyLanguage: nextReplyLanguage }));
    }

    const summary = toConversationSummary(getConversationById(db, id));
    broadcaster?.broadcast({ type: "conversation.updated", conversation: summary });
    if (summary.assigneeId !== null && previousAssigneeId !== summary.assigneeId) {
      broadcaster?.broadcastToAgents?.({ type: "conversation.removed", conversationId: id }, summary.assigneeId);
    }
    res.json({ conversation: summary });
  });

  // 一键派单：把本组未派单的待处理会话按规则分给客服
  app.post("/api/conversations/bulk-assign", requireAuth, (req, res) => {
    if (!canDispatch(req.user)) {
      return jsonError(res, 403, "只有超级管理员和组长可以一键派单");
    }
    const strategy = ["least_active", "round_robin"].includes(req.body?.strategy)
      ? req.body.strategy
      : "least_active";
    const superAdmin = isSuperAdmin(req.user);
    const groupId = req.user.groupId ? Number(req.user.groupId) : null;
    if (!superAdmin && !groupId) return jsonError(res, 400, "你还没有加入分组，无法派单");

    const where = ["status = 'open'", "assignee_id IS NULL"];
    const params = [];
    // 超管跨组兜底：所有组里没人接的会话都能一键派出去
    if (!superAdmin) {
      where.push("group_id = ?");
      params.push(groupId);
    }
    const ids = db.prepare(
      `SELECT id FROM conversations WHERE ${where.join(" AND ")} ORDER BY COALESCE(last_message_at, created_at) ASC`
    ).all(...params).map(row => Number(row.id));

    const { assigned, skipped } = assignMany(db, ids, config, {
      ignoreEnabled: true,
      strategy,
      strictGroup: true,
      onlineIds: broadcaster?.onlineUserIds?.()
    });
    for (const item of assigned) {
      audit(db, req.user.id, "conversation.assigned", "conversation", item.conversationId, JSON.stringify({
        assigneeId: item.agentId,
        bulk: strategy
      }));
      broadcaster?.broadcast({
        type: "conversation.updated",
        conversation: toConversationSummary(getConversationById(db, item.conversationId))
      });
    }
    res.json({ strategy, candidates: ids.length, assigned, skipped });
  });

  const statsScope = req => {
    if (req.user.role === "agent") return { userId: req.user.id };
    const groupId = scopedGroupId(req.user);
    return groupId ? { groupId } : {};
  };

  // 重置当日统计只挪"今天"的起点，历史一条不动。
  // 分组视角取「本组重置」和「全站重置」里较新的那条；超管视角只看全站重置。
  const statsResetInfo = user => statsResets.currentReset(db, {
    scope: scopedGroupId(user) ? "group" : "all",
    scopeId: scopedGroupId(user) || 0,
    dayStartHour: config.dayStartHour
  });

  app.get("/api/stats", requireAuth, (req, res) => {
    const reset = statsResetInfo(req.user);
    res.json({
      stats: getStats(db, req.query.days, {
        ...statsScope(req),
        resetAt: reset?.resetAt || null,
        dayStartHour: config.dayStartHour,
        slaFirstResponseMinutes: config.slaFirstResponseMinutes
      }),
      reset
    });
  });

  // 组长手动把今天的统计清零重来（只影响今天，消息和会话不删）。
  app.post("/api/stats/reset", requireAuth, (req, res) => {
    if (!isSuperAdmin(req.user) && req.user.role !== "admin") {
      return jsonError(res, 403, "只有组长可以重置当日统计");
    }
    const requested = parseId(req.body?.groupId);
    let scope = "all";
    let scopeId = 0;
    if (!isSuperAdmin(req.user)) {
      const ownGroupId = Number(req.user.groupId || 0);
      if (!ownGroupId) return jsonError(res, 403, "你还没有分组，不能重置统计");
      if (requested && requested !== ownGroupId) return jsonError(res, 403, "只能重置本组统计");
      scope = "group";
      scopeId = ownGroupId;
    } else if (requested) {
      scope = "group";
      scopeId = requested;
    }
    if (scope === "group" && !db.prepare("SELECT 1 FROM groups WHERE id = ?").get(scopeId)) {
      return jsonError(res, 404, "分组不存在");
    }
    const reset = statsResets.resetToday(db, {
      scope,
      scopeId,
      userId: req.user.id,
      dayStartHour: config.dayStartHour
    });
    audit(db, req.user.id, "stats.reset", "stats", scope === "group" ? `group:${scopeId}` : "all",
      JSON.stringify({ dayKey: reset?.dayKey, resetAt: reset?.resetAt }));
    broadcaster?.broadcast({ type: "stats.reset", reset });
    res.json({ ok: true, reset });
  });

  app.get("/api/stats/leads", requireAuth, (req, res) => {
    res.json({
      leads: getLeadStats(db, req.query.days, {
        ...statsScope(req),
        resetAt: statsResetInfo(req.user)?.resetAt || null,
        dayStartHour: config.dayStartHour
      })
    });
  });

  // 数据大屏：一次性返回大屏需要的所有数字，避免前端拼十几个请求。
  app.get("/api/stats/screen", requireAuth, asyncRoute(async (req, res) => {
    const scope = statsScope(req);
    const dayStartHour = Number.isFinite(config.dayStartHour) ? config.dayStartHour : 12;
    const options = { ...scope, dayStartHour, resetAt: statsResetInfo(req.user)?.resetAt || null };
    const reset = statsResetInfo(req.user);
    const leadsToday = getLeadStats(db, 1, options);
    const leadsAll = getLeadTotals(db, scope);
    const leadsByAccount = getLeadStatsByAccount(db, options);
    const stats = getStats(db, 1, { ...options, slaFirstResponseMinutes: config.slaFirstResponseMinutes });
    const groupId = scopedGroupId(req.user);

    const activity = new Map(
      db.prepare(
        `SELECT account_id, MAX(last_message_at) AS last_at
           FROM conversations WHERE account_id IS NOT NULL GROUP BY account_id`
      ).all().map(row => [Number(row.account_id), row.last_at])
    );
    const idleCutoff = new Date(Date.now() - 7 * 86400000).toISOString();

    // 统计员（推广）看自己分组挂的号；管理员沿用原来的可见范围。
    const visibleAccounts = !accounts?.enabled
      ? []
      : req.user.role === "viewer"
        ? accounts.listForGroup(req.user)
        : accounts.list(req.user);
    const accountRows = visibleAccounts.map(account => {
      const status = account.status || {};
      const online = Boolean(status.running) ||
        (account.channel === "telegram_bot" && Boolean(status.configured));
      const counts = leadsByAccount.get(Number(account.id)) || { total: 0, todayTotal: 0, duplicate: 0, todayDuplicate: 0 };
      const lastAt = activity.get(Number(account.id)) || null;
      const handle = status.me?.username
        ? `@${status.me.username}`
        : (/^@/.test(account.label || "") ? account.label : "");
      const displayName = account.displayName || status.me?.name || "";
      const promoteUrl = accountAddTarget(account);
      return {
        id: account.id,
        channel: account.channel,
        channelLabel: account.channelLabel,
        label: account.label || "",
        landingUrl: promoteUrl ? landingUrlFor(req, account.id, promoteUrl) : "",
        // Facebook 没有 @用户名：有昵称用昵称，没有就把主页地址摆出来，统计员才复制得走
        username: handle || displayName ||
          (account.channel === "facebook"
            ? (promoteUrl ? promoteUrl.replace(/^https?:\/\/(www\.)?/, "") : account.label || "")
            : account.externalId || ""),
        promoteUrl,
        nickname: displayName,
        groupName: account.groupName || "",
        online,
        loginRequired: Boolean(status.loginRequired),
        leadsToday: counts.todayTotal,
        leadsTotal: counts.total,
        duplicateToday: counts.todayDuplicate,
        duplicateTotal: counts.duplicate,
        idle7d: Boolean(online) && (!lastAt || lastAt < idleCutoff),
        lastActiveAt: lastAt
      };
    });

    const online = accountRows.filter(row => row.online).length;
    const plan = getGroupPlan(db, req.user.groupId || null);
    const agentCount = groupId
      ? Number(db.prepare(
        "SELECT COUNT(*) AS c FROM users WHERE active = 1 AND group_id = ? AND role IN ('admin', 'agent')"
      ).get(groupId).c || 0)
      : Number(db.prepare(
        "SELECT COUNT(*) AS c FROM users WHERE active = 1 AND role IN ('admin', 'agent', 'super_admin')"
      ).get().c || 0);
    const activeInvite = groupId
      ? listInvites(db, groupId).find(invite => !invite.usedAt && !invite.revokedAt) || null
      : null;

    res.json({
      generatedAt: new Date().toISOString(),
      dayStartHour,
      // 大屏上的「统计重置」要显示真正最后一次重置的时间，不能只写死 12:00
      reset,
      role: req.user.role,
      groupName: groupId ? (getGroup(db, groupId)?.name || "") : "全站",
      leads: {
        today: { total: leadsToday.total, duplicate: leadsToday.duplicate, valid: leadsToday.valid },
        all: leadsAll
      },
      conversations: {
        today: stats.totals.newConversations,
        open: stats.totals.open,
        unanswered: stats.totals.unanswered,
        messagesIn: stats.totals.messagesIn,
        messagesOut: stats.totals.messagesOut,
        avgFirstResponseMinutes: stats.totals.avgFirstResponseMinutes
      },
      accounts: {
        total: accountRows.length,
        online,
        offline: accountRows.length - online,
        idle7d: accountRows.filter(row => row.idle7d).length
      },
      plan: {
        seats: plan.seats,
        expiresAt: plan.expiresAt,
        daysLeft: plan.daysLeft,
        expired: plan.expired
      },
      seats: { assigned: plan.seats, used: agentCount },
      // 邀请码能开出管理员账号，只给管理员看，统计员（推广）一律不下发。
      invite: activeInvite && req.user.role !== "viewer"
        ? { code: activeInvite.code, groupName: activeInvite.groupName, asLeader: activeInvite.asLeader }
        : null,
      features: [
        { key: "ai", label: "AI 自动回复", enabled: Boolean(config.aiEnabled && config.aiApiKey) },
        // 免费通道（google-web / mymemory）不需要 Key，按「翻译服务是否可用」判断
        { key: "translate", label: "自动翻译", enabled: Boolean(translate?.configured?.()) },
        { key: "media", label: "媒体本地缓存", enabled: true },
        { key: "groups", label: "分组数据隔离", enabled: true },
        { key: "ops", label: "运维巡检", enabled: Boolean(config.opsChatId) }
      ],
      rows: accountRows
    });
  }));

  app.get("/api/stats/team-daily", requireAuth, (req, res) => {
    res.json({
      stats: getTeamDailyStats(db, req.query.days, {
        ...statsScope(req),
        resetAt: statsResetInfo(req.user)?.resetAt || null,
        dayStartHour: config.dayStartHour
      })
    });
  });

  app.get("/api/stats/groups", requireAuth, (req, res) => {
    if (req.user.role === "agent") {
      return res.status(403).json({ error: "只有管理员可以查看分组统计" });
    }
    const scoped = scopedGroupId(req.user);
    const options = {
      dayStartHour: config.dayStartHour,
      slaFirstResponseMinutes: config.slaFirstResponseMinutes
    };
    const { duplicates } = duplicateReport(db, null);
    const duplicatesIn = groupId => duplicates.filter(entry => (
      groupId ? entry.groupIds.includes(groupId) : !entry.groupIds.length
    ));
    const rows = listGroups(db)
      .filter(group => group.active && (!scoped || group.id === scoped))
      .map(group => ({
        groupId: group.id,
        groupName: group.name,
        duplicates: duplicatesIn(group.id).length,
        totals: getStats(db, req.query.days, {
          ...options,
          groupId: group.id,
          resetAt: statsResets.currentReset(db, {
            scope: "group",
            scopeId: group.id,
            dayStartHour: config.dayStartHour
          })?.resetAt || null
        }).totals
      }));
    const ungrouped = scoped ? null : getStats(db, req.query.days, {
      ...options,
      ungrouped: true,
      resetAt: statsResets.currentReset(db, {
        scope: "all",
        scopeId: 0,
        dayStartHour: config.dayStartHour
      })?.resetAt || null
    }).totals;
    if (ungrouped && (ungrouped.conversations || ungrouped.newConversations || ungrouped.messagesIn)) {
      rows.push({
        groupId: null,
        groupName: "未分组",
        duplicates: duplicatesIn(null).length,
        totals: ungrouped
      });
    }
    res.json({
      groups: rows,
      totals: getStats(db, req.query.days, {
        ...options,
        ...statsScope(req),
        resetAt: statsResetInfo(req.user)?.resetAt || null
      }).totals
    });
  });

  app.get("/api/stats/export.csv", requireAuth, (req, res) => {
    const stats = getStats(db, req.query.days, {
      ...statsScope(req),
      resetAt: statsResetInfo(req.user)?.resetAt || null,
      dayStartHour: config.dayStartHour,
      slaFirstResponseMinutes: config.slaFirstResponseMinutes
    });
    const quote = value => `"${String(value ?? "").replace(/"/g, '""')}"`;
    const lines = [[
      "客服", "用户名", "角色", "进人", "新分配", "当前接待", "未回",
      "跟进中", "已关闭", "未读", "发出消息", "平均首响(分钟)", "平均解决(分钟)", "SLA超时"
    ]];
    for (const agent of stats.agents) {
      lines.push([
        agent.displayName,
        agent.username,
        isAdminRole(agent.role) ? "管理员" : "客服",
        agent.newConversations,
        agent.newAssigned,
        agent.assigned,
        agent.open,
        agent.pending,
        agent.closed,
        agent.unread,
        agent.outbound,
        agent.avgFirstResponseMinutes ?? "",
        agent.avgResolutionMinutes ?? "",
        agent.slaBreaches
      ]);
    }
    const csv = "\uFEFF" + lines.map(row => row.map(quote).join(",")).join("\r\n");
    res.setHeader("content-type", "text/csv; charset=utf-8");
    res.setHeader("content-disposition", `attachment; filename="support-stats-${stats.rangeDays}d.csv"`);
    res.send(csv);
  });

  // 快捷回复是"每人一份"：默认看自己的；超管能切到任意客服，组长能切本组的人
  function cannedViewMode(user, ownerId) {
    if (ownerId === user.id) return "self";
    if (isSuperAdmin(user)) return "all";
    if (isGroupAdminUser(user) && user.groupId) {
      const row = db.prepare("SELECT group_id FROM users WHERE id = ?").get(ownerId);
      if (row && Number(row.group_id) === Number(user.groupId)) return "group";
    }
    return null;
  }

  function cannedCanSwitch(user) {
    return isSuperAdmin(user) || (isGroupAdminUser(user) && Boolean(user.groupId));
  }

  function cannedOwnerOptions(user) {
    const rows = db.prepare(
      `SELECT u.id, u.display_name, u.username, u.group_id, COUNT(r.id) AS total
         FROM users u
         LEFT JOIN canned_replies r ON r.created_by = u.id
        WHERE u.active = 1
        GROUP BY u.id
        ORDER BY u.display_name COLLATE NOCASE ASC, u.id ASC`
    ).all();
    return rows
      .filter(row => isSuperAdmin(user) || Number(row.group_id) === Number(user.groupId))
      .map(row => ({ id: row.id, displayName: row.display_name || row.username || `#${row.id}`, total: row.total }));
  }

  app.get("/api/canned-replies", requireAuth, (req, res) => {
    const raw = req.query?.owner;
    const ownerId = raw && raw !== "me" ? parseId(raw) : req.user.id;
    if (!ownerId) return jsonError(res, 400, "客服 ID 不合法");
    const mode = cannedViewMode(req.user, ownerId);
    if (!mode) return jsonError(res, 403, "只能看自己的快捷回复");
    const owner = db.prepare("SELECT id, display_name, username FROM users WHERE id = ?").get(ownerId);
    if (!owner) return jsonError(res, 404, "客服不存在");
    res.json({
      items: listCannedReplies(db, ownerId),
      owner: { id: owner.id, displayName: owner.display_name || owner.username || `#${owner.id}` },
      editable: mode === "self" || isSuperAdmin(req.user),
      owners: cannedCanSwitch(req.user) ? cannedOwnerOptions(req.user) : []
    });
  });

  // ---------- 同一客户档案：自动认出的同客户会话 + 手动关联的跨渠道会话 ----------
  const toLinkedConversation = row => ({
    id: row.id,
    channel: row.channel,
    title: row.title,
    username: row.username,
    status: row.status,
    accountLabel: row.account_label || row.account_display_name || "",
    lastMessageAt: row.last_message_at || row.created_at || null,
    manual: true
  });

  app.get("/api/conversations/:id/related", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !accessibleConversation(req, id)) return jsonError(res, 404, "会话不存在");
    const auto = relatedConversations(db, id);
    const linked = db.prepare(
      `SELECT c.id, c.channel, c.title, c.username, c.status, c.created_at, c.last_message_at,
              a.label AS account_label, a.display_name AS account_display_name
         FROM conversation_links l
         JOIN conversations c ON c.id = l.b_id
         LEFT JOIN channel_accounts a ON a.id = c.account_id
        WHERE l.a_id = ?
        ORDER BY COALESCE(c.last_message_at, c.created_at) DESC`
    ).all(id)
      .filter(row => accessibleConversation(req, row.id))
      .map(toLinkedConversation);
    res.json({
      identity: auto.identity,
      auto: auto.items.filter(item => accessibleConversation(req, item.id)),
      linked
    });
  });

  app.post("/api/conversations/:id/links", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const targetId = parseId(req.body?.targetId);
    if (!id || !accessibleConversation(req, id)) return jsonError(res, 404, "会话不存在");
    if (!targetId || !accessibleConversation(req, targetId)) return jsonError(res, 404, "要关联的会话不存在");
    if (id === targetId) return jsonError(res, 400, "不能和自己关联");
    if (req.user.role === "viewer") return jsonError(res, 403, "统计员只能查看");
    const now = nowIso();
    const insert = db.prepare(
      "INSERT OR IGNORE INTO conversation_links (a_id, b_id, created_by, created_at) VALUES (?, ?, ?, ?)"
    );
    insert.run(id, targetId, req.user.id, now);
    insert.run(targetId, id, req.user.id, now);
    audit(db, req.user.id, "conversation.linked", "conversation", id, String(targetId));
    res.status(201).json({ ok: true });
  });

  app.delete("/api/conversations/:id/links/:targetId", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const targetId = parseId(req.params.targetId);
    if (!id || !accessibleConversation(req, id)) return jsonError(res, 404, "会话不存在");
    if (req.user.role === "viewer") return jsonError(res, 403, "统计员只能查看");
    const remove = db.prepare("DELETE FROM conversation_links WHERE (a_id = ? AND b_id = ?) OR (a_id = ? AND b_id = ?)");
    remove.run(id, targetId, targetId, id);
    audit(db, req.user.id, "conversation.unlinked", "conversation", id, String(targetId));
    res.json({ ok: true });
  });

  // ---------- 内部备注：客户看不到的组内讨论 ----------
  const toComment = row => row && {
    id: row.id,
    conversationId: row.conversation_id,
    userId: row.user_id,
    userName: row.display_name || row.username || "同事",
    body: row.body,
    createdAt: row.created_at
  };

  app.get("/api/conversations/:id/comments", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !accessibleConversation(req, id)) return jsonError(res, 404, "会话不存在");
    const rows = db.prepare(
      `SELECT c.*, u.display_name, u.username
         FROM conversation_comments c
         LEFT JOIN users u ON u.id = c.user_id
        WHERE c.conversation_id = ?
        ORDER BY c.id ASC
        LIMIT 300`
    ).all(id);
    res.json({ items: rows.map(toComment) });
  });

  app.post("/api/conversations/:id/comments", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    if (!id || !accessibleConversation(req, id)) return jsonError(res, 404, "会话不存在");
    if (req.user.role === "viewer") return jsonError(res, 403, "统计员只能查看，不能写内部备注");
    const body = String(req.body?.body || "").trim();
    if (!body) return jsonError(res, 400, "备注内容不能为空");
    if (body.length > 1000) return jsonError(res, 400, "内部备注不能超过 1000 个字符");

    const result = db.prepare(
      "INSERT INTO conversation_comments (conversation_id, user_id, body, created_at) VALUES (?, ?, ?, ?)"
    ).run(id, req.user.id, body, nowIso());
    const row = db.prepare(
      `SELECT c.*, u.display_name, u.username
         FROM conversation_comments c
         LEFT JOIN users u ON u.id = c.user_id
        WHERE c.id = ?`
    ).get(Number(result.lastInsertRowid));
    const comment = toComment(row);

    // @ 到谁，谁收到提醒（按显示名或用户名匹配，忽略大小写）
    const lowered = body.toLowerCase();
    const mentioned = db.prepare("SELECT id, display_name, username FROM users WHERE active = 1 AND id != ?")
      .all(req.user.id)
      .filter(user => [user.display_name, user.username].filter(Boolean).some(name => {
        const token = `@${String(name).toLowerCase()}`;
        const index = lowered.indexOf(token);
        if (index === -1) return false;
        const next = lowered.charAt(index + token.length);
        return !next || /[\s,，。:：;；!！?？、]/.test(next);
      }))
      .map(user => user.id);

    broadcaster?.broadcast({
      type: "comment.created",
      conversationId: id,
      conversationTitle: accessibleConversation(req, id)?.title || "",
      comment,
      mentions: mentioned
    });
    res.status(201).json({ comment });
  });

  // ---------- 素材库：报价单、产品图这些反复要发的文件 ----------
  const assetsDir = path.join(config.dataDir || path.join(config.root, "data"), "assets");
  fs.mkdirSync(assetsDir, { recursive: true });
  const ASSET_MAX_BYTES = 12 * 1024 * 1024;
  const ASSET_MIME_EXT = {
    "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif",
    "application/pdf": "pdf",
    "application/msword": "doc",
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
    "application/vnd.ms-excel": "xls",
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
    "text/plain": "txt",
    "application/zip": "zip",
    "video/mp4": "mp4"
  };

  const toAsset = row => row && {
    id: row.id,
    name: row.name,
    mime: row.mime,
    size: Number(row.size || 0),
    uploadedBy: row.uploaded_by,
    uploadedByName: row.uploaded_by_name || "",
    createdAt: row.created_at,
    url: `/api/assets/${row.id}/file`
  };

  app.get("/api/assets", requireAuth, (req, res) => {
    const rows = db.prepare(
      `SELECT a.*, u.display_name AS uploaded_by_name
         FROM media_assets a
         LEFT JOIN users u ON u.id = a.uploaded_by
        ORDER BY a.id DESC
        LIMIT 200`
    ).all();
    res.json({ items: rows.map(toAsset) });
  });

  app.post(
    "/api/assets",
    requireAuth,
    express.raw({ type: () => true, limit: ASSET_MAX_BYTES }),
    (req, res) => {
      if (!isAdminRole(req.user.role) && req.user.role !== "agent") {
        return jsonError(res, 403, "没有上传素材的权限");
      }
      const buffer = Buffer.isBuffer(req.body) ? req.body : null;
      if (!buffer || !buffer.length) return jsonError(res, 400, "没有收到文件内容");
      if (buffer.length > ASSET_MAX_BYTES) return jsonError(res, 413, "素材不能超过 12MB");
      const mime = String(req.headers["content-type"] || "").split(";")[0].trim().toLowerCase();
      const extension = ASSET_MIME_EXT[mime];
      if (!extension) return jsonError(res, 415, "只支持图片、PDF、Word、Excel、txt、zip、mp4");
      const rawName = String(req.query.name || "").trim().slice(0, 120);
      if (!rawName) return jsonError(res, 400, "缺少素材名称");
      const filename = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}.${extension}`;
      fs.writeFileSync(path.join(assetsDir, filename), buffer);
      const now = nowIso();
      const result = db.prepare(
        `INSERT INTO media_assets (name, mime, size, filename, uploaded_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(rawName, mime, buffer.length, filename, req.user.id, now);
      const row = db.prepare("SELECT * FROM media_assets WHERE id = ?").get(Number(result.lastInsertRowid));
      audit(db, req.user.id, "asset.uploaded", "media_asset", row.id, JSON.stringify({ name: rawName }));
      res.status(201).json({ asset: toAsset(row) });
    }
  );

  app.get("/api/assets/:id/file", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? db.prepare("SELECT * FROM media_assets WHERE id = ?").get(id) : null;
    if (!row) return res.status(404).type("text/plain").send("素材不存在");
    const fullPath = path.join(assetsDir, row.filename);
    if (!fs.existsSync(fullPath)) return res.status(404).type("text/plain").send("素材文件丢失");
    res.setHeader("Content-Type", row.mime || "application/octet-stream");
    res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(row.name)}`);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(fullPath);
  });

  app.delete("/api/assets/:id", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const row = id ? db.prepare("SELECT * FROM media_assets WHERE id = ?").get(id) : null;
    if (!row) return jsonError(res, 404, "素材不存在");
    if (!isAdminRole(req.user.role) && row.uploaded_by !== req.user.id) {
      return jsonError(res, 403, "只能删除自己上传的素材");
    }
    db.prepare("DELETE FROM media_assets WHERE id = ?").run(id);
    db.prepare("UPDATE canned_replies SET asset_id = NULL WHERE asset_id = ?").run(id);
    try {
      fs.unlinkSync(path.join(assetsDir, row.filename));
    } catch {}
    audit(db, req.user.id, "asset.deleted", "media_asset", id, JSON.stringify({ name: row.name }));
    res.json({ ok: true });
  });

  // 快捷回复的配图走素材库：先传到 /api/assets，再把 assetId 挂上来
  const cannedAssetOf = assetId => {
    const id = parseId(assetId);
    if (!id) return null;
    const row = db.prepare("SELECT id, name, mime FROM media_assets WHERE id = ?").get(id);
    if (!row) return { error: "配图不存在，请重新上传" };
    if (!String(row.mime || "").toLowerCase().startsWith("image/")) return { error: "快捷回复只能配图片" };
    return { id: row.id };
  };

  app.post("/api/canned-replies", requireAuth, (req, res) => {
    const title = String(req.body?.title || "").trim();
    const content = String(req.body?.content || "").trim();
    const category = String(req.body?.category || "").trim();
    if (!title || title.length > 40) return jsonError(res, 400, "标题需为 1-40 个字符");
    if (category.length > 20) return jsonError(res, 400, "分类不能超过 20 个字符");

    const asset = req.body?.assetId ? cannedAssetOf(req.body.assetId) : null;
    if (asset?.error) return jsonError(res, 400, asset.error);
    if (!content && !asset) return jsonError(res, 400, "文字和图片至少要有一样");
    if (content.length > 2000) return jsonError(res, 400, "内容需为 1-2000 个字符");

    const ownerId = req.body?.ownerId ? parseId(req.body.ownerId) : req.user.id;
    if (!ownerId) return jsonError(res, 400, "客服 ID 不合法");
    if (ownerId !== req.user.id && !isSuperAdmin(req.user)) {
      return jsonError(res, 403, "只能给自己加快捷回复");
    }

    const now = nowIso();
    const nextOrder = db.prepare(
      "SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM canned_replies WHERE created_by = ?"
    ).get(ownerId).n;
    const result = db.prepare(
      `INSERT INTO canned_replies (title, content, category, asset_id, created_by, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(title, content, category || null, asset?.id || null, ownerId, nextOrder, now, now);
    const row = getCannedReplyById(db, Number(result.lastInsertRowid));
    audit(db, req.user.id, "canned_reply.created", "canned_reply", row.id, JSON.stringify({ title, ownerId }));
    res.status(201).json({ reply: toCannedReply(row) });
  });

  // 整表重排：前端把本人全部 id 按新顺序发上来，一次写回 sort_order。
  app.put("/api/canned-replies/order", requireAuth, (req, res) => {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number) : [];
    if (!ids.length || ids.some(id => !Number.isInteger(id))) {
      return jsonError(res, 400, "排序列表不合法");
    }
    const ownerId = req.body?.ownerId ? parseId(req.body.ownerId) : req.user.id;
    if (!ownerId) return jsonError(res, 400, "客服 ID 不合法");
    if (ownerId !== req.user.id && !isSuperAdmin(req.user)) {
      return jsonError(res, 403, "只能调整自己的快捷回复顺序");
    }
    const ownIds = db.prepare("SELECT id FROM canned_replies WHERE created_by = ?").all(ownerId).map(row => row.id);
    const ownSet = new Set(ownIds);
    if (ids.length !== ownIds.length || new Set(ids).size !== ids.length || !ids.every(id => ownSet.has(id))) {
      return jsonError(res, 400, "排序列表必须正好包含自己的全部快捷回复");
    }
    const update = db.prepare("UPDATE canned_replies SET sort_order = ? WHERE id = ?");
    db.exec("BEGIN IMMEDIATE;");
    try {
      ids.forEach((id, index) => update.run(index + 1, id));
      db.exec("COMMIT;");
    } catch (error) {
      db.exec("ROLLBACK;");
      throw error;
    }
    res.json({ items: listCannedReplies(db, ownerId) });
  });

  app.patch("/api/canned-replies/:id", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const target = id ? getCannedReplyById(db, id) : null;
    if (!target) return jsonError(res, 404, "快捷回复不存在");
    if (target.created_by !== req.user.id && !isSuperAdmin(req.user)) {
      return jsonError(res, 403, "只能修改自己的快捷回复");
    }

    const nextTitle = req.body?.title !== undefined ? String(req.body.title).trim() : target.title;
    const nextContent = req.body?.content !== undefined ? String(req.body.content).trim() : target.content;
    const nextCategory = req.body?.category !== undefined ? String(req.body.category || "").trim() : (target.category || "");
    if (!nextTitle || nextTitle.length > 40) return jsonError(res, 400, "标题需为 1-40 个字符");
    if (nextCategory.length > 20) return jsonError(res, 400, "分类不能超过 20 个字符");

    let nextAssetId = target.asset_id || null;
    if (req.body?.assetId !== undefined) {
      if (req.body.assetId === null || req.body.assetId === "") {
        nextAssetId = null;
      } else {
        const asset = cannedAssetOf(req.body.assetId);
        if (asset?.error) return jsonError(res, 400, asset.error);
        nextAssetId = asset.id;
      }
    }
    if (!nextContent && !nextAssetId) return jsonError(res, 400, "文字和图片至少要有一样");
    if (nextContent.length > 2000) return jsonError(res, 400, "内容需为 1-2000 个字符");

    db.prepare(
      "UPDATE canned_replies SET title = ?, content = ?, category = ?, asset_id = ?, updated_at = ? WHERE id = ?"
    ).run(
      nextTitle,
      nextContent,
      nextCategory || null,
      nextAssetId,
      nowIso(),
      id
    );
    audit(db, req.user.id, "canned_reply.updated", "canned_reply", id, JSON.stringify({ title: nextTitle }));
    res.json({ reply: toCannedReply(getCannedReplyById(db, id)) });
  });

  app.delete("/api/canned-replies/:id", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const target = id ? getCannedReplyById(db, id) : null;
    if (!target) return jsonError(res, 404, "快捷回复不存在");
    if (target.created_by !== req.user.id && !isSuperAdmin(req.user)) {
      return jsonError(res, 403, "只能删除自己的快捷回复");
    }
    db.prepare("DELETE FROM canned_replies WHERE id = ?").run(id);
    audit(db, req.user.id, "canned_reply.deleted", "canned_reply", id, JSON.stringify({ title: target.title }));
    res.json({ ok: true });
  });

  app.post("/api/conversations/:id/read", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const conversation = accessibleConversation(req, id);
    if (!conversation) return jsonError(res, 404, "会话不存在");

    db.prepare("UPDATE conversations SET unread_count = 0, updated_at = ? WHERE id = ?").run(
      nowIso(),
      id
    );
    // 提前在浏览器里打开这个会话，真正回复时不用再等整页加载
    accounts.warm?.(conversation);
    broadcaster?.broadcast({
      type: "conversation.read",
      conversationId: id,
      unreadCount: 0,
      assigneeId: conversation.assignee_id
    });
    res.json({ ok: true });
  });

  app.post("/api/conversations/:id/unread", requireAuth, (req, res) => {
    const id = parseId(req.params.id);
    const conversation = accessibleConversation(req, id);
    if (!conversation) return jsonError(res, 404, "会话不存在");

    const unreadCount = Math.max(Number(conversation.unread_count || 0), 1);
    db.prepare("UPDATE conversations SET unread_count = ?, updated_at = ? WHERE id = ?").run(
      unreadCount,
      nowIso(),
      id
    );
    broadcaster?.broadcast({
      type: "conversation.unread",
      conversationId: id,
      unreadCount,
      assigneeId: conversation.assignee_id
    });
    res.json({ ok: true, unreadCount });
  });

  app.get("/api/messages/:id/media", requireAuth, asyncRoute(async (req, res) => {
    const id = parseId(req.params.id);
    const message = id ? getMessageById(db, id) : null;
    if (!message) return jsonError(res, 404, "消息不存在");

    const conversation = accessibleConversation(req, message.conversation_id);
    if (!conversation) return jsonError(res, 404, "会话不存在");
    const channel = conversation.channel || "telegram";

    // 本地已落盘的媒体优先，避免每次都回源 Telegram / WhatsApp。
    const meta = safeJsonParse(message.meta_json, {});
    const localFile = typeof meta.localFile === "string" ? path.basename(meta.localFile) : "";
    if (localFile) {
      const mediaDir = message.direction === "in" ? "inbound-media" : "outbound-media";
      const filePath = path.join(config.dataDir, mediaDir, localFile);
      let stat;
      try {
        stat = fs.statSync(filePath);
      } catch {
        stat = null;
      }
      if (stat?.isFile()) {
        const safeName = String(meta.fileName || localFile).replace(/["\\\r\n]/g, "_");
        const mimeType = normalizeMediaMimeType(meta.mimeType, safeName);
        const safeInline = /^(image\/(jpeg|jpg|png|gif|webp|bmp|avif)|video\/(mp4|webm|ogg)|audio\/(mpeg|mp4|ogg|wav|webm))$/i
          .test(mimeType);
        res.setHeader("Content-Type", mimeType);
        res.setHeader("Content-Length", String(stat.size));
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.setHeader(
          "Content-Disposition",
          `${safeInline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(safeName)}`
        );
        res.setHeader("Cache-Control", "private, max-age=300");
        fs.createReadStream(filePath)
          .on("error", () => {
            if (!res.headersSent) res.status(404).end();
            else res.destroy();
          })
          .pipe(res);
        return;
      }
      if (channel !== "telegram") return jsonError(res, 404, "媒体文件不存在");
    }

    if (channel === "whatsapp_web") {
      return jsonError(res, 501, "当前消息没有可用的本地媒体");
    }

    if (channel !== "telegram") {
      return jsonError(res, 501, "当前渠道暂不支持媒体下载");
    }
    if (!conversation.account_id && !telegram?.configured) {
      return jsonError(res, 503, "未配置 Telegram Bot Token");
    }

    let media;
    try {
      media = conversation.account_id
        ? await accounts.getMedia(conversation, message)
        : await telegram.getMedia(message);
    } catch (error) {
      logger?.warn("获取 Telegram 媒体失败", error.message);
      return jsonError(res, 502, "获取媒体失败");
    }
    if (!media?.response?.body) return jsonError(res, 404, "媒体不存在");

    const safeName = String(media.fileName || "telegram-file").replace(/["\\\r\n]/g, "_");
    const mimeType = normalizeMediaMimeType(media.mimeType, safeName);
    const safeInline = /^(image\/(jpeg|jpg|png|gif|webp|bmp|avif)|video\/(mp4|webm|ogg)|audio\/(mpeg|mp4|ogg|wav|webm))$/i
      .test(mimeType);
    res.setHeader("Content-Type", mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader(
      "Content-Disposition",
      `${safeInline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(safeName)}`
    );
    res.setHeader("Cache-Control", "private, max-age=300");

    Readable.fromWeb(media.response.body)
      .on("error", () => {
        if (!res.headersSent) res.status(502).end();
        else res.destroy();
      })
      .pipe(res);
  }));

  // 在线人数：谁开着收件箱谁算在线（超管也算），同一个人的多个标签页只算一次。
  // 设了「暂停接待」的人不算在线，单独列出来，这样顶栏的数字和自动回复「有没有客服在线」的判断是同一个口径
  function presencePayload() {
    const connected = broadcaster?.onlineUsers?.() || [];
    const order = { super_admin: 0, admin: 1, agent: 2, viewer: 3 };
    const byRole = (a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9) || a.id - b.id;
    const ids = connected.map(user => Number(user.id)).filter(id => Number.isFinite(id) && id > 0);
    const acceptingById = new Map();
    if (ids.length) {
      const rows = db.prepare(
        `SELECT id, accepting FROM users WHERE id IN (${ids.map(() => "?").join(", ")})`
      ).all(...ids);
      for (const row of rows) acceptingById.set(Number(row.id), Number(row.accepting) !== 0);
    }
    const isPaused = user => acceptingById.get(Number(user.id)) === false;
    const users = connected.filter(user => !isPaused(user)).sort(byRole);
    const paused = connected.filter(isPaused).sort(byRole);
    return { count: users.length, users, paused, pausedCount: paused.length };
  }

  function broadcastAutoReplyState() {
    if (typeof broadcaster?.broadcastAll !== "function" || !autoReply) return;
    broadcaster.broadcastAll({ type: "auto-reply", autoReply: autoReply.status() });
  }

  function broadcastPresence() {
    if (typeof broadcaster?.broadcastAll !== "function") return;
    // 在线人数 0 <-> 有人 一变，自动回复跟着开/关，员工的手动开关也会被清掉
    const change = autoReply?.handlePresenceChange?.();
    broadcaster.broadcastAll({ type: "presence", ...presencePayload() });
    if (change?.changed) broadcastAutoReplyState();
  }

  app.get("/api/presence", requireAuth, (req, res) => {
    res.json(presencePayload());
  });

  // 正在回复：输入框一有字就报一次，别人页面上的会话会闪。typing:false 表示写完了/清空了
  function broadcastTyping(conversationId, entry) {
    if (typeof broadcaster?.broadcastAll !== "function") return;
    broadcaster.broadcastAll({
      type: "conversation.typing",
      conversationId,
      userId: entry.userId,
      displayName: entry.displayName,
      typing: Boolean(entry.typing),
      until: entry.until || null
    });
  }

  app.post("/api/conversations/:id/typing", requireAuth, (req, res) => {
    const conversationId = Number(req.params.id);
    const conversation = db.prepare("SELECT id FROM conversations WHERE id = ?").get(conversationId);
    if (!conversation) return jsonError(res, 404, "会话不存在");
    const wanted = req.body?.typing !== false;
    if (!wanted) {
      const removed = typing.clear(conversationId, req.user.id);
      if (removed) broadcastTyping(conversationId, { userId: req.user.id, displayName: req.user.displayName, typing: false });
      return res.json({ ok: true, typing: false });
    }
    const entry = typing.mark(conversationId, req.user);
    broadcastTyping(conversationId, { ...entry, typing: true });
    res.json({ ok: true, typing: true, until: entry.until });
  });

  // 谁正在回复（页面刷新后拿一次，避免等下一次心跳）
  app.get("/api/conversations/:id/typing", requireAuth, (req, res) => {
    const conversationId = Number(req.params.id);
    const users = typing.active(conversationId).map(entry => ({
      userId: entry.userId,
      displayName: entry.displayName,
      until: entry.until
    }));
    res.json({ users });
  });

  const typingSweep = setInterval(() => {
    for (const expired of typing.sweep()) {
      broadcastTyping(expired.conversationId, { ...expired, typing: false });
    }
  }, 3000);
  typingSweep.unref?.();

  app.get("/api/events", requireAuth, (req, res) => {
    if (!broadcaster) return jsonError(res, 503, "实时通道不可用");

    res.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no"
    });
    res.write("retry: 3000\n\n");
    broadcaster.add(res, req.user);
    broadcastPresence();

    req.on("close", () => {
      broadcaster.remove(res);
      broadcastPresence();
      // 只有这个人一条长连接都不剩了，才把他的「正在回复」撤掉（多标签页不算断）
      if (!broadcaster.onlineUserIds?.().has(Number(req.user.id))) {
        for (const conversationId of typing.clearUser(req.user.id)) {
          broadcastTyping(conversationId, { userId: req.user.id, displayName: req.user.displayName, typing: false });
        }
      }
    });
  });

  app.get("/", (req, res) => {
    const queryIndex = req.originalUrl.indexOf("?");
    const suffix = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : "";
    res.redirect(302, `/app${suffix}`);
  });

  const appShellPath = path.join(config.root, "public", "index.html");
  const stylePath = path.join(config.root, "public", "style.css");
  const screenStylePath = path.join(config.root, "public", "screen.css");
  let appShellCache = null;
  function renderAppShell() {
    const version = String(Math.round(fs.statSync(path.join(config.root, "public", "app.js")).mtimeMs));
    const styleVersion = String(Math.round(fs.statSync(stylePath).mtimeMs));
    const screenStyleVersion = String(Math.round(fs.statSync(screenStylePath).mtimeMs));
    const shellVersion = String(Math.round(fs.statSync(appShellPath).mtimeMs));
    const cacheKey = `${version}:${styleVersion}:${screenStyleVersion}:${shellVersion}`;
    if (appShellCache?.key === cacheKey) return appShellCache.html;
    // 样式内联进 HTML：跨境链路偶发丢单个静态请求，样式表掉了整页就没有排版
    const css = fs.readFileSync(stylePath, "utf8");
    const screenCss = fs.readFileSync(screenStylePath, "utf8");
    const html = fs
      .readFileSync(appShellPath, "utf8")
      .replace('<link rel="stylesheet" href="/style.css">', `<style>\n${css}\n</style>`)
      .replace('<link rel="stylesheet" href="/screen.css">', `<style>\n${screenCss}\n</style>`)
      .replace('/app.js"', `/app.js?v=${version}"`);
    appShellCache = { key: cacheKey, html };
    return html;
  }

  app.get(["/app", "/app/"], (req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.type("html").send(renderAppShell());
  });

  app.get(["/download", "/download/"], (req, res) => {
    res.setHeader("Cache-Control", "no-cache");
    res.sendFile(path.join(config.root, "public", "download.html"));
  });

  app.get(/^\/downloads\/ailis-agent-win-x64-(\d+\.\d+\.\d+)\.zip$/, (req, res) => {
    const version = req.params[0];
    const fileName = `ailis-agent-win-x64-${version}.zip`;
    const localFile = path.join(config.root, "public", "downloads", fileName);
    if (fs.existsSync(localFile)) return res.download(localFile);
    const fallback = version === "1.3.0" && process.env.DESKTOP_DOWNLOAD_URL
      ? process.env.DESKTOP_DOWNLOAD_URL
      : `https://github.com/chaiminyi111-svg/-/releases/download/desktop-v${version}/${fileName}`;
    res.redirect(302, fallback);
  });

  app.get("/index.html", (req, res) => {
    res.redirect(302, "/app");
  });

  app.get("/s/:code", (req, res) => {
    const row = getShareCardByCode(db, req.params.code);
    if (!row) return res.status(404).type("text/plain").send("分享卡不存在或已删除");
    const preview = String(req.query.preview || "") === "1";
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex");
    if (!preview && !isSharePreviewCrawler(req.get("user-agent"))) {
      return res.redirect(302, row.target_url);
    }
    const card = publicCard(row);
    const baseUrl = requestOrigin(req, config);
    res.type("html").send(renderShareCardPage({
      card: row,
      targetUrl: row.target_url,
      imageUrl: `${baseUrl}${card.imageUrl}`,
      shareUrl: `${baseUrl}${card.sharePath}`
    }));
  });

  app.get("/share-cards/:code/image", (req, res) => {
    const row = getShareCardByCode(db, req.params.code);
    if (!row) return res.status(404).type("text/plain").send("分享卡不存在或已删除");
    const fullPath = shareCardImagePath(config, row);
    if (!fullPath || !fs.existsSync(fullPath)) return res.status(404).type("text/plain").send("分享卡图片不存在");
    res.setHeader("Content-Type", row.image_mime || "image/png");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(fullPath);
  });

  app.get("/go", (req, res) => {
    const { whatsappUrl, telegramUrl } = buildSupportLinks(readSupportLinks(db, config));
    const image = readSupportImage(db, config);

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Robots-Tag", "noindex");

    const to = String(req.query.to || "").toLowerCase();
    if (to === "whatsapp" || to === "wa") {
      if (!whatsappUrl) return res.status(503).type("html").send(renderSupportGoPage({
        whatsappUrl, telegramUrl, image
      }));
      return res.redirect(302, whatsappUrl);
    }
    if (to === "telegram" || to === "tg") {
      if (!telegramUrl) return res.status(503).type("html").send(renderSupportGoPage({
        whatsappUrl, telegramUrl, image
      }));
      return res.redirect(302, telegramUrl);
    }

    res.type("html").send(renderSupportGoPage({
      whatsappUrl,
      telegramUrl,
      image
    }));
  });

  app.get("/support-image", (req, res) => {
    const image = readSupportImage(db, config);
    if (!image.imageUrl) return res.status(404).type("text/plain").send("support image not generated");
    const fullPath = supportImagePath(config, image.fileName);
    if (!fs.existsSync(fullPath)) return res.status(404).type("text/plain").send("support image not found");
    res.setHeader("Content-Type", image.mimeType || "image/png");
    res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.sendFile(fullPath);
  });

  const publicDir = path.join(config.root, "public");
  app.use(express.static(publicDir, {
    index: "index.html",
    setHeaders(res, filePath) {
      if (/\.(html|js|css)$/i.test(filePath)) res.setHeader("Cache-Control", "no-cache");
    }
  }));

  app.use((req, res, next) => {
    if (req.path.startsWith("/api/")) return jsonError(res, 404, "接口不存在");
    next();
  });

  app.get("*", (req, res) => {
    res.sendFile(path.join(publicDir, "index.html"));
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (error.type === "entity.parse.failed") {
      return jsonError(res, 400, "请求体不是有效 JSON");
    }
    if (error.type === "entity.too.large") {
      return jsonError(res, 413, "文件不能超过 50MB");
    }
    logger?.error("未处理的 API 错误", error.message);
    res.status(500).json({ error: "服务器内部错误" });
  });

  return app;
}

module.exports = { createApp, VERSION };
