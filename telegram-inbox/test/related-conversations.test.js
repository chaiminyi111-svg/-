const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createBroadcaster } = require("../src/realtime");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");

async function start(t) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-related-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    adminDisplayName: "管理员",
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    maxMessageLength: 4096,
    logLevel: "error"
  };
  const logger = createLogger("error");
  const db = openDatabase(config.dbPath);
  bootstrapAdmin(db, config);
  const broadcaster = createBroadcaster(logger);
  const app = createApp({ db, config, broadcaster, logger });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const login = await fetch(base + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "admin-pass-123" })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.getSetCookie()[0].split(";")[0];

  const now = new Date().toISOString();
  const ownerId = db.prepare("SELECT id FROM users ORDER BY id LIMIT 1").get().id;
  const addAccount = label => Number(db.prepare(
    `INSERT INTO channel_accounts (channel, owner_id, label, session_path, created_at, updated_at)
     VALUES ('telegram_user', ?, ?, ?, ?, ?)`
  ).run(ownerId, label, `session-${label}`, now, now).lastInsertRowid);
  const addConversation = (chatId, { channel = "telegram", accountId = null, title, username = null } = {}) => Number(db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, account_id, title, username, status, last_message_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)`
  ).run(chatId, channel, accountId, title, username, now, now, now).lastInsertRowid);

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    broadcaster.close();
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const call = (method, url, body) => fetch(base + url, {
    method,
    headers: { cookie, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  return { call, db, addAccount, addConversation, base };
}

test("同一客户：同号段的其它会话自动列出来，跨渠道可以手动关联", async t => {
  const { call, addAccount, addConversation } = await start(t);

  const accountA = addAccount("客服号 A");
  const accountB = addAccount("客服号 B");
  const main = addConversation("tg-100", { accountId: accountA, title: "Buyer One", username: "buyer01" });
  const sibling = addConversation("tg-200", { accountId: accountB, title: "Buyer One", username: "buyer01" });
  const otherPerson = addConversation("tg-300", { accountId: accountA, title: "别人", username: "someone" });
  const whatsapp = addConversation("wa-900", { channel: "whatsapp", title: "Buyer One" });

  const related = await call("GET", `/api/conversations/${main}/related`);
  assert.equal(related.status, 200);
  const data = await related.json();
  const autoIds = data.auto.map(item => item.id);
  assert.ok(autoIds.includes(sibling), "同一个人在另一个号上的会话要自动列出");
  assert.ok(!autoIds.includes(otherPerson), "不是同一个人的会话不列");
  assert.ok(!autoIds.includes(whatsapp), "跨渠道靠手动关联，不自动猜");
  assert.equal(data.auto.find(item => item.id === sibling).accountLabel, "客服号 B");

  const linked = await call("POST", `/api/conversations/${main}/links`, { targetId: whatsapp });
  assert.equal(linked.status, 201);

  const afterLink = await (await call("GET", `/api/conversations/${main}/related`)).json();
  assert.deepEqual(afterLink.linked.map(item => item.id), [whatsapp]);
  assert.equal(afterLink.linked[0].channel, "whatsapp");

  // 反向也看得到，双向关联
  const reverse = await (await call("GET", `/api/conversations/${whatsapp}/related`)).json();
  assert.deepEqual(reverse.linked.map(item => item.id), [main]);

  const removed = await call("DELETE", `/api/conversations/${main}/links/${whatsapp}`);
  assert.equal(removed.status, 200);
  const afterRemove = await (await call("GET", `/api/conversations/${main}/related`)).json();
  assert.deepEqual(afterRemove.linked, []);
});

test("同一客户：不能关联自己，关联不存在的会话报 404", async t => {
  const { call, addConversation } = await start(t);
  const main = addConversation("tg-1", { title: "甲", username: "jia" });

  const self = await call("POST", `/api/conversations/${main}/links`, { targetId: main });
  assert.equal(self.status, 400);

  const missing = await call("POST", `/api/conversations/${main}/links`, { targetId: 999999 });
  assert.equal(missing.status, 404);
});
