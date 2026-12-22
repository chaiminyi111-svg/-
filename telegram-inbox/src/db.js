const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { hashPassword } = require("./auth");
const { generatePassword, nowIso, sha256 } = require("./util");
const { backfillConversationLanguage } = require("./language");

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'agent' CHECK (role IN ('super_admin', 'admin', 'agent', 'viewer')),
  active INTEGER NOT NULL DEFAULT 1,
  accepting INTEGER NOT NULL DEFAULT 1,
  ai_allowed INTEGER NOT NULL DEFAULT 0,
  ai_enabled INTEGER NOT NULL DEFAULT 0,
  ai_mode TEXT NOT NULL DEFAULT 'auto',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  leader_id INTEGER,
  active INTEGER NOT NULL DEFAULT 1,
  assignment_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS invites (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  group_id INTEGER NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin',
  created_by INTEGER,
  created_at TEXT NOT NULL,
  used_at TEXT,
  used_by INTEGER
);

CREATE TABLE IF NOT EXISTS sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token_hash TEXT NOT NULL UNIQUE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);

CREATE TABLE IF NOT EXISTS channel_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- 'snapchat' 是已下线渠道，仅保留给历史行，避免重建生产表
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp_web', 'telegram_user', 'telegram_bot', 'snapchat', 'facebook')),
  owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  session_path TEXT NOT NULL,
  credentials_json TEXT,
  external_id TEXT,
  display_name TEXT,
  proxy_url TEXT,
  egress_ip TEXT,
  egress_country TEXT,
  egress_checked_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channel_accounts_owner ON channel_accounts(owner_id);
CREATE INDEX IF NOT EXISTS idx_channel_accounts_channel ON channel_accounts(channel);

CREATE TABLE IF NOT EXISTS conversations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  telegram_chat_id TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL DEFAULT 'telegram',
  account_id INTEGER REFERENCES channel_accounts(id) ON DELETE SET NULL,
  chat_type TEXT NOT NULL DEFAULT 'private',
  title TEXT NOT NULL,
  username TEXT,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending', 'closed')),
  assignee_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  assigned_at TEXT,
  detected_language TEXT,
  first_response_at TEXT,
  resolved_at TEXT,
  last_message_at TEXT,
  last_message_preview TEXT,
  last_message_direction TEXT,
  unread_count INTEGER NOT NULL DEFAULT 0,
  notes TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conversations_last_message ON conversations(last_message_at DESC);
CREATE INDEX IF NOT EXISTS idx_conversations_assignee ON conversations(assignee_id);
CREATE INDEX IF NOT EXISTS idx_conversations_status ON conversations(status);

CREATE TABLE IF NOT EXISTS conversation_tombstones (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  channel TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  deleted_by INTEGER,
  UNIQUE (channel, chat_id)
);

CREATE TABLE IF NOT EXISTS conversation_links (
      a_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      b_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL,
      PRIMARY KEY (a_id, b_id)
    );

CREATE TABLE IF NOT EXISTS conversation_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      body TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

CREATE TABLE IF NOT EXISTS media_assets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      mime TEXT NOT NULL,
      size INTEGER NOT NULL,
      filename TEXT NOT NULL,
      uploaded_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT NOT NULL
    );

CREATE TABLE IF NOT EXISTS canned_replies (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  content TEXT NOT NULL,
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_canned_replies_updated ON canned_replies(updated_at DESC);

CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  telegram_message_id TEXT,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  sender_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  sender_name TEXT NOT NULL,
  body TEXT NOT NULL,
  message_type TEXT NOT NULL DEFAULT 'text',
  meta_json TEXT,
  language TEXT,
  translated_body TEXT,
  translation_language TEXT,
  delivery_status TEXT,
  delivery_updated_at TEXT,
  ai_status TEXT,
  ai_error TEXT,
  ai_reply_message_id INTEGER,
  ai_updated_at TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_telegram
  ON messages(conversation_id, direction, telegram_message_id)
  WHERE telegram_message_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS ai_suggestions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
  agent_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  model TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'used', 'dismissed')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ai_suggestions_conversation
  ON ai_suggestions(conversation_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS audit_logs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT,
  target_id TEXT,
  detail TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_audit_created ON audit_logs(created_at DESC);

CREATE TABLE IF NOT EXISTS share_cards (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL CHECK (channel IN ('whatsapp', 'telegram')),
  target_url TEXT NOT NULL,
  image_file TEXT NOT NULL,
  image_mime TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_share_cards_created ON share_cards(created_at DESC);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- 手动重置当日统计：只记"今天从哪一刻重新计数"，消息和会话一条都不删。
-- scope='all' 表示全站（超管），scope_id=0 占位；scope='group' 时 scope_id 是分组号。
CREATE TABLE IF NOT EXISTS stats_resets (
  scope TEXT NOT NULL CHECK (scope IN ('all', 'group')),
  scope_id INTEGER NOT NULL DEFAULT 0,
  day_key TEXT NOT NULL,
  reset_at TEXT NOT NULL,
  reset_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (scope, scope_id, day_key)
);
`;

function openDatabase(dbPath) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  try {
    fs.chmodSync(path.dirname(dbPath), 0o700);
  } catch {}

  const db = new DatabaseSync(dbPath);
  try {
    fs.chmodSync(dbPath, 0o600);
  } catch {}
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec("PRAGMA foreign_keys = ON;");
  db.exec("PRAGMA busy_timeout = 5000;");
  db.exec(SCHEMA);
  migrateUserRoles(db);
  migrateChannelAccounts(db);
  migrateAccountOwnersToAdmin(db);
  ensureColumn(db, "invites", "as_leader", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "invites", "revoked_at", "TEXT");
  ensureColumn(db, "conversations", "channel", "TEXT NOT NULL DEFAULT 'telegram'");
  ensureColumn(db, "conversations", "account_id", "INTEGER REFERENCES channel_accounts(id) ON DELETE SET NULL");
  ensureColumn(db, "conversations", "notes", "TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "conversations", "tags_json", "TEXT NOT NULL DEFAULT '[]'");
  ensureColumn(db, "conversations", "assigned_at", "TEXT");
  ensureColumn(db, "conversations", "detected_language", "TEXT");
  // 客服手动指定的回复语言，优先级高于自动识别的 detected_language
  ensureColumn(db, "conversations", "reply_language", "TEXT");
  // 最后一条客户消息的时间：会话列表只按它排，客服自己回复不会把会话顶到最上面
  if (ensureColumn(db, "conversations", "language_locked", "INTEGER NOT NULL DEFAULT 0")) {
    backfillConversationLanguage(db);
  }
  if (ensureColumn(db, "conversations", "last_inbound_at", "TEXT")) {
    backfillLastInboundAt(db);
  }
  ensureColumn(db, "groups", "default_reply_language", "TEXT NOT NULL DEFAULT 'auto'");
  ensureColumn(db, "conversations", "first_response_at", "TEXT");
  ensureColumn(db, "conversations", "auto_replied_at", "TEXT");
  ensureColumn(db, "conversations", "resolved_at", "TEXT");
  ensureColumn(db, "messages", "language", "TEXT");
  ensureColumn(db, "messages", "translated_body", "TEXT");
  ensureColumn(db, "canned_replies", "category", "TEXT");
  ensureColumn(db, "canned_replies", "asset_id", "INTEGER");
  ensureColumn(db, "canned_replies", "sort_order", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "conversations", "follow_up_at", "TEXT");
  ensureColumn(db, "conversations", "follow_up_note", "TEXT");
  ensureColumn(db, "messages", "translation_language", "TEXT");
  ensureColumn(db, "messages", "delivery_status", "TEXT");
  ensureColumn(db, "messages", "delivery_updated_at", "TEXT");
  ensureColumn(db, "messages", "deleted_at", "TEXT");
  ensureColumn(db, "messages", "deleted_by", "INTEGER");
  ensureColumn(db, "messages", "deletion_scope", "TEXT");
  ensureColumn(db, "messages", "deletion_reason", "TEXT");
  // 暂时不接待：管理员可以让人先下线，自动派单绕开他，已经接的会话不动
  ensureColumn(db, "users", "accepting", "INTEGER NOT NULL DEFAULT 1");
  ensureColumn(db, "users", "ai_allowed", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "users", "ai_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "users", "ai_mode", "TEXT NOT NULL DEFAULT 'auto'");
  ensureColumn(db, "users", "totp_secret", "TEXT");
  ensureColumn(db, "users", "totp_enabled", "INTEGER NOT NULL DEFAULT 0");
  ensureColumn(db, "messages", "ai_status", "TEXT");
  ensureColumn(db, "messages", "ai_error", "TEXT");
  ensureColumn(db, "messages", "ai_reply_message_id", "INTEGER");
  ensureColumn(db, "messages", "ai_updated_at", "TEXT");
  // 每个号自己的出口代理：香港登的号走香港 IP，别全挤在服务器那一个机房 IP 上
  ensureColumn(db, "channel_accounts", "proxy_url", "TEXT");
  ensureColumn(db, "channel_accounts", "egress_ip", "TEXT");
  ensureColumn(db, "channel_accounts", "egress_country", "TEXT");
  ensureColumn(db, "channel_accounts", "egress_checked_at", "TEXT");
  // 这个号接哪个国家：客户没手机号（WhatsApp 的 @lid、Telegram）时按它算时区
  ensureColumn(db, "channel_accounts", "default_region", "TEXT");
  // 分组也能指定：本组接哪个国家（组长自己设）
  ensureColumn(db, "groups", "default_region", "TEXT");
  // 每个号一条对外落地页：slug 不可猜，target 是客户点开后的加好友地址
  ensureColumn(db, "channel_accounts", "landing_slug", "TEXT");
  ensureColumn(db, "channel_accounts", "landing_target", "TEXT");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_channel_accounts_landing ON channel_accounts(landing_slug)");
  migrateLeads(db);
  db.exec("CREATE INDEX IF NOT EXISTS idx_conversations_account ON conversations(account_id)");
  db.exec("UPDATE users SET ai_allowed = 1 WHERE role IN ('admin', 'super_admin')");
  migrateSuperAdminRole(db);
  migrateGroups(db);
  db.exec(`
    UPDATE conversations
    SET assigned_at = COALESCE(last_message_at, created_at, updated_at)
    WHERE assignee_id IS NOT NULL AND assigned_at IS NULL
  `);
  // 「跟进中」已从界面下线，历史 pending 会话回到待处理，否则列表里会出现操作不了的状态
  db.exec("UPDATE conversations SET status = 'open', resolved_at = NULL WHERE status = 'pending'");
  return db;
}

function migrateLeads(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS leads (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      number TEXT NOT NULL,
      channel TEXT NOT NULL,
      account_id INTEGER,
      conversation_id INTEGER,
      status TEXT NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'duplicate', 'invalid')),
      duplicate_of INTEGER,
      created_at TEXT NOT NULL
    )
  `);
  db.exec("CREATE INDEX IF NOT EXISTS idx_leads_created ON leads(created_at)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_leads_number ON leads(channel, number)");
  db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_leads_conversation ON leads(conversation_id)");
  db.exec(`
    CREATE TRIGGER IF NOT EXISTS conversations_record_lead
    AFTER INSERT ON conversations
    BEGIN
      INSERT OR IGNORE INTO leads (number, channel, account_id, conversation_id, status, duplicate_of, created_at)
      SELECT
        COALESCE(NULLIF(NEW.username, ''), NEW.telegram_chat_id),
        NEW.channel,
        NEW.account_id,
        NEW.id,
        CASE WHEN EXISTS (
          SELECT 1 FROM leads l
          WHERE l.channel = NEW.channel
            AND l.number = COALESCE(NULLIF(NEW.username, ''), NEW.telegram_chat_id)
        ) THEN 'duplicate' ELSE 'valid' END,
        (SELECT l.id FROM leads l
          WHERE l.channel = NEW.channel
            AND l.number = COALESCE(NULLIF(NEW.username, ''), NEW.telegram_chat_id)
          ORDER BY l.id LIMIT 1),
        NEW.created_at;
    END
  `);

  const missing = db.prepare(
    `SELECT c.id, c.channel, c.account_id, c.created_at,
            COALESCE(NULLIF(c.username, ''), c.telegram_chat_id) AS number
       FROM conversations c
      WHERE NOT EXISTS (SELECT 1 FROM leads l WHERE l.conversation_id = c.id)
      ORDER BY c.id`
  ).all();
  if (!missing.length) return;

  const findLead = db.prepare("SELECT id FROM leads WHERE channel = ? AND number = ? ORDER BY id LIMIT 1");
  const insertLead = db.prepare(
    `INSERT OR IGNORE INTO leads (number, channel, account_id, conversation_id, status, duplicate_of, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`
  );
  for (const row of missing) {
    const number = String(row.number || `conversation-${row.id}`);
    const existing = findLead.get(row.channel, number);
    insertLead.run(
      number,
      row.channel,
      row.account_id,
      row.id,
      existing ? "duplicate" : "valid",
      existing ? existing.id : null,
      row.created_at
    );
  }
}

function migrateSuperAdminRole(db) {
  const table = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'"
  ).get();
  if (!table?.sql || table.sql.includes("'super_admin'")) return;

  db.exec("PRAGMA foreign_keys = OFF;");
  try {
    db.exec("BEGIN IMMEDIATE;");
    db.exec("DROP TABLE IF EXISTS users_super;");
    db.exec(`
      CREATE TABLE users_super (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'agent' CHECK (role IN ('super_admin', 'admin', 'agent', 'viewer')),
        active INTEGER NOT NULL DEFAULT 1,
        ai_allowed INTEGER NOT NULL DEFAULT 0,
        ai_enabled INTEGER NOT NULL DEFAULT 0,
        ai_mode TEXT NOT NULL DEFAULT 'auto',
        totp_secret TEXT,
        totp_enabled INTEGER NOT NULL DEFAULT 0,
        group_id INTEGER,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    db.exec(`
      INSERT INTO users_super
        (id, username, display_name, password_hash, role, active, ai_allowed, ai_enabled, ai_mode,
         totp_secret, totp_enabled, created_at, updated_at)
      SELECT id, username, display_name, password_hash,
             CASE WHEN role IN ('admin', 'super_admin') THEN 'super_admin' ELSE role END,
             active, ai_allowed, ai_enabled, ai_mode,
             totp_secret, totp_enabled, created_at, updated_at
      FROM users
    `);
    db.exec("DROP TABLE users;");
    db.exec("ALTER TABLE users_super RENAME TO users;");
    db.exec("COMMIT;");
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON;");
  }
}

function migrateGroups(db) {
  ensureColumn(db, "groups", "plan_tier", "INTEGER");
  ensureColumn(db, "groups", "plan_expires_at", "TEXT");
  ensureColumn(db, "users", "group_id", "INTEGER");
  ensureColumn(db, "conversations", "group_id", "INTEGER");
  ensureColumn(db, "channel_accounts", "group_id", "INTEGER");
  db.exec("CREATE INDEX IF NOT EXISTS idx_users_group ON users(group_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_conversations_group ON conversations(group_id)");
  db.exec("CREATE INDEX IF NOT EXISTS idx_channel_accounts_group ON channel_accounts(group_id)");

  db.exec("DROP TRIGGER IF EXISTS conversations_set_group");
  db.exec(`
    CREATE TRIGGER conversations_set_group
    AFTER INSERT ON conversations
    WHEN NEW.group_id IS NULL AND NEW.account_id IS NOT NULL
    BEGIN
      UPDATE conversations
         SET group_id = (
           SELECT COALESCE(a.group_id, u.group_id)
             FROM channel_accounts a
             LEFT JOIN users u ON u.id = a.owner_id
            WHERE a.id = NEW.account_id
         )
       WHERE id = NEW.id;
    END
  `);

  db.exec(`
    UPDATE conversations
       SET group_id = (
         SELECT COALESCE(a.group_id, u.group_id)
           FROM channel_accounts a
           LEFT JOIN users u ON u.id = a.owner_id
          WHERE a.id = conversations.account_id
       )
     WHERE group_id IS NULL AND account_id IS NOT NULL
  `);
}

function migrateUserRoles(db) {
  const table = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'"
  ).get();
  if (!table?.sql || table.sql.includes("'viewer'")) return;

  db.exec("PRAGMA foreign_keys = OFF;");
  try {
    db.exec("BEGIN IMMEDIATE;");
    db.exec("DROP TABLE IF EXISTS users_migrated;");
    db.exec(`
      CREATE TABLE users_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'agent' CHECK (role IN ('admin', 'agent', 'viewer')),
        active INTEGER NOT NULL DEFAULT 1,
        ai_allowed INTEGER NOT NULL DEFAULT 0,
        ai_enabled INTEGER NOT NULL DEFAULT 0,
        ai_mode TEXT NOT NULL DEFAULT 'auto',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )
    `);
    db.exec(`
      INSERT INTO users_migrated
        (id, username, display_name, password_hash, role, active, ai_allowed, ai_enabled, ai_mode, created_at, updated_at)
      SELECT id, username, display_name, password_hash, role, active, 0, 0, 'auto', created_at, updated_at
      FROM users
    `);
    db.exec("DROP TABLE users;");
    db.exec("ALTER TABLE users_migrated RENAME TO users;");
    db.exec("COMMIT;");
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {}
    throw error;
  } finally {
    db.exec("PRAGMA foreign_keys = ON;");
  }
}

function migrateChannelAccounts(db) {
  const table = db.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'channel_accounts'"
  ).get();
  if (!table?.sql) return;
  const columns = db.prepare("PRAGMA table_info(channel_accounts)").all();
  const hasTokenColumn = columns.some(item => item.name === "credentials_json");
  const hasGroupColumn = columns.some(item => item.name === "group_id");
  const needsRebuild = /UNIQUE\s*\(\s*channel\s*,\s*owner_id\s*\)/i.test(table.sql) ||
    !table.sql.includes("'telegram_bot'") || !table.sql.includes("'snapchat'") ||
    !table.sql.includes("'facebook'") || !hasTokenColumn;
  if (!needsRebuild) return;

  db.exec("PRAGMA foreign_keys = OFF;");
  // conversations_set_group 等触发器引用了 channel_accounts，重建期间它短暂不存在；
  // legacy_alter_table 让 RENAME 不去重新解析这些触发器，否则整次迁移会失败。
  db.exec("PRAGMA legacy_alter_table = ON;");
  try {
    db.exec("BEGIN IMMEDIATE;");
    db.exec("DROP TABLE IF EXISTS channel_accounts_migrated;");
    db.exec(`
      CREATE TABLE channel_accounts_migrated (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channel TEXT NOT NULL CHECK (channel IN ('whatsapp_web', 'telegram_user', 'telegram_bot', 'snapchat', 'facebook')),
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        label TEXT NOT NULL,
        session_path TEXT NOT NULL,
        credentials_json TEXT,
        external_id TEXT,
        display_name TEXT,
        proxy_url TEXT,
        egress_ip TEXT,
        egress_country TEXT,
        egress_checked_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        group_id INTEGER
      )
    `);
    db.exec(`
      INSERT INTO channel_accounts_migrated
        (id, channel, owner_id, label, session_path, credentials_json, external_id, display_name, created_at, updated_at, group_id)
      SELECT id, channel, owner_id, label, session_path, ${hasTokenColumn ? "credentials_json" : "NULL"}, external_id, display_name, created_at, updated_at, ${hasGroupColumn ? "group_id" : "NULL"}
      FROM channel_accounts
    `);
    db.exec("DROP TABLE channel_accounts;");
    db.exec("ALTER TABLE channel_accounts_migrated RENAME TO channel_accounts;");
    db.exec("CREATE INDEX IF NOT EXISTS idx_channel_accounts_owner ON channel_accounts(owner_id);");
    db.exec("CREATE INDEX IF NOT EXISTS idx_channel_accounts_channel ON channel_accounts(channel);");
    db.exec("CREATE INDEX IF NOT EXISTS idx_channel_accounts_group ON channel_accounts(group_id);");
    db.exec("COMMIT;");
  } catch (error) {
    try {
      db.exec("ROLLBACK;");
    } catch {}
    throw error;
  } finally {
    db.exec("PRAGMA legacy_alter_table = OFF;");
    db.exec("PRAGMA foreign_keys = ON;");
  }
}

function migrateAccountOwnersToAdmin(db) {
  const admin = db.prepare(
    "SELECT id FROM users WHERE role IN ('admin', 'super_admin') ORDER BY active DESC, id ASC LIMIT 1"
  ).get();
  if (!admin) return 0;
  const result = db.prepare(
    `UPDATE channel_accounts
     SET owner_id = ?, updated_at = ?
     WHERE owner_id IN (SELECT id FROM users WHERE role <> 'admin')`
  ).run(admin.id, nowIso());
  return Number(result.changes || 0);
}

function normalizeLegacyWhatsAppConversations(db, accountId) {
  const prefix = `waweb:${accountId}:`;
  const rows = db.prepare(
    `SELECT id, telegram_chat_id FROM conversations
     WHERE channel = 'whatsapp_web' AND (account_id IS NULL OR account_id = ?)`
  ).all(accountId);
  const clash = db.prepare(
    "SELECT 1 AS found FROM conversations WHERE telegram_chat_id = ? AND id <> ?"
  );
  const update = db.prepare(
    "UPDATE conversations SET account_id = ?, telegram_chat_id = ? WHERE id = ?"
  );
  for (const row of rows) {
    const key = String(row.telegram_chat_id || "");
    let next = key;
    if (key.startsWith("waweb:") && !key.startsWith(prefix)) {
      const candidate = prefix + key.slice("waweb:".length);
      next = clash.get(candidate, row.id) ? key : candidate;
    }
    update.run(accountId, next, row.id);
  }
}

function migrateLegacyWhatsAppAccount(db, config) {
  if (!config?.whatsappWebEnabled || config?.personalAccountsEnabled === false) return 0;
  const sessionPath = path.resolve(config.whatsappWebSessionPath || path.join(config.dataDir, "whatsapp-web"));
  const existing = db.prepare(
    "SELECT id FROM channel_accounts WHERE channel = 'whatsapp_web' AND session_path = ?"
  ).get(sessionPath);
  if (existing) {
    normalizeLegacyWhatsAppConversations(db, existing.id);
    return Number(existing.id);
  }

  const accounts = Number(db.prepare("SELECT COUNT(*) AS c FROM channel_accounts").get().c);
  if (accounts > 0) return 0;
  if (!fs.existsSync(path.join(sessionPath, "creds.json"))) return 0;

  const admin = db.prepare(
    "SELECT id FROM users WHERE role IN ('admin', 'super_admin') ORDER BY active DESC, id ASC LIMIT 1"
  ).get();
  if (!admin) return 0;

  const now = nowIso();
  const result = db.prepare(
    `INSERT INTO channel_accounts (channel, owner_id, label, session_path, created_at, updated_at)
     VALUES ('whatsapp_web', ?, 'WhatsApp 主号', ?, ?, ?)`
  ).run(admin.id, sessionPath, now, now);
  const accountId = Number(result.lastInsertRowid);
  normalizeLegacyWhatsAppConversations(db, accountId);
  return accountId;
}

function normalizeLegacyTelegramBotConversations(db, accountId) {
  const prefix = `tgbot:${accountId}:`;
  const rows = db.prepare(
    `SELECT id, telegram_chat_id FROM conversations
     WHERE channel = 'telegram' AND (account_id IS NULL OR account_id = ?)`
  ).all(accountId);
  const clash = db.prepare(
    "SELECT 1 AS found FROM conversations WHERE telegram_chat_id = ? AND id <> ?"
  );
  const update = db.prepare(
    "UPDATE conversations SET account_id = ?, telegram_chat_id = ? WHERE id = ?"
  );
  for (const row of rows) {
    const key = String(row.telegram_chat_id || "");
    let next = key;
    if (key && !key.startsWith(prefix)) {
      const candidate = prefix + key;
      next = clash.get(candidate, row.id) ? key : candidate;
    }
    update.run(accountId, next, row.id);
  }
}

function migrateLegacyTelegramBot(db, config) {
  const migratedId = Number(getSetting(db, "telegram_bot_pool_account_id", "0")) || 0;
  if (migratedId) {
    const existing = db.prepare(
      "SELECT id FROM channel_accounts WHERE id = ? AND channel = 'telegram_bot'"
    ).get(migratedId);
    if (existing) {
      normalizeLegacyTelegramBotConversations(db, existing.id);
      return Number(existing.id);
    }
    return 0;
  }

  const token = String(
    getSetting(db, "telegram_bot_token", null) || config?.telegramToken || ""
  ).trim();
  if (!token) return 0;

  const bots = db.prepare("SELECT * FROM channel_accounts WHERE channel = 'telegram_bot'").all();
  const existing = bots.find(row => {
    try {
      return JSON.parse(row.credentials_json || "{}").token === token;
    } catch {
      return false;
    }
  });

  let accountId;
  if (existing) {
    accountId = Number(existing.id);
  } else {
    const admin = db.prepare(
      "SELECT id FROM users WHERE role IN ('admin', 'super_admin') ORDER BY active DESC, id ASC LIMIT 1"
    ).get();
    if (!admin) return 0;
    const now = nowIso();
    const sessionPath = path.join(
      config.accountsDir || path.join(config.dataDir || config.root, "accounts"),
      "telegram_bot",
      `${admin.id}-${Date.now()}`
    );
    const result = db.prepare(
      `INSERT INTO channel_accounts
         (channel, owner_id, label, session_path, credentials_json, created_at, updated_at)
       VALUES ('telegram_bot', ?, 'Telegram Bot', ?, ?, ?, ?)`
    ).run(admin.id, sessionPath, JSON.stringify({ token }), now, now);
    accountId = Number(result.lastInsertRowid);
  }

  setSetting(db, "telegram_bot_pool_account_id", accountId);
  const offsetKey = `telegram_bot_offset_${accountId}`;
  if (getSetting(db, offsetKey, null) === null) {
    const legacyOffset = getSetting(db, `telegram_offset_${sha256(token).slice(0, 16)}`, null);
    if (legacyOffset !== null) setSetting(db, offsetKey, legacyOffset);
  }
  setSetting(db, "telegram_bot_token", "");
  normalizeLegacyTelegramBotConversations(db, accountId);
  return accountId;
}

function ensureColumn(db, table, column, definition) {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all();
  if (columns.some(item => item.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  return true;
}

function backfillLastInboundAt(db) {
  db.exec(`
    UPDATE conversations
       SET last_inbound_at = (
         SELECT MAX(m.created_at) FROM messages m
          WHERE m.conversation_id = conversations.id AND m.direction = 'in'
       )
     WHERE last_inbound_at IS NULL
  `);
}

function bootstrapAdmin(db, config) {
  const count = db.prepare("SELECT COUNT(*) AS c FROM users").get().c;
  if (Number(count) > 0) return { created: false };

  const username = config.adminUsername || "admin";
  const password = config.adminPassword || generatePassword(16);
  const now = nowIso();

  db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, ai_allowed, created_at, updated_at)
     VALUES (?, ?, ?, 'super_admin', 1, 1, ?, ?)`
  ).run(username, config.adminDisplayName || "管理员", hashPassword(password), now, now);

  return {
    created: true,
    username,
    password: config.adminPassword ? null : password,
    generated: !config.adminPassword
  };
}

function withTransaction(db, fn) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    try {
      db.exec("ROLLBACK");
    } catch {}
    throw error;
  }
}

function audit(db, userId, action, targetType = null, targetId = null, detail = null) {
  db.prepare(
    `INSERT INTO audit_logs (user_id, action, target_type, target_id, detail, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(userId || null, action, targetType, targetId === null ? null : String(targetId), detail, nowIso());
}

function getSetting(db, key, fallback = null) {
  const row = db.prepare("SELECT value FROM settings WHERE key = ?").get(key);
  return row ? row.value : fallback;
}

function setSetting(db, key, value) {
  db.prepare(
    `INSERT INTO settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`
  ).run(key, String(value));
}

module.exports = {
  openDatabase,
  backfillLastInboundAt,
  migrateChannelAccounts,
  bootstrapAdmin,
  migrateAccountOwnersToAdmin,
  migrateLegacyWhatsAppAccount,
  migrateLegacyTelegramBot,
  withTransaction,
  audit,
  getSetting,
  setSetting
};
