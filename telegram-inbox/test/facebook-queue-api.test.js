const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createLogger } = require("../src/util");
const { createBroadcaster } = require("../src/realtime");
const { createAccountsService } = require("../src/accounts");
const { createApp } = require("../src/app");
const { createFacebookService, statePath } = require("../src/facebook");

function createFakeBrowser() {
  const sent = [];
  return {
    sent,
    browser: {
      async open() {},
      async isLoggedIn() { return true; },
      async loggedInAs() { return { name: "Facebook 小号" }; },
      async listConversations() { return []; },
      async fetchMessages() { return []; },
      async sendMessage(remoteId, text) {
        sent.push({ remoteId, text });
        return { id: `OUT-${sent.length}`, createdAt: new Date().toISOString() };
      },
      async close() {}
    }
  };
}

async function apiRequest(base, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  if (options.cookie) headers.cookie = options.cookie;
  const response = await fetch(base + pathname, { method: options.method || "GET", headers, body });
  const text = await response.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { data = {}; }
  return { response, data };
}

test("Facebook 掉线时发送走待发队列，恢复后能补发", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fb-queue-api-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: dir,
    dbPath: path.join(dir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    adminDisplayName: "管理员",
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    maxMessageLength: 4096,
    facebookEnabled: true,
    facebookPollIntervalMs: 600000,
    logLevel: "error"
  };
  const logger = createLogger("error");
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const admin = db.prepare("SELECT * FROM users WHERE username = 'admin'").get();

  const sessionPath = path.join(dir, "accounts", "facebook", "1");
  fs.mkdirSync(sessionPath, { recursive: true });
  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO channel_accounts (id, channel, owner_id, label, session_path, created_at, updated_at)
     VALUES (1, 'facebook', ?, 'Facebook 一号', ?, ?, ?)`
  ).run(admin.id, sessionPath, now, now);
  fs.writeFileSync(
    statePath(sessionPath),
    JSON.stringify({ cookies: [{ name: "c_user", value: "x", domain: ".facebook.com", path: "/" }], origins: [] })
  );

  const fake = createFakeBrowser();
  const broadcaster = createBroadcaster(logger);
  const accounts = createAccountsService({
    db,
    config,
    logger,
    broadcaster,
    facebookFactory: common => createFacebookService({ ...common, browserFactory: () => fake.browser })
  });
  const app = createApp({
    db,
    config,
    telegram: { configured: false, start() {}, stop() {} },
    accounts,
    broadcaster,
    logger
  });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    await accounts.stopAll();
    broadcaster.close();
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const login = await apiRequest(base, "/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: "admin-pass-123" }
  });
  assert.equal(login.response.status, 200);
  const cookie = login.response.headers.getSetCookie()[0].split(";")[0];

  const conversationNow = new Date().toISOString();
  const insert = db.prepare(
    `INSERT INTO conversations (telegram_chat_id, chat_type, title, status, channel, account_id, created_at, updated_at, assignee_id)
     VALUES (?, 'private', ?, 'open', 'facebook', 1, ?, ?, (SELECT id FROM users WHERE username = 'admin'))`
  ).run("facebook:1:t_1", "小红", conversationNow, conversationNow);
  const conversationId = Number(insert.lastInsertRowid);

  // 账号没连上：发送应该落到待发队列，返回 202 而不是报错
  const sent = await apiRequest(base, `/api/conversations/${conversationId}/messages`, {
    method: "POST",
    cookie,
    body: { text: "马上到" }
  });
  assert.equal(sent.response.status, 202, JSON.stringify(sent.data));
  assert.equal(sent.data.queued, true);
  assert.equal(sent.data.message.deliveryStatus, "failed");
  assert.match(sent.data.error, /未连接/);

  const queuedRow = db.prepare("SELECT * FROM messages WHERE id = ?").get(sent.data.message.id);
  assert.equal(queuedRow.delivery_status, "failed");
  assert.equal(queuedRow.body, "马上到");

  // 手动重发在没连上时要说清原因
  const failedRetry = await apiRequest(base, `/api/messages/${sent.data.message.id}/retry`, {
    method: "POST",
    cookie
  });
  assert.equal(failedRetry.response.status, 503);
  assert.match(failedRetry.data.error, /未连接/);

  // 账号恢复后，重发成功
  await accounts.reconnect({ id: admin.id, role: "admin", groupId: admin.group_id }, 1);
  const retried = await apiRequest(base, `/api/messages/${sent.data.message.id}/retry`, {
    method: "POST",
    cookie
  });
  assert.equal(retried.response.status, 200, JSON.stringify(retried.data));
  assert.equal(retried.data.message.deliveryStatus, "sent");
  assert.equal(fake.sent.length, 1);
  assert.equal(fake.sent[0].text, "马上到");
  const doneRow = db.prepare("SELECT * FROM messages WHERE id = ?").get(sent.data.message.id);
  assert.equal(doneRow.delivery_status, "sent");
});
