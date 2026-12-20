const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createApp } = require("../src/app");
const { createLogger } = require("../src/util");
const { isChatDeleted, markChatDeleted, deleteConversationsBulk } = require("../src/store");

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
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "tg-tombstone-"));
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

function makeConversation(db, { chatId = "waweb:1:60123@lid", channel = "whatsapp_web", title = "客户" } = {}) {
  const now = new Date().toISOString();
  return Number(db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, created_at, updated_at)
     VALUES (?, ?, ?, 'open', ?, ?)`
  ).run(chatId, channel, title, now, now).lastInsertRowid);
}

test("删掉的客户，重连重推的老消息不会再建回来", async t => {
  const ctx = await start();
  t.after(() => ctx.close());
  const id = makeConversation(ctx.db, { chatId: "waweb:1:601111@lid" });
  const deletedAt = new Date().toISOString();

  deleteConversationsBulk(ctx.db, { all: true, deletedBy: 4 });
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM conversations").get().c, 0);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM conversation_tombstones").get().c, 1);

  // 历史重推：消息时间早于删除时间 → 拦掉
  const oldMessageAt = new Date(Date.parse(deletedAt) - 3600 * 1000).toISOString();
  assert.equal(isChatDeleted(ctx.db, "whatsapp_web", "waweb:1:601111@lid", oldMessageAt), true);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM conversations WHERE id = ?").get(id).c, 0);
});

test("删除之后客户真发了新消息，会话允许回来并清掉墓碑", async t => {
  const ctx = await start();
  t.after(() => ctx.close());
  makeConversation(ctx.db, { chatId: "waweb:1:602222@lid" });
  deleteConversationsBulk(ctx.db, { all: true, deletedBy: 4 });

  const newer = new Date(Date.now() + 60 * 1000).toISOString();
  assert.equal(isChatDeleted(ctx.db, "whatsapp_web", "waweb:1:602222@lid", newer), false);
  assert.equal(ctx.db.prepare("SELECT COUNT(*) c FROM conversation_tombstones").get().c, 0, "墓碑要清掉，不然下次又拦");
});

test("删完几十秒内到的新消息不算老消息，不能吞掉", async t => {
  const ctx = await start();
  t.after(() => ctx.close());
  markChatDeleted(ctx.db, { channel: "whatsapp_web", chatId: "waweb:1:605555@lid" });

  const thirtySecondsBefore = new Date(Date.now() - 30 * 1000).toISOString();
  assert.equal(isChatDeleted(ctx.db, "whatsapp_web", "waweb:1:605555@lid", thirtySecondsBefore), false);
});

test("墓碑按渠道分开记，不会误伤别的渠道同名 chatId", async t => {
  const ctx = await start();
  t.after(() => ctx.close());
  markChatDeleted(ctx.db, { channel: "whatsapp_web", chatId: "60123@lid" });
  const older = new Date(Date.now() - 3600 * 1000).toISOString();
  assert.equal(isChatDeleted(ctx.db, "whatsapp_web", "60123@lid", older), true);
  assert.equal(isChatDeleted(ctx.db, "telegram", "60123@lid", older), false);
});

test("删除全部会话走接口时也写墓碑", async t => {
  const ctx = await start();
  t.after(() => ctx.close());
  const login = await request(ctx.base, "/api/auth/login", {
    method: "POST",
    body: { username: "root", password: "root-pass-123" }
  });
  makeConversation(ctx.db, { chatId: "waweb:1:603333@lid" });
  makeConversation(ctx.db, { chatId: "tg:603333", channel: "telegram" });

  const result = await request(ctx.base, "/api/conversations/bulk-delete", {
    method: "POST",
    cookie: login.cookie,
    body: { all: true }
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  assert.equal(result.data.deleted, 2);

  const rows = ctx.db.prepare("SELECT channel, chat_id, deleted_by FROM conversation_tombstones ORDER BY channel").all();
  assert.deepEqual(rows.map(row => [row.channel, row.chat_id, row.deleted_by]), [
    ["telegram", "tg:603333", 1],
    ["whatsapp_web", "waweb:1:603333@lid", 1]
  ]);
});

test("单个删除也写墓碑", async t => {
  const ctx = await start();
  t.after(() => ctx.close());
  const login = await request(ctx.base, "/api/auth/login", {
    method: "POST",
    body: { username: "root", password: "root-pass-123" }
  });
  const id = makeConversation(ctx.db, { chatId: "waweb:1:604444@lid" });

  const result = await request(ctx.base, `/api/conversations/${id}`, {
    method: "DELETE",
    cookie: login.cookie
  });
  assert.equal(result.response.status, 200, JSON.stringify(result.data));
  const row = ctx.db.prepare("SELECT channel, chat_id FROM conversation_tombstones").get();
  assert.deepEqual({ channel: row.channel, chatId: row.chat_id }, { channel: "whatsapp_web", chatId: "waweb:1:604444@lid" });
});

test("五个渠道入库前都查了墓碑", () => {
  for (const file of ["telegram.js", "telegram-user.js", "whatsapp.js", "whatsapp-web.js", "facebook.js"]) {
    const source = fs.readFileSync(path.join(__dirname, "..", "src", file), "utf8");
    assert.match(source, /isChatDeleted\(db,/, `${file} 没查墓碑，删掉的会话会被重新导回来`);
  }
});
