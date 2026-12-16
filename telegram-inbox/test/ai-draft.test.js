const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createBroadcaster } = require("../src/realtime");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { hashPassword } = require("../src/auth");

async function start(t, ai) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-ai-draft-"));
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
  const app = createApp({ db, config, broadcaster, logger, ai });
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
  const conversationId = Number(db.prepare(
    `INSERT INTO conversations (telegram_chat_id, title, status, last_message_direction, unread_count, created_at, updated_at)
     VALUES ('chat-ai', '客户乙', 'open', 'in', 0, ?, ?)`
  ).run(now, now).lastInsertRowid);
  db.prepare(
    "INSERT INTO messages (conversation_id, direction, sender_name, body, created_at) VALUES (?, 'in', '客户', ?, ?)"
  ).run(conversationId, "这个多少钱？", now);

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    broadcaster.close();
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const call = (method, url, body, cookieValue = cookie) => fetch(base + url, {
    method,
    headers: { cookie: cookieValue, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  return { call, base, db, conversationId, login };
}

test("AI 草稿：点一下就返回一条可编辑的草稿", async t => {
  const seen = [];
  const fakeAi = {
    configured: () => true,
    draftFor: async (conversationId, options) => {
      seen.push({ conversationId, userId: options?.user?.id });
      return { id: 7, conversationId, body: "您好，这款 100 美金，现货可以今天发。", status: "pending" };
    }
  };
  const { call, conversationId } = await start(t, fakeAi);

  const res = await call("POST", `/api/conversations/${conversationId}/ai-draft`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.suggestion.body, "您好，这款 100 美金，现货可以今天发。");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].conversationId, conversationId);
});

test("AI 草稿：统计员不能用，没接 AI 时明确报错", async t => {
  const fakeAi = { configured: () => true, draftFor: async () => ({ id: 1, body: "x" }) };
  const { call, base, db, conversationId } = await start(t, fakeAi);

  const now = new Date().toISOString();
  db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at)
     VALUES ('stat', '统计员', ?, 'viewer', 1, ?, ?)`
  ).run(hashPassword("stat-pass-123"), now, now);
  const viewerLogin = await fetch(base + "/api/auth/login", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "stat", password: "stat-pass-123" })
  });
  const viewerCookie = viewerLogin.headers.getSetCookie()[0].split(";")[0];
  const denied = await call("POST", `/api/conversations/${conversationId}/ai-draft`, undefined, viewerCookie);
  assert.equal(denied.status, 403);
});

test("AI 草稿：没接 AI 服务时返回 503", async t => {
  const { call, conversationId } = await start(t, undefined);
  const res = await call("POST", `/api/conversations/${conversationId}/ai-draft`);
  assert.equal(res.status, 503);
});
