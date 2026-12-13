const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createBroadcaster } = require("../src/realtime");
const { createApp } = require("../src/app");
const { applyPendingOutbound, getConversationById } = require("../src/store");
const { createLogger } = require("../src/util");

function startServer(app) {
  return new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
}

function request(base, pathname, options = {}) {
  const headers = { ...(options.headers || {}) };
  let body;
  if (options.body !== undefined) {
    headers["content-type"] = "application/json";
    body = JSON.stringify(options.body);
  }
  if (options.cookie) headers.cookie = options.cookie;
  return fetch(base + pathname, { method: options.method || "GET", headers, body })
    .then(async response => {
      const text = await response.text();
      let data = {};
      try {
        data = text ? JSON.parse(text) : {};
      } catch {
        data = { raw: text };
      }
      return { response, data };
    });
}

// 假的 Telegram 服务：回执耗时可控，行为与真实渠道一致（占位行落地后补远程 id）
function createSlowTelegram({ db, broadcaster, ackDelayMs, failWith = null }) {
  const calls = [];
  return {
    configured: true,
    calls,
    async sendReply(conversation, text, user, options = {}) {
      calls.push({ text, pendingMessageId: options.pendingMessageId, at: Date.now() });
      await new Promise(resolve => setTimeout(resolve, ackDelayMs));
      if (failWith) throw Object.assign(new Error(failWith), { code: "SEND_FAILED" });
      const remoteId = `remote-${calls.length}`;
      const now = new Date().toISOString();
      const messageId = options.pendingMessageId
        ? (applyPendingOutbound(db, options.pendingMessageId, {
          telegramMessageId: remoteId,
          body: text,
          meta: { via: "bot" },
          now
        }), Number(options.pendingMessageId))
        : Number(db.prepare(
          `INSERT INTO messages (conversation_id, telegram_message_id, direction, sender_id, sender_name,
             body, message_type, meta_json, delivery_status, delivery_updated_at, created_at)
           VALUES (?, ?, 'out', ?, ?, ?, 'text', '{}', 'sent', ?, ?)`
        ).run(conversation.id, remoteId, user.id, user.displayName, text, now, now).lastInsertRowid);
      db.prepare(
        `UPDATE conversations SET last_message_at = ?, last_message_preview = ?,
           last_message_direction = 'out', first_response_at = COALESCE(first_response_at, ?), updated_at = ?
         WHERE id = ?`
      ).run(now, text, now, now, conversation.id);
      const message = {
        id: messageId,
        conversationId: conversation.id,
        body: text,
        deliveryStatus: "sent",
        telegramMessageId: remoteId
      };
      broadcaster.broadcast({ type: "message.created", conversationId: conversation.id, message });
      return { message, conversation: { id: conversation.id } };
    }
  };
}

async function setup(t, { ackDelayMs = 900, failWith = null } = {}) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "send-latency-"));
  const config = {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    adminUsername: "admin",
    adminPassword: "admin-pass",
    adminDisplayName: "管理员",
    telegramToken: "",
    telegramApiBase: "http://127.0.0.1:1",
    telegramPollTimeout: 5,
    telegramDeleteWebhook: false,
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

  const events = [];
  const broadcaster = createBroadcaster(logger);
  const broadcast = broadcaster.broadcast.bind(broadcaster);
  broadcaster.broadcast = (event, targetUserId = null) => {
    events.push(event);
    broadcast(event, targetUserId);
  };

  const telegram = createSlowTelegram({ db, broadcaster, ackDelayMs, failWith });
  const app = createApp({ db, config, telegram, broadcaster, logger });
  const server = await startServer(app);
  const base = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise(resolve => server.close(resolve));
    broadcaster.close();
    db.close();
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  const login = await request(base, "/api/auth/login", {
    method: "POST",
    body: { username: "admin", password: "admin-pass" }
  });
  assert.equal(login.response.status, 200, JSON.stringify(login.data));
  const cookie = login.response.headers.getSetCookie()[0].split(";")[0];
  const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id;

  const now = new Date().toISOString();
  const conversationId = Number(db.prepare(
    `INSERT INTO conversations
       (telegram_chat_id, channel, title, assignee_id, status, last_message_at, created_at, updated_at)
     VALUES ('555', 'telegram', 'Alice', ?, 'open', ?, ?, ?)`
  ).run(adminId, now, now, now).lastInsertRowid);

  return { base, cookie, db, conversationId, adminId, events, telegram };
}

function outboundRows(db, conversationId) {
  return db.prepare(
    `SELECT * FROM messages WHERE conversation_id = ? AND direction = 'out' ORDER BY id`
  ).all(conversationId);
}

test("慢回执：先返回 202 占位行，回执回来后同一行补上远程 id", async t => {
  const { base, cookie, db, conversationId, events } = await setup(t, { ackDelayMs: 900 });

  const startedAt = Date.now();
  const { response, data } = await request(base, `/api/conversations/${conversationId}/messages`, {
    method: "POST",
    cookie,
    body: { text: "你好，稍等我看一下" }
  });
  const elapsed = Date.now() - startedAt;

  assert.equal(response.status, 202, JSON.stringify(data));
  assert.equal(data.pending, true);
  assert.equal(data.message.body, "你好，稍等我看一下");
  assert.ok(elapsed < 700, `接口应该先返回，实际 ${elapsed}ms`);

  const pendingRows = outboundRows(db, conversationId);
  assert.equal(pendingRows.length, 1, "占位阶段只应有一行");
  assert.equal(pendingRows[0].delivery_status, "sent");
  assert.equal(pendingRows[0].telegram_message_id, null);

  // 等回执
  await new Promise(resolve => setTimeout(resolve, 1200));
  const rows = outboundRows(db, conversationId);
  assert.equal(rows.length, 1, "回执回来不能重复插入一行");
  assert.equal(rows[0].id, pendingRows[0].id);
  assert.match(String(rows[0].telegram_message_id), /^remote-/);
  assert.ok(events.some(event => event.type === "message.created" && event.message?.id === rows[0].id));
});

test("快回执：仍然同步返回 201 和真实消息", async t => {
  const { base, cookie, db, conversationId } = await setup(t, { ackDelayMs: 20 });

  const { response, data } = await request(base, `/api/conversations/${conversationId}/messages`, {
    method: "POST",
    cookie,
    body: { text: "马上给您处理" }
  });

  assert.equal(response.status, 201, JSON.stringify(data));
  assert.equal(data.pending, undefined);
  assert.match(String(data.message.telegramMessageId), /^remote-/);
  const rows = outboundRows(db, conversationId);
  assert.equal(rows.length, 1, "同步路径也不能多插一行");
  assert.equal(rows[0].delivery_status, "sent");
});

test("慢失败：占位行改判为发送失败并推给前端", async t => {
  const { base, cookie, db, conversationId, events } = await setup(t, {
    ackDelayMs: 700,
    failWith: "Telegram 接口超时"
  });

  const { response, data } = await request(base, `/api/conversations/${conversationId}/messages`, {
    method: "POST",
    cookie,
    body: { text: "这条会失败" }
  });
  assert.equal(response.status, 202);
  assert.equal(data.pending, true);

  await new Promise(resolve => setTimeout(resolve, 1100));
  const rows = outboundRows(db, conversationId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].delivery_status, "failed");
  assert.match(String(rows[0].meta_json), /Telegram 接口超时/);
  assert.ok(events.some(event =>
    event.type === "message.updated" && event.message?.deliveryStatus === "failed"
  ));
});

test("连发多条：按顺序发给渠道，不会并发打乱", async t => {
  const { base, cookie, telegram, conversationId } = await setup(t, { ackDelayMs: 120 });

  const first = request(base, `/api/conversations/${conversationId}/messages`, {
    method: "POST",
    cookie,
    body: { text: "第一条" }
  });
  const second = request(base, `/api/conversations/${conversationId}/messages`, {
    method: "POST",
    cookie,
    body: { text: "第二条" }
  });
  const results = await Promise.all([first, second]);
  assert.deepEqual(results.map(item => item.response.status).sort(), [201, 201]);

  await new Promise(resolve => setTimeout(resolve, 400));
  assert.deepEqual(telegram.calls.map(call => call.text), ["第一条", "第二条"]);
});

test("占位行在会话里立刻可见，但不改会话摘要", async t => {
  const { base, cookie, db, conversationId } = await setup(t, { ackDelayMs: 800 });

  const before = getConversationById(db, conversationId);
  await request(base, `/api/conversations/${conversationId}/messages`, {
    method: "POST",
    cookie,
    body: { text: "还没回执的内容" }
  });
  const during = getConversationById(db, conversationId);
  assert.equal(during.last_message_preview, before.last_message_preview);

  await new Promise(resolve => setTimeout(resolve, 1100));
  const after = getConversationById(db, conversationId);
  assert.match(after.last_message_preview, /还没回执的内容/);
});
