const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { hashPassword } = require("../src/auth");
const { createLogger, nowIso } = require("../src/util");
const { createAccountsService } = require("../src/accounts");
const { listConversations } = require("../src/store");
const {
  createSnapchatService,
  readSessionMarker,
  stableMessageId,
  writeSessionMarker
} = require("../src/snapchat");

function setup() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "snapchat-test-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir,
    dbPath: path.join(dataDir, "test.db"),
    accountsDir: path.join(dataDir, "accounts"),
    personalAccountsEnabled: true,
    snapchatEnabled: true,
    snapchatPollIntervalMs: 60000,
    logLevel: "error"
  };
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const now = nowIso();
  db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at)
     VALUES (?, ?, ?, 'agent', 1, ?, ?)`
  ).run("alice", "Alice", hashPassword("alice-pass-123"), now, now);
  db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at)
     VALUES (?, ?, ?, 'agent', 1, ?, ?)`
  ).run("bob", "Bob", hashPassword("bob-pass-123"), now, now);
  const admin = db.prepare("SELECT * FROM users WHERE role = 'admin'").get();
  const alice = db.prepare("SELECT * FROM users WHERE username = 'alice'").get();
  const bob = db.prepare("SELECT * FROM users WHERE username = 'bob'").get();
  const logger = createLogger("error");
  return { dataDir, config, db, logger, admin, alice, bob };
}

function fakeBrowser({ conversations = [], messages = {} } = {}) {
  const sent = [];
  const browser = {
    opened: false,
    closed: false,
    async open() { browser.opened = true; },
    async isLoggedIn() { return true; },
    async loggedInAs() { return { name: "Snap Tester" }; },
    async listConversations() { return conversations; },
    async fetchMessages(id) { return messages[id] || []; },
    async sendMessage(id, text) {
      sent.push({ id, text });
      return { id: `sent-${sent.length}`, createdAt: nowIso() };
    },
    async close() { browser.closed = true; }
  };
  browser.sent = sent;
  return browser;
}

function insertSnapchatAccount(db, ownerId, sessionPath) {
  const now = nowIso();
  fs.mkdirSync(sessionPath, { recursive: true });
  const result = db.prepare(
    `INSERT INTO channel_accounts (channel, owner_id, label, session_path, created_at, updated_at)
     VALUES ('snapchat', ?, 'Alice 的 Snapchat', ?, ?, ?)`
  ).run(ownerId, sessionPath, now, now);
  return db.prepare("SELECT * FROM channel_accounts WHERE id = ?").get(Number(result.lastInsertRowid));
}

test("snapchat ingests inbound messages, dedupes and sends replies", async t => {
  const ctx = setup();
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const sessionPath = path.join(ctx.config.accountsDir, "snapchat", "alice");
  const row = insertSnapchatAccount(ctx.db, ctx.alice.id, sessionPath);
  writeSessionMarker(sessionPath, { loggedInAt: nowIso(), name: "Snap Tester" });

  const browser = fakeBrowser();
  const service = createSnapchatService({
    db: ctx.db,
    config: ctx.config,
    logger: ctx.logger,
    account: row,
    browserFactory: () => browser
  });

  const status = service.status();
  assert.equal(status.enabled, true);
  assert.equal(status.configured, true);
  assert.equal(status.running, false);

  const first = await service.ingestMessage(
    { id: "conv-1", title: "Alice Customer", username: "alice_c" },
    { id: "msg-1", direction: "in", body: "你好，还在吗？", createdAt: nowIso() }
  );
  assert.equal(first.created, true);
  assert.equal(first.changed, true);

  const conversation = ctx.db.prepare("SELECT * FROM conversations WHERE id = ?").get(first.conversationId);
  assert.equal(conversation.channel, "snapchat");
  assert.equal(conversation.telegram_chat_id, `snapchat:${row.id}:conv-1`);
  assert.equal(conversation.account_id, row.id);
  assert.equal(conversation.unread_count, 1);

  const duplicate = await service.ingestMessage(
    { id: "conv-1", title: "Alice Customer" },
    { id: "msg-1", direction: "in", body: "你好，还在吗？", createdAt: nowIso() }
  );
  assert.equal(duplicate.duplicate, true);
  assert.equal(
    ctx.db.prepare("SELECT unread_count FROM conversations WHERE id = ?").get(first.conversationId).unread_count,
    1
  );

  await service.ingestMessage(
    { id: "conv-1", title: "Alice Customer" },
    { id: "msg-2", direction: "out", body: "在的", createdAt: nowIso() }
  );
  const afterOut = ctx.db.prepare("SELECT * FROM conversations WHERE id = ?").get(first.conversationId);
  assert.equal(afterOut.unread_count, 1);
  assert.equal(afterOut.last_message_direction, "out");

  await assert.rejects(
    () => service.sendReply(conversation, "hi", { id: ctx.alice.id, displayName: "Alice" }),
    error => error.code === "NOT_CONFIGURED"
  );

  await service.start();
  assert.equal(service.status().running, true);
  const reply = await service.sendReply(
    ctx.db.prepare("SELECT * FROM conversations WHERE id = ?").get(first.conversationId),
    "收到，马上处理",
    { id: ctx.alice.id, displayName: "Alice" }
  );
  assert.equal(reply.message.direction, "out");
  assert.equal(browser.sent.length, 1);
  assert.equal(browser.sent[0].id, "conv-1");
  assert.equal(browser.sent[0].text, "收到，马上处理");

  await service.logout();
  assert.equal(service.status().running, false);
  assert.equal(readSessionMarker(sessionPath), null);
  assert.equal(fs.existsSync(sessionPath), false);
});

test("snapchat pollOnce ingests conversations and skips duplicates", async t => {
  const ctx = setup();
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const sessionPath = path.join(ctx.config.accountsDir, "snapchat", "alice");
  const row = insertSnapchatAccount(ctx.db, ctx.alice.id, sessionPath);
  writeSessionMarker(sessionPath, { loggedInAt: nowIso() });

  const browser = fakeBrowser({
    conversations: [{ id: "c-9", title: "Bob", username: "bob" }],
    messages: {
      "c-9": [
        { id: "", direction: "in", body: "第一条", createdAt: "2026-01-01T00:00:00.000Z" },
        { id: "", direction: "in", body: "第二条", createdAt: "2026-01-01T00:01:00.000Z" }
      ]
    }
  });
  const service = createSnapchatService({
    db: ctx.db,
    config: ctx.config,
    logger: ctx.logger,
    account: row,
    browserFactory: () => browser
  });

  await service.start();
  await new Promise(resolve => setTimeout(resolve, 50));
  await service.pollOnce();

  const conversation = ctx.db.prepare("SELECT * FROM conversations WHERE telegram_chat_id = ?")
    .get(`snapchat:${row.id}:c-9`);
  assert.ok(conversation);
  const count = ctx.db.prepare("SELECT COUNT(*) AS c FROM messages WHERE conversation_id = ?")
    .get(conversation.id).c;
  assert.equal(count, 2);
  assert.equal(conversation.unread_count, 2);

  const generated = stableMessageId("in", "2026-01-01T00:00:00.000Z", "第一条");
  assert.ok(ctx.db.prepare("SELECT 1 FROM messages WHERE telegram_message_id = ?").get(generated));

  await service.stop();
});

test("snapchat channel can be bound through the accounts service", async t => {
  const ctx = setup();
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const accounts = createAccountsService({
    db: ctx.db,
    config: ctx.config,
    logger: ctx.logger,
    snapchatFactory: ({ account }) => createSnapchatService({
      db: ctx.db,
      config: ctx.config,
      logger: ctx.logger,
      account,
      browserFactory: () => fakeBrowser()
    })
  });

  assert.equal(accounts.channelAvailable("snapchat"), true);
  const account = await accounts.ensureAccount(ctx.admin, "snapchat", "客服 Snapchat 1");
  assert.equal(account.channel, "snapchat");
  assert.match(account.session_path, /accounts[\\/]snapchat[\\/]/);

  const second = await accounts.ensureAccount(ctx.admin, "snapchat", "客服 Snapchat 2");
  assert.notEqual(second.id, account.id, "同一渠道可以挂多个 Snapchat 号");

  const listed = accounts.list(ctx.admin);
  assert.equal(listed.length, 2);
  assert.equal(listed[0].channelLabel, "Snapchat");
  assert.equal(listed[0].status.configured, false);
  assert.throws(
    () => accounts.ensureAccount(ctx.alice, "snapchat", "员工不许挂号"),
    error => error.code === "FORBIDDEN"
  );
  assert.equal(accounts.list(ctx.alice).length, 0);
});

test("account conversations land in the shared inbox unassigned for admin distribution", async t => {
  const ctx = setup();
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const sessionPath = path.join(ctx.config.accountsDir, "snapchat", "admin");
  const row = insertSnapchatAccount(ctx.db, ctx.admin.id, sessionPath);

  const service = createSnapchatService({
    db: ctx.db,
    config: ctx.config,
    logger: ctx.logger,
    account: row,
    browserFactory: () => fakeBrowser()
  });

  await service.ingestMessage(
    { id: "conv-shared", title: "Carol" },
    { id: "m-1", direction: "in", body: "在吗", createdAt: nowIso() }
  );

  const conversation = ctx.db.prepare("SELECT * FROM conversations WHERE telegram_chat_id = ?")
    .get(`snapchat:${row.id}:conv-shared`);
  assert.equal(conversation.assignee_id, null, "渠道账号的新会话默认未分配");

  const list = (user, options = {}) => listConversations(ctx.db, {
    isAdmin: user.role === "admin",
    userId: user.id,
    status: "all",
    ...options
  }).items;

  assert.equal(list(ctx.admin).length, 1);
  assert.equal(list(ctx.alice).length, 0, "未分配时员工看不到");
  assert.equal(list(ctx.admin, { accountId: row.id }).length, 1);
  assert.equal(list(ctx.admin, { accountId: row.id + 99 }).length, 0);

  ctx.db.prepare("UPDATE conversations SET assignee_id = ?, assigned_at = ? WHERE id = ?")
    .run(ctx.alice.id, nowIso(), conversation.id);

  const assigned = list(ctx.alice);
  assert.equal(assigned.length, 1);
  assert.equal(assigned[0].accountShared, true);
  assert.equal(assigned[0].accountLabel, "Alice 的 Snapchat");
  assert.equal(assigned[0].assigneeId, ctx.alice.id);
  assert.equal(list(ctx.bob).length, 0, "其他员工看不到已分配的会话");
});

test("only admins can create, rename and remove channel accounts", async t => {
  const ctx = setup();
  t.after(() => {
    ctx.db.close();
    fs.rmSync(ctx.dataDir, { recursive: true, force: true });
  });

  const accounts = createAccountsService({
    db: ctx.db,
    config: ctx.config,
    logger: ctx.logger,
    snapchatFactory: ({ account }) => createSnapchatService({
      db: ctx.db,
      config: ctx.config,
      logger: ctx.logger,
      account,
      browserFactory: () => fakeBrowser()
    })
  });

  const account = await accounts.ensureAccount(ctx.admin, "snapchat", "客服 Snapchat");
  assert.equal(Boolean(account.shared), true, "账号池里的号默认进共用收件箱");

  assert.throws(
    () => accounts.ensureAccount(ctx.bob, "snapchat", "Bob 想挂号"),
    error => error.code === "FORBIDDEN"
  );
  assert.throws(
    () => accounts.rename(ctx.bob, account.id, "Bob 改的名"),
    error => error.code === "FORBIDDEN"
  );
  assert.equal(accounts.rename(ctx.admin, account.id, "客服 Snapchat A").label, "客服 Snapchat A");
  assert.equal(accounts.get(ctx.alice, account.id), null);
});

test("legacy channel_accounts check constraint is migrated to allow snapchat", () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "snapchat-migrate-"));
  const dbPath = path.join(dataDir, "legacy.db");
  try {
    const legacy = new DatabaseSync(dbPath);
    legacy.exec(`
      CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL UNIQUE,
        display_name TEXT NOT NULL,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'agent',
        active INTEGER NOT NULL DEFAULT 1,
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
      INSERT INTO users (username, display_name, password_hash, created_at, updated_at)
        VALUES ('legacy', 'Legacy', 'x', 't', 't');
      INSERT INTO channel_accounts (channel, owner_id, label, session_path, created_at, updated_at)
        VALUES ('whatsapp_web', 1, 'w', '/tmp/w', 't', 't');
    `);
    legacy.close();

    const db = openDatabase(dbPath);
    try {
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM channel_accounts").get().c, 1);
      const columns = db.prepare("PRAGMA table_info(channel_accounts)").all().map(column => column.name);
      assert.ok(columns.includes("shared"));
      assert.equal(db.prepare("SELECT shared FROM channel_accounts WHERE id = 1").get().shared, 1);
      const sql = db.prepare(
        "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'channel_accounts'"
      ).get().sql;
      assert.ok(!/UNIQUE\s*\(\s*channel\s*,\s*owner_id\s*\)/i.test(sql), "每渠道单号限制应已移除");
      db.prepare(
        `INSERT INTO channel_accounts (channel, owner_id, label, session_path, created_at, updated_at)
         VALUES ('snapchat', 1, 's', '/tmp/s', 't', 't')`
      ).run();
      db.prepare(
        `INSERT INTO channel_accounts (channel, owner_id, label, session_path, created_at, updated_at)
         VALUES ('whatsapp_web', 1, 'w2', '/tmp/w2', 't', 't')`
      ).run();
      assert.equal(db.prepare("SELECT COUNT(*) AS c FROM channel_accounts").get().c, 3);
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});
