const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin, backfillLastInboundAt } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { markInboundActivity } = require("../src/store");

function config(tempDir) {
  return {
    root: path.resolve(__dirname, ".."),
    dataDir: tempDir,
    dbPath: path.join(tempDir, "test.db"),
    port: 0,
    host: "127.0.0.1",
    nodeEnv: "test",
    adminUsername: "root",
    adminPassword: "root-pass-123",
    adminDisplayName: "超级管理员",
    sessionDays: 7,
    trustProxy: false,
    cookieSecure: false,
    publicOrigin: "",
    logLevel: "error",
    autoAssign: false,
    agentMaxActive: 5
  };
}

async function start() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-order-"));
  const cfg = config(tempDir);
  const db = openDatabase(cfg.dbPath);
  bootstrapAdmin(db, cfg);
  const app = createApp({ db, config: cfg, logger: createLogger("error") });
  const server = await new Promise(resolve => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    db,
    cfg,
    base,
    async close() {
      await new Promise(resolve => server.close(resolve));
      db.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  };
}

async function request(base, pathname, options = {}) {
  const headers = { "content-type": "application/json", ...(options.headers || {}) };
  if (options.cookie) headers.cookie = options.cookie;
  const response = await fetch(base + pathname, {
    method: options.method || "GET",
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body)
  });
  let data = null;
  try {
    data = await response.json();
  } catch {}
  return { response, data, cookie: response.headers.getSetCookie()[0]?.split(";")[0] || "" };
}

async function login(base, username, password) {
  const result = await request(base, "/api/auth/login", { method: "POST", body: { username, password } });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  return result.cookie;
}

function insertConversation(ctx, chatId, title) {
  const now = new Date().toISOString();
  return Number(ctx.db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
     VALUES (?, 'telegram', ?, 'open', ?, ?)`
  ).run(chatId, title, now, now).lastInsertRowid);
}

function insertMessage(ctx, conversationId, direction, body, createdAt) {
  ctx.db.prepare(
    `INSERT INTO messages (conversation_id, telegram_message_id, direction, sender_name, body, message_type, created_at)
     VALUES (?, ?, ?, ?, ?, 'text', ?)`
  ).run(conversationId, `m-${Math.random().toString(36).slice(2)}`, direction, direction === "in" ? "客户" : "我", body, createdAt);
}

function listIds(ctx, cookie) {
  return request(ctx.base, "/api/conversations", { cookie }).then(res => {
    assert.equal(res.response.status, 200, JSON.stringify(res.data));
    return res.data.items.map(item => item.id);
  });
}

test("列表按客户最后一条消息排序，客服回复不会把会话顶上去", async t => {
  const ctx = await start();
  t.after(() => ctx.close());
  const cookie = await login(ctx.base, "root", "root-pass-123");

  const older = insertConversation(ctx, "tg:order-1", "老会话");
  const newer = insertConversation(ctx, "tg:order-2", "新会话");

  insertMessage(ctx, older, "in", "你好，我想问价格", "2026-12-19T10:00:00.000Z");
  markInboundActivity(ctx.db, older, "2026-12-19T10:00:00.000Z");
  insertMessage(ctx, newer, "in", "在吗", "2026-12-19T12:00:00.000Z");
  markInboundActivity(ctx.db, newer, "2026-12-19T12:00:00.000Z");

  assert.deepEqual(await listIds(ctx, cookie), [newer, older], "客户消息新的在上面");

  // 客服回老会话：出站只动 last_message_at，位置不动
  insertMessage(ctx, older, "out", "在的，价格 100", "2026-12-19T12:30:00.000Z");
  ctx.db.prepare("UPDATE conversations SET last_message_at = ?, last_message_preview = ? WHERE id = ?")
    .run("2026-12-19T12:30:00.000Z", "在的，价格 100", older);
  const afterReply = ctx.db.prepare("SELECT last_message_at, last_inbound_at FROM conversations WHERE id = ?").get(older);
  assert.ok(afterReply.last_message_at > "2026-12-19T10:00:00.000Z", "最后消息时间变了");
  assert.equal(afterReply.last_inbound_at, "2026-12-19T10:00:00.000Z", "客户消息时间没变");
  assert.deepEqual(await listIds(ctx, cookie), [newer, older], "回复完不跳到最上面");

  // 客户再来一条，这才跳上去
  insertMessage(ctx, older, "in", "好的，那我要一个", "2026-12-19T13:00:00.000Z");
  markInboundActivity(ctx.db, older, "2026-12-19T13:00:00.000Z");
  assert.deepEqual(await listIds(ctx, cookie), [older, newer], "客户新消息把会话顶到最上面");
});

test("老库补 last_inbound_at：取最后一条客户消息时间", async t => {
  const ctx = await start();
  t.after(() => ctx.close());

  const id = insertConversation(ctx, "tg:backfill", "老会话");
  insertMessage(ctx, id, "in", "第一条", "2026-12-18T09:00:00.000Z");
  insertMessage(ctx, id, "out", "我回过", "2026-12-18T09:10:00.000Z");
  insertMessage(ctx, id, "in", "第二条", "2026-12-18T09:20:00.000Z");
  ctx.db.prepare("UPDATE conversations SET last_inbound_at = NULL WHERE id = ?").run(id);

  backfillLastInboundAt(ctx.db);
  assert.equal(
    ctx.db.prepare("SELECT last_inbound_at FROM conversations WHERE id = ?").get(id).last_inbound_at,
    "2026-12-18T09:20:00.000Z"
  );
});
