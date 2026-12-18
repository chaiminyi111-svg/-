const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createBroadcaster } = require("../src/realtime");
const { createTypingTracker } = require("../src/typing");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");

const alice = { id: 1, username: "alice", displayName: "华东", role: "admin" };
const bob = { id: 2, username: "bob", displayName: "华东二号", role: "admin" };

test("正在回复：谁在打字、过期、手动撤、人掉线都算得对", () => {
  const typing = createTypingTracker({ ttlMs: 1000 });
  const start = 1_000_000;

  typing.mark(7, alice, start);
  assert.deepEqual(typing.active(7, start + 10).map(entry => entry.displayName), ["华东"]);

  typing.mark(7, bob, start);
  assert.equal(typing.active(7, start + 10).length, 2, "两个人同时在写都要看到");

  assert.deepEqual(typing.sweep(start + 500), [], "还没到点不算过期");
  const expired = typing.sweep(start + 2000);
  assert.equal(expired.length, 2);
  assert.equal(expired[0].conversationId, 7);
  assert.deepEqual(typing.active(7, start + 2000), [], "过期后不该再显示");

  typing.mark(7, alice, start);
  typing.mark(9, alice, start);
  assert.deepEqual(typing.clearUser(alice.id, start + 10).sort(), [7, 9], "人关掉页面，他所有会话都要撤");
  assert.deepEqual(typing.active(7, start + 10), []);

  typing.mark(7, bob, start);
  assert.equal(typing.clear(7, bob.id), true);
  assert.equal(typing.clear(7, bob.id), false, "重复撤不算错");
});

test("/api/conversations/:id/typing 广播带名字，清空立刻撤", async t => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-typing-"));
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
  const now = new Date().toISOString();
  const conversationId = Number(db.prepare(
    "INSERT INTO conversations (telegram_chat_id, channel, chat_type, title, status, created_at, updated_at, last_message_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
  ).run("555", "telegram", "private", "想约的客户", "open", now, now, now).lastInsertRowid);

  const broadcaster = createBroadcaster(logger);
  const app = createApp({ db, config, broadcaster, logger });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const controller = new AbortController();
  t.after(async () => {
    controller.abort();
    await new Promise(resolve => server.close(resolve));
    broadcaster.close();
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const login = async (username, password) => {
    const response = await fetch(base + "/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ username, password })
    });
    return response.headers.getSetCookie()[0].split(";")[0];
  };
  const cookie = await login("admin", "admin-pass-123");

  const stream = await fetch(base + "/api/events", { headers: { cookie }, signal: controller.signal });
  const reader = stream.body.getReader();
  await reader.read();

  const mark = await fetch(`${base}/api/conversations/${conversationId}/typing`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ typing: true })
  });
  assert.equal(mark.status, 200);
  const markBody = await mark.json();
  assert.equal(markBody.typing, true);
  assert.ok(markBody.until > Date.now(), "要给一个过期时间，前端靠它兜底");

  let buffer = "";
  const readUntil = async needle => {
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (buffer.includes(needle)) return true;
      const { value, done } = await reader.read();
      if (done) break;
      buffer += new TextDecoder().decode(value);
    }
    return buffer.includes(needle);
  };
  assert.ok(await readUntil('"type":"conversation.typing"'), "打字要广播出去");
  assert.ok(buffer.includes('"displayName":"管理员"'), "广播里要带名字，别人好认出是谁");
  assert.ok(buffer.includes('"typing":true'));

  const active = await (await fetch(`${base}/api/conversations/${conversationId}/typing`, { headers: { cookie } })).json();
  assert.equal(active.users.length, 1);
  assert.equal(active.users[0].displayName, "管理员");

  const stop = await fetch(`${base}/api/conversations/${conversationId}/typing`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ typing: false })
  });
  assert.equal(stop.status, 200);
  assert.ok(await readUntil('"typing":false'), "清空输入框要立刻撤掉");

  const after = await (await fetch(`${base}/api/conversations/${conversationId}/typing`, { headers: { cookie } })).json();
  assert.deepEqual(after.users, []);

  const missing = await fetch(`${base}/api/conversations/999999/typing`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify({ typing: true })
  });
  assert.equal(missing.status, 404);

  const anonymous = await fetch(`${base}/api/conversations/${conversationId}/typing`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ typing: true })
  });
  assert.equal(anonymous.status, 401, "没登录不能报正在回复");
});
