const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const { openDatabase, bootstrapAdmin, migrateLegacyWhatsAppAccount, migrateLegacyTelegramBot, setSetting } = require("../src/db");
const { hashPassword } = require("../src/auth");
const { createLogger, nowIso } = require("../src/util");
const { createAccountsService } = require("../src/accounts");
const { listConversations, getConversationCounts } = require("../src/store");
const { saveSettings } = require("../src/assignment");

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-test-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir,
    dbPath: path.join(dataDir, "test.db"),
    accountsDir: path.join(dataDir, "accounts"),
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    adminDisplayName: "管理员",
    personalAccountsEnabled: true,
    whatsappWebEnabled: true,
    telegramUserEnabled: true,
    telegramUserApiId: 123,
    telegramUserApiHash: "test-hash",
    logLevel: "error"
  };
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const now = nowIso();
  const insertUser = db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at)
     VALUES (?, ?, ?, 'agent', 1, ?, ?)`
  );
  insertUser.run("alice", "Alice", hashPassword("alice-pass-123"), now, now);
  insertUser.run("bob", "Bob", hashPassword("bob-pass-123"), now, now);
  const admin = db.prepare("SELECT * FROM users WHERE role = 'super_admin'").get();
  const groupId = Number(
    db.prepare("INSERT INTO groups (name, active, assignment_json, created_at, updated_at) VALUES (?, 1, '', ?, ?)")
      .run("测试组", now, now).lastInsertRowid
  );
  db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, group_id, active, created_at, updated_at)
     VALUES (?, ?, ?, 'admin', ?, 1, ?, ?)`
  ).run("team_leader", "组长", hashPassword("leader-pass-123"), groupId, now, now);
  const leader = db.prepare("SELECT * FROM users WHERE username = 'team_leader'").get();
  leader.groupId = groupId;
  const alice = db.prepare("SELECT * FROM users WHERE username = 'alice'").get();
  const bob = db.prepare("SELECT * FROM users WHERE username = 'bob'").get();
  const logger = createLogger("error");
  return { dataDir, config, db, logger, admin, leader, groupId, alice, bob };
}

function insertConversation(db, { chatId, channel = "telegram", accountId = null, assigneeId = null, title = "客户" }) {
  const now = nowIso();
  const result = db.prepare(
    `INSERT INTO conversations
       (telegram_chat_id, channel, account_id, chat_type, title, status, assignee_id,
        last_message_at, last_message_preview, last_message_direction, unread_count, created_at, updated_at)
     VALUES (?, ?, ?, 'private', ?, 'open', ?, ?, '你好', 'in', 0, ?, ?)`
  ).run(chatId, channel, accountId, title, assigneeId, now, now, now);
  return Number(result.lastInsertRowid);
}

test("admins can add multiple accounts per channel and employees cannot manage them", async t => {
  const ctx = setup();
  const accounts = createAccountsService({
    db: ctx.db,
    config: ctx.config,
    logger: ctx.logger
  });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const first = await accounts.createAccount(ctx.leader, "whatsapp_web", "WhatsApp 一号");
  const second = await accounts.createAccount(ctx.leader, "whatsapp_web", "WhatsApp 二号");
  const third = await accounts.createAccount(ctx.leader, "telegram_user", "飞机号 一号");

  assert.notEqual(first.id, second.id);
  assert.equal(first.channel, "whatsapp_web");
  assert.equal(second.channel, "whatsapp_web");
  assert.equal(third.channel, "telegram_user");
  assert.notEqual(first.session_path, second.session_path);
  assert.match(first.session_path, /accounts[\\/]whatsapp_web[\\/]/);
  assert.ok(fs.existsSync(path.dirname(first.session_path)));

  const all = accounts.list(ctx.admin);
  assert.equal(all.length, 3);
  assert.ok(all.every(item => item.ownerId === ctx.leader.id));
  assert.ok(all.every(item => item.ownerName === "组长"));

  assert.equal(accounts.list(ctx.alice).length, 0);
  assert.equal(accounts.get(ctx.alice, first.id), null);

  await assert.rejects(
    () => accounts.createAccount(ctx.alice, "whatsapp_web", "Alice 的号"),
    error => error.code === "FORBIDDEN"
  );
  await assert.rejects(
    () => accounts.beginLogin(ctx.alice, first.id),
    error => error.code === "FORBIDDEN"
  );
  await assert.rejects(
    () => accounts.remove(ctx.alice, first.id),
    error => error.code === "FORBIDDEN"
  );
});

test("shared inbox includes account conversations and agents only see assigned ones", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const account = await accounts.createAccount(ctx.leader, "whatsapp_web", "WhatsApp 一号");

  const botAlice = insertConversation(ctx.db, { chatId: "bot:alice", assigneeId: ctx.alice.id });
  const accountAlice = insertConversation(ctx.db, {
    chatId: `waweb:${account.id}:8613800000001`,
    channel: "whatsapp_web",
    accountId: account.id,
    assigneeId: ctx.alice.id,
    title: "Alice 的客户"
  });
  const accountBob = insertConversation(ctx.db, {
    chatId: `waweb:${account.id}:8613800000002`,
    channel: "whatsapp_web",
    accountId: account.id,
    assigneeId: ctx.bob.id,
    title: "Bob 的客户"
  });
  const accountUnassigned = insertConversation(ctx.db, {
    chatId: `waweb:${account.id}:8613800000003`,
    channel: "whatsapp_web",
    accountId: account.id,
    title: "待分配客户"
  });

  const adminList = listConversations(ctx.db, {
    mode: "shared", scope: "all", status: "all", userId: ctx.admin.id, isAdmin: true
  });
  assert.equal(adminList.items.length, 4);

  const aliceList = listConversations(ctx.db, {
    mode: "shared", scope: "all", status: "all", userId: ctx.alice.id, isAdmin: false
  });
  assert.deepEqual(
    aliceList.items.map(item => item.id).sort((a, b) => a - b),
    [botAlice, accountAlice].sort((a, b) => a - b)
  );
  const aliceAccount = aliceList.items.find(item => item.id === accountAlice);
  assert.equal(aliceAccount.accountId, account.id);
  assert.equal(aliceAccount.accountLabel, "WhatsApp 一号");
  assert.ok(!aliceList.items.some(item => item.id === accountBob || item.id === accountUnassigned));

  const counts = getConversationCounts(ctx.db, {
    mode: "shared", userId: ctx.admin.id, isAdmin: true
  });
  assert.equal(counts.all, 4);
  assert.equal(counts.unassigned, 1);

  const personal = listConversations(ctx.db, {
    mode: "personal", scope: "all", status: "all", userId: ctx.admin.id, isAdmin: true
  });
  assert.equal(personal.items.length, 3);
});

test("account login status and replies are delegated to the account service", async t => {
  const ctx = setup();
  const calls = [];
  const fakeService = {
    running: false,
    configured: false,
    status() {
      return {
        enabled: true,
        accountId: 1,
        ownerId: ctx.admin.id,
        configured: this.running,
        running: this.running,
        loginInProgress: !this.running,
        qr: this.qr || null,
        me: this.running ? { id: "8613800000000", name: "管理员的手机" } : null,
        error: null
      };
    },
    async beginLogin() {
      calls.push("beginLogin");
      this.qr = "data:image/png;base64,QQ==";
      this.running = true;
      return this.status();
    },
    async sendReply(conversation, text, user) {
      calls.push(["sendReply", conversation.id, text, user.id]);
      return { message: { body: text }, conversation };
    },
    async sendMedia(conversation, file, user) {
      calls.push(["sendMedia", conversation.id, file.fileName, user.id]);
      return { message: { type: "photo" }, conversation };
    },
    async logout() {
      calls.push("logout");
      this.running = false;
    },
    async start() {
      calls.push("start");
      this.running = true;
    },
    async stop() {
      calls.push("stop");
      this.running = false;
    },
    async deleteMessage(conversation, message) {
      calls.push(["deleteMessage", conversation.id, message.id]);
      return { remote: true };
    }
  };

  const accounts = createAccountsService({
    db: ctx.db,
    config: ctx.config,
    logger: ctx.logger,
    whatsappFactory: () => fakeService
  });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const row = await accounts.createAccount(ctx.leader, "whatsapp_web", "WhatsApp 一号");
  const before = accounts.get(ctx.admin, row.id);
  assert.equal(before.status.running, false);

  const after = await accounts.beginLogin(ctx.leader, row.id);
  assert.equal(after.status.running, true);
  assert.match(after.status.qr, /^data:image\/png/);
  assert.equal(after.displayName, "管理员的手机");
  assert.deepEqual(calls, ["beginLogin"]);

  const conversation = { id: 42, account_id: row.id, telegram_chat_id: `waweb:${row.id}:8613800000000` };
  const result = await accounts.sendReply(conversation, "收到", ctx.alice, {});
  assert.equal(result.message.body, "收到");
  assert.deepEqual(calls[1], ["sendReply", 42, "收到", ctx.alice.id]);

  const media = await accounts.sendMedia(conversation, { fileName: "paste.png" }, ctx.alice, {});
  assert.equal(media.message.type, "photo");
  assert.deepEqual(calls[2], ["sendMedia", 42, "paste.png", ctx.alice.id]);

  const deleted = await accounts.deleteMessage(conversation, { id: 7 });
  assert.equal(deleted.remote, true);
  assert.deepEqual(calls.at(-1), ["deleteMessage", 42, 7]);

  const reconnected = await accounts.reconnect(ctx.leader, row.id);
  assert.equal(reconnected.status.running, true);
  assert.deepEqual(calls.slice(-2), ["stop", "start"]);

  await accounts.logout(ctx.leader, row.id);
  assert.equal(accounts.get(ctx.admin, row.id).status.running, false);
  assert.equal(calls.at(-1), "logout");
});

test("deleting an account with conversations is rejected", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const row = await accounts.createAccount(ctx.leader, "whatsapp_web", "WhatsApp 一号");
  insertConversation(ctx.db, {
    chatId: `waweb:${row.id}:8613800000000`,
    channel: "whatsapp_web",
    accountId: row.id,
    assigneeId: ctx.alice.id
  });

  await assert.rejects(
    () => accounts.remove(ctx.leader, row.id),
    error => error.code === "CONFLICT"
  );
  assert.ok(accounts.get(ctx.admin, row.id));
});

test("超级管理员能删组长名下的号（连会话一起删）", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const row = await accounts.createAccount(ctx.leader, "whatsapp_web", "组长名下的号");
  insertConversation(ctx.db, {
    chatId: `waweb:${row.id}:8613800000002`,
    channel: "whatsapp_web",
    accountId: row.id,
    assigneeId: ctx.alice.id
  });

  await assert.rejects(
    () => accounts.remove(ctx.admin, row.id),
    error => error.code === "CONFLICT",
    "有会话还是要二次确认"
  );
  const result = await accounts.remove(ctx.admin, row.id, { withConversations: true });
  assert.equal(result.removedConversations, 1);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM channel_accounts WHERE id = ?").get(row.id).c, 0);
});

test("删除账号可以连会话一起删", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const row = await accounts.createAccount(ctx.leader, "whatsapp_web", "WhatsApp 二号");
  const conversationId = insertConversation(ctx.db, {
    chatId: `waweb:${row.id}:8613800000001`,
    channel: "whatsapp_web",
    accountId: row.id,
    assigneeId: ctx.alice.id
  });
  ctx.db.prepare(
    `INSERT INTO messages (conversation_id, direction, sender_name, body, created_at)
     VALUES (?, 'in', '客户', '你好', ?)`
  ).run(conversationId, nowIso());

  const result = await accounts.remove(ctx.leader, row.id, { withConversations: true });
  assert.equal(result.removedConversations, 1);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM conversations WHERE id = ?").get(conversationId).c, 0);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?").get(conversationId).c, 0, "聊天记录一起清掉");
  assert.equal(ctx.db.prepare("SELECT COUNT(*) AS c FROM channel_accounts WHERE id = ?").get(row.id).c, 0, "账号本身也删掉");
});

test("legacy single-account schema is rebuilt and employee accounts move to an admin", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-migrate-"));
  const dbPath = path.join(dir, "legacy.db");
  const now = nowIso();
  const legacy = new DatabaseSync(dbPath);
  legacy.exec(`
    CREATE TABLE users (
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
    );
    CREATE TABLE channel_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL CHECK (channel IN ('whatsapp_web', 'telegram_user')),
      owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL,
      session_path TEXT NOT NULL,
      external_id TEXT,
      display_name TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE (channel, owner_id)
    );
    INSERT INTO users (id, username, display_name, password_hash, role, active, created_at, updated_at)
    VALUES (1, 'admin', '管理员', 'x', 'admin', 1, '${now}', '${now}'),
           (2, 'alice', 'Alice', 'x', 'agent', 1, '${now}', '${now}');
    INSERT INTO channel_accounts
      (channel, owner_id, label, session_path, created_at, updated_at)
    VALUES ('whatsapp_web', 2, 'Alice 的号', '/data/accounts/whatsapp_web/alice-1', '${now}', '${now}');
  `);
  legacy.close();

  const db = openDatabase(dbPath);
  try {
    const table = db.prepare(
      "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'channel_accounts'"
    ).get();
    assert.ok(table);
    assert.ok(!/UNIQUE\s*\(\s*channel\s*,\s*owner_id\s*\)/i.test(table.sql));

    const migrated = db.prepare("SELECT * FROM channel_accounts").get();
    assert.equal(migrated.owner_id, 1);
    assert.equal(migrated.session_path, "/data/accounts/whatsapp_web/alice-1");

    db.prepare(
      `INSERT INTO channel_accounts (channel, owner_id, label, session_path, created_at, updated_at)
       VALUES ('whatsapp_web', 1, '二号', '/data/accounts/whatsapp_web/admin-2', ?, ?)`
    ).run(now, now);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM channel_accounts").get().c, 2);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("legacy WhatsApp Web session is imported into the admin account pool", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-legacy-wa-"));
  const sessionPath = path.join(dir, "whatsapp-web");
  fs.mkdirSync(sessionPath, { recursive: true });
  fs.writeFileSync(path.join(sessionPath, "creds.json"), "{}");
  const config = {
    dataDir: dir,
    dbPath: path.join(dir, "legacy-wa.db"),
    whatsappWebEnabled: true,
    whatsappWebSessionPath: sessionPath,
    personalAccountsEnabled: true,
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    adminDisplayName: "管理员"
  };
  const db = openDatabase(config.dbPath);
  try {
    const admin = bootstrapAdmin(db, config);
    assert.equal(admin.created, true);
    const now = nowIso();
    db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, title, created_at, updated_at)
       VALUES ('waweb:legacy', 'whatsapp_web', '旧客户', ?, ?)`
    ).run(now, now);

    const accountId = migrateLegacyWhatsAppAccount(db, config);
    assert.ok(accountId > 0);
    const account = db.prepare("SELECT * FROM channel_accounts WHERE id = ?").get(accountId);
    assert.equal(account.channel, "whatsapp_web");
    assert.equal(account.owner_id, 1);
    assert.equal(account.label, "WhatsApp 主号");
    assert.equal(account.session_path, sessionPath);
    const conversation = db.prepare(
      "SELECT account_id, telegram_chat_id FROM conversations WHERE id = 1"
    ).get();
    assert.equal(conversation.account_id, accountId);
    assert.equal(conversation.telegram_chat_id, `waweb:${accountId}:legacy`);
    assert.equal(migrateLegacyWhatsAppAccount(db, config), accountId);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM channel_accounts").get().c, 1);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function fakeTelegramBotFactory() {
  const services = new Map();
  const factory = ({ token, account }) => {
    let running = false;
    let me = null;
    const service = {
      get running() { return running; },
      async start() {
        running = true;
        const id = String(token).split(":")[0];
        me = { id, username: `bot_${id}`, firstName: `Bot ${id}`, name: `Bot ${id}` };
        return true;
      },
      async stop() { running = false; },
      async beginLogin() { await service.start(); return service.status(); },
      async logout() { await service.stop(); return service.status(); },
      status() {
        return {
          enabled: true,
          accountId: account?.id || null,
          configured: true,
          running,
          loginInProgress: false,
          qr: null,
          me,
          error: null,
          passwordRequired: false,
          passwordHint: ""
        };
      },
      async sendReply() { return { ok: true }; },
      async getMedia() { return null; }
    };
    services.set(account?.id || token, service);
    return service;
  };
  factory.services = services;
  return factory;
}

test("admins can add multiple Telegram Bot accounts with independent tokens", async t => {
  const ctx = setup();
  const botFactory = fakeTelegramBotFactory();
  const accounts = createAccountsService({
    db: ctx.db,
    config: ctx.config,
    logger: ctx.logger,
    botFactory,
    botValidator: async token => ({
      id: String(token).split(":")[0],
      username: `bot_${String(token).split(":")[0]}`,
      name: `Bot ${String(token).split(":")[0]}`
    })
  });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const first = await accounts.createAccount(ctx.leader, "telegram_bot", "", { token: "1001:aaa" });
  const second = await accounts.createAccount(ctx.leader, "telegram_bot", "客服 Bot 2", { token: "1002:bbb" });
  assert.equal(first.channel, "telegram_bot");
  assert.equal(first.label, "@bot_1001");
  assert.equal(accounts.get(ctx.admin, first.id).status.configured, true);
  assert.equal(second.label, "客服 Bot 2");
  assert.equal(accounts.list(ctx.admin).filter(row => row.channel === "telegram_bot").length, 2);
  assert.equal("credentials_json" in accounts.get(ctx.admin, first.id), false);

  await accounts.reconnect(ctx.leader, first.id);
  const online = accounts.get(ctx.admin, first.id);
  assert.equal(online.status.running, true);
  assert.equal(online.status.me.username, "bot_1001");
  assert.equal(online.displayName, "Bot 1001");

  await assert.rejects(
    () => accounts.createAccount(ctx.leader, "telegram_bot", "重复", { token: "1001:aaa" }),
    error => error.code === "CONFLICT"
  );
  await assert.rejects(
    () => accounts.createAccount(ctx.alice, "telegram_bot", "员工 Bot", { token: "1003:ccc" }),
    error => error.code === "FORBIDDEN"
  );
  await assert.rejects(
    () => accounts.createAccount(ctx.leader, "telegram_bot", "没有 Token", {}),
    error => error.code === "INVALID_INPUT"
  );
});

test("legacy single Telegram Bot is imported into the admin pool and rekeyed", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-legacy-tg-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: dir,
    dbPath: path.join(dir, "legacy-tg.db"),
    accountsDir: path.join(dir, "accounts"),
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    adminDisplayName: "管理员",
    telegramToken: "1001:legacy",
    telegramApiBase: "https://api.telegram.org"
  };
  const db = openDatabase(config.dbPath);
  try {
    bootstrapAdmin(db, config);
    setSetting(db, "telegram_bot_token", "1001:legacy");
    const now = nowIso();
    db.prepare(
      `INSERT INTO conversations (telegram_chat_id, channel, title, created_at, updated_at)
       VALUES ('8292213728', 'telegram', 'Carter', ?, ?)`
    ).run(now, now);

    const accountId = migrateLegacyTelegramBot(db, config);
    assert.ok(accountId > 0);
    const account = db.prepare("SELECT * FROM channel_accounts WHERE id = ?").get(accountId);
    assert.equal(account.channel, "telegram_bot");
    assert.equal(account.owner_id, 1);
    assert.equal(JSON.parse(account.credentials_json).token, "1001:legacy");
    const conversation = db.prepare("SELECT account_id, telegram_chat_id FROM conversations WHERE id = 1").get();
    assert.equal(conversation.account_id, accountId);
    assert.equal(conversation.telegram_chat_id, `tgbot:${accountId}:8292213728`);
    assert.equal(migrateLegacyTelegramBot(db, config), accountId);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM channel_accounts").get().c, 1);
    assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'telegram_bot_token'").get().value, "");
    assert.equal(db.prepare("SELECT value FROM settings WHERE key = 'telegram_bot_pool_account_id'").get().value, String(accountId));
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function httpRequest(base, pathName, { method = "GET", body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = cookie;
  const response = await fetch(base + pathName, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  const text = await response.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    data = { raw: text };
  }
  return { response, data };
}

async function httpLogin(base, username, password) {
  const { response, data } = await httpRequest(base, "/api/auth/login", {
    method: "POST",
    body: { username, password }
  });
  assert.equal(response.status, 200, JSON.stringify(data));
  const cookies = response.headers.getSetCookie();
  assert.ok(cookies.length > 0);
  return cookies[0].split(";")[0];
}

test("account APIs follow group leader scope and the shared inbox exposes account conversations", async t => {
  const ctx = setup();
  const { createApp } = require("../src/app");
  const { createBroadcaster } = require("../src/realtime");
  const broadcaster = createBroadcaster(ctx.logger);
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger, broadcaster });
  const config = {
    ...ctx.config,
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    maxMessageLength: 4096
  };
  const app = createApp({
    db: ctx.db,
    config,
    telegram: null,
    whatsapp: null,
    whatsappWeb: null,
    accounts,
    broadcaster,
    logger: ctx.logger,
    translate: null,
    ai: null
  });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    broadcaster.close();
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const adminCookie = await httpLogin(base, "admin", "admin-pass-123");
  const leaderCookie = await httpLogin(base, "team_leader", "leader-pass-123");
  const aliceCookie = await httpLogin(base, "alice", "alice-pass-123");

  const adminList = await httpRequest(base, "/api/accounts", { cookie: adminCookie });
  assert.equal(adminList.response.status, 200);
  assert.equal(adminList.data.accounts.length, 0);

  // 超管可以替小组上号：选好归属分组，号就归那个组
  const superForGroup = await httpRequest(base, "/api/accounts", {
    method: "POST", cookie: adminCookie,
    body: { channel: "whatsapp_web", label: "超管替小组上的号", groupId: ctx.groupId }
  });
  assert.equal(superForGroup.response.status, 201, JSON.stringify(superForGroup.data));
  assert.equal(superForGroup.data.account.groupId, ctx.groupId);
  // 组长立刻能在自己的号池里看到这个号，也管得了
  const leaderSeesSuperAccount = await httpRequest(base, "/api/accounts", { cookie: leaderCookie });
  assert.ok(leaderSeesSuperAccount.data.accounts.some(item => item.id === superForGroup.data.account.id));

  const superNoGroup = await httpRequest(base, "/api/accounts", {
    method: "POST", cookie: adminCookie,
    body: { channel: "whatsapp_web", label: "超管先不挂组" }
  });
  assert.equal(superNoGroup.response.status, 201, JSON.stringify(superNoGroup.data));
  assert.equal(superNoGroup.data.account.groupId, null);

  const superBadGroup = await httpRequest(base, "/api/accounts", {
    method: "POST", cookie: adminCookie,
    body: { channel: "whatsapp_web", label: "不存在的组", groupId: 999999 }
  });
  assert.equal(superBadGroup.response.status, 404, JSON.stringify(superBadGroup.data));
  assert.match(superBadGroup.data.error, /分组不存在/);

  const first = await httpRequest(base, "/api/accounts", {
    method: "POST", cookie: leaderCookie,
    body: { channel: "whatsapp_web", label: "WhatsApp 一号" }
  });
  assert.equal(first.response.status, 201, JSON.stringify(first.data));
  const second = await httpRequest(base, "/api/accounts", {
    method: "POST", cookie: leaderCookie,
    body: { channel: "whatsapp_web", label: "WhatsApp 二号" }
  });
  assert.equal(second.response.status, 201, JSON.stringify(second.data));
  const third = await httpRequest(base, "/api/accounts", {
    method: "POST", cookie: leaderCookie,
    body: { channel: "telegram_user", label: "飞机号 一号" }
  });
  assert.equal(third.response.status, 201, JSON.stringify(third.data));
  assert.notEqual(first.data.account.id, second.data.account.id);

  // 没分组的客服能看到接口，但看不到别人的号，也上不了号
  const agentList = await httpRequest(base, "/api/accounts", { cookie: aliceCookie });
  assert.equal(agentList.response.status, 200);
  assert.equal(agentList.data.accounts.length, 0);
  const agentCreate = await httpRequest(base, "/api/accounts", {
    method: "POST", cookie: aliceCookie,
    body: { channel: "whatsapp_web", label: "Alice 的号" }
  });
  assert.equal(agentCreate.response.status, 403);
  assert.match(agentCreate.data.error, /分组/);
  const agentDelete = await httpRequest(base, `/api/accounts/${first.data.account.id}`, {
    method: "DELETE", cookie: aliceCookie
  });
  assert.equal(agentDelete.response.status, 403);

  const accountId = first.data.account.id;
  const botAlice = insertConversation(ctx.db, { chatId: "bot:http", assigneeId: ctx.alice.id });
  const accountAlice = insertConversation(ctx.db, {
    chatId: `waweb:${accountId}:8613800000010`,
    channel: "whatsapp_web",
    accountId,
    assigneeId: ctx.alice.id,
    title: "账号客户"
  });
  const accountUnassigned = insertConversation(ctx.db, {
    chatId: `waweb:${accountId}:8613800000011`,
    channel: "whatsapp_web",
    accountId,
    title: "待分配账号客户"
  });

  const adminConvos = await httpRequest(base, "/api/conversations?mode=shared&scope=all&status=all", { cookie: adminCookie });
  assert.equal(adminConvos.response.status, 200);
  assert.equal(adminConvos.data.items.length, 3);
  const accountItem = adminConvos.data.items.find(item => item.id === accountAlice);
  assert.equal(accountItem.accountLabel, "WhatsApp 一号");

  const agentConvos = await httpRequest(base, "/api/conversations?mode=shared&scope=all&status=all", { cookie: aliceCookie });
  assert.equal(agentConvos.response.status, 200);
  assert.deepEqual(
    agentConvos.data.items.map(item => item.id).sort((a, b) => a - b),
    [botAlice, accountAlice].sort((a, b) => a - b)
  );

  const diagnostics = await httpRequest(base, "/api/admin/diagnostics", { cookie: adminCookie });
  assert.equal(diagnostics.response.status, 200);
  const overview = diagnostics.data.diagnostics.accountOverview.find(item => item.id === accountId);
  assert.equal(overview.conversationCount, 2);
  assert.equal(overview.unassignedCount, 1);
  for (const id of [second.data.account.id, third.data.account.id]) {
    const empty = diagnostics.data.diagnostics.accountOverview.find(item => item.id === id);
    assert.equal(empty.conversationCount, 0);
    assert.equal(empty.unassignedCount, 0);
  }
  assert.ok(diagnostics.data.diagnostics.accountConversations.some(item => item.id === accountUnassigned));

  saveSettings(ctx.db, { enabled: false, strategy: "least_active", maxActive: 5 });
  const carol = ctx.db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES ('carol', 'Carol', ?, 'agent', 1, ?, ?, ?)`
  ).run(hashPassword("carol-pass-123"), ctx.groupId, nowIso(), nowIso());
  const carolCookie = await httpLogin(base, "carol", "carol-pass-123");
  const carolCreate = await httpRequest(base, "/api/accounts", {
    method: "POST", cookie: carolCookie,
    body: { channel: "whatsapp_web", label: "Carol 的号" }
  });
  assert.equal(carolCreate.response.status, 201, JSON.stringify(carolCreate.data));
  assert.equal(Number(carolCreate.data.account.groupId), ctx.groupId, "客服上号自动归本组");
  const carolList = await httpRequest(base, "/api/accounts", { cookie: carolCookie });
  assert.equal(carolList.response.status, 200);
  assert.ok(
    carolList.data.accounts.some(item => item.id === carolCreate.data.account.id),
    "客服能看到本组的号"
  );

  const dave = ctx.db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES ('dave', 'Dave', ?, 'viewer', 1, ?, ?, ?)`
  ).run(hashPassword("dave-pass-123"), ctx.groupId, nowIso(), nowIso());
  const viewerCookie = await httpLogin(base, "dave", "dave-pass-123");
  const viewerList = await httpRequest(base, "/api/accounts", { cookie: viewerCookie });
  assert.equal(viewerList.response.status, 200, "统计员也能看本组的号");
  const viewerCreate = await httpRequest(base, "/api/accounts", {
    method: "POST", cookie: viewerCookie,
    body: { channel: "whatsapp_web", label: "统计员的号" }
  });
  assert.equal(viewerCreate.response.status, 403, "统计员只读，不能上号");

  const carolAccountId = Number(carolCreate.data.account.id);
  ctx.db.prepare("UPDATE channel_accounts SET external_id = ? WHERE id = ?").run("8613800000001", carolAccountId);
  const viewerQr = await httpRequest(base, `/api/accounts/${carolAccountId}/add-link`, { cookie: viewerCookie });
  assert.equal(viewerQr.response.status, 200, JSON.stringify(viewerQr.data));
  assert.equal(viewerQr.data.url, "https://wa.me/8613800000001", "统计员点用户名能拿到加号链接");
  assert.match(viewerQr.data.qrDataUrl, /^data:image\/png;base64,/, "返回二维码图片");
  const viewerRelogin = await httpRequest(base, "/api/auth/login", {
    method: "POST", cookie: viewerCookie,
    body: { username: "dave", password: "dave-pass-123" }
  });
  assert.equal(viewerRelogin.response.status, 200, "统计员带着旧 cookie 也能重新登录");
  const viewerQrMissing = await httpRequest(base, "/api/accounts/999999/add-link", { cookie: viewerCookie });
  assert.equal(viewerQrMissing.response.status, 404, "不在本组的号拿不到二维码");

  // Facebook 抓不到用户名时，用主页数字 id 也要能出二维码/复制链接
  const leaderUserId = ctx.db.prepare("SELECT id FROM users WHERE username = 'team_leader'").get().id;
  const fbAccount = ctx.db.prepare(
    `INSERT INTO channel_accounts (channel, owner_id, label, session_path, group_id, created_at, updated_at)
     VALUES ('facebook', ?, 'Facebook 账号', ?, ?, ?, ?)`
  ).run(leaderUserId, "fb-session", ctx.groupId, nowIso(), nowIso());
  const fbId = Number(fbAccount.lastInsertRowid);
  const fbMissingHandle = await httpRequest(base, `/api/accounts/${fbId}/add-link`, { cookie: leaderCookie });
  assert.equal(fbMissingHandle.response.status, 400, "没有主页 id 时提示手动填用户名");
  assert.equal(fbMissingHandle.data.needHandle, true);
  ctx.db.prepare("UPDATE channel_accounts SET external_id = ? WHERE id = ?").run("100012345678901", fbId);
  const fbQr = await httpRequest(base, `/api/accounts/${fbId}/add-link`, { cookie: leaderCookie });
  assert.equal(fbQr.response.status, 200, JSON.stringify(fbQr.data));
  assert.equal(fbQr.data.url, "https://www.facebook.com/profile.php?id=100012345678901", "FB 用主页 id 拼加号链接");
  assert.match(fbQr.data.qrDataUrl, /^data:image\/png;base64,/, "FB 也能出二维码");

  const assign = await httpRequest(base, `/api/conversations/${accountUnassigned}`, {
    method: "PATCH", cookie: leaderCookie,
    body: { assigneeId: Number(carol.lastInsertRowid) }
  });
  assert.equal(assign.response.status, 200);
  const assignedRow = ctx.db.prepare("SELECT assignee_id FROM conversations WHERE id = ?").get(accountUnassigned);
  assert.equal(assignedRow.assignee_id, Number(carol.lastInsertRowid), "组长把客户派给本组客服");
  const afterAssign = await httpRequest(base, "/api/conversations?mode=shared&scope=all&status=all", { cookie: aliceCookie });
  assert.ok(afterAssign.data.items.length >= 2);
});

test("group leaders can only attach and see their own group's accounts", async t => {
  const ctx = setup();
  const accounts = createAccountsService({
    db: ctx.db,
    config: ctx.config,
    logger: ctx.logger
  });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const now = nowIso();
  const insertGroup = ctx.db.prepare(
    "INSERT INTO groups (name, active, created_at, updated_at) VALUES (?, 1, ?, ?)"
  );
  const groupA = Number(insertGroup.run("A组", now, now).lastInsertRowid);
  const groupB = Number(insertGroup.run("B组", now, now).lastInsertRowid);
  const leaderId = Number(
    ctx.db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
       VALUES ('leader', '管理员', ?, 'admin', 1, ?, ?, ?)`
    ).run(hashPassword("leader-pass-123"), groupA, now, now).lastInsertRowid
  );
  const leader = { id: leaderId, role: "admin", groupId: groupA };

  const own = await accounts.createAccount(leader, "telegram_user", "管理员的飞机号");
  assert.equal(own.group_id, groupA, "管理员挂的号自动归到自己分组");
  assert.equal(own.owner_id, leaderId);

  const implicit = await accounts.createAccount(leader, "telegram_user", "没填分组的号");
  assert.equal(implicit.group_id, groupA, "管理员不选分组也会落到自己分组");

  await assert.rejects(
    () => accounts.createAccount(leader, "telegram_user", "别人的组", {}, groupB),
    /只能把号挂到自己的分组/
  );

  const leaderBId = Number(
    ctx.db.prepare(
      `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
       VALUES ('leader_b', 'B组管理员', ?, 'admin', 1, ?, ?, ?)`
    ).run(hashPassword("leader-pass-123"), groupB, now, now).lastInsertRowid
  );
  const leaderB = { id: leaderBId, role: "admin", groupId: groupB };
  const foreign = await accounts.createAccount(leaderB, "telegram_user", "B组的号", {}, groupB);
  const visible = accounts.list(leader).map(account => account.id);
  assert.deepEqual(visible.sort(), [own.id, implicit.id].sort(), "管理员只看得到本组的号");

  assert.doesNotThrow(() => accounts.setGroup(leader, own.id, groupA), "管理员可以确认本组的号");
  assert.throws(
    () => accounts.setGroup(leader, foreign.id, groupA),
    /这个号不在你的分组/,
    "管理员不能把别组的号抢过来"
  );
  assert.throws(
    () => accounts.setGroup(leader, own.id, groupB),
    /只能把号挂到自己的分组/
  );
  assert.throws(
    () => accounts.setGroup(leader, own.id, null),
    /解绑接单号需要超级管理员操作/
  );

  const superVisible = accounts.list(ctx.admin).map(account => account.id);
  assert.ok(superVisible.includes(foreign.id), "超管仍能看到全部号");
});

test("每个号可以绑自己的出口代理：保存、打码、清除", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const account = await accounts.createAccount(ctx.leader, "telegram_user", "香港号");
  const saved = await accounts.setProxy(ctx.leader, account.id, "socks5://alice:s3cret@1.2.3.4:1080");
  assert.equal(saved.proxy.configured, true);
  assert.equal(saved.proxy.masked, "socks5://alice:***@1.2.3.4:1080", "接口里只给打码后的地址");
  const row = ctx.db.prepare("SELECT proxy_url FROM channel_accounts WHERE id = ?").get(account.id);
  assert.equal(row.proxy_url, "socks5://alice:s3cret@1.2.3.4:1080", "库里存完整地址，重连时要用");

  const cleared = await accounts.setProxy(ctx.leader, account.id, null);
  assert.equal(cleared.proxy.configured, false);
  assert.equal(
    ctx.db.prepare("SELECT proxy_url FROM channel_accounts WHERE id = ?").get(account.id).proxy_url,
    null
  );
});

test("代理地址写错直接报错，不会存进库", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const account = await accounts.createAccount(ctx.leader, "whatsapp_web", "WhatsApp 号");
  await assert.rejects(
    () => accounts.setProxy(ctx.leader, account.id, "ftp://1.2.3.4:21"),
    /不支持的代理协议/
  );
  await assert.rejects(
    () => accounts.setProxy(ctx.leader, account.id, "socks5://1.2.3.4:99999"),
    /代理端口不对|代理地址格式不对/
  );
  assert.equal(
    ctx.db.prepare("SELECT proxy_url FROM channel_accounts WHERE id = ?").get(account.id).proxy_url,
    null,
    "校验失败不能落库"
  );
  await assert.rejects(() => accounts.testProxy(ctx.leader, account.id, ""), /还没有配置代理/);
});

test("代理权限跟分组权限一致：别组的号动不了，自己的号能改", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const foreign = await accounts.createAccount(ctx.leader, "telegram_user", "组里的号");
  await assert.rejects(
    () => accounts.setProxy(ctx.alice, foreign.id, "socks5://1.2.3.4:1080"),
    /这个号不在你的分组/,
    "不能给别组的号换出口"
  );

  const own = await accounts.createAccount(ctx.leader, "telegram_user", "本组的号");
  assert.equal(
    (await accounts.setProxy(ctx.leader, own.id, "socks5://1.2.3.4:1080")).proxy.configured,
    true,
    "本组的号可以绑代理"
  );
});

test("看门狗查出口：代理连不上时静默跳过，不抛错", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const account = await accounts.createAccount(ctx.leader, "telegram_user", "挂掉的代理");
  await accounts.setProxy(ctx.leader, account.id, "socks5://127.0.0.1:9");
  const changed = await accounts.checkProxyEgress();
  assert.deepEqual(changed, [], "代理不通不该产生告警，也不该让看门狗崩");
});

test("抓不到昵称的号可以自己改名，别组的号改不动", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  // facebook 渠道没在测试配置里开启，直接建行，只测改名
  const now = nowIso();
  const fbId = Number(ctx.db.prepare(
    `INSERT INTO channel_accounts (channel, owner_id, label, session_path, group_id, created_at, updated_at)
     VALUES ('facebook', ?, 'Facebook 账号', ?, ?, ?, ?)`
  ).run(ctx.leader.id, "fb-session", ctx.groupId, now, now).lastInsertRowid);
  const fb = { id: fbId };
  const renamed = await accounts.rename(ctx.leader, fb.id, "  Emily Carter  ");
  assert.equal(renamed.label, "Emily Carter", "改名去掉首尾空格");
  assert.equal(
    ctx.db.prepare("SELECT label FROM channel_accounts WHERE id = ?").get(fb.id).label,
    "Emily Carter"
  );

  assert.throws(() => accounts.rename(ctx.leader, fb.id, "   "), /名字不能为空/);

  const outsider = { id: 999, role: "admin", groupId: 12345 };
  assert.throws(() => accounts.rename(outsider, fb.id, "抢号"), /分组|权限/);
});

test("渠道账号可以设默认地区，会话里带上这个国家", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const account = await accounts.createAccount(ctx.leader, "whatsapp_web", "秘鲁线");
  assert.equal(accounts.get(ctx.leader, account.id).defaultRegion, "");

  const peru = accounts.setRegion(ctx.leader, account.id, "America/Lima");
  assert.equal(peru.defaultRegion, "America/Lima");

  // 不认识的时区不许写
  assert.throws(
    () => accounts.setRegion(ctx.leader, account.id, "Mars/Olympus"),
    error => error.code === "INVALID_INPUT"
  );

  const conversation = insertConversation(ctx.db, {
    chatId: `waweb:${account.id}:35742784995411@lid`,
    channel: "whatsapp_web",
    accountId: account.id,
    title: "秘鲁客户"
  });
  const listed = listConversations(ctx.db, { mode: "shared", userId: ctx.admin.id, isAdmin: true, limit: 50 });
  const row = listed.items.find(item => item.id === conversation);
  assert.deepEqual(row.accountRegion, { country: "秘鲁", tz: "America/Lima" });

  // 取消后又回到按语言猜
  const cleared = accounts.setRegion(ctx.leader, account.id, "");
  assert.equal(cleared.defaultRegion, "");
  const after = listConversations(ctx.db, { mode: "shared", userId: ctx.admin.id, isAdmin: true, limit: 50 })
    .items.find(item => item.id === conversation);
  assert.equal(after.accountRegion, null);
});
