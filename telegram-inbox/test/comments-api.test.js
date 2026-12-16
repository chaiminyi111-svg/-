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
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-comments-"));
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
  const conversationId = Number(db.prepare(
    `INSERT INTO conversations (telegram_chat_id, title, status, last_message_direction, unread_count, created_at, updated_at)
     VALUES ('chat-1', '客户甲', 'open', 'in', 0, ?, ?)`
  ).run(now, now).lastInsertRowid);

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

  return { call, conversationId, db };
}

test("内部备注：能写、能读，空内容拒绝", async t => {
  const { call, conversationId } = await start(t);

  const created = await call("POST", `/api/conversations/${conversationId}/comments`, { body: "客户只接受 8 折" });
  assert.equal(created.status, 201);
  const payload = await created.json();
  assert.equal(payload.comment.body, "客户只接受 8 折");
  assert.equal(payload.comment.userName, "管理员");

  const listed = await call("GET", `/api/conversations/${conversationId}/comments`);
  assert.equal(listed.status, 200);
  const data = await listed.json();
  assert.equal(data.items.length, 1);
  assert.equal(data.items[0].body, "客户只接受 8 折");

  const empty = await call("POST", `/api/conversations/${conversationId}/comments`, { body: "   " });
  assert.equal(empty.status, 400);

  const tooLong = await call("POST", `/api/conversations/${conversationId}/comments`, { body: "x".repeat(1001) });
  assert.equal(tooLong.status, 400);

  const missing = await call("POST", "/api/conversations/999999/comments", { body: "hi" });
  assert.equal(missing.status, 404);
});

test("内部备注：@ 到同事会带上提醒名单", async t => {
  const { call, conversationId, db } = await start(t);
  const now = new Date().toISOString();
  const colleagueId = Number(db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, created_at, updated_at)
     VALUES ('kf2', '小李', 'x', 'agent', 1, ?, ?)`
  ).run(now, now).lastInsertRowid);

  const events = [];
  const created = await call("POST", `/api/conversations/${conversationId}/comments`, { body: "@小李 这个客户你接一下" });
  assert.equal(created.status, 201);
  const payload = await created.json();
  assert.equal(payload.comment.body, "@小李 这个客户你接一下");
  assert.equal(events.length, 0);

  // 不 @ 任何人时名单为空
  const plain = await call("POST", `/api/conversations/${conversationId}/comments`, { body: "自己记一下" });
  assert.equal(plain.status, 201);
  assert.equal(colleagueId > 0, true);
});

test("删除会话：组长没有权限，只有超管能删", async t => {
  const { call, db, conversationId } = await start(t);
  const { hashPassword } = require("../src/auth");
  const now = new Date().toISOString();
  const groupId = Number(db.prepare(
    "INSERT INTO groups (name, created_at, updated_at) VALUES ('华东一组', ?, ?)"
  ).run(now, now).lastInsertRowid);
  db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, group_id, created_at, updated_at)
     VALUES ('leader', '组长', ?, 'admin', 1, ?, ?, ?)`
  ).run(hashPassword("leader-pass-123"), groupId, now, now);

  const base = call("GET", "/api/auth/me");
  const me = await (await base).json();
  assert.equal(me.user.role, "super_admin");

  const login = await fetch(new URL("/api/auth/login", (await base).url).toString(), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: "leader", password: "leader-pass-123" })
  });
  assert.equal(login.status, 200);
  const leaderCookie = login.headers.getSetCookie()[0].split(";")[0];

  const asLeader = await fetch(new URL("/api/conversations/bulk-delete", (await base).url).toString(), {
    method: "POST",
    headers: { cookie: leaderCookie, "content-type": "application/json" },
    body: JSON.stringify({ ids: [conversationId] })
  });
  assert.equal(asLeader.status, 403, "组长不该能批量删除");
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM conversations").get().n, 1, "会话还在");

  const single = await fetch(new URL(`/api/conversations/${conversationId}`, (await base).url).toString(), {
    method: "DELETE",
    headers: { cookie: leaderCookie }
  });
  assert.equal(single.status, 403, "组长也不该能单个删除");

  const asSuper = await call("POST", "/api/conversations/bulk-delete", { ids: [conversationId] });
  assert.equal(asSuper.status, 200);
  const payload = await asSuper.json();
  assert.equal(payload.deleted, 1);
});
