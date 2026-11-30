const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { hashPassword } = require("../src/auth");
const { createLogger, nowIso } = require("../src/util");
const { createAccountsService } = require("../src/accounts");
const { listConversations, getConversationCounts } = require("../src/store");

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "accounts-test-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir,
    dbPath: path.join(dataDir, "test.db"),
    accountsDir: path.join(dataDir, "accounts"),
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
  const admin = db.prepare("SELECT * FROM users WHERE role = 'admin'").get();
  const alice = db.prepare("SELECT * FROM users WHERE username = 'alice'").get();
  const bob = db.prepare("SELECT * FROM users WHERE username = 'bob'").get();
  const logger = createLogger("error");
  return { dataDir, config, db, logger, admin, alice, bob };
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

test("admin account pool allows multiple accounts per channel and agents only see assigned conversations", async t => {
  const ctx = setup();
  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const wa1 = await accounts.ensureAccount(ctx.admin, "whatsapp_web", "客服 WhatsApp 1");
  const wa2 = await accounts.ensureAccount(ctx.admin, "whatsapp_web", "客服 WhatsApp 2");
  const tg1 = await accounts.ensureAccount(ctx.admin, "telegram_user", "客服 Telegram 1");

  assert.notEqual(wa1.id, wa2.id, "同一渠道可以挂多个号");
  assert.equal(wa1.owner_id, ctx.admin.id);
  assert.equal(wa1.shared, 1);
  assert.match(wa1.session_path, /accounts[\\/]whatsapp_web[\\/]/);
  assert.ok(fs.existsSync(path.dirname(wa1.session_path)));
  assert.equal(accounts.list(ctx.admin).length, 3);
  assert.equal(tg1.channel, "telegram_user");

  // 员工既不能添加账号，也看不到账号池
  assert.throws(
    () => accounts.ensureAccount(ctx.alice, "whatsapp_web", "Alice 想挂个号"),
    error => error.code === "FORBIDDEN"
  );
  assert.equal(accounts.list(ctx.alice).length, 0);
  assert.equal(accounts.get(ctx.alice, wa1.id), null);
  await assert.rejects(
    () => accounts.beginLogin(ctx.alice, wa1.id),
    error => error.code === "NOT_FOUND"
  );

  const botId = insertConversation(ctx.db, { chatId: "bot:1", assigneeId: ctx.alice.id });
  const wa1Conv = insertConversation(ctx.db, {
    chatId: `waweb:${wa1.id}:1`,
    channel: "whatsapp_web",
    accountId: wa1.id,
    assigneeId: ctx.alice.id,
    title: "Alice 的客户"
  });
  insertConversation(ctx.db, {
    chatId: `waweb:${wa2.id}:1`,
    channel: "whatsapp_web",
    accountId: wa2.id,
    title: "未分配客户"
  });

  const forAgent = listConversations(ctx.db, {
    scope: "all", status: "all", userId: ctx.alice.id, isAdmin: false
  });
  assert.deepEqual(forAgent.items.map(item => item.id).sort(), [botId, wa1Conv].sort());

  const forAdmin = listConversations(ctx.db, {
    scope: "all", status: "all", userId: ctx.admin.id, isAdmin: true
  });
  assert.equal(forAdmin.items.length, 3);

  const onlyWa2 = listConversations(ctx.db, {
    scope: "all", status: "all", accountId: wa2.id, userId: ctx.admin.id, isAdmin: true
  });
  assert.equal(onlyWa2.items.length, 1);
  assert.equal(onlyWa2.items[0].accountLabel, "客服 WhatsApp 2");

  assert.equal(getConversationCounts(ctx.db, { userId: ctx.alice.id, isAdmin: false }).all, 2);
  const adminCounts = getConversationCounts(ctx.db, { userId: ctx.admin.id, isAdmin: true });
  assert.equal(adminCounts.all, 3);
  assert.equal(adminCounts.unassigned, 1);

  const listed = accounts.list(ctx.admin).find(item => item.id === wa1.id);
  assert.equal(listed.conversationCount, 1, "面板上能看到每个号进了多少客户");
  assert.equal(listed.openCount, 1);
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
        me: this.running ? { id: "8613800000000", name: "客服的手机" } : null,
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

  const row = await accounts.ensureAccount(ctx.admin, "whatsapp_web", "客服号");
  const before = accounts.get(ctx.admin, row.id);
  assert.equal(before.status.running, false);

  const after = await accounts.beginLogin(ctx.admin, row.id);
  assert.equal(after.status.running, true);
  assert.match(after.status.qr, /^data:image\/png/);
  assert.equal(after.displayName, "客服的手机");
  assert.deepEqual(calls, ["beginLogin"]);

  const conversation = { id: 42, account_id: row.id, telegram_chat_id: `waweb:${row.id}:8613800000000` };
  const result = await accounts.sendReply(conversation, "收到", ctx.admin, {});
  assert.equal(result.message.body, "收到");
  assert.deepEqual(calls[1], ["sendReply", 42, "收到", ctx.admin.id]);

  const deleted = await accounts.deleteMessage(conversation, { id: 7 });
  assert.equal(deleted.remote, true);
  assert.deepEqual(calls.at(-1), ["deleteMessage", 42, 7]);

  const reconnected = await accounts.reconnect(ctx.admin, row.id);
  assert.equal(reconnected.status.running, true);
  assert.deepEqual(calls.slice(-2), ["stop", "start"]);

  await accounts.logout(ctx.admin, row.id);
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

  const row = await accounts.ensureAccount(ctx.admin, "whatsapp_web", "客服号");
  insertConversation(ctx.db, {
    chatId: `waweb:${row.id}:8613800000000`,
    channel: "whatsapp_web",
    accountId: row.id,
    assigneeId: ctx.alice.id
  });

  await assert.rejects(
    () => accounts.remove(ctx.admin, row.id),
    error => error.code === "CONFLICT"
  );
  assert.ok(accounts.get(ctx.admin, row.id));
});

test("existing employee accounts migrate to the admin pool", async t => {
  const ctx = setup();
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const now = nowIso();
  const result = ctx.db.prepare(
    `INSERT INTO channel_accounts (channel, owner_id, label, session_path, shared, created_at, updated_at)
     VALUES ('telegram_user', ?, 'Alice 的飞机号', ?, 0, ?, ?)`
  ).run(ctx.alice.id, path.join(ctx.config.accountsDir, "telegram_user", "alice"), now, now);
  const accountId = Number(result.lastInsertRowid);
  insertConversation(ctx.db, {
    chatId: `tguser:${accountId}:1`,
    channel: "telegram_user",
    accountId,
    assigneeId: ctx.alice.id
  });

  const { migrateAccountsToAdmin } = require("../src/db");
  const migrated = migrateAccountsToAdmin(ctx.db);
  assert.equal(migrated.moved, 1);

  const after = ctx.db.prepare("SELECT owner_id, shared FROM channel_accounts WHERE id = ?").get(accountId);
  assert.equal(after.owner_id, ctx.admin.id);
  assert.equal(after.shared, 1);

  const conversations = ctx.db.prepare("SELECT COUNT(*) AS c FROM conversations WHERE account_id = ?")
    .get(accountId).c;
  assert.equal(conversations, 1, "迁移只换归属，不丢会话");

  const accounts = createAccountsService({ db: ctx.db, config: ctx.config, logger: ctx.logger });
  assert.equal(accounts.list(ctx.admin).length, 1);
  assert.equal(accounts.list(ctx.alice).length, 0);
});
