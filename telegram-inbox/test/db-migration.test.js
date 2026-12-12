const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { openDatabase, migrateChannelAccounts } = require("../src/db");

test("重建 channel_accounts 时不会因为触发器引用而失败", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbmig-"));
  const file = path.join(dir, "inbox.db");
  const db = openDatabase(file);
  try {
    const now = new Date().toISOString();
    db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at) VALUES ('u1','U1','x','admin',1,?,?)"
    ).run(now, now);
    const owner = db.prepare("SELECT id FROM users WHERE username='u1'").get().id;

    // 退回到旧表结构（没有 facebook），模拟升级前的库
    db.exec("PRAGMA legacy_alter_table = ON;");
    db.exec("CREATE TABLE channel_accounts_old (id INTEGER PRIMARY KEY AUTOINCREMENT, channel TEXT NOT NULL CHECK (channel IN ('whatsapp_web','telegram_user','telegram_bot','snapchat')), owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, label TEXT NOT NULL, session_path TEXT NOT NULL, credentials_json TEXT, external_id TEXT, display_name TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, group_id INTEGER);");
    db.exec(`INSERT INTO channel_accounts_old (id, channel, owner_id, label, session_path, created_at, updated_at, group_id)
             SELECT id, channel, owner_id, label, session_path, created_at, updated_at, group_id FROM channel_accounts;`);
    db.exec("DROP TABLE channel_accounts;");
    db.exec("ALTER TABLE channel_accounts_old RENAME TO channel_accounts;");
    db.exec("PRAGMA legacy_alter_table = OFF;");

    assert.equal(db.prepare("SELECT sql FROM sqlite_master WHERE name='channel_accounts'").get().sql.includes("facebook"), false);

    const groupId = Number(db.prepare(
      "INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES ('一号组',1,'',?,?)"
    ).run(now, now).lastInsertRowid);
    db.prepare(
      "INSERT INTO channel_accounts (channel, owner_id, label, session_path, created_at, updated_at, group_id) VALUES ('telegram_user', ?, '旧号', '/tmp/x', ?, ?, ?)"
    ).run(owner, now, now, groupId);

    migrateChannelAccounts(db);

    const sql = db.prepare("SELECT sql FROM sqlite_master WHERE name='channel_accounts'").get().sql;
    assert.ok(sql.includes("'facebook'"), "迁移后应允许 facebook");
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM channel_accounts").get().c, 1);
    assert.equal(db.prepare("SELECT group_id FROM channel_accounts").get().group_id, groupId, "迁移不能丢掉账号所属分组");

    // 触发器仍然可用：插入一条带 account_id 的会话不应报错
    db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, account_id, chat_type, title, status, created_at, updated_at)
       VALUES ('tgbot:1:1','telegram',1,'private','测试','open',?,?)`
    ).run(now, now);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM conversations").get().c, 1);
  } finally {
    try { db.close(); } catch {}
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("历史 pending 会话在启动时归到待处理", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dbpending-"));
  const file = path.join(dir, "inbox.db");
  const now = new Date().toISOString();
  const first = openDatabase(file);
  first.prepare(
    `INSERT INTO conversations (telegram_chat_id, title, status, resolved_at, created_at, updated_at)
     VALUES ('chat-pending', '老会话', 'pending', ?, ?, ?)`
  ).run(now, now, now);
  first.prepare(
    `INSERT INTO conversations (telegram_chat_id, title, status, created_at, updated_at)
     VALUES ('chat-open', '正常会话', 'open', ?, ?)`
  ).run(now, now);
  first.close();

  const db = openDatabase(file);
  try {
    const pending = db.prepare("SELECT status, resolved_at FROM conversations WHERE telegram_chat_id = 'chat-pending'").get();
    assert.equal(pending.status, "open");
    assert.equal(pending.resolved_at, null);
    assert.equal(db.prepare("SELECT status FROM conversations WHERE telegram_chat_id = 'chat-open'").get().status, "open");
    assert.equal(db.prepare("SELECT COUNT(*) c FROM conversations WHERE status = 'pending'").get().c, 0);
  } finally {
    db.close();
  }
});
