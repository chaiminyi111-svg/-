const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { openDatabase, bootstrapAdmin } = require("../src/db");
const { createAIService } = require("../src/ai");
const { createLogger } = require("../src/util");

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ai-fresh-"));
  const config = {
    adminUsername: "admin",
    adminPassword: "admin-pass-123",
    adminDisplayName: "管理员",
    dataDir: dir,
    aiEnabled: true,
    aiApiKey: "test-key",
    aiBaseUrl: "http://127.0.0.1:9/v1",
    aiFreshMinutes: 10,
    // 排队后不要真的触发，测试里只看有没有进队列
    aiDelayMs: 600000
  };
  const db = openDatabase(path.join(dir, "inbox.db"));
  bootstrapAdmin(db, config);
  const ai = createAIService({
    db,
    config,
    logger: createLogger("error"),
    broadcaster: null,
    sendReply: async () => {}
  });
  const now = new Date().toISOString();
  const conversationId = Number(db.prepare(
    `INSERT INTO conversations (telegram_chat_id, channel, title, status, last_message_direction, unread_count, created_at, updated_at)
     VALUES ('waweb:8613800000001@s.whatsapp.net', 'whatsapp_web', '客户甲', 'open', 'in', 1, ?, ?)`
  ).run(now, now).lastInsertRowid);
  db.prepare(
    `INSERT INTO users (username, display_name, password_hash, role, active, ai_allowed, ai_enabled, ai_mode, created_at, updated_at)
     VALUES ('kefu', '客服甲', 'x', 'agent', 1, 1, 1, 'auto', ?, ?)`
  ).run(now, now);
  db.prepare(
    "UPDATE conversations SET assignee_id = (SELECT id FROM users WHERE username = 'kefu') WHERE id = ?"
  ).run(conversationId);
  const insert = (body, createdAt) => Number(db.prepare(
    "INSERT INTO messages (conversation_id, telegram_message_id, direction, sender_name, body, created_at) VALUES (?, ?, 'in', '客户', ?, ?)"
  ).run(conversationId, "M-" + Math.random().toString(36).slice(2), body, createdAt).lastInsertRowid);
  const conversation = () => db.prepare("SELECT * FROM conversations WHERE id = ?").get(conversationId);
  const status = id => db.prepare("SELECT ai_status, ai_error FROM messages WHERE id = ?").get(id);
  return {
    db,
    ai,
    conversation,
    insert,
    status,
    cleanup() {
      try { ai.close(); } catch {}
      try { db.close(); } catch {}
      fs.rmSync(dir, { recursive: true, force: true });
    }
  };
}

test("AI 只自动回复最近 10 分钟的消息，历史补录一律不回", () => {
  const ctx = setup();
  try {
    const now = new Date();
    const stale = ctx.insert("三小时前的消息", new Date(now.getTime() - 3 * 3600 * 1000).toISOString());
    const fresh = ctx.insert("刚发来的消息", now.toISOString());
    const flagged = ctx.insert("标了 history 的新消息", now.toISOString());

    ctx.ai.handleInbound({
      conversation: ctx.conversation(),
      message: { id: stale, direction: "in", createdAt: new Date(now.getTime() - 3 * 3600 * 1000).toISOString(), meta: {} }
    });
    ctx.ai.handleInbound({
      conversation: ctx.conversation(),
      message: { id: fresh, direction: "in", createdAt: now.toISOString(), meta: {} }
    });
    ctx.ai.handleInbound({
      conversation: ctx.conversation(),
      message: { id: flagged, direction: "in", createdAt: now.toISOString(), meta: { history: true } }
    });

    assert.equal(ctx.status(stale).ai_status, null, "老消息不进 AI 队列");
    assert.equal(ctx.status(flagged).ai_status, null, "补录消息不进 AI 队列");
    assert.equal(ctx.status(fresh).ai_status, "queued", "新消息照常排队");
  } finally {
    ctx.cleanup();
  }
});

test("自动回复熔断：窗口内回太多就停手", async () => {
  const ctx = setup();
  try {
    // 假装最近 10 分钟已经自动回了 20 条（熔断线）
    const now = new Date().toISOString();
    for (let i = 0; i < 20; i += 1) {
      ctx.db.prepare(
        `INSERT INTO messages (conversation_id, telegram_message_id, direction, sender_name, body, meta_json, created_at)
         VALUES (?, ?, 'out', '客服', ?, ?, ?)`
      ).run(1, "AI-" + i, "自动回复", JSON.stringify({ ai: true }), now);
    }
    const inbound = ctx.insert("新客户消息", now);
    ctx.db.prepare("UPDATE messages SET ai_status = 'queued' WHERE id = ?").run(inbound);

    const result = await ctx.ai.processConversation(1);
    assert.equal(result.status, "skipped");
    assert.match(result.reason, /暂停自动回复/);
    assert.equal(ctx.status(inbound).ai_status, "skipped");
  } finally {
    ctx.cleanup();
  }
});

test("重启后只接着回最近的消息，积压的老消息作废", () => {
  const ctx = setup();
  try {
    const now = Date.now();
    const stale = ctx.insert("昨天积压的消息", new Date(now - 20 * 3600 * 1000).toISOString());
    const fresh = ctx.insert("一分钟前的消息", new Date(now - 60 * 1000).toISOString());
    ctx.db.prepare("UPDATE messages SET ai_status = 'queued' WHERE id IN (?, ?)").run(stale, fresh);

    ctx.ai.resumeQueued();

    assert.equal(ctx.status(stale).ai_status, "skipped", "老积压不再自动回复");
    assert.match(ctx.status(stale).ai_error, /历史消息/);
    assert.equal(ctx.status(fresh).ai_status, "queued", "新鲜的继续排队");
  } finally {
    ctx.cleanup();
  }
});
