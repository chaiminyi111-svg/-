const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { getConversationById } = require("../src/store");
const { createLogger } = require("../src/util");
const { createAccountsService } = require("../src/accounts");
const {
  chatKeyFor,
  createFacebookService,
  normalizeSessionState,
  readSessionState,
  remoteIdFromChatKey,
  stableMessageId,
  statePath,
  threadIdFromHref
} = require("../src/facebook");

function createFakeBrowser(seed = {}) {
  const sent = [];
  const warmed = [];
  const browser = {
    opened: 0,
    closed: 0,
    async open() {
      browser.opened += 1;
    },
    async isLoggedIn() {
      return seed.loggedIn !== false;
    },
    async loggedInAs() {
      return { name: "Facebook 小号" };
    },
    async listConversations() {
      return seed.conversations || [];
    },
    async fetchMessages(remoteId) {
      return (seed.messages || []).filter(item => item.remoteId === remoteId);
    },
    async sendMessage(remoteId, text) {
      sent.push({ remoteId, text });
      return { id: `OUT-${sent.length}`, createdAt: new Date().toISOString() };
    },
    async close() {
      browser.closed += 1;
    }
  };
  browser.warmNewest = conversations => {
    const newest = conversations.find(item => item.unread);
    if (newest) warmed.push(newest.id);
  };
  return { browser, sent, warmed };
}

function createContext(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "facebook-"));
  const db = openDatabase(path.join(dir, "inbox.db"));
  const config = {
    adminUsername: "admin",
    adminPassword: "Test-Pass-123",
    adminDisplayName: "管理员",
    autoAssign: false,
    agentMaxActive: 0,
    dataDir: dir,
    facebookEnabled: options.enabled !== false,
    facebookPollIntervalMs: 60000
  };
  bootstrapAdmin(db, config);
  const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();
  const sessionPath = path.join(dir, "accounts", "facebook", "1");
  fs.mkdirSync(sessionPath, { recursive: true });
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO channel_accounts (id, channel, owner_id, label, session_path, created_at, updated_at)
     VALUES (1, 'facebook', ?, 'Facebook 一号', ?, ?, ?)`
  ).run(admin.id, sessionPath, now, now);
  const account = {
    id: 1,
    channel: "facebook",
    owner_id: admin.id,
    label: "Facebook 一号",
    session_path: sessionPath
  };
  const events = [];
  const fake = createFakeBrowser(options.seed || {});
  const service = createFacebookService({
    db,
    config,
    logger: createLogger("error"),
    broadcaster: event => events.push(event),
    translate: null,
    account,
    browserFactory: () => fake.browser
  });
  return {
    dir,
    db,
    config,
    admin,
    account,
    sessionPath,
    events,
    fake,
    service,
    cleanup() {
      try { db.close(); } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

function writeState(ctx) {
  fs.writeFileSync(
    statePath(ctx.sessionPath),
    JSON.stringify({
      cookies: [{ name: "c_user", value: "x", domain: ".facebook.com", path: "/" }],
      origins: []
    })
  );
}


async function waitForRunning(service, ms = 4000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (service.running) return true;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  return service.running;
}

test("chatKey 与远端会话 ID 可以互转", () => {
  const key = chatKeyFor(7, "t_123");
  assert.equal(key, "facebook:7:t_123");
  assert.equal(remoteIdFromChatKey(key, 7), "t_123");
});

test("会话链接里能解析出会话 ID", () => {
  assert.equal(threadIdFromHref("/messages/t/1234567890/"), "1234567890");
  assert.equal(threadIdFromHref("https://www.facebook.com/messaging/t/abc?x=1"), "abc");
  assert.equal(threadIdFromHref("/messages/"), "");
});

test("登录状态校验：没有 cookies 直接拒绝", () => {
  assert.throws(() => normalizeSessionState({ cookies: [] }), /没有 cookies/);
  assert.throws(() => normalizeSessionState("not-json"), /合法的 JSON/);
  const ok = normalizeSessionState({ cookies: [{ name: "a", value: "b", domain: ".facebook.com" }] });
  assert.equal(ok.cookies.length, 1);
});

test("消息 ID 在会话末尾追加新消息后保持不变", () => {
  const first = stableMessageId("t1", "in", "你好", 0);
  const second = stableMessageId("t1", "in", "在吗", 0);
  assert.equal(first, stableMessageId("t1", "in", "你好", 0));
  assert.notEqual(first, second);
  assert.notEqual(first, stableMessageId("t1", "in", "你好", 1));
});

test("未上传登录状态时 status 标记 loginRequired，start 不报错", async () => {
  const ctx = createContext();
  try {
    assert.equal(ctx.service.status().loginRequired, true);
    await ctx.service.start();
    assert.equal(ctx.service.running, false);
  } finally {
    ctx.cleanup();
  }
});

test("入站消息写入会话与消息表，会话归属账号且未分配", async () => {
  const ctx = createContext();
  try {
    writeState(ctx);
    const result = await ctx.service.ingestMessage(
      { id: "t_1", title: "小明" },
      { id: "m-1", direction: "in", body: "你好", createdAt: new Date().toISOString() }
    );
    assert.equal(result.created, true);

    const conversation = getConversationById(ctx.db, result.conversationId);
    assert.equal(conversation.channel, "facebook");
    assert.equal(conversation.account_id, ctx.account.id);
    assert.equal(conversation.assignee_id, null);
    assert.equal(conversation.telegram_chat_id, "facebook:1:t_1");

    const message = ctx.db.prepare("SELECT * FROM messages WHERE conversation_id = ?").get(conversation.id);
    assert.equal(message.body, "你好");
    assert.equal(message.direction, "in");
    assert.equal(JSON.parse(message.meta_json).via, "facebook");
    assert.ok(ctx.events.some(event => event.type === "message.created"));
    assert.ok(ctx.events.some(event => event.type === "conversation.created"));
  } finally {
    ctx.cleanup();
  }
});

test("同一条入站消息不会重复入库", async () => {
  const ctx = createContext();
  try {
    writeState(ctx);
    const conversation = { id: "t_2", title: "小红" };
    const message = { id: "m-2", direction: "in", body: "在吗", createdAt: new Date().toISOString() };
    await ctx.service.ingestMessage(conversation, message);
    const second = await ctx.service.ingestMessage(conversation, message);
    assert.equal(second.duplicate, true);
    const count = ctx.db.prepare("SELECT COUNT(*) AS c FROM messages").get().c;
    assert.equal(Number(count), 1);
  } finally {
    ctx.cleanup();
  }
});

test("轮询会拉取会话消息，完全相同的文本只入库一次", async () => {
  const now = new Date().toISOString();
  const ctx = createContext({
    seed: {
      conversations: [{ id: "t_3", title: "阿强" }],
      messages: [
        { remoteId: "t_3", direction: "in", body: "hello", createdAt: now },
        { remoteId: "t_3", direction: "in", body: "hello", createdAt: now }
      ]
    }
  });
  try {
    writeState(ctx);
    await ctx.service.connect();
    assert.equal(ctx.service.running, true);
    // 连接时会立刻跑一次轮询，等它结束后再断言，避免读到半途状态
    await new Promise(resolve => setTimeout(resolve, 300));
    // 按内容去重：同一段文本重复出现只留一条。之前按"出现次数"生成 ID，
    // 客户重发同一句话时会和库里的旧行撞 ID 被静默丢弃，宁可合并也不能漏
    const count = ctx.db.prepare("SELECT COUNT(*) AS c FROM messages").get().c;
    assert.equal(Number(count), 1);
    await ctx.service.pollOnce();
    const after = ctx.db.prepare("SELECT COUNT(*) AS c FROM messages").get().c;
    assert.equal(Number(after), 1);
  } finally {
    ctx.cleanup();
  }
});

test("轮询发现未读会话时预热发送页，回复时不用等整页加载", async () => {
  const ctx = createContext({
    seed: {
      conversations: [
        { id: "t_9", title: "阿明", unread: true, activity: "你好" },
        { id: "t_8", title: "阿花", unread: false, activity: "在吗" }
      ]
    }
  });
  try {
    writeState(ctx);
    await ctx.service.connect();
    await new Promise(resolve => setTimeout(resolve, 300));
    await ctx.service.pollOnce();
    assert.deepEqual(ctx.fake.warmed.slice(0, 1), ["t_9"]);
  } finally {
    ctx.cleanup();
  }
});

test("回复通过 Facebook 发出并落库", async () => {
  const ctx = createContext({ seed: { conversations: [{ id: "t_4", title: "老王" }] } });
  try {
    writeState(ctx);
    await ctx.service.connect();
    const conversation = {
      id: 99,
      channel: "facebook",
      account_id: 1,
      telegram_chat_id: "facebook:1:t_4"
    };
    ctx.db.prepare(
      `INSERT INTO conversations (id, telegram_chat_id, channel, account_id, chat_type, title, status, created_at, updated_at)
       VALUES (99, 'facebook:1:t_4', 'facebook', 1, 'private', '老王', 'open', ?, ?)`
    ).run(new Date().toISOString(), new Date().toISOString());

    const result = await ctx.service.sendReply(conversation, "收到", { id: ctx.admin.id, display_name: "管理员" });
    assert.equal(ctx.fake.sent.length, 1);
    assert.equal(ctx.fake.sent[0].remoteId, "t_4");
    assert.equal(result.message.body, "收到");
    assert.equal(result.message.direction, "out");
  } finally {
    ctx.cleanup();
  }
});

test("上传登录状态后可以连接，退出登录会清掉状态文件", async () => {
  const ctx = createContext();
  try {
    await ctx.service.importSession({
      cookies: [{ name: "c_user", value: "x", domain: ".facebook.com", path: "/" }]
    });
    assert.equal(Boolean(readSessionState(ctx.sessionPath)), true);
    assert.equal(await waitForRunning(ctx.service), true);

    await ctx.service.logout();
    assert.equal(readSessionState(ctx.sessionPath), null);
    assert.equal(ctx.service.running, false);
  } finally {
    ctx.cleanup();
  }
});

test("accounts 服务允许管理员上传 Facebook 登录状态", async () => {
  const ctx = createContext();
  const db = ctx.db;
  const accounts = createAccountsService({
    db,
    config: ctx.config,
    logger: createLogger("error"),
    facebookFactory: () => ctx.service
  });
  try {
    db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at) VALUES (?, ?, ?, 'agent', 1, ?, ?)"
    ).run("kf2", "客服二", "x", new Date().toISOString(), new Date().toISOString());
    const agent = db.prepare("SELECT * FROM users WHERE username = 'kf2'").get();

    await assert.rejects(
      () => accounts.importSession(agent, 1, { cookies: [{ name: "a", value: "b" }] }),
      /这个号不在你的分组/
    );
    const now = new Date().toISOString();
    const groupId = Number(db.prepare(
      "INSERT INTO groups (name, active, created_at, updated_at) VALUES (?, 1, ?, ?)"
    ).run("测试组", now, now).lastInsertRowid);
    db.prepare(
      "INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at) VALUES (?, ?, ?, 'admin', 1, ?, ?, ?)"
    ).run("kf-leader", "组长", "x", groupId, now, now);
    const leader = { ...db.prepare("SELECT * FROM users WHERE username = 'kf-leader'").get(), groupId };
    db.prepare("UPDATE channel_accounts SET group_id = ? WHERE id = 1").run(groupId);

    const account = await accounts.importSession(leader, 1, {
      cookies: [{ name: "c_user", value: "x", domain: ".facebook.com", path: "/" }]
    });
    assert.equal(account.channel, "facebook");
    assert.equal(await waitForRunning(ctx.service), true);
  } finally {
    ctx.cleanup();
  }
});

test("FACEBOOK_ENABLED 关闭时渠道不可用", () => {
  const ctx = createContext({ enabled: false });
  try {
    const accounts = createAccountsService({
      db: ctx.db,
      config: ctx.config,
      logger: createLogger("error"),
      facebookFactory: () => ctx.service
    });
    assert.equal(accounts.channelAvailable("facebook"), false);
    assert.match(accounts.channelHint("facebook"), /FACEBOOK_ENABLED/);
  } finally {
    ctx.cleanup();
  }
});

test("掉线时消息进待发队列，恢复后能补发", async () => {
  const ctx = createContext();
  try {
    writeState(ctx);
    const { conversationId } = await ctx.service.ingestMessage(
      { id: "t_9", title: "小红" },
      { id: "m-9", direction: "in", body: "在吗", createdAt: new Date().toISOString() }
    );
    const conversation = getConversationById(ctx.db, conversationId);
    const user = { id: ctx.admin.id, displayName: "客服小王" };

    const queued = await ctx.service.queueOutbound(conversation, "马上到", user, {}, "Facebook 账号未连接");
    assert.equal(queued.queued, true);
    assert.equal(queued.message.deliveryStatus, "failed");
    assert.equal(queued.message.body, "马上到");

    const row = ctx.db.prepare("SELECT * FROM messages WHERE id = ?").get(queued.message.id);
    assert.equal(row.delivery_status, "failed");
    assert.equal(JSON.parse(row.meta_json).queued, true);
    assert.ok(ctx.events.some(event => event.type === "message.created" && event.message.id === queued.message.id));

    // 还没连上时点重发，要说清楚原因
    await assert.rejects(() => ctx.service.retryOutbound(queued.message.id), /未连接/);

    await ctx.service.connect();
    const retried = await ctx.service.retryOutbound(queued.message.id);
    assert.equal(retried.message.deliveryStatus, "sent");
    assert.equal(ctx.fake.sent.length, 1);
    assert.equal(ctx.fake.sent[0].text, "马上到");
    const updated = ctx.db.prepare("SELECT * FROM messages WHERE id = ?").get(queued.message.id);
    assert.equal(updated.delivery_status, "sent");
    assert.equal(JSON.parse(updated.meta_json).queued, false);
    assert.ok(ctx.events.some(event => event.type === "message.updated" && event.message.id === queued.message.id));
  } finally {
    await ctx.service.stop();
    ctx.cleanup();
  }
});
