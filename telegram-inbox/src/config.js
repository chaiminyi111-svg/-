const path = require("node:path");
const fs = require("node:fs");

const root = path.resolve(__dirname, "..");
require("dotenv").config({ path: path.join(root, ".env") });

function readInt(name, fallback) {
  const value = Number.parseInt(process.env[name] || "", 10);
  return Number.isFinite(value) ? value : fallback;
}

function readBool(name, fallback) {
  const value = String(process.env[name] || "").toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  return fallback;
}

const dataDir = path.resolve(process.env.DATA_DIR || path.join(root, "data"));
fs.mkdirSync(dataDir, { recursive: true });

const config = {
  root,
  dataDir,
  dbPath: path.resolve(process.env.DATABASE_PATH || path.join(dataDir, "inbox.db")),
  port: readInt("PORT", 3000),
  host: process.env.HOST || "0.0.0.0",
  nodeEnv: process.env.NODE_ENV || "development",
  adminUsername: (process.env.ADMIN_USERNAME || "admin").trim(),
  adminPassword: process.env.ADMIN_PASSWORD || "",
  adminDisplayName: (process.env.ADMIN_DISPLAY_NAME || "管理员").trim(),
  telegramToken: (process.env.TELEGRAM_BOT_TOKEN || "").trim(),
  telegramApiBase: (process.env.TELEGRAM_API_BASE || "https://api.telegram.org").replace(/\/+$/, ""),
  telegramPollTimeout: Math.min(Math.max(readInt("TELEGRAM_POLL_TIMEOUT", 25), 5), 50),
  telegramDeleteWebhook: readBool("TELEGRAM_DELETE_WEBHOOK", false),
  whatsappToken: (process.env.WHATSAPP_TOKEN || "").trim(),
  whatsappPhoneNumberId: (process.env.WHATSAPP_PHONE_NUMBER_ID || "").trim(),
  whatsappVerifyToken: (process.env.WHATSAPP_VERIFY_TOKEN || "").trim(),
  whatsappAppSecret: (process.env.WHATSAPP_APP_SECRET || "").trim(),
  whatsappApiBase: (process.env.WHATSAPP_API_BASE || "https://graph.facebook.com/v20.0").replace(/\/+$/, ""),
  whatsappWebEnabled: readBool("WHATSAPP_WEB_ENABLED", false),
  whatsappWebSessionPath: path.resolve(
    process.env.WHATSAPP_WEB_SESSION_PATH || path.join(dataDir, "whatsapp-web")
  ),
  // 重连后 WhatsApp 会把攒下的离线消息/历史一次性推过来：超过这个分钟数就当"补录"，不响铃不自动回复
  whatsappWebHistoryGraceMinutes: Math.max(readInt("WAWEB_HISTORY_GRACE_MINUTES", 30), 0),
  // 再老的直接不要了，免得把几年前的历史灌进收件箱
  whatsappWebHistoryMaxAgeHours: Math.max(readInt("WAWEB_HISTORY_MAX_AGE_HOURS", 48), 1),
  personalAccountsEnabled: readBool("PERSONAL_ACCOUNTS_ENABLED", true),
  dayStartHour: Math.min(Math.max(readInt("DAY_START_HOUR", 12), 0), 23),
  accountsDir: path.resolve(process.env.ACCOUNTS_DIR || path.join(dataDir, "accounts")),
  // 远端浏览器（CDP）：本机内存不够时，把 Chrome 放别的机器，这里填 http://127.0.0.1:9222 之类
  facebookEnabled: readBool("FACEBOOK_ENABLED", false),
  facebookBrowserExecutable: (process.env.FACEBOOK_BROWSER_EXECUTABLE || "").trim(),
  facebookCdpUrl: (process.env.FACEBOOK_CDP_URL || "").trim(),
  facebookHeadless: readBool("FACEBOOK_HEADLESS", true),
  // 服务器级兜底出口：某个 FB 号没单独配代理时才用它
  facebookProxyUrl: (process.env.FACEBOOK_PROXY_URL || "").trim(),
  facebookPollIntervalMs: Math.max(readInt("FACEBOOK_POLL_MS", 8000), 800),
  facebookSelectors: (process.env.FACEBOOK_SELECTORS || "").trim(),
  facebookDebug: readBool("FACEBOOK_DEBUG", false),
  telegramUserEnabled: readBool("TELEGRAM_USER_ENABLED", false),
  telegramUserApiId: readInt("TELEGRAM_USER_API_ID", 0),
  telegramUserApiHash: (process.env.TELEGRAM_USER_API_HASH || "").trim(),
  telegramUserSessionPath: path.resolve(
    process.env.TELEGRAM_USER_SESSION_PATH || path.join(dataDir, "telegram-user")
  ),
  googleTranslateApiKey: (process.env.GOOGLE_TRANSLATE_API_KEY || "").trim(),
  googleTranslateApiBase: (process.env.GOOGLE_TRANSLATE_API_BASE || "https://translation.googleapis.com").replace(/\/+$/, ""),
  googleTranslateWebApiBase: (process.env.GOOGLE_TRANSLATE_WEB_API_BASE || "https://translate.googleapis.com").replace(/\/+$/, ""),
  googleTranslateWebMainApiBase: (process.env.GOOGLE_TRANSLATE_WEB_MAIN_API_BASE || "https://translate.google.com").replace(/\/+$/, ""),
  googleTranslateChromeApiBase: (process.env.GOOGLE_TRANSLATE_CHROME_API_BASE || "https://clients5.google.com").replace(/\/+$/, ""),
  myMemoryApiBase: (process.env.MYMEMORY_API_BASE || "https://api.mymemory.translated.net").replace(/\/+$/, ""),
  translateProvider: (process.env.TRANSLATE_PROVIDER || "google").trim(),
  translateTarget: (process.env.TRANSLATE_TARGET || "zh-CN").trim(),
  translateTimeoutMs: readInt("TRANSLATE_TIMEOUT_MS", 10000),
  aiEnabled: readBool("AI_ENABLED", false),
  aiApiKey: (process.env.AI_API_KEY || process.env.OPENAI_API_KEY || "").trim(),
  aiBaseUrl: (process.env.AI_BASE_URL || process.env.OPENAI_BASE_URL || "https://api.openai.com/v1").replace(/\/+$/, ""),
  aiModel: (process.env.AI_MODEL || process.env.OPENAI_MODEL || "gpt-4o-mini").trim(),
  aiDefaultMode: (process.env.AI_DEFAULT_MODE || "auto").trim(),
  aiWorkStart: (process.env.AI_WORK_START || "09:00").trim(),
  aiWorkEnd: (process.env.AI_WORK_END || "18:00").trim(),
  aiWorkTimezone: (process.env.AI_WORK_TIMEZONE || "Asia/Shanghai").trim(),
  aiIncludeGroups: readBool("AI_INCLUDE_GROUPS", false),
  aiDelayMs: Math.max(readInt("AI_DELAY_MS", 1500), 0),
  // 只自动回复这么久以内的客户消息；历史补录、重启时残留的旧消息一律不回
  aiFreshMinutes: Math.max(readInt("AI_FRESH_MINUTES", 10), 1),
  // 熔断：窗口内自动回复超过这个条数就停手，防止再出现"一口气回一堆客户"
  aiAutoReplyBurstMax: Math.max(readInt("AI_AUTOREPLY_BURST_MAX", 20), 1),
  aiAutoReplyBurstWindowMinutes: Math.max(readInt("AI_AUTOREPLY_BURST_WINDOW_MINUTES", 10), 1),
  aiTimeoutMs: Math.max(readInt("AI_TIMEOUT_MS", 30000), 1000),
  aiPublicMinIntervalMs: Math.max(readInt("AI_PUBLIC_MIN_INTERVAL_MS", 45000), 0),
  aiMaxContext: Math.min(Math.max(readInt("AI_MAX_CONTEXT", 12), 2), 40),
  autoAssign: readBool("AUTO_ASSIGN", false),
  autoAssignStrategy: (process.env.AUTO_ASSIGN_STRATEGY || "least_active").trim(),
  autoAssignOnlineOnly: readBool("AUTO_ASSIGN_ONLINE_ONLY", true),
  agentMaxActive: Math.min(Math.max(readInt("AGENT_MAX_ACTIVE", 1), 0), 50),
  groupAgentLimit: Math.min(Math.max(readInt("GROUP_AGENT_LIMIT", 5), 1), 50),
  slaFirstResponseMinutes: Math.max(readInt("SLA_FIRST_RESPONSE_MINUTES", 15), 1),
  opsChatId: (process.env.OPS_TELEGRAM_CHAT_ID || "").trim(),
  alertGraceMinutes: Math.max(readInt("ALERT_GRACE_MINUTES", 2), 0),
  alertRenotifyMinutes: Math.max(readInt("ALERT_RENOTIFY_MINUTES", 30), 1),
  opsIntervalMs: Math.max(readInt("OPS_INTERVAL_SECONDS", 60), 10) * 1000,
  dailyReport: readBool("DAILY_REPORT_ENABLED", true),
  reportHour: Math.min(Math.max(readInt("DAILY_REPORT_HOUR", readInt("DAY_START_HOUR", 12)), 0), 23),
  autoBackup: readBool("AUTO_BACKUP_ENABLED", true),
  backupHour: Math.min(Math.max(readInt("AUTO_BACKUP_HOUR", 3), 0), 23),
  backupKeepDays: Math.max(readInt("BACKUP_KEEP_DAYS", 14), 1),
  backupDir: path.resolve(process.env.BACKUP_DIR || path.join(dataDir, "backups")),
  autoCleanup: readBool("AUTO_CLEANUP_ENABLED", true),
  cleanupDay: Math.min(Math.max(readInt("AUTO_CLEANUP_DAY", 1), 1), 28),
  messageRetentionDays: Math.max(readInt("MESSAGE_RETENTION_DAYS", 180), 7),
  sessionDays: Math.max(readInt("SESSION_DAYS", 7), 1),
  trustProxy: readBool("TRUST_PROXY", true),
  cookieSecure:
    process.env.COOKIE_SECURE === "true"
      ? true
      : process.env.COOKIE_SECURE === "false"
        ? false
        : "auto",
  publicOrigin: (process.env.PUBLIC_ORIGIN || "").replace(/\/+$/, ""),
  maxMessageLength: Math.min(Math.max(readInt("MAX_MESSAGE_LENGTH", 4096), 1), 4096),
  supportWhatsAppNumber: (process.env.SUPPORT_WHATSAPP_NUMBER || "").trim(),
  supportTelegramBot: (process.env.SUPPORT_TELEGRAM_BOT || "").trim(),
  supportTelegramUsername: (process.env.SUPPORT_TELEGRAM_USERNAME || "").trim(),
  logLevel: process.env.LOG_LEVEL || "info"
};

module.exports = config;
